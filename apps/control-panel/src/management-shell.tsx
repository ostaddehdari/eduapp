import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { gsap } from 'gsap';
import { Activity, Building2, ChevronLeft, CircleHelp, LayoutDashboard, Menu, PanelRightClose,
  PanelRightOpen, Search, Settings2, ShieldCheck, Users, WalletCards } from 'lucide-react';
import type { Overview } from './management-model';
import { availableMenu, menuItems, moveMenuItem, readMenuPreference } from './management-navigation';
import type { MenuKey, MenuRole } from './management-navigation';

const icons = { overview: LayoutDashboard, customers: Building2, branches: Activity,
  quotas: WalletCards, managers: Users, approvals: ShieldCheck };

const roles: readonly MenuRole[] = ['platform-requester', 'platform-reviewer', 'organization'];
const roleLabels: Record<MenuRole, string> = {
  'platform-requester': 'درخواست‌دهندهٔ پلتفرم',
  'platform-reviewer': 'بازبین پلتفرم',
  organization: 'مدیر مجموعه',
};
const roleOptions = (value: MenuRole) => availableMenu(value,
  value === 'platform-requester', value === 'platform-reviewer');

export function ManagementShell({ overview, role, demo, children }: {
  overview: Overview; role: MenuRole; demo: boolean; children: ReactNode;
}) {
  const shell = useRef<HTMLDivElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [collapsed, setCollapsed] = useState(() => {
    try { return window.localStorage.getItem('eduapp.sidebar.collapsed.v1') === 'true'; } catch { return false; }
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsRole, setSettingsRole] = useState<MenuRole>(role);
  const [active, setActive] = useState<MenuKey>('overview');
  const [filter, setFilter] = useState('');
  const available = availableMenu(role, overview.selected?.permissions.requestStatusChange ?? false,
    overview.selected?.permissions.decideStatusChange ?? false);
  const [preferences, setPreferences] = useState<Record<MenuRole, MenuKey[]>>(() => {
    let storage: Pick<Storage, 'getItem'>;
    try { storage = window.localStorage; }
    catch { storage = { getItem: () => null }; }
    return Object.fromEntries(roles.map(value =>
      [value, readMenuPreference(value, roleOptions(value), storage)])) as Record<MenuRole, MenuKey[]>;
  });
  const shown = preferences[role].filter(key => available.includes(key));
  const matches = shown.filter(key => menuItems.find(item => item.key === key)?.label.includes(filter.trim()));
  const editable = roleOptions(settingsRole);
  const selectedMenu = preferences[settingsRole].filter(key => editable.includes(key));

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const context = gsap.context(() => {
      gsap.from('.management-dash-head, .management-summary-card, .management-dash-content .management-card', {
        opacity: 0, y: 14, duration: .42, stagger: .055, ease: 'power2.out', clearProps: 'all',
      });
    }, shell);
    return () => context.revert();
  }, [role]);

  useEffect(() => {
    if (!sidebar.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    gsap.fromTo(sidebar.current, { opacity: .75 }, { opacity: 1, duration: .22, clearProps: 'opacity' });
  }, [collapsed, mobileOpen]);

  useEffect(() => {
    function onKeyboard(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setMobileOpen(false);
        setSettingsOpen(false);
      }
      const target = event.target;
      const typing = target instanceof HTMLElement && (target.isContentEditable ||
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
      if ((event.key.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey)) ||
        (event.key === '/' && !typing && !event.ctrlKey && !event.metaKey)) {
        event.preventDefault();
        setCollapsed(false);
        setMobileOpen(true);
        requestAnimationFrame(() => search.current?.focus());
      }
    }
    window.addEventListener('keydown', onKeyboard);
    return () => window.removeEventListener('keydown', onKeyboard);
  }, []);

  useEffect(() => {
    const syncActive = () => {
      const item = menuItems.find(value => '#' + value.target === window.location.hash);
      if (item) setActive(item.key);
    };
    syncActive();
    window.addEventListener('hashchange', syncActive);
    return () => window.removeEventListener('hashchange', syncActive);
  }, []);

  function saveMenu(value: MenuRole, keys: MenuKey[]) {
    setPreferences(previous => ({ ...previous, [value]: keys }));
    try { window.localStorage.setItem('eduapp.menu.v1.' + value, JSON.stringify(keys)); } catch { /* Storage can be disabled. */ }
  }

  function toggle(key: MenuKey) {
    if (key === 'overview') return;
    const next = selectedMenu.includes(key) ? selectedMenu.filter(value => value !== key) : [...selectedMenu, key];
    saveMenu(settingsRole, next);
  }

  function changeCollapsed() {
    setCollapsed(value => {
      try { window.localStorage.setItem('eduapp.sidebar.collapsed.v1', String(!value)); } catch { /* Storage can be disabled. */ }
      return !value;
    });
  }

  const summary = [
    { label: 'مجموعه‌های در دسترس', value: overview.tenants.length, icon: Building2 },
    { label: 'واحدهای مجموعه', value: overview.selected?.branches.length, icon: Activity },
    { label: 'مدیران مجموعه', value: overview.selected?.managers.length, icon: Users },
    { label: 'درخواست‌های باز', value: overview.selected?.approvals.filter(item => item.state === 'pending').length,
      icon: ShieldCheck },
  ];

  return <div className={'management-dashboard' + (collapsed ? ' is-collapsed' : '') + (mobileOpen ? ' is-open' : '')} ref={shell}>
    <button type="button" className="management-mobile-toggle" aria-expanded={mobileOpen} aria-controls="management-sidebar"
      onClick={() => setMobileOpen(value => !value)}><Menu size={20} /> <span>فهرست مدیریت</span></button>
    {mobileOpen && <button type="button" className="management-sidebar-backdrop" aria-label="بستن فهرست مدیریت"
      onClick={() => setMobileOpen(false)} />}
    <aside className="management-sidebar" ref={sidebar} id="management-sidebar" aria-label="فهرست مدیریت">
      <div className="management-sidebar-brand"><span className="management-brand-mark">E</span>
        <span className="management-sidebar-text"><strong>EduApp</strong><small>مرکز فرماندهی</small></span>
        <button type="button" className="management-icon-button management-collapse" aria-label={collapsed ? 'بازکردن نوار کناری' : 'جمع‌کردن نوار کناری'}
          aria-expanded={!collapsed} onClick={changeCollapsed}>
          {collapsed ? <PanelRightOpen size={19} /> : <PanelRightClose size={19} />}</button>
      </div>
      <label className="management-menu-search"><Search size={17} /><span className="management-sidebar-text setup-visually-hidden">جست‌وجوی منو</span>
        <input ref={search} value={filter} onChange={event => setFilter(event.target.value)} placeholder="جست‌وجوی منو..." aria-label="جست‌وجوی منو" /></label>
      <p className="management-nav-label management-sidebar-text">فضای کاری</p>
      <nav aria-label="بخش‌های مجاز مدیریت" className="management-side-nav">
        {matches.map(key => {
          const item = menuItems.find(value => value.key === key)!;
          const Icon = icons[key];
          const target = !overview.selected && !['overview', 'customers'].includes(key) ? 'management-customers-section' : item.target;
          return <a key={key} href={'#' + target} title={item.label} aria-current={active === key ? 'location' : undefined}
            onClick={() => { setActive(key); setMobileOpen(false); }}><Icon size={19} strokeWidth={1.8} />
            <span className="management-sidebar-text">{item.label}</span><ChevronLeft size={15} className="management-nav-chevron management-sidebar-text" /></a>;
        })}
        {matches.length === 0 && <p className="management-sidebar-text">موردی پیدا نشد.</p>}
      </nav>
      <div className="management-sidebar-bottom">
        <button type="button" className="management-side-setting" aria-expanded={settingsOpen} aria-controls="management-menu-settings"
          onClick={() => { setSettingsOpen(value => !value); setCollapsed(false); }} title="تنظیم منو"><Settings2 size={19}/><span className="management-sidebar-text">چیدمان منوها</span></button>
        {settingsOpen && <fieldset id="management-menu-settings" className="management-menu-settings management-sidebar-text">
          <legend>چیدمان منو برای هر نقش</legend>
          {demo && <label className="management-role-picker">نقش موردنظر
            <select value={settingsRole} onChange={event => setSettingsRole(event.currentTarget.value as MenuRole)}>
              {roles.map(value => <option key={value} value={value}>{roleLabels[value]}</option>)}
            </select></label>}
          {!demo && <p>{roleLabels[role]}</p>}
          {editable.filter(key => key !== 'overview').map(key => {
            const index = selectedMenu.indexOf(key);
            return <div className="management-menu-setting-row" key={key}>
              <label><input type="checkbox" checked={index !== -1} onChange={() => toggle(key)} />
                {menuItems.find(item => item.key === key)?.label}</label>
              <span className="management-menu-order">
                <button type="button" aria-label={'انتقال ' + menuItems.find(item => item.key === key)?.label + ' به بالا'}
                  disabled={index <= 1} onClick={() => saveMenu(settingsRole, moveMenuItem(selectedMenu, key, -1))}>↑</button>
                <button type="button" aria-label={'انتقال ' + menuItems.find(item => item.key === key)?.label + ' به پایین'}
                  disabled={index === -1 || index === selectedMenu.length - 1} onClick={() => saveMenu(settingsRole, moveMenuItem(selectedMenu, key, 1))}>↓</button>
              </span>
            </div>;
          })}
          <button type="button" className="management-menu-reset" onClick={() => saveMenu(settingsRole, [...editable])}>بازنشانی این نقش</button>
          <small>این چیدمان فقط در این مرورگر ذخیره می‌شود. مجوزهای واقعی را سرور تعیین می‌کند.</small>
        </fieldset>}
        <a className="management-help" href="#management-overview" title="راهنمای پنل"><CircleHelp size={19}/><span className="management-sidebar-text">راهنمای پنل</span></a>
      </div>
    </aside>
    <div className="management-dash-body">
      <header className="management-dash-head" id="management-overview">
        <div><p className="management-eyebrow">داشبورد / {roleLabels[role]}</p>
          <h2>مرکز مدیریت EduApp</h2><p>{demo ? 'پیش‌نمایش تمرینی نقش‌ها' : 'نمای محدودهٔ دسترسی شما'}</p></div>
        <div className="management-head-actions"><nav className="management-head-links" aria-label="پیوندهای سریع پنل">
          <a href="?view=school">نمای مدرسه</a><a href="?view=onboarding">راه‌اندازی مدرسه</a>
        </nav><button type="button" className="management-header-search"
          onClick={() => { setCollapsed(false); setMobileOpen(true); requestAnimationFrame(() => search.current?.focus()); }}
          aria-label="جست‌وجو در منو"><Search size={17} /><span>جست‌وجوی منو</span><kbd>Ctrl K</kbd></button>
          <span className="management-live-dot">{demo ? 'حالت تمرینی' : 'اطلاعات حساب'}</span>
          <span className="management-avatar" aria-label={overview.mode === 'platform' ? 'مالک پلتفرم' : 'مدیر مجموعه'}>
            {overview.mode === 'platform' ? 'پ' : 'م'}</span></div>
      </header>
      <div className="management-dash-content">
        <section className="management-summary" aria-label="شاخص‌های محدودهٔ دسترسی">
          {summary.map(item => <div className="management-summary-card" key={item.label}>
            <span className="management-summary-icon"><item.icon size={21} strokeWidth={1.8} /></span>
            <span><small>{item.label}</small><strong>{item.value === undefined ? '—' :
              new Intl.NumberFormat('fa-IR').format(item.value)}</strong></span>
          </div>)}
        </section>{children}</div>
    </div>
  </div>;
}
