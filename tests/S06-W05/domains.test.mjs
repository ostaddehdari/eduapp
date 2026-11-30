import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDomainService, normalizeHost, resolvePublicHost } from '../../apps/sites-service/src/domains.mjs';
import { siteFixture } from '../S06-W04/fixture.mjs';

test('global domain reservation, DNS proof, TLS and host spoofing guard', { timeout: 60_000 }, async t => {
  const { admin, pool, a, b } = await siteFixture(t, 'eduapp_s06_w05_test', true);
  async function site(identity) {
    const { rows: [row] } = await admin.query(`INSERT INTO sites_content.sites
      (tenant_id,org_unit_id,brand_owner_id,brand_label,draft_name,draft_slug)
      VALUES($1,$2,$3,'Brand','Site',$4) RETURNING id`,
    [identity.tenantId,identity.orgUnitId,identity.actorId,identity.tenantId.slice(0,8)]);
    return row.id;
  }
  const siteA = await site(a), siteB = await site(b);
  const txt = new Map(); let tls = false;
  const service = createDomainService({ pool, baseDomain: 'sites.example.test',
    authorize: ({ identity, tenantId, orgUnitId }) => identity.tenantId === tenantId &&
      identity.orgUnitId === orgUnitId,
    resolveTxt: name => txt.get(name) ?? [], verifyTls: async () => tls });
  const reserved = await service.reserve({ identity: a, siteId: siteA, subdomain: 'academy' });
  assert.equal(reserved.host, 'academy.sites.example.test');
  await assert.rejects(service.reserve({ identity: b, siteId: siteB, subdomain: 'academy' }), /HOST_UNAVAILABLE/);
  await assert.rejects(service.reserve({ identity: a, siteId: siteA, subdomain: 'admin' }), /INVALID_HOST/);
  await assert.rejects(service.verify({ identity: b, domainId: reserved.domainId }), /NOT_FOUND/);
  await assert.rejects(service.verify({ identity: a, domainId: reserved.domainId }), /DNS_PROOF_FAILED/);
  txt.set(reserved.txtName, [reserved.txtValue]);
  const timed = createDomainService({ pool, baseDomain: 'sites.example.test', proofTimeoutMs: 100,
    authorize: () => true, resolveTxt: () => new Promise(() => {}), verifyTls: async () => true });
  await assert.rejects(timed.verify({ identity: a, domainId: reserved.domainId }), /PROOF_CHECK_TIMEOUT/);
  await assert.rejects(service.verify({ identity: a, domainId: reserved.domainId }), /TLS_NOT_READY/);
  tls = true;
  assert.deepEqual(await service.verify({ identity: a, domainId: reserved.domainId }),
    { host: reserved.host, status: 'verified' });
  const custom = await service.reserve({ identity: b, siteId: siteB, customDomain: 'Example.ORG' });
  assert.equal(custom.host, 'example.org');
  let entered, releaseDns;
  const dnsStarted = new Promise(resolve => { entered = resolve; });
  const dnsPending = new Promise(resolve => { releaseDns = resolve; });
  const nonblocking = createDomainService({ pool, baseDomain: 'sites.example.test',
    authorize: () => true, resolveTxt: () => { entered(); return dnsPending; }, verifyTls: () => true });
  const verifying = nonblocking.verify({ identity: b, domainId: custom.domainId });
  await dnsStarted;
  // An external DNS query must not keep the domain row locked across I/O.
  await admin.query('SELECT id FROM sites_content.domains WHERE id=$1 FOR UPDATE NOWAIT', [custom.domainId]);
  releaseDns([custom.txtValue]);
  assert.deepEqual(await verifying, { host: 'example.org', status: 'verified' });
  await assert.rejects(service.reserve({ identity: a, siteId: siteA, customDomain: 'example.org' }), /HOST_UNAVAILABLE/);
  assert.equal(normalizeHost('ExAmPlE.Org'), 'example.org');
  for (const bad of ['example.org:443','example.org,evil.test','127.0.0.1','*.example.org',
    'example.org/other','example.org\r\nX-Forwarded-Host: evil.test']) {
    assert.throws(() => normalizeHost(bad), /INVALID_HOST/);
  }
  const lookup = async host => ({ host, status: 'verified', tenantId: a.tenantId, siteId: siteA });
  assert.deepEqual(await resolvePublicHost(reserved.host, lookup), { tenantId: a.tenantId, siteId: siteA });
  await assert.rejects(resolvePublicHost('evil.test,academy.sites.example.test', lookup), /INVALID_HOST/);
  await assert.rejects(resolvePublicHost('unverified.example.test', async () => null), /NOT_FOUND/);
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM sites_content.domains
    WHERE host_normalized=$1 AND proof_status='verified'`, [reserved.host])).rows[0].n, 1);
});
