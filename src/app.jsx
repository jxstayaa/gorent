import { useEffect, useState } from 'preact/hooks';
import { api, token, setToken } from './api.js';
import { data, me, reload, settings, isAdmin, toast, refreshTracking } from './store.js';
import { path, Toasts, FormModal, Field, useForm } from './components/ui.jsx';
import { isOverdue, daysUntil } from './util.js';
import { Login } from './pages/Login.jsx';
import { Dashboard } from './pages/Dashboard.jsx';
import { Cars, CarDetail } from './pages/Cars.jsx';
import { Customers, CustomerDetail } from './pages/Customers.jsx';
import { Rentals, RentalDetail } from './pages/Rentals.jsx';
import { Planner } from './pages/Planner.jsx';
import { Invoices, InvoiceDetail } from './pages/Invoices.jsx';
import { Maintenance } from './pages/Maintenance.jsx';
import { Expenses } from './pages/Expenses.jsx';
import { Reports } from './pages/Reports.jsx';
import { Settings } from './pages/Settings.jsx';
import { Agency } from './pages/Agency.jsx';
import { Vendors } from './pages/Vendors.jsx';
import { Fines } from './pages/Fines.jsx';
import { Damages } from './pages/Damages.jsx';
import { StaffPage } from './pages/Staff.jsx';

const I = {
  dash: 'M3 13h8V3H3zm0 8h8v-6H3zm10 0h8V11h-8zm0-18v6h8V3z',
  car: 'M5 11l1.5-4.5A2 2 0 0 1 8.4 5h7.2a2 2 0 0 1 1.9 1.5L19 11m-14 0h14a2 2 0 0 1 2 2v4h-2m-14-6a2 2 0 0 0-2 2v4h2m0 0a2 2 0 1 0 4 0m-4 0a2 2 0 1 1 4 0m0 0h6m0 0a2 2 0 1 0 4 0m-4 0a2 2 0 1 1 4 0',
  key: 'M15 7a2 2 0 0 1 2 2m4 0a6 6 0 0 1-7.7 5.7L11 17H9v2H7v2H4a1 1 0 0 1-1-1v-2.6a1 1 0 0 1 .3-.7l6-6A6 6 0 1 1 21 9z',
  cal: 'M8 7V3m8 4V3M7 11h10M5 21h14a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2z',
  users: 'M17 20h5v-2a3 3 0 0 0-5.4-1.8M17 20H7m10 0v-2c0-.7-.1-1.3-.4-1.8M7 20H2v-2a3 3 0 0 1 5.4-1.8M7 20v-2c0-.7.1-1.3.4-1.8m0 0a5 5 0 0 1 9.2 0M15 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  doc: 'M9 12h6m-6 4h6m2 5H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5.6a1 1 0 0 1 .7.3l5.4 5.4a1 1 0 0 1 .3.7V19a2 2 0 0 1-2 2z',
  wrench: 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z',
  cash: 'M17 9V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2m2 4h10a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2H9a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2zm7-5a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
  chart: 'M9 19v-6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2zm0 0V9a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v10m-6 0a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2m0 0V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2z',
  cog: 'M10.3 4.3c.4-1.8 3-1.8 3.4 0a1.7 1.7 0 0 0 2.6 1.1c1.5-.9 3.3.8 2.4 2.4a1.7 1.7 0 0 0 1 2.5c1.8.5 1.8 3 0 3.5a1.7 1.7 0 0 0-1 2.5c.9 1.6-.9 3.4-2.4 2.4a1.7 1.7 0 0 0-2.6 1.1c-.4 1.8-3 1.8-3.4 0a1.7 1.7 0 0 0-2.6-1.1c-1.5.9-3.3-.8-2.4-2.4a1.7 1.7 0 0 0-1-2.5c-1.8-.5-1.8-3 0-3.5a1.7 1.7 0 0 0 1-2.5c-.9-1.6.9-3.4 2.4-2.4a1.7 1.7 0 0 0 2.6-1.1zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  shop: 'M3 9l1.2-4.2A1 1 0 0 1 5.2 4h13.6a1 1 0 0 1 1 0.8L21 9M3 9h18v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9zm5 4h8',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z',
  ticket: 'M4 6h16v4a2 2 0 0 0 0 4v4H4v-4a2 2 0 0 0 0-4V6zm6 0v12',
  dent: 'M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h16.9a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
};
const Icon = ({ d }) => <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d={d} /></svg>;

