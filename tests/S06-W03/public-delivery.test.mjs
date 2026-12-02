import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createPublicDelivery } from '../../apps/assets-service/src/public-delivery.mjs';

test('public delivery denies private records, another tenant, unapproved POC and unsafe origins', async () => {
  const tenantA = randomUUID(), tenantB = randomUUID(), assetId = randomUUID();
  const key = `public/${tenantA}/${'a'.repeat(48)}`;
  let record = { id: assetId, tenantId: tenantA, privacy: 'private', scanStatus: 'clean',
    storageProvider: 'public-origin', objectKey: key };
  let approved = false;
  assert.throws(() => createPublicDelivery({ baseUrl: 'http://cdn.example.test/', privateOrigin: 'https://s3.example.test/', approvedPoc: () => true,
    lookup: async () => record, authorize: async () => true }), /INVALID_PUBLIC_ORIGIN/);
  assert.throws(() => createPublicDelivery({ baseUrl: 'https://s3.example.test/', privateOrigin: 'https://s3.example.test/',
    approvedPoc: () => true, lookup: async () => record, authorize: async () => true }), /INVALID_PUBLIC_ORIGIN/);
  assert.throws(() => createPublicDelivery({ baseUrl: 'https://127.0.0.1/', privateOrigin: 'https://s3.example.test/',
    approvedPoc: () => true, lookup: async () => record, authorize: async () => true }), /INVALID_PUBLIC_ORIGIN/);
  assert.throws(() => createPublicDelivery({ baseUrl: 'https://[::1]/', privateOrigin: 'https://s3.example.test/',
    approvedPoc: () => true, lookup: async () => record, authorize: async () => true }), /INVALID_PUBLIC_ORIGIN/);
  assert.throws(() => createPublicDelivery({ baseUrl: 'https://cdn.example.test:8443/', privateOrigin: 'https://s3.example.test/',
    approvedPoc: () => true, lookup: async () => record, authorize: async () => true }), /INVALID_PUBLIC_ORIGIN/);
  assert.throws(() => createPublicDelivery({ baseUrl: 'https://cdn.example.test/', privateOrigin: 'https://s3.example.test/private/',
    approvedPoc: () => true, lookup: async () => record, authorize: async () => true }), /INVALID_PUBLIC_ORIGIN/);
  assert.throws(() => createPublicDelivery({ baseUrl: 'https://cdn.example.test/', privateOrigin: 'https://cdn.example.test./',
    approvedPoc: () => true, lookup: async () => record, authorize: async () => true }), /INVALID_PUBLIC_ORIGIN/);
  const delivery = createPublicDelivery({ baseUrl: 'https://cdn.example.test/', privateOrigin: 'https://s3.example.test/', approvedPoc: async () => approved,
    lookup: async () => record, authorize: ({ identity, tenantId }) => identity?.allowed === tenantId });
  const identityA = { allowed: tenantA };
  const identityB = { allowed: tenantB };
  await assert.rejects(delivery.urlFor({ identity: identityA, tenantId: tenantA, assetId }), /CDN_POC_REQUIRED/);
  approved = true;
  await assert.rejects(delivery.urlFor({ identity: identityB, tenantId: tenantA, assetId }), /FORBIDDEN/);
  await assert.rejects(delivery.urlFor({ identity: identityB, tenantId: tenantB, assetId }), /NOT_PUBLIC/);
  await assert.rejects(delivery.urlFor({ identity: identityA, tenantId: tenantA, assetId }), /NOT_PUBLIC/);
  record = { ...record, privacy: 'public', objectKey: `tenants/${tenantA}/${'a'.repeat(48)}` };
  await assert.rejects(delivery.urlFor({ identity: identityA, tenantId: tenantA, assetId }), /NOT_PUBLIC/);
  record = { ...record, objectKey: key };
  assert.equal(await delivery.urlFor({ identity: identityA, tenantId: tenantA, assetId }),
    `https://cdn.example.test/${key}`);
});

test('CDN approval is checked for the configured public and private origins', async () => {
  const tenantId = randomUUID(), assetId = randomUUID();
  const seen = [];
  const delivery = createPublicDelivery({ baseUrl: 'https://cdn.example.test/',
    privateOrigin: 'https://s3.example.test/', approvedPoc: async scope => {
      seen.push(scope);
      return scope.origin === 'https://cdn.example.test' && scope.privateOrigin === 'https://s3.example.test';
    }, authorize: () => true, lookup: () => ({ id: assetId, tenantId,
      privacy: 'public', scanStatus: 'clean', storageProvider: 'public-origin',
      objectKey: `public/${tenantId}/${'a'.repeat(48)}` }) });
  await delivery.urlFor({ identity: {}, tenantId, assetId });
  assert.deepEqual(seen, [{ origin: 'https://cdn.example.test', privateOrigin: 'https://s3.example.test' }]);
});
