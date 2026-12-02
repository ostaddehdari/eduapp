import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const slug = /^[a-z][a-z0-9-]{1,47}$/;
const secretReference = /^secret:\/\/[a-z][a-z0-9/_-]{2,127}$/;
const invalid = code => { throw new Error(code); };

function publicHttps(value) {
  let url;
  try { url = new URL(value); } catch { invalid('INVALID_PROVIDER_ENDPOINT'); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      url.port || url.pathname !== '/' || !host.includes('.') || host.endsWith('.') || isIP(host) ||
      host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    invalid('INVALID_PROVIDER_ENDPOINT');
  }
  return url;
}

function validateEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
      !uuid.test(entry.tenantId) || !slug.test(entry.id) || entry.environment !== 'sandbox' ||
      entry.enabled !== true || !secretReference.test(entry.secretRef) ||
      !Number.isInteger(entry.timeoutMs) || entry.timeoutMs < 250 || entry.timeoutMs > 5000 ||
      !/^\/[a-z0-9/-]{1,100}$/.test(entry.healthPath) || entry.healthPath.includes('//') ||
      entry.signature !== 'hmac-sha256-v1') invalid('INVALID_PROVIDER_CATALOG');
  return Object.freeze({ tenantId: entry.tenantId, id: entry.id, environment: entry.environment,
    endpoint: publicHttps(entry.endpoint), secretRef: entry.secretRef,
    timeoutMs: entry.timeoutMs, healthPath: entry.healthPath, signature: entry.signature });
}

export function createProviderRegistry({ catalog, authorize, resolveSecret, fetchHealth, now = () => Date.now() }) {
  if (!Array.isArray(catalog) || catalog.length > 100 || !catalog.length ||
      typeof authorize !== 'function' || typeof resolveSecret !== 'function' ||
      typeof fetchHealth !== 'function' || typeof now !== 'function') invalid('INVALID_PROVIDER_CONFIG');
  const entries = new Map();
  for (const item of catalog) {
    const entry = validateEntry(item);
    const key = entry.tenantId + ':' + entry.id;
    if (entries.has(key)) invalid('DUPLICATE_PROVIDER');
    entries.set(key, entry);
  }

  function scoped(tenantId, providerId) {
    if (!uuid.test(tenantId) || !slug.test(providerId)) invalid('FORBIDDEN');
    const entry = entries.get(tenantId + ':' + providerId);
    if (!entry) invalid('FORBIDDEN');
    return entry;
  }

  async function permitted(identity, tenantId, action) {
    if (!uuid.test(tenantId) || identity?.tenantId !== tenantId ||
        await authorize({ identity, tenantId, action }) !== true) invalid('FORBIDDEN');
  }

  return Object.freeze({
    async list({ identity, tenantId }) {
      await permitted(identity, tenantId, 'integrations.provider.read');
      return [...entries.values()].filter(entry => entry.tenantId === tenantId)
        .map(entry => ({ id: entry.id, environment: entry.environment, signature: entry.signature }));
    },
    async health({ identity, tenantId, providerId }) {
      await permitted(identity, tenantId, 'integrations.provider.health');
      const entry = scoped(tenantId, providerId);
      const controller = new AbortController();
      let timer;
      try {
        const healthUrl = new URL(entry.healthPath, entry.endpoint).href;
        // The transport must not follow redirects or expose response data to a caller.
        const result = await Promise.race([
          fetchHealth(healthUrl,
            { signal: controller.signal, redirect: 'manual', timeoutMs: entry.timeoutMs }),
          new Promise((_, reject) => { timer = setTimeout(() => {
            controller.abort(); reject(new Error('PROVIDER_TIMEOUT'));
          }, entry.timeoutMs); }),
        ]);
        return Object.freeze({ id: entry.id, healthy: result?.status === 200 &&
          result?.redirected === false && result?.url === healthUrl });
      } catch { return Object.freeze({ id: entry.id, healthy: false }); }
      finally { clearTimeout(timer); }
    },
    async verifyWebhook({ tenantId, providerId, body, timestamp, signature }) {
      const entry = scoped(tenantId, providerId);
      if (!Buffer.isBuffer(body) || body.length > 1_048_576 ||
          typeof timestamp !== 'string' || !/^\d{10}$/.test(timestamp) ||
          typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature)) invalid('INVALID_SIGNATURE');
      const elapsed = Math.abs(now() - Number(timestamp) * 1000);
      if (!Number.isFinite(elapsed) || elapsed > 300_000) invalid('STALE_WEBHOOK');
      const controller = new AbortController();
      let timer;
      let secret;
      try {
        secret = await Promise.race([
          Promise.resolve().then(() => resolveSecret({ tenantId, providerId,
            reference: entry.secretRef, signal: controller.signal })),
          new Promise((_, reject) => { timer = setTimeout(() => {
            controller.abort(); reject(new Error('PROVIDER_UNAVAILABLE'));
          }, entry.timeoutMs); }),
        ]);
      } catch { invalid('PROVIDER_UNAVAILABLE'); }
      finally { clearTimeout(timer); }
      if (!Buffer.isBuffer(secret) || secret.length < 32) invalid('PROVIDER_UNAVAILABLE');
      const expected = createHmac('sha256', secret).update(timestamp).update('.').update(body).digest();
      if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) invalid('INVALID_SIGNATURE');
      return Object.freeze({ tenantId, providerId, verified: true });
    },
  });
}
