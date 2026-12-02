import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createProviderRegistry } from '../../apps/integrations-service/src/provider-registry.mjs';

test('sandbox catalog isolates tenants, hides secrets, bounds health and verifies webhook signatures', async () => {
  const a = randomUUID(), b = randomUUID(), secret = Buffer.alloc(32, 7);
  const catalog = [{ tenantId: a, id: 'storage', environment: 'sandbox', enabled: true,
    endpoint: 'https://sandbox.example.test/', secretRef: 'secret://sandbox/storage',
    timeoutMs: 500, healthPath: '/health', signature: 'hmac-sha256-v1' }];
  const requests = [];
  const service = createProviderRegistry({ catalog, now: () => 1_800_000_000_000,
    authorize: ({ identity, tenantId }) => identity.tenantId === tenantId,
    resolveSecret: ({ tenantId }) => tenantId === a ? secret : null,
    fetchHealth: async (url, options) => { requests.push({ url, options }); return { status: 200, url, redirected: false, body: 'private' }; },
  });
  assert.deepEqual(await service.list({ identity: { tenantId: a }, tenantId: a }),
    [{ id: 'storage', environment: 'sandbox', signature: 'hmac-sha256-v1' }]);
  await assert.rejects(service.list({ identity: { tenantId: b }, tenantId: a }), /FORBIDDEN/);
  await assert.rejects(service.health({ identity: { tenantId: b }, tenantId: b, providerId: 'storage' }), /FORBIDDEN/);
  assert.deepEqual(await service.health({ identity: { tenantId: a }, tenantId: a, providerId: 'storage' }),
    { id: 'storage', healthy: true });
  assert.equal(requests[0].url, 'https://sandbox.example.test/health');
  assert.equal(requests[0].options.redirect, 'manual');
  const redirecting = createProviderRegistry({ catalog, authorize: () => true,
    resolveSecret: () => secret, fetchHealth: async url => ({ status: 200, url, redirected: true }) });
  assert.deepEqual(await redirecting.health({ identity: { tenantId: a }, tenantId: a, providerId: 'storage' }),
    { id: 'storage', healthy: false });
  const swapped = createProviderRegistry({ catalog, authorize: () => true,
    resolveSecret: () => secret, fetchHealth: async () => ({ status: 200, url: 'https://other.example.test/health', redirected: false }) });
  assert.deepEqual(await swapped.health({ identity: { tenantId: a }, tenantId: a, providerId: 'storage' }),
    { id: 'storage', healthy: false });
  const timestamp = '1800000000', body = Buffer.from('{"event":"ready"}');
  const signature = createHmac('sha256', secret).update(timestamp).update('.').update(body).digest('hex');
  assert.deepEqual(await service.verifyWebhook({ tenantId: a, providerId: 'storage', body, timestamp, signature }),
    { tenantId: a, providerId: 'storage', verified: true });
  await assert.rejects(service.verifyWebhook({ tenantId: b, providerId: 'storage', body, timestamp, signature }), /FORBIDDEN/);
  await assert.rejects(service.verifyWebhook({ tenantId: a, providerId: 'storage', body,
    timestamp, signature: '0'.repeat(64) }), /INVALID_SIGNATURE/);
  await assert.rejects(service.verifyWebhook({ tenantId: a, providerId: 'storage', body,
    timestamp: '1799999000', signature }), /STALE_WEBHOOK/);
  assert.throws(() => createProviderRegistry({ catalog: [{ ...catalog[0], environment: 'production' }],
    authorize: () => true, resolveSecret: () => secret, fetchHealth: () => ({ status: 200 }) }), /INVALID_PROVIDER_CATALOG/);
  assert.throws(() => createProviderRegistry({ catalog: [{ ...catalog[0], endpoint: 'http://127.0.0.1/' }],
    authorize: () => true, resolveSecret: () => secret, fetchHealth: () => ({ status: 200 }) }), /INVALID_PROVIDER_ENDPOINT/);
  assert.throws(() => createProviderRegistry({ catalog: [{ ...catalog[0], endpoint: 'https://localhost./' }],
    authorize: () => true, resolveSecret: () => secret, fetchHealth: () => ({ status: 200 }) }), /INVALID_PROVIDER_ENDPOINT/);
  const slow = createProviderRegistry({ catalog: [{ ...catalog[0], timeoutMs: 250 }],
    authorize: () => true, resolveSecret: () => secret, fetchHealth: () => new Promise(() => {}) });
  assert.deepEqual(await slow.health({ identity: { tenantId: a }, tenantId: a, providerId: 'storage' }),
    { id: 'storage', healthy: false });
  let aborted = false;
  const stuckSecret = createProviderRegistry({ catalog: [{ ...catalog[0], timeoutMs: 250 }],
    now: () => 1_800_000_000_000, authorize: () => true, fetchHealth: async () => ({ status: 200 }),
    resolveSecret: ({ signal }) => {
      signal.addEventListener('abort', () => { aborted = true; }, { once: true });
      return new Promise(() => {});
    } });
  await assert.rejects(stuckSecret.verifyWebhook({ tenantId: a, providerId: 'storage', body,
    timestamp, signature }), /PROVIDER_UNAVAILABLE/);
  assert.equal(aborted, true);
});
