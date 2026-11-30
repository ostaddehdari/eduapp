export type MenuKey = 'overview' | 'customers' | 'branches' | 'quotas' | 'managers' | 'approvals';
export type MenuRole = 'platform-requester' | 'platform-reviewer' | 'organization';

export const menuItems: ReadonlyArray<{ key: MenuKey; label: string; target: string }> = [
  { key: 'overview', label: 'نمای کلی', target: 'management-overview' },
  { key: 'customers', label: 'مجموعه‌ها', target: 'management-customers-section' },
  { key: 'branches', label: 'شعب و واحدها', target: 'management-branches-section' },
  { key: 'quotas', label: 'سهمیه‌ها', target: 'management-quotas-section' },
  { key: 'managers', label: 'مدیران و نقش‌ها', target: 'management-managers-section' },
  { key: 'approvals', label: 'درخواست‌های حساس', target: 'management-approvals-section' },
];

export function availableMenu(role: MenuRole, canRequest: boolean, canDecide: boolean): MenuKey[] {
  return menuItems.filter(item => item.key !== 'approvals' ||
    (role !== 'organization' && (canRequest || canDecide))).map(item => item.key);
}

// This is a local navigation preference only. API authorization is always checked by the server.
export function readMenuPreference(role: MenuRole, available: readonly MenuKey[], storage: Pick<Storage, 'getItem'>): MenuKey[] {
  try {
    const saved: unknown = JSON.parse(storage.getItem('eduapp.menu.v1.' + role) ?? 'null');
    if (!Array.isArray(saved)) return [...available];
    const allowed = new Set(available);
    return ['overview', ...saved.filter((key): key is MenuKey =>
      typeof key === 'string' && key !== 'overview' && allowed.has(key as MenuKey))]
      .filter((key, index, keys) => keys.indexOf(key) === index) as MenuKey[];
  } catch { return [...available]; }
}

export function moveMenuItem(keys: readonly MenuKey[], key: MenuKey, direction: -1 | 1): MenuKey[] {
  const current = keys.indexOf(key);
  const next = current + direction;
  if (key === 'overview' || current <= 0 || next <= 0 || next >= keys.length) return [...keys];
  const ordered = [...keys];
  [ordered[current], ordered[next]] = [ordered[next]!, ordered[current]!];
  return ordered;
}
