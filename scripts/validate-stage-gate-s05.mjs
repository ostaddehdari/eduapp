import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const gate = JSON.parse(readFileSync(new URL('../docs/gates/S05.json', import.meta.url), 'utf8'));
const sha = /^[0-9a-f]{40}$/;
const ci = /^https:\/\/github\.com\/ostaddehdari\/eduapp\/actions\/runs\/[0-9]+$/;
assert.equal(gate.schema_version, '1.0');
assert.equal(gate.version, '1.0.0');
assert.equal(gate.stage_id, 'S05');
assert.equal(gate.gate_id, 'S05-W08-T01');
assert.equal(gate.decision, 'GO_TO_S06_MEDIA_SITE_DEVELOPMENT');
assert.equal(gate.production_authorization, false);
assert.equal(gate.backend_production.status, 'not_deployed');
assert.equal(gate.test_environment, 'isolated_ci_postgresql');
assert(Number.isFinite(Date.parse(gate.evaluated_at)));
assert.match(gate.evaluated_source_sha, sha);
assert.match(gate.evaluated_workflow, ci);
assert.equal(gate.works.length, 7);
for (const [index, work] of gate.works.entries()) {
  const id = 'S05-W' + String(index + 1).padStart(2, '0');
  assert.equal(work.id, id);
  assert.equal(work.terminal_task, id + '-T03');
  assert.equal(work.status, 'accepted');
  assert.match(work.source_commit, sha);
  assert.match(work.ci, ci);
  assert.equal(work.log, `logs/${work.terminal_task}/${work.log_attempt}.md`);
  assert.match(work.suite, new RegExp(`^tests/${id}/[a-z0-9.-]+\\.test\\.(?:mjs|ts)$`));
  assert(existsSync(new URL('../' + work.suite, import.meta.url)));
}
assert.equal(gate.tenant_boundary.result, 'no_cross_tenant_exposure_observed_in_tested_scenarios');
assert.deepEqual(gate.tenant_boundary.coverage, gate.works.map(work => work.id));
assert.equal(gate.backend_production.database, 'not_provisioned');
assert.equal(gate.backend_production.runtime_api, 'not_deployed');
console.log('S05 gate valid: seven accepted works in CI; backend production remains undeployed.');
