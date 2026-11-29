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
