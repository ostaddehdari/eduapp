import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createDelegationService } from '../../apps/commerce-service/src/delegations.mjs';
import { createOrganizationTree } from '../../apps/tenant-org-service/src/tree.mjs';
import { createOnboarding } from '../../apps/tenant-org-service/src/onboarding.mjs';
import { createManagementService } from '../../apps/tenant-org-service/src/management.mjs';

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

test('onboarding invitation and first site stop before side effects when the seat is revoked', async () => {
  const tenantId = randomUUID(), scopeOrgId = randomUUID();
  const identity = { actor: randomUUID(), tenantId, scope: tenantId, membershipId: randomUUID() };
  const checked = [];
  const transactions = { async run(_, work) {
    return work({ async query(sql) {
      if (sql.includes('SELECT 1 FROM tenancy_organization.tenants')) return { rowCount: 1 };
      if (sql.includes('RETURNING draft')) return { rows: [{ draft: { school: { orgUnitId: scopeOrgId } } }] };
      return { rowCount: 1, rows: [] };
    } });
  } };
  const unexpected = () => { throw new Error('Unauthorized onboarding side effect'); };
  const wizard = createOnboarding({ transactions,
    schoolTransactions: transactions, sitesTransactions: { run: unexpected },
    tree: { create: unexpected, verifyOrgUnit: unexpected }, authorize: async () => true,
    inviteManager: unexpected,
    canManageOrg: async ({ identity: principal, scopeOrgId: checkedScope }) => {
      checked.push([principal.actor, checkedScope]); return false;
    },
  });
  for (const [expectedVersion, step, input] of [
    [2, 'invitation', { identityId: randomUUID() }],
    [3, 'site', { name: 'School site', slug: 'school-site' }],
  ]) {
    await assert.rejects(wizard.advance({ identity, requestId: randomUUID(),
      body: { expectedVersion, step, input } }), { message: 'FORBIDDEN' });
  }
  assert.deepEqual(checked, [[identity.actor, scopeOrgId], [identity.actor, scopeOrgId]]);
});

test('saved onboarding draft cannot be read after a site management seat is revoked', async () => {
  const tenantId = randomUUID(), school = randomUUID(), actor = randomUUID();
  const identity = { actor, tenantId, scope: tenantId, membershipId: randomUUID() };
  let seat = false;
  const seen = [];
  const wizard = createOnboarding({
    transactions: { run: async (_, work) => work({ query: async sql => {
      if (sql.includes('SELECT 1 FROM tenancy_organization.tenants')) return { rowCount: 1 };
      return { rows: [{ version: 3, draft: { school: { orgUnitId: school },
        invitation: { identityId: randomUUID() }, site: { name: 'private draft' } } }] };
    } }) },
    schoolTransactions: { run() { throw new Error('Unexpected school write'); } },
    sitesTransactions: { run() { throw new Error('Unexpected site write'); } },
    tree: {}, authorize: async () => true, inviteManager: async () => {},
    canManageOrg: async ({ identity: principal, scopeOrgId }) => {
      seen.push([principal.tenantId, scopeOrgId]);
      return principal.tenantId === tenantId && scopeOrgId === school && seat;
    },
  });
  await assert.rejects(wizard.read({ identity }), { message: 'FORBIDDEN' });
  assert.deepEqual(seen, [[tenantId, school]]);
  seat = true;
  assert.equal((await wizard.read({ identity })).draft.site.name, 'private draft');
  seat = false;
  await assert.rejects(wizard.read({ identity }), { message: 'FORBIDDEN' });
  await assert.rejects(wizard.read({ identity: { ...identity, tenantId: randomUUID(), scope: tenantId } }),
    { message: 'NOT_FOUND' });
});

test('management overview checks current owner or exact seat after IAM and before owner reads', async () => {
  const tenantId = randomUUID(), otherTenant = randomUUID(), branch = randomUUID();
  const actor = randomUUID();
  const identity = { actor, identityId: actor, tenantId, scope: tenantId,
    membershipId: randomUUID(), sessionId: randomUUID(), orgUnitId: branch };
  const calls = [];
  let iam = false, seat = false;
  const service = createManagementService({
    transactions: { run() { calls.push('read'); throw new Error('Unexpected database read'); } },
    authorize: async () => { calls.push('iam'); return iam; },
    canManageOrg: async ({ identity: principal, scopeOrgId }) => {
      calls.push('seat'); return seat && principal.tenantId === tenantId && scopeOrgId === branch;
    },
    resolvePlatformScopes: async () => [], requireRecentMfa: async () => false,
    readQuota: async () => [], readManagers: async () => [],
  });
  await assert.rejects(service.overview({ identity }), { message: 'FORBIDDEN' });
  assert.deepEqual(calls, ['iam']);
  iam = true;
  calls.length = 0;
  await assert.rejects(service.overview({ identity }), { message: 'FORBIDDEN' });
  assert.deepEqual(calls, ['iam', 'iam', 'seat']);
  calls.length = 0;
  await assert.rejects(service.overview({ identity: { ...identity, orgUnitId: null } }), { message: 'FORBIDDEN' });
  assert.deepEqual(calls, ['iam', 'iam', 'seat']);
  calls.length = 0;
  await assert.rejects(service.overview({ identity, query: { tenantId: otherTenant } }), { message: 'NOT_FOUND' });
  assert.deepEqual(calls, []);
  seat = true;
  calls.length = 0;
  await assert.rejects(service.overview({ identity }), { message: 'Unexpected database read' });
  assert.deepEqual(calls, ['iam', 'iam', 'seat', 'read']);
  seat = false;
  calls.length = 0;
  await assert.rejects(service.overview({ identity }), { message: 'FORBIDDEN' });
  assert.deepEqual(calls, ['iam', 'iam', 'seat']);
});
