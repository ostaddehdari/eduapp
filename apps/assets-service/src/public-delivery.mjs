import { isIP } from 'node:net';

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const fail = code => { throw new Error(code); };

/** A public origin must be disjoint from the tenant-private object namespace. */
export function createPublicDelivery({ baseUrl, privateOrigin, approvedPoc, lookup, authorize }) {
  if (typeof approvedPoc !== 'function' || typeof lookup !== 'function' || typeof authorize !== 'function')
    fail('INVALID_PUBLIC_DELIVERY_CONFIG');
  let base, privateBase;
  try { base = new URL(baseUrl); privateBase = new URL(privateOrigin); }
  catch { fail('INVALID_PUBLIC_ORIGIN'); }
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || base.port ||
    base.pathname !== '/' || !base.hostname || !base.hostname.includes('.') ||
    base.hostname.startsWith('[') || base.hostname.endsWith('.') || isIP(base.hostname) ||
    base.hostname === 'localhost' || base.hostname.endsWith('.localhost') || base.hostname.endsWith('.local') ||
    base.hostname === privateBase.hostname ||
    privateBase.username || privateBase.password || privateBase.search || privateBase.hash ||
    privateBase.hostname.endsWith('.') ||
    privateBase.pathname !== '/' || !['http:', 'https:'].includes(privateBase.protocol))
    fail('INVALID_PUBLIC_ORIGIN');
  return Object.freeze({ async urlFor({ identity, tenantId, assetId }) {
    if (!uuid(tenantId) || !uuid(assetId) ||
      await authorize({ identity, tenantId, action: 'assets.public.publish' }) !== true) fail('FORBIDDEN');
    // The approval must apply to this exact origin, not an unrelated CDN.
    if (await approvedPoc({ origin: base.origin, privateOrigin: privateBase.origin }) !== true)
      fail('CDN_POC_REQUIRED');
    const record = await lookup({ tenantId, assetId });
    if (!record || record.tenantId !== tenantId || record.id !== assetId ||
      record.privacy !== 'public' || record.scanStatus !== 'clean' ||
      record.storageProvider !== 'public-origin' ||
      !new RegExp(`^public/${tenantId}/[a-f0-9]{48}$`).test(record.objectKey)) fail('NOT_PUBLIC');
    return new URL(record.objectKey, base).href;
  } });
}
