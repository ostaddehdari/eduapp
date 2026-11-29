import { createTenantTransactions } from '../../../packages/data/src/tenant-transactions.mjs';

const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const slug = value => typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 64;
const label = value => typeof value === 'string' && value.trim() === value &&
  [...value].length >= 1 && [...value].length <= 120 && !/[\p{Cc}\p{Cs}]/u.test(value);
const fail = code => { throw new Error(code); };

export function createSiteRegistry({ pool, authorize, orgExists, isTenantMember, resolveOwner }) {
  if (typeof pool?.connect !== 'function' ||
    [authorize,orgExists,isTenantMember,resolveOwner].some(fn => typeof fn !== 'function'))
    throw new TypeError('Site registry needs tenancy, IAM and owner policies');
  const tx = createTenantTransactions(pool);
  async function check(identity, action, orgUnitId) {
    if (!uuid(identity?.tenantId) || identity.scope !== identity.tenantId || !uuid(identity.actorId) ||
      await authorize({ identity, tenantId: identity.tenantId, orgUnitId, action }) !== true) fail('FORBIDDEN');
  }
  async function register({ identity, orgUnitId, name, siteSlug, brandLabel }) {
    if (!uuid(orgUnitId) || !label(name) || !slug(siteSlug) || !label(brandLabel)) fail('VALIDATION_FAILED');
    await check(identity, 'sites.create', orgUnitId);
    if (await orgExists({ tenantId: identity.tenantId, orgUnitId }) !== true ||
      await resolveOwner({ tenantId: identity.tenantId }) !== identity.actorId) fail('FORBIDDEN');
    return tx.run(identity.tenantId, async db => {
      try {
        const { rows: [row] } = await db.query(`INSERT INTO sites_content.sites
          (tenant_id,org_unit_id,draft_name,draft_slug,brand_owner_id,brand_label)
          VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,org_unit_id,draft_slug,brand_owner_id,owner_version`,
        [identity.tenantId,orgUnitId,name,siteSlug,identity.actorId,brandLabel]);
        return { siteId: row.id, orgUnitId: row.org_unit_id, slug: row.draft_slug,
          brandOwnerId: row.brand_owner_id, ownerVersion: row.owner_version };
      } catch (error) {
        if (error.code === '23505' || error.code === '23503') fail('CONFLICT');
        throw error;
      }
    });
  }
  async function requestOwnerChange({ identity, siteId, toOwnerId, expectedVersion }) {
    if (!uuid(siteId) || !uuid(toOwnerId) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1 ||
      identity?.actorId === toOwnerId) fail('VALIDATION_FAILED');
    if (await isTenantMember({ tenantId: identity?.tenantId, actorId: toOwnerId }) !== true) fail('FORBIDDEN');
    return tx.run(identity.tenantId, async db => {
      const { rows: [site] } = await db.query(`SELECT org_unit_id,brand_owner_id,owner_version
        FROM sites_content.sites WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [identity.tenantId,siteId]);
      if (!site) fail('NOT_FOUND');
      await check(identity, 'sites.owner.request', site.org_unit_id);
      if (site.brand_owner_id !== identity.actorId || site.owner_version !== expectedVersion) fail('CONFLICT');
      try {
        const { rows: [row] } = await db.query(`INSERT INTO sites_content.owner_transfer_requests
          (tenant_id,site_id,from_owner_id,to_owner_id,expected_version)
          VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [identity.tenantId,siteId,identity.actorId,toOwnerId,expectedVersion]);
        return { requestId: row.id };
      } catch (error) { if (error.code === '23505') fail('CONFLICT'); throw error; }
    });
  }
  async function approveOwnerChange({ identity, requestId }) {
    if (!uuid(requestId)) fail('VALIDATION_FAILED');
    return tx.run(identity.tenantId, async db => {
      const { rows: [request] } = await db.query(`SELECT * FROM sites_content.owner_transfer_requests
        WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [identity.tenantId,requestId]);
      if (!request) fail('NOT_FOUND');
      const { rows: [site] } = await db.query(`SELECT org_unit_id,brand_owner_id,owner_version
        FROM sites_content.sites WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [identity.tenantId,request.site_id]);
      await check(identity, 'sites.owner.accept', site.org_unit_id);
      if (identity.actorId !== request.to_owner_id || request.status !== 'pending' ||
        site.brand_owner_id !== request.from_owner_id || site.owner_version !== request.expected_version ||
        await isTenantMember({ tenantId: identity.tenantId, actorId: identity.actorId }) !== true) fail('CONFLICT');
      const { rows: [updated] } = await db.query(`UPDATE sites_content.sites
        SET brand_owner_id=$3,owner_version=owner_version+1 WHERE tenant_id=$1 AND id=$2
        RETURNING owner_version`, [identity.tenantId,request.site_id,identity.actorId]);
      await db.query(`UPDATE sites_content.owner_transfer_requests
        SET status='approved',decided_at=statement_timestamp(),decided_by=$3 WHERE tenant_id=$1 AND id=$2`,
      [identity.tenantId,requestId,identity.actorId]);
      return { siteId: request.site_id, brandOwnerId: identity.actorId, ownerVersion: updated.owner_version };
    });
  }
  return Object.freeze({ register, requestOwnerChange, approveOwnerChange });
}
