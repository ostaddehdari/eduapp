import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { applyAccessInvitations, applyAccessPolicy, applyOnboarding, applyOrganizationTree,
  applyScopedOrgManagement, applySiteDomains, applySiteRegistry, applyTenantIsolation,
  applyTenantRegistry, runSqlBootstrap } from '../../packages/data/src/migrate.mjs';

export async function siteFixture(t, database, withDomains = false) {
  const url = new URL(process.env.EDUAPP_S06_SITES_PG_ADMIN_URL);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/postgres');
  assert.match(database, /^eduapp_s06_w0[45]_test$/);
  const maintenance = new pg.Client({ connectionString: url.href });
  await maintenance.connect(); t.after(() => maintenance.end());
  if (!(await maintenance.query('SELECT 1 FROM pg_database WHERE datname=$1', [database])).rowCount)
    await maintenance.query('CREATE DATABASE ' + database);
  url.pathname = '/' + database;
  const admin = new pg.Client({ connectionString: url.href }); await admin.connect(); t.after(() => admin.end());
  assert.match((await admin.query('SHOW server_version_num')).rows[0].server_version_num, /^17\d{4}$/);
  await runSqlBootstrap(admin);
  async function role(roleName) {
    const password = randomBytes(24).toString('hex');
    await admin.query(`ALTER ROLE ${roleName} PASSWORD '${password}'`);
    const roleUrl = new URL(url); roleUrl.username = roleName; roleUrl.password = password;
    return roleUrl.href;
  }
  const migrator = new pg.Client({ connectionString: await role('eduapp_schema_migrator') });
  await migrator.connect(); t.after(() => migrator.end());
  for (const migration of [applyTenantIsolation, applyAccessInvitations, applyAccessPolicy,
    applyTenantRegistry, applyOrganizationTree, applyScopedOrgManagement,
    applyOnboarding, applySiteRegistry, ...(withDomains ? [applySiteDomains] : [])]) assert.equal(await migration(migrator), true);
  assert.equal(await applySiteRegistry(migrator), false);
  const pool = new pg.Pool({ connectionString: await role('eduapp_sites_api'), max: 4 });
  t.after(() => pool.end());
  const a = { tenantId: randomUUID(), actorId: randomUUID() }, b = { tenantId: randomUUID(), actorId: randomUUID() };
  for (const identity of [a,b]) {
    identity.scope = identity.tenantId;
    await admin.query(`INSERT INTO tenancy_organization.tenants(id,slug,status) VALUES($1,$2,'active')`,
      [identity.tenantId,identity.tenantId]);
    const { rows: [org] } = await admin.query(`INSERT INTO tenancy_organization.org_units(tenant_id,kind,code)
      VALUES ($1,'school','main') RETURNING id`, [identity.tenantId]);
    identity.orgUnitId = org.id;
  }
  return { admin, pool, a, b };
}
