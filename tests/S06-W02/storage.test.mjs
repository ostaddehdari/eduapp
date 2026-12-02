import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLocalStorage, createS3Storage } from '../../apps/assets-service/src/storage.mjs';

test('local storage is private, idempotent and disabled in production', async t => {
  const root = await mkdtemp(join(tmpdir(), 'eduapp-local-')); t.after(() => rm(root, { recursive: true, force: true }));
  assert.throws(() => createLocalStorage({ root, environment: 'production' }), /LOCAL_STORAGE_DISABLED/);
  const store = createLocalStorage({ root, environment: 'test' });
  const key = `tenants/${randomUUID()}/${'a'.repeat(48)}`;
  await store.put(key, Buffer.from('private'));
  await store.put(key, Buffer.from('private'));
  await assert.rejects(store.put(key, Buffer.from('different')), /EEXIST/);
  assert.equal((await stat(join(root, key))).mode & 0o777, 0o600);
  assert.equal((await readFile(join(root, key))).toString(), 'private');
  assert.equal((await store.get(key)).toString(), 'private');
  await assert.rejects(store.get('../escape'), /INVALID_OBJECT_KEY/);
  const restoreRoot = await mkdtemp(join(tmpdir(), 'eduapp-restore-'));
  t.after(() => rm(restoreRoot, { recursive: true, force: true }));
  const restored = createLocalStorage({ root: restoreRoot, environment: 'test' });
  const backupBytes = await store.get(key);
  await restored.put(key, backupBytes);
  assert.deepEqual(await restored.get(key), backupBytes);
  assert.equal((await stat(join(restoreRoot, key))).mode & 0o777, 0o600);
  await store.remove(key);
});

test('private S3/MinIO adapter signs requests, rejects insecure production and no public URL', async () => {
  const key = `tenants/${randomUUID()}/${'b'.repeat(48)}`;
  assert.throws(() => createS3Storage({ endpoint: 'http://127.0.0.1:9000/', bucket: 'private-assets',
    region: 'us-east-1', accessKey: 'test', secretKey: 'test', environment: 'production' }), /INVALID_STORAGE_CONFIG/);
  const calls = [], body = Buffer.from('private');
  const store = createS3Storage({ endpoint: 'http://127.0.0.1:9000/', bucket: 'private-assets',
    region: 'us-east-1', accessKey: 'test', secretKey: 'test', environment: 'test',
    now: () => new Date('2026-11-29T00:00:00Z'), fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return new Response(options.method === 'GET' ? body : null, { status: 200 });
    } });
  await store.put(key, body);
  assert.deepEqual(await store.get(key), body);
  await store.remove(key);
  assert.deepEqual(calls.map(x => x.options.method), ['PUT', 'GET', 'DELETE']);
  for (const { url, options } of calls) {
    assert.equal(url.pathname, '/private-assets/' + key);
    assert.match(options.headers.authorization, /^AWS4-HMAC-SHA256 Credential=test\/20261129\/us-east-1\/s3\/aws4_request/);
    assert.equal(options.redirect, 'error');
    assert.equal(url.search, '');
  }
  assert.equal('publicUrl' in store, false);
});

