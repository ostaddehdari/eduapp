import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import pg from 'pg';
import { createAssetService } from '../../apps/assets-service/src/service.mjs';
import { createLocalStorage } from '../../apps/assets-service/src/storage.mjs';
import { applyAssetUploads, applyTenantIsolation, runSqlBootstrap } from '../../packages/data/src/migrate.mjs';

test('private upload reserves quota, checks bytes/scan and isolates tenants', { timeout: 60_000 }, async t => {
  const url = new URL(process.env.EDUAPP_S06_ASSETS_PG_ADMIN_URL);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/eduapp_s06_assets_test');
  const maintenanceUrl = new URL(url); maintenanceUrl.pathname = '/postgres';
  const maintenance = new pg.Client({ connectionString: maintenanceUrl.href });
  await maintenance.connect(); t.after(() => maintenance.end());
  if (!(await maintenance.query('SELECT 1 FROM pg_database WHERE datname=$1', ['eduapp_s06_assets_test'])).rowCount)
    await maintenance.query('CREATE DATABASE eduapp_s06_assets_test');
  const admin = new pg.Client({ connectionString: url.href });
  await admin.connect(); t.after(() => admin.end());
  assert.match((await admin.query('SHOW server_version_num')).rows[0].server_version_num, /^17\d{4}$/);
  await runSqlBootstrap(admin);
  const migratePassword = randomBytes(24).toString('hex'), apiPassword = randomBytes(24).toString('hex');
  await admin.query(`ALTER ROLE eduapp_schema_migrator PASSWORD '${migratePassword}'`);
  await admin.query(`ALTER ROLE eduapp_assets_api PASSWORD '${apiPassword}'`);
  const roleUrl = new URL(url); roleUrl.username = 'eduapp_schema_migrator'; roleUrl.password = migratePassword;
  const migrant = new pg.Client({ connectionString: roleUrl.href });
  await migrant.connect(); t.after(() => migrant.end());
  assert.equal(await applyTenantIsolation(migrant), true);
  assert.equal(await applyAssetUploads(migrant), true);
  assert.equal(await applyAssetUploads(migrant), false);
  roleUrl.username = 'eduapp_assets_api'; roleUrl.password = apiPassword;
  const pool = new pg.Pool({ connectionString: roleUrl.href }); t.after(() => pool.end());
  const root = await mkdtemp(join(tmpdir(), 'eduapp-assets-')); t.after(() => rm(root, { recursive: true, force: true }));
  const storage = createLocalStorage({ root, environment: 'test' });
  const tenantA = randomUUID(), tenantB = randomUUID(), actorA = randomUUID(), actorB = randomUUID();
  let scanned = 'clean'; let time = Date.parse('2026-11-29T12:00:00Z');
  const service = createAssetService({ pool, storage, scan: async () => scanned,
    authorize: ({ identity, tenantId }) => identity.allowed === tenantId,
    quotaBytes: async () => 20, tokenSecret: randomBytes(32), now: () => new Date(time) });
  const a = { actorId: actorA, allowed: tenantA }, b = { actorId: actorB, allowed: tenantB };
  const bytes = Buffer.from('89504e470d0a1a0a000000', 'hex');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const request = { identity: a, tenantId: tenantA, sizeBytes: bytes.length, mimeType: 'image/png', sha256 };
  const session = await service.createSession(request);
  await assert.rejects(service.createSession(request), { message: 'QUOTA_EXCEEDED' });
  await assert.rejects(service.complete({ identity: b, tenantId: tenantB, sessionId: session.id, bytes }), { message: 'NOT_FOUND' });
  await assert.rejects(service.complete({ identity: a, tenantId: tenantA, sessionId: session.id,
    bytes: Buffer.from('89504e470d0a1a0a000001', 'hex') }), { message: 'CONTENT_MISMATCH' });
  scanned = 'infected';
  await assert.rejects(service.complete({ identity: a, tenantId: tenantA, sessionId: session.id, bytes }), { message: 'SCAN_REJECTED' });
  scanned = 'clean';
  const result = await service.complete({ identity: a, tenantId: tenantA, sessionId: session.id, bytes });
  assert.equal(result.replayed, false);
  assert.deepEqual(await service.complete({ identity: a, tenantId: tenantA, sessionId: session.id, bytes }),
    { assetId: result.assetId, replayed: true });
  await assert.rejects(service.createSession(request), { message: 'QUOTA_EXCEEDED' });
  const { token, expiresInSeconds } = await service.issueRead({ identity: a, tenantId: tenantA, assetId: result.assetId });
  assert.equal(expiresInSeconds, 60);
  await assert.rejects(service.read({ identity: b, tenantId: tenantB, token }), { message: 'INVALID_TOKEN' });
  assert.deepEqual((await service.read({ identity: a, tenantId: tenantA, token })).bytes, bytes);
  time += 60_000;
  await assert.rejects(service.read({ identity: a, tenantId: tenantA, token }), { message: 'INVALID_TOKEN' });
  const row = (await admin.query('SELECT privacy,scan_status,storage_provider FROM assets.media_assets WHERE id=$1', [result.assetId])).rows[0];
  assert.deepEqual(row, { privacy: 'private', scan_status: 'clean', storage_provider: 'local' });
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM assets.media_assets')).rows[0].n, 1);
});
