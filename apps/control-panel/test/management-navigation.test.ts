import assert from 'node:assert/strict';
import { test } from 'node:test';
import { availableMenu, readMenuPreference } from '../src/management-navigation';

test('organization role never receives sensitive platform approvals in its menu', () => {
  const allowed = availableMenu('organization', true, true);
  assert.equal(allowed.includes('approvals'), false);
  assert.equal(allowed.includes('overview'), true);
});

test('platform approval item requires a real permission and malformed preferences fail safely', () => {
  const limited = availableMenu('platform-requester', false, false);
  assert.equal(limited.includes('approvals'), false);
  const allowed = availableMenu('platform-reviewer', false, true);
  const saved = readMenuPreference('platform-reviewer', allowed, { getItem: () => '["approvals","invented"]' });
  assert.deepEqual(saved, ['overview', 'approvals']);
  assert.deepEqual(readMenuPreference('platform-reviewer', allowed, { getItem: () => '{broken' }), allowed);
});