function Sidebar({ open, onNavigate }) {
  const [pw, setPw] = useState(false);
  const d = data.value;
  const overdue = d.rentals.filter(isOverdue).length;
  const finesOpen = (d.fines || []).filter((f) => !f.paidOn).length;
  const papersDue = (d.documents || []).filter((doc) => { const n = daysUntil(doc.expiresOn); return n != null && n <= 30; }).length;
  const groups = [
    ['Desk', [
      ['/', 'Dashboard', I.dash],
      ['/rentals', 'Rentals', I.key, overdue ? { n: overdue, tone: 'red' } : null],
      ['/planner', 'Planner', I.cal],
    ]],
    ['Fleet', [
      ['/cars', 'Fleet', I.car],
      ['/customers', 'Customers', I.users],
      ['/maintenance', 'Maintenance', I.wrench],
      ['/fines', 'Traffic fines', I.ticket, finesOpen ? { n: finesOpen, tone: '' } : null],
      ['/damages', 'Damage', I.dent],
    ]],
    ['Money', [
      ['/invoices', 'Invoices', I.doc],
      ['/expenses', 'Expenses', I.cash],
      ['/vendors', 'Vendors', I.shop],
      ...(settings.value.staff || []).map((p) => [`/staff/${encodeURIComponent(p.name)}`, p.name, I.users]),
      ['/reports', 'Reports', I.chart],
    ]],
    ['Office', [
      ['/agency', 'Agency', I.folder, papersDue ? { n: papersDue, tone: 'red' } : null],
      ...(isAdmin.value ? [['/settings', 'Settings', I.cog]] : []),
    ]],
  ];
  const cur = path.value;
  const active = (href) => (href === '/' ? cur === '/' : cur === href || cur.startsWith(href + '/'));
  const logout = async () => { try { await api.post('/api/logout'); } catch {} setToken(''); data.value = null; };
  return (
    <aside class={`sidebar ${open ? 'open' : ''}`}>
      <div class="brand">
        <img src="/logo-light.png" alt="GoRent – car rental services" />
        <span>Back office</span>
      </div>
      <nav>
        {groups.map(([label, items]) => (
          <div class="nav-group" key={label}>
            <div class="nav-label">{label}</div>
            {items.map(([href, name, icon, badge]) => (
              <a href={'#' + href} class={active(href) ? 'active' : ''} onClick={onNavigate}>
                <Icon d={icon} />
                <span>{name}</span>
                {badge && <span class={`nav-badge ${badge.tone}`}>{badge.n}</span>}
              </a>
            ))}
          </div>
        ))}
      </nav>
      <div class="sidebar-foot">
        <div class="who">
          <span class="avatar">{(me.value.name || '?').slice(0, 1).toUpperCase()}</span>
          <div><strong>{me.value.name}</strong><span>{me.value.role}</span></div>
        </div>
        <div class="foot-btns">
          <button class="btn ghost sm" onClick={() => setPw(true)}>Password</button>
          <button class="btn ghost sm" onClick={logout}>Sign out</button>
        </div>
      </div>
      {pw && <ChangePassword onClose={() => setPw(false)} />}
    </aside>
  );
}

function ChangePassword({ onClose, forced }) {
  const f = useForm({ current: '', password: '', confirm: '' });
  const submit = async () => {
    if (f.v.password !== f.v.confirm) return toast('Passwords do not match', 'error');
    try {
      await api.post('/api/me/password', { current: f.v.current, password: f.v.password });
      toast('Password changed');
      await reload();
      onClose?.();
    } catch (e) { toast(e.message, 'error'); }
  };
  return (
    <FormModal title={forced ? 'Set your own password' : 'Change password'} onClose={forced ? null : onClose} onSubmit={submit} submitLabel="Change password">
      {forced && <p class="notice">You're using the default password. Please choose a new one before continuing.</p>}
      <div class="grid">
        <Field label="Current password" span="2"><input type="password" required autocomplete="current-password" {...f.bind('current')} /></Field>
        <Field label="New password"><input type="password" required minLength={6} autocomplete="new-password" {...f.bind('password')} /></Field>
        <Field label="Repeat new password"><input type="password" required minLength={6} autocomplete="new-password" {...f.bind('confirm')} /></Field>
      </div>
    </FormModal>
  );
}
export { ChangePassword };

function Router() {
  const [, root, id] = path.value.split('/');
  switch (root) {
    case '': return <Dashboard />;
    case 'cars': return id ? <CarDetail id={id} /> : <Cars />;
    case 'customers': return id ? <CustomerDetail id={id} /> : <Customers />;
    case 'rentals': return id ? <RentalDetail id={id} /> : <Rentals />;
    case 'planner': return <Planner />;
    case 'invoices': return id ? <InvoiceDetail id={id} /> : <Invoices />;
    case 'maintenance': return <Maintenance />;
    case 'expenses': return <Expenses />;
    case 'reports': return <Reports />;
    case 'agency': return <Agency />;
    case 'vendors': return <Vendors />;
    case 'fines': return <Fines />;
    case 'damages': return <Damages />;
    case 'staff': return <StaffPage name={decodeURIComponent(id || '')} />;
    case 'settings': return isAdmin.value ? <Settings /> : <p>Admins only.</p>;
    default: return <div class="empty">Page not found. <a href="#/">Go to dashboard</a></div>;
  }
}

export function App() {
  const [menu, setMenu] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (token.value && !data.value) reload().catch((e) => setError(e.message));
  }, [token.value]);

  // Live mileage and positions: the server polls SOFTRASYS once a minute, so the screen follows at the same pace
  const tracked = !!data.value?.tracker?.enabled;
  useEffect(() => {
    if (!token.value || !tracked) return;
    const tick = () => { if (document.visibilityState === 'visible') refreshTracking().catch(() => {}); };
    const timer = setInterval(tick, 60_000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [token.value, tracked]);

  useEffect(() => {
    const name = settings.value.company?.name;
    if (name) document.title = `${name} · Back Office`;
  }, [settings.value.company?.name]);

  if (!token.value) return <><Login /><Toasts /></>;
  if (!data.value) return <div class="boot">{error ? <p>{error} <button class="btn" onClick={() => location.reload()}>Retry</button></p> : <div class="spinner" />}</div>;

  return (
    <div class="shell">
      <Sidebar open={menu} onNavigate={() => setMenu(false)} />
      {menu && <div class="scrim" onClick={() => setMenu(false)} />}
      <main class="main">
        <div class="topbar">
          <button class="icon-btn" onClick={() => setMenu(true)} aria-label="Menu">☰</button>
          <strong>{settings.value.company?.name}</strong>
        </div>
        <Router />
      </main>
      {me.value.mustChangePassword && <ChangePassword forced />}
      <Toasts />
    </div>
  );
}
