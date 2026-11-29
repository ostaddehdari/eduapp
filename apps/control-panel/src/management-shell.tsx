import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { gsap } from 'gsap';
import { Activity, Building2, ChevronLeft, CircleHelp, LayoutDashboard, Menu, PanelRightClose,
  PanelRightOpen, Search, Settings2, ShieldCheck, Users, WalletCards } from 'lucide-react';
import type { Overview } from './management-model';
import { availableMenu, menuItems, readMenuPreference } from './management-navigation';
import type { MenuKey, MenuRole } from './management-navigation';

const icons = { overview: LayoutDashboard, customers: Building2, branches: Activity,
  quotas: WalletCards, managers: Users, approvals: ShieldCheck };

export function ManagementShell({ overview, role, children }: { overview: Overview; role: MenuRole; children: ReactNode }) {
  const shell = useRef<HTMLDivElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [active, setActive] = useState<MenuKey>('overview');
  const [filter, setFilter] = useState('');
  const available = availableMenu(role, overview.selected?.permissions.requestStatusChange ?? false,
    overview.selected?.permissions.decideStatusChange ?? false);
  const [visible, setVisible] = useState<MenuKey[]>(() => readMenuPreference(role, available, window.localStorage));
  const shown = available.filter(key => key === 'overview' || visible.includes(key));
  const matches = shown.filter(key => menuItems.find(item => item.key === key)?.label.includes(filter.trim()));

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const context = gsap.context(() => {
      gsap.from('.management-dash-head, .management-dash-content .management-card', {
        opacity: 0, y: 14, duration: .42, stagger: .055, ease: 'power2.out', clearProps: 'all',
      });
    }, shell);
    return () => context.revert();
  }, [role]);

  useEffect(() => {
    if (!sidebar.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    gsap.fromTo(sidebar.current, { opacity: .75 }, { opacity: 1, duration: .22, clearProps: 'opacity' });
  }, [collapsed, mobileOpen]);

  function toggle(key: MenuKey) {
    if (key === 'overview') return;
    const next = visible.includes(key) ? visible.filter(value => value !== key) : [...visible, key];
    setVisible(next);
    try { window.localStorage.setItem('eduapp.menu.v1.' + role, JSON.stringify(next)); } catch { /* Storage can be disabled. */ }
  }

  return <div className={'management-dashboard' + (collapsed ? ' is-collapsed' : '') + (mobileOpen ? ' is-open' : '')} ref={shell}>
    <button type="button" className="management-mobile-toggle" aria-expanded={mobileOpen} aria-controls="management-sidebar"
      onClick={() => setMobileOpen(value => !value)}><Menu size={20} /> <span>فهرست مدیریت</span></button>
    <aside className="management-sidebar" ref={sidebar} id="management-sidebar" aria-label="فهرست مدیریت">
      <div className="management-sidebar-brand"><span className="management-brand-mark">E</span>
        <span className="management-sidebar-text"><strong>EduApp</strong><small>مرکز فرماندهی</small></span>
        <button type="button" className="management-icon-button management-collapse" aria-label={collapsed ? 'بازکردن نوار کناری' : 'جمع‌کردن نوار کناری'}
          aria-expanded={!collapsed} onClick={() => setCollapsed(value => !value)}>
          {collapsed ? <PanelRightOpen size={19} /> : <PanelRightClose size={19} />}</button>
      </div>
      <label className="management-menu-search"><Search size={17} /><span className="management-sidebar-text setup-visually-hidden">جست‌وجوی منو</span>
        <input value={filter} onChange={event => setFilter(event.target.value)} placeholder="جست‌وجوی منو..." aria-label="جست‌وجوی منو" /></label>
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
          onClick={() => setSettingsOpen(value => !value)} title="تنظیم منو"><Settings2 size={19}/><span className="management-sidebar-text">تنظیم منوی نقش</span></button>
        {settingsOpen && <fieldset id="management-menu-settings" className="management-menu-settings management-sidebar-text">
          <legend>نمایش گزینه‌ها برای {role === 'organization' ? 'مدیر مجموعه' : role === 'platform-reviewer' ? 'بازبین' : 'مالک پلتفرم'}</legend>
          {available.filter(key => key !== 'overview').map(key => <label key={key}>
            <input type="checkbox" checked={shown.includes(key)} onChange={() => toggle(key)} />
            {menuItems.find(item => item.key === key)?.label}</label>)}
          <small>تنظیم نمایش این مرورگر است؛ مجوزها در سرور بررسی می‌شوند.</small>
        </fieldset>}
        <a className="management-help" href="#management-overview" title="راهنمای پنل"><CircleHelp size={19}/><span className="management-sidebar-text">راهنمای پنل</span></a>
      </div>
    </aside>
    <div className="management-dash-body">
      <header className="management-dash-head" id="management-overview">
        <div><p className="management-eyebrow">داشبورد / {overview.mode === 'platform' ? 'مالک پلتفرم' : 'مدیر مجموعه'}</p>
          <h2>صبح بخیر، به مرکز مدیریت خوش آمدید</h2><p>نمای یکپارچهٔ محدودهٔ دسترسی شما</p></div>
        <div className="management-head-actions"><span className="management-live-dot">وضعیت به‌روز</span>
          <span className="management-avatar" aria-label={overview.mode === 'platform' ? 'مالک پلتفرم' : 'مدیر مجموعه'}>
            {overview.mode === 'platform' ? 'پ' : 'م'}</span></div>
      </header>
      <div className="management-dash-content">{children}</div>
    </div>
  </div>;
}
