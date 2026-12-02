import { randomBytes } from 'node:crypto';
import { domainToASCII } from 'node:url';
import { createTenantTransactions } from '../../../packages/data/src/tenant-transactions.mjs';

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const fail = code => { throw new Error(code); };
const reserved = new Set(['www','api','admin','mail','static','assets','_']);

export function normalizeHost(raw) {
  if (typeof raw !== 'string' || raw !== raw.trim() || raw.length > 253 ||
    /[\s/@:?#\\,]/.test(raw) || raw.endsWith('.') || raw.startsWith('[')) fail('INVALID_HOST');
  const ascii = domainToASCII(raw).toLowerCase();
  if (!ascii || ascii.length > 253 || ascii.split('.').length < 2 ||
    ascii.split('.').some(part => part.length < 1 || part.length > 63 ||
      !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(part)) ||
    /^(?:\d+\.){3}\d+$/.test(ascii)) fail('INVALID_HOST');
  return ascii;
}

export function createDomainService({ pool, authorize, resolveTxt, verifyTls, baseDomain,
  now = () => new Date(), proofTimeoutMs = 5000 }) {
  if (typeof pool?.connect !== 'function' || [authorize,resolveTxt,verifyTls].some(fn => typeof fn !== 'function'))
    throw new TypeError('Domain service requires auth, DNS and TLS verifiers');
  if (!Number.isInteger(proofTimeoutMs) || proofTimeoutMs < 100 || proofTimeoutMs > 5000)
    fail('INVALID_PROOF_TIMEOUT');
  const base = normalizeHost(baseDomain);
  const tx = createTenantTransactions(pool);
  async function boundedProof(fn, host) {
    const controller = new AbortController();
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(() => fn(host, { signal: controller.signal })),
        new Promise((_, reject) => { timer = setTimeout(() => {
          controller.abort(); reject(new Error('PROOF_CHECK_TIMEOUT'));
        }, proofTimeoutMs); }),
      ]);
    } finally { clearTimeout(timer); }
  }
  async function siteFor(identity, siteId, action) {
    if (!uuid(identity?.tenantId) || identity.scope !== identity.tenantId || !uuid(identity.actorId) || !uuid(siteId)) fail('FORBIDDEN');
    const site = await tx.run(identity.tenantId, async db => (await db.query(`SELECT id,org_unit_id,brand_owner_id
      FROM sites_content.sites WHERE tenant_id=$1 AND id=$2`, [identity.tenantId,siteId])).rows[0]);
    if (!site || site.brand_owner_id !== identity.actorId ||
      await authorize({ identity, tenantId: identity.tenantId, orgUnitId: site.org_unit_id, action }) !== true) fail('FORBIDDEN');
    return site;
  }
  async function reserve({ identity, siteId, subdomain, customDomain }) {
    if (Boolean(subdomain) === Boolean(customDomain)) fail('INVALID_HOST');
    await siteFor(identity, siteId, 'sites.domain.reserve');
    let host;
    if (subdomain) {
      if (typeof subdomain !== 'string' || subdomain.length > 40 ||
        !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(subdomain) || reserved.has(subdomain)) fail('INVALID_HOST');
      host = `${subdomain}.${base}`;
    } else {
      host = normalizeHost(customDomain);
      if (host === base || host.endsWith('.' + base)) fail('INVALID_HOST');
    }
    const challenge = randomBytes(32).toString('hex');
    return tx.run(identity.tenantId, async db => {
      try {
        const { rows: [row] } = await db.query(`INSERT INTO sites_content.domains
          (tenant_id,site_id,host_normalized,proof_status,challenge)
          VALUES ($1,$2,$3,'reserved',$4) RETURNING id`, [identity.tenantId,siteId,host,challenge]);
        return { domainId: row.id, host, txtName: `_eduapp-verification.${host}`,
          txtValue: `eduapp=${challenge}` };
      } catch (error) { if (error.code === '23505') fail('HOST_UNAVAILABLE'); throw error; }
    });
  }
  async function verify({ identity, domainId }) {
    if (!uuid(identity?.tenantId) || identity.scope !== identity.tenantId ||
      !uuid(identity.actorId)) fail('FORBIDDEN');
    if (!uuid(domainId)) fail('INVALID_REQUEST');
    async function readAuthorized(db, lock) {
      const { rows: [row] } = await db.query(`SELECT * FROM sites_content.domains
        WHERE tenant_id=$1 AND id=$2 ${lock ? 'FOR UPDATE' : ''}`, [identity.tenantId,domainId]);
      if (!row) fail('NOT_FOUND');
      const { rows: [site] } = await db.query(`SELECT org_unit_id,brand_owner_id FROM sites_content.sites
        WHERE tenant_id=$1 AND id=$2`, [identity.tenantId,row.site_id]);
      if (!site || !uuid(identity?.actorId) || identity.scope !== identity.tenantId ||
        site.brand_owner_id !== identity.actorId || await authorize({ identity,
          tenantId: identity.tenantId, orgUnitId: site.org_unit_id, action: 'sites.domain.verify' }) !== true) fail('FORBIDDEN');
      return row;
    }
    const original = await tx.run(identity.tenantId, db => readAuthorized(db, false));
    if (original.proof_status === 'verified') return { host: original.host_normalized, status: 'verified' };
    if (original.proof_status !== 'reserved' || now().getTime() - new Date(original.reserved_at).getTime() > 30 * 60_000)
      fail('PROOF_EXPIRED');
    // External DNS and TLS requests must not hold a database connection or row lock.
    const values = await boundedProof(resolveTxt, `_eduapp-verification.${original.host_normalized}`);
    if (!Array.isArray(values) || !values.includes(`eduapp=${original.challenge}`)) fail('DNS_PROOF_FAILED');
    if (await boundedProof(verifyTls, original.host_normalized) !== true) fail('TLS_NOT_READY');
    return tx.run(identity.tenantId, async db => {
      const row = await readAuthorized(db, true);
      if (row.host_normalized !== original.host_normalized || row.challenge !== original.challenge ||
        new Date(row.reserved_at).getTime() !== new Date(original.reserved_at).getTime()) fail('PROOF_CHANGED');
      if (row.proof_status === 'verified') return { host: row.host_normalized, status: 'verified' };
      if (row.proof_status !== 'reserved' || now().getTime() - new Date(row.reserved_at).getTime() > 30 * 60_000)
        fail('PROOF_EXPIRED');
      await db.query(`UPDATE sites_content.domains SET proof_status='verified',
        verified_at=statement_timestamp(),tls_checked_at=statement_timestamp()
        WHERE tenant_id=$1 AND id=$2`, [identity.tenantId,domainId]);
      return { host: row.host_normalized, status: 'verified' };
    });
  }
  return Object.freeze({ reserve, verify });
}

// Public routing receives the raw Host header from a trusted listener, never X-Forwarded-Host.
export async function resolvePublicHost(rawHost, lookupVerified) {
  const host = normalizeHost(rawHost);
  if (typeof lookupVerified !== 'function') fail('INVALID_RESOLVER');
  const result = await lookupVerified(host);
  if (!result || result.host !== host || result.status !== 'verified' ||
    !uuid(result.tenantId) || !uuid(result.siteId)) fail('NOT_FOUND');
  return { tenantId: result.tenantId, siteId: result.siteId };
}
