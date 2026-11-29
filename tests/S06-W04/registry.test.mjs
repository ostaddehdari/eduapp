import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createSiteRegistry } from '../../apps/sites-service/src/registry.mjs';
import { siteFixture } from './fixture.mjs';

test('site registry binds tenant/org and requires owner plus recipient acceptance', { timeout: 60_000 }, async t => {
  const { admin, pool, a, b } = await siteFixture(t, 'eduapp_s06_w04_test');
  const recipient = randomUUID();
  const service = createSiteRegistry({ pool,
    authorize: ({ identity, tenantId, orgUnitId }) => identity.tenantId === tenantId &&
      [a,b].some(x => x.tenantId === tenantId && x.orgUnitId === orgUnitId),
    orgExists: ({ tenantId, orgUnitId }) => [a,b].some(x => x.tenantId === tenantId && x.orgUnitId === orgUnitId),
    resolveOwner: ({ tenantId }) => [a,b].find(x => x.tenantId === tenantId)?.actorId,
    isTenantMember: ({ tenantId, actorId }) => tenantId === a.tenantId && actorId === recipient });
  await assert.rejects(service.register({ identity: a, orgUnitId: b.orgUnitId, name: 'X', siteSlug: 'x', brandLabel: 'X' }), /FORBIDDEN/);
  const site = await service.register({ identity: a, orgUnitId: a.orgUnitId,
    name: 'Site', siteSlug: 'school', brandLabel: 'Brand' });
  await assert.rejects(service.register({ identity: a, orgUnitId: a.orgUnitId,
    name: 'Other', siteSlug: 'school', brandLabel: 'Other' }), /CONFLICT/);
  await assert.rejects(service.requestOwnerChange({ identity: b, siteId: site.siteId,
    toOwnerId: recipient, expectedVersion: 1 }), /FORBIDDEN/);
  const transfer = await service.requestOwnerChange({ identity: a, siteId: site.siteId,
    toOwnerId: recipient, expectedVersion: 1 });
  await assert.rejects(service.requestOwnerChange({ identity: a, siteId: site.siteId,
    toOwnerId: recipient, expectedVersion: 1 }), /CONFLICT/);
  await assert.rejects(service.approveOwnerChange({ identity: a, requestId: transfer.requestId }), /CONFLICT/);
  await assert.rejects(service.approveOwnerChange({ identity: b, requestId: transfer.requestId }), /NOT_FOUND/);
  const accepted = await service.approveOwnerChange({ identity: { ...a, actorId: recipient }, requestId: transfer.requestId });
  assert.deepEqual(accepted, { siteId: site.siteId, brandOwnerId: recipient, ownerVersion: 2 });
  await assert.rejects(service.approveOwnerChange({ identity: { ...a, actorId: recipient }, requestId: transfer.requestId }), /CONFLICT/);
  assert.deepEqual((await admin.query(`SELECT brand_owner_id,owner_version,org_unit_id FROM sites_content.sites
    WHERE tenant_id=$1 AND id=$2`, [a.tenantId,site.siteId])).rows[0],
  { brand_owner_id: recipient, owner_version: 2, org_unit_id: a.orgUnitId });
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM sites_content.owner_transfer_requests
    WHERE tenant_id=$1 AND status='approved'`, [a.tenantId])).rows[0].n, 1);
});
