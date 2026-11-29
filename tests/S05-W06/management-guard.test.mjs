import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createDelegationService } from '../../apps/commerce-service/src/delegations.mjs';
import { createOrganizationTree } from '../../apps/tenant-org-service/src/tree.mjs';

test('organization writes require IAM first and a current seat for each exact scope', async () => {
  const tenantId = randomUUID(), otherTenant = randomUUID(), actor = randomUUID();
  const parent = randomUUID(), child = randomUUID(), destination = randomUUID();
  const identity = { actor, tenantId, scope: tenantId, membershipId: randomUUID() };
  const checked = [];
  let iamAllowed = false;
  let granted = false;
  const tree = createOrganizationTree({
    transactions: { run() { throw new Error('A rejected write reached the database'); } },
    authorize: async () => iamAllowed,
    canManageOrg: async ({ identity: principal, scopeOrgId }) => {
      checked.push([principal.tenantId, scopeOrgId]);
      return principal.tenantId === tenantId && granted && scopeOrgId !== null && scopeOrgId !== destination;
    },
  });
  const body = { parentId: parent, kind: 'school', code: 'unit', name: 'Unit', idempotencyKey: 'request-key' };
  await assert.rejects(tree.create({ identity, body }), { message: 'FORBIDDEN' });
  assert.deepEqual(checked, []);
  iamAllowed = true;
  await assert.rejects(tree.create({ identity, body }), { message: 'FORBIDDEN' });
  assert.deepEqual(checked, [[tenantId, parent]]);
  checked.length = 0;
  await assert.rejects(tree.create({ identity: { ...identity, tenantId: otherTenant, scope: otherTenant }, body }),
    { message: 'FORBIDDEN' });
  granted = true;
  checked.length = 0;
  await assert.rejects(tree.create({ identity, body: { ...body, parentId: null } }), { message: 'FORBIDDEN' });
  assert.deepEqual(checked, [[tenantId, null]]);
  checked.length = 0;
  await assert.rejects(tree.move({ identity, orgUnitId: child, ifMatch: '"1"', body: { parentId: destination } }),
    { message: 'FORBIDDEN' });
  assert.deepEqual(checked, [[tenantId, child], [tenantId, destination]]);
});

test('owner bypass requires a valid live owner; other actors remain tied to their seat', async () => {
  const tenantId = randomUUID(), owner = randomUUID(), delegate = randomUUID(), scopeOrgId = randomUUID();
  let currentOwner = owner;
  let activeSeat = true;
  const pool = { async connect() {
    return { async query(sql) {
      if (sql.includes('set_config')) return { rowCount: 1 };
      if (sql.includes('management_delegations')) return { rows: activeSeat ? [{ '?column?': 1 }] : [] };
      if (sql === 'COMMIT') return { command: 'COMMIT' };
      return {};
    }, release() {} };
  } };
  const service = createDelegationService({ pool,
    resolveOwner: async ({ tenantId: requested }) => requested === tenantId ? currentOwner : null,
    scopeExists: async () => false, authorizePurchase: async () => false, authorizeOwner: async () => false,
  });
  const identity = actor => ({ actor, tenantId, scope: tenantId, membershipId: randomUUID() });
  assert.equal(await service.canManageOrOwn({ identity: identity(owner), scopeOrgId: null }), true);
  assert.equal(await service.canManageOrOwn({ identity: identity(delegate), scopeOrgId: null }), false);
  assert.equal(await service.canManageOrOwn({ identity: identity(delegate), scopeOrgId }), true);
  activeSeat = false;
  assert.equal(await service.canManageOrOwn({ identity: identity(delegate), scopeOrgId }), false);
  currentOwner = randomUUID();
  assert.equal(await service.canManageOrOwn({ identity: identity(owner), scopeOrgId: null }), false);
  assert.equal(await service.canManageOrOwn({ identity: identity(owner), scopeOrgId }), false);
});
