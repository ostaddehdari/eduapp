import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createDomainService } from '../../apps/sites-service/src/domains.mjs';

test('domain verification rejects invalid identity before opening a database connection', async () => {
  let connected = false;
  const service = createDomainService({ pool: { connect: async () => { connected = true; throw Error('DATABASE_USED'); } },
    baseDomain: 'sites.example.test', authorize: () => true, resolveTxt: () => [], verifyTls: () => true });
  await assert.rejects(service.verify({ identity: null, domainId: randomUUID() }), /FORBIDDEN/);
  await assert.rejects(service.verify({ identity: { tenantId: randomUUID(), scope: randomUUID(), actorId: randomUUID() },
    domainId: randomUUID() }), /FORBIDDEN/);
  const tenantId = randomUUID();
  await assert.rejects(service.verify({ identity: { tenantId, scope: tenantId }, domainId: randomUUID() }), /FORBIDDEN/);
  assert.equal(connected, false);
});