test('production storage probes anonymous access before serving and fails closed', async () => {
  const endpoint = 'https://s3.example.test/';
  const config = { endpoint, bucket: 'private-assets', region: 'us-east-1', accessKey: 'fixture',
    secretKey: 'fixture-secret', environment: 'production' };
  const key = `tenants/${randomUUID()}/${'c'.repeat(48)}`;
  const methods = [];
  const privateStore = createS3Storage({ ...config, fetchImpl: async (_url, options) => {
    methods.push([options.method, Boolean(options.headers?.authorization)]);
    const signedGet = options.method === 'GET' && Boolean(options.headers?.authorization);
    return new Response(signedGet ? Buffer.alloc(32, 1) : null,
      { status: options.method === 'GET' && !options.headers ? 403 : 200 });
  } });
  await assert.rejects(privateStore.put(key, Buffer.from('fixture')), /BUCKET_PRIVACY_UNVERIFIED/);
  await assert.rejects(privateStore.verifyPrivateBucket(), /STORAGE_PROBE_MISMATCH/);
  await assert.rejects(privateStore.put(key, Buffer.from('fixture')), /BUCKET_PRIVACY_UNVERIFIED/);
  methods.length = 0;
  let probeBytes;
  const validStore = createS3Storage({ ...config, fetchImpl: async (_url, options) => {
    methods.push([options.method, Boolean(options.headers?.authorization)]);
    if (options.method === 'PUT') probeBytes = options.body;
    const signedGet = options.method === 'GET' && Boolean(options.headers?.authorization);
    return new Response(signedGet ? probeBytes : null,
      { status: options.method === 'GET' && !options.headers ? 403 : 200 });
  } });
  assert.equal(await validStore.verifyPrivateBucket(), true);
  await validStore.put(key, Buffer.from('fixture'));
  assert.deepEqual(methods, [['PUT', true], ['GET', true], ['GET', false], ['DELETE', true], ['PUT', true]]);

  const publicStore = createS3Storage({ ...config, fetchImpl: async (_url, options) => {
    if (options.method === 'PUT') probeBytes = options.body;
    return new Response(options.method === 'GET' && options.headers ? probeBytes : null,
      { status: options.method === 'GET' ? 200 : 204 });
  } });
  await assert.rejects(publicStore.verifyPrivateBucket(), /BUCKET_PUBLIC_OR_UNVERIFIED/);
  await assert.rejects(publicStore.get(key), /BUCKET_PRIVACY_UNVERIFIED/);
});

test('production privacy probe expires and a later failed probe revokes access', async () => {
  let current = new Date('2026-11-30T00:00:00Z');
  let publicRead = false;
  let probe;
  const store = createS3Storage({ endpoint: 'https://s3.example.test/', bucket: 'private-assets',
    region: 'us-east-1', accessKey: 'fixture', secretKey: 'fixture-secret', environment: 'production',
    now: () => current, fetchImpl: async (_url, options) => {
      if (options.method === 'PUT') probe = options.body;
      if (options.method === 'GET') return new Response(options.headers ? probe : null,
        { status: options.headers ? 200 : publicRead ? 200 : 403 });
      return new Response(null, { status: 204 });
    } });
  assert.equal(await store.verifyPrivateBucket(), true);
  current = new Date(current.getTime() + 299_999);
  await store.get(`tenants/${randomUUID()}/${'d'.repeat(48)}`);
  current = new Date(current.getTime() + 1);
  await assert.rejects(store.get(`tenants/${randomUUID()}/${'d'.repeat(48)}`), /BUCKET_PRIVACY_UNVERIFIED/);
  publicRead = true;
  await assert.rejects(store.verifyPrivateBucket(), /BUCKET_PUBLIC_OR_UNVERIFIED/);
  await assert.rejects(store.put(`tenants/${randomUUID()}/${'d'.repeat(48)}`, Buffer.from('x')), /BUCKET_PRIVACY_UNVERIFIED/);
});

test('an older successful privacy probe cannot override a newer failed probe', async () => {
  let releaseFirst;
  const firstWaits = new Promise(resolve => { releaseFirst = resolve; });
  let firstEntered;
  const firstAnonymous = new Promise(resolve => { firstEntered = resolve; });
  const objects = new Map();
  let anonymousCount = 0;
  const store = createS3Storage({ endpoint: 'https://s3.example.test/', bucket: 'private-assets',
    region: 'us-east-1', accessKey: 'fixture', secretKey: 'fixture-secret', environment: 'production',
    fetchImpl: async (url, options) => {
      const key = url.pathname;
      if (options.method === 'PUT') { objects.set(key, options.body); return new Response(null, { status: 204 }); }
      if (options.method === 'DELETE') { objects.delete(key); return new Response(null, { status: 204 }); }
      if (options.headers) return new Response(objects.get(key), { status: 200 });
      if (++anonymousCount === 1) { firstEntered(); await firstWaits; return new Response(null, { status: 403 }); }
      return new Response(null, { status: 200 });
    } });
  const older = store.verifyPrivateBucket();
  await firstAnonymous;
  await assert.rejects(store.verifyPrivateBucket(), /BUCKET_PUBLIC_OR_UNVERIFIED/);
  releaseFirst();
  await assert.rejects(older, /BUCKET_PRIVACY_UNVERIFIED/);
  await assert.rejects(store.put(`tenants/${randomUUID()}/${'e'.repeat(48)}`, Buffer.from('secret')),
    /BUCKET_PRIVACY_UNVERIFIED/);
  assert.equal(objects.size, 0);
});
