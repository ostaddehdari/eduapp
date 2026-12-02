import assert from 'node:assert/strict';
import { test } from 'node:test';
import { availableMenu, moveMenuItem, readMenuPreference } from '../src/management-navigation';


test('organization role never receives sensitive platform approvals in its menu', () => {
  const allowed = availableMenu('organization', true, true);
  assert.equal(allowed.includes('approvals'), false);
  assert.equal(allowed.includes('overview'), true);
});


test('role menu order persists without duplicates or unauthorized items', () => {
  const allowed = availableMenu('platform-reviewer', false, true);
  const saved = readMenuPreference('platform-reviewer', allowed, {
    getItem: () => '["approvals","customers","approvals","invented","overview"]',
  });
  assert.deepEqual(saved, ['overview', 'approvals', 'customers']);
  assert.deepEqual(moveMenuItem(saved, 'approvals', 1), ['overview', 'customers', 'approvals']);
  assert.deepEqual(moveMenuItem(saved, 'approvals', -1), saved);
  assert.deepEqual(readMenuPreference('organization', availableMenu('organization', false, false), {
    getItem: () => '["approvals","branches"]',
  }), ['overview', 'branches']);
});


test('platform approval item requires a real permission and malformed preferences fail safely', () => {
  const limited = availableMenu('platform-requester', false, false);
  assert.equal(limited.includes('approvals'), false);
  const allowed = availableMenu('platform-reviewer', false, true);
  const saved = readMenuPreference('platform-reviewer', allowed, { getItem: () => '["approvals","invented"]' });
  assert.deepEqual(saved, ['overview', 'approvals']);
  assert.deepEqual(readMenuPreference('platform-reviewer', allowed, { getItem: () => '{broken' }), allowed);
});

test('blocked browser storage falls back to the allowed role menu', () => {
  const allowed = availableMenu('organization', false, false);
  assert.deepEqual(readMenuPreference('organization', allowed, {
    getItem: () => { throw new Error('Storage disabled'); },
  }), allowed);
});

test('each role reads only its own menu preference', () => {
  const saved = new Map([
    ['eduapp.menu.v1.organization', '["branches","customers"]'],
    ['eduapp.menu.v1.platform-reviewer', '["approvals","customers"]'],
  ]);
  const storage = { getItem: (key: string) => saved.get(key) ?? null };
  assert.deepEqual(readMenuPreference('organization', availableMenu('organization', false, false), storage),
    ['overview', 'branches', 'customers']);
  assert.deepEqual(readMenuPreference('platform-reviewer', availableMenu('platform-reviewer', false, true), storage),
    ['overview', 'approvals', 'customers']);
});
