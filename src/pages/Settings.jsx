import { phoneCountries } from '../components/PhoneInput.jsx';
import { useState, useEffect } from 'preact/hooks';
import { api, downloadAuth, token } from '../api.js';
import { data, settings, act, me, toast, reload } from '../store.js';
import { PageHeader, Card, Tabs, Field, Select, useForm, FormModal, Badge } from '../components/ui.jsx';
import { fmtDateTime, todayStr, num } from '../util.js';
import { LiveStatus } from '../components/Live.jsx';

const CURRENCIES = ['USD', 'EUR', 'GBP', 'AED', 'SAR', 'QAR', 'KWD', 'BHD', 'OMR', 'JOD', 'LBP', 'EGP', 'MAD', 'TRY', 'TND', 'DZD', 'IQD'];
const lines = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);

function General() {
  const s = settings.value;
  const f = useForm({ ...s, company: { ...s.company } });
  const setCo = (k) => ({ value: f.v.company[k] || '', onInput: (e) => f.set('company', { ...f.v.company, [k]: e.currentTarget.value }) });
  // Tracker settings have their own tab; never send a stale copy of them from here
  const save = (e) => { e.preventDefault(); act(() => api.put('/api/settings', Object.fromEntries(Object.entries(f.v).filter(([k]) => !k.startsWith('softrasys') && k !== 'staff'))), 'Settings saved'); };
  return (
    <form onSubmit={save}>
      <Card title="Company (shown on invoices and contracts)">
        <div class="grid g3">
          <Field label="Company name"><input required {...setCo('name')} /></Field>
          <Field label="Phone"><input {...setCo('phone')} /></Field>
          <Field label="Email"><input type="email" {...setCo('email')} /></Field>
          <Field label="Address" span="2"><input {...setCo('address')} /></Field>
          <Field label="Website"><input {...setCo('website')} /></Field>
          <Field label="Tax / registration number"><input {...setCo('taxNumber')} /></Field>
        </div>
      </Card>
      <Card title="Billing & rental rules">
        <div class="grid g3">
          <Field label="Default phone country"><Select options={phoneCountries} {...f.bind('phoneCountry')} /></Field>
          <Field label="Currency"><Select options={CURRENCIES.includes(f.v.currency) ? CURRENCIES : [f.v.currency, ...CURRENCIES]} {...f.bind('currency')} /></Field>
          <Field label="Default tax / VAT %"><input type="number" step="0.01" min="0" max="100" {...f.bind('taxRate')} /></Field>
          <Field label="Default invoice VAT"><span class="check"><input type="checkbox" {...f.bind('vatDefault', 'checkbox')} /> Apply VAT to new invoices</span></Field>
          <Field label="Grace period (hours)" hint="Late returns within this window aren't charged an extra day"><input type="number" min="0" step="0.5" {...f.bind('graceHours')} /></Field>
          <Field label="Invoice number prefix"><input {...f.bind('invoicePrefix')} /></Field>
          <Field label="Rental number prefix"><input {...f.bind('rentalPrefix')} /></Field>
          <Field label="Invoice due in (days)"><input type="number" min="0" {...f.bind('invoiceDueDays')} /></Field>
          <Field label="Invoice footer" span="3"><input {...f.bind('invoiceFooter')} /></Field>
          <Field label="Rental agreement terms" span="3"><textarea rows="4" {...f.bind('contractTerms')} /></Field>
        </div>
      </Card>
      <div class="form-actions"><span class="grow" /><button class="btn primary">Save settings</button></div>
    </form>
  );
}

function Tracking() {
  const s = settings.value;
  const d = data.value;
  const status = d.tracker || {};
  const f = useForm({ softrasysEnabled: !!s.softrasysEnabled, softrasysUsername: s.softrasysUsername || '', softrasysPassword: '' });
  const [link, setLink] = useState({});
  const [busy, setBusy] = useState(false);
  const save = (e) => { e.preventDefault(); act(() => api.put('/api/settings', f.v), 'Tracking settings saved').then(() => f.set('softrasysPassword', '')); };
  const sync = async () => {
    setBusy(true);
    try {
      const res = await api.post('/api/tracking/sync');
      await reload();
      toast(`${res.records ?? 0} GPS records · ${res.matched ?? 0} cars updated${res.more ? ' · more to fetch next minute' : ''}`);
    } catch (e) { toast(e.message, 'error'); await reload().catch(() => {}); }
    setBusy(false);
  };
  const cars = [...d.cars].sort((a, b) => a.plate.localeCompare(b.plate));
  const free = cars.filter((c) => !d.tracking?.[c.id]);
  const unlink = (car) => confirm(`Stop tracking ${car.plate}? Its mileage history stays.`) && act(() => api.del(`/api/tracking/link/${car.id}`), 'Tracker unlinked');
  const linkTo = (vehicleId, carId) => carId && act(() => api.put('/api/tracking/link', { carId, vehicleId }), 'Tracker linked');
  return (
    <>
      <form onSubmit={save}>
        <Card title="SOFTRASYS EyeManager">
          <p class="muted">The server asks SOFTRASYS once a minute for new GPS records. Cars are linked by plate number; link the rest below. Each car's mileage then follows the tracker: the car's OBD odometer when it reports one, otherwise the GPS distance added to the last odometer staff read at pick-up, return, the garage or a fuel stop.</p>
          <div class="grid g3">
            <Field label="Username"><input autocomplete="off" {...f.bind('softrasysUsername')} /></Field>
            <Field label="Password" hint={s.softrasysPasswordSet ? 'Saved on this PC, not in the database. Leave empty to keep it.' : 'Not set'}><input type="password" autocomplete="new-password" {...f.bind('softrasysPassword')} /></Field>
            <Field label="Feed"><span class="check"><input type="checkbox" {...f.bind('softrasysEnabled', 'checkbox')} /> Track the fleet</span></Field>
          </div>
          <dl class="kv tight">
            <dt>Last call</dt><dd>{status.lastSync ? fmtDateTime(status.lastSync) : 'Never'}{status.lastError ? <div class="neg sm">{status.lastError}</div> : status.lastSync ? <span class="pos sm"> · OK</span> : ''}</dd>
            <dt>Cars tracked</dt><dd>{status.linked || 0} of {d.cars.length}</dd>
          </dl>
          <div class="form-actions"><button type="button" class="btn" disabled={busy} onClick={sync}>{busy ? 'Calling…' : 'Sync now'}</button><span class="grow" /><button class="btn primary">Save</button></div>
        </Card>
      </form>
      {!!status.unmatched?.length && <Card title={`Vehicles on the feed with no car (${status.unmatched.length})`} flush>
        <div class="table-wrap"><table>
          <thead><tr><th>SOFTRASYS id</th><th>Plate / alias</th><th>Last seen</th><th>Link to car</th></tr></thead>
          <tbody>{status.unmatched.map((v) => (
            <tr>
              <td><code>{v.vehicleId}</code></td>
              <td>{v.plate || '—'}{v.alias && v.alias !== v.plate ? ` · ${v.alias}` : ''}{v.driver && <div class="muted sm">{v.driver}</div>}</td>
              <td>{fmtDateTime(v.at)}{v.address && <div class="muted sm">{v.address}</div>}</td>
              <td><div class="inline">
                <Select placeholder="Choose a car" options={free.map((c) => ({ value: c.id, label: `${c.plate} · ${c.make} ${c.model}` }))} value={link[v.vehicleId] || ''} onChange={(e) => setLink({ ...link, [v.vehicleId]: e.currentTarget.value })} />
                <button class="btn sm" disabled={!link[v.vehicleId]} onClick={() => linkTo(v.vehicleId, link[v.vehicleId])}>Link</button>
              </div></td>
            </tr>
          ))}</tbody>
        </table></div>
      </Card>}
      <Card title="Fleet trackers" flush>
        <div class="table-wrap"><table>
          <thead><tr><th>Car</th><th>SOFTRASYS id</th><th>Status</th><th class="r">Mileage</th><th /></tr></thead>
          <tbody>{cars.map((c) => {
            const t = d.tracking?.[c.id];
            return (
              <tr>
                <td><strong class="plate">{c.plate}</strong> {c.make} {c.model}</td>
                <td>{t ? <><code>{t.vehicleId}</code> <span class="muted sm">{t.linkedBy === 'manual' ? 'linked by hand' : 'by plate'}</span></> : <ManualLink car={c} onLink={linkTo} />}</td>
                <td>{t ? <LiveStatus carId={c.id} /> : <span class="muted sm">—</span>}</td>
                <td class="r nowrap">{num(Math.round(c.mileage || 0))} km{t && <div class="muted sm">{t.obd ? 'OBD' : 'GPS'}</div>}</td>
                <td class="r">{t && <button class="btn sm ghost danger" onClick={() => unlink(c)}>Unlink</button>}</td>
              </tr>
            );
          })}</tbody>
        </table></div>
      </Card>
    </>
  );
}

function ManualLink({ car, onLink }) {
  const [id, setId] = useState('');
  return <div class="inline"><input class="w-amt" placeholder="Vehicle id" inputMode="numeric" value={id} onInput={(e) => setId(e.currentTarget.value.trim())} /><button class="btn sm" disabled={!/^\d+$/.test(id)} onClick={() => onLink(id, car.id)}>Link</button></div>;
}

function Lists() {
  const s = settings.value;
  const keys = [['carCategories', 'Car categories'], ['maintenanceTypes', 'Maintenance types'], ['expenseCategories', 'Expense categories'], ['paymentMethods', 'Payment methods'], ['fineTypes', 'Traffic fine types']];
  const [v, setV] = useState(Object.fromEntries(keys.map(([k]) => [k, (s[k] || []).join('\n')])));
  const [extras, setExtras] = useState(structuredClone(s.extrasCatalog || []));
  const setExtra = (i, k, val) => setExtras(extras.map((x, j) => (j === i ? { ...x, [k]: val } : x)));
  const [staff, setStaff] = useState(structuredClone(s.staff || []));
  const setPerson = (i, k, val) => setStaff(staff.map((x, j) => (j === i ? { ...x, [k]: val } : x)));
  const save = (e) => {
    e.preventDefault();
    const body = Object.fromEntries(keys.map(([k]) => [k, lines(v[k])]));
    body.extrasCatalog = extras.filter((x) => x.name).map((x) => ({ name: x.name, price: +x.price || 0, perDay: !!x.perDay }));
    body.staff = staff.filter((x) => x.name?.trim()).map((x) => ({ name: x.name.trim() }));
    act(() => api.put('/api/settings', body), 'Lists saved');
  };
  return (
    <form onSubmit={save}>
      <Card title="Staff who collect and pay">
        <p class="muted sm">People who collect rental money from customers and pay expenses, garage bills and agency papers from their own pocket. They show under “Collected by” on payments and “Paid by” on costs, and each gets a page in the menu listing everything they collected and paid, week by week and month by month. A name that already has records cannot be changed.</p>
        <div class="lines">
          <div class="line-row head extras-row"><span>Name</span><span /><span /><span /></div>
          {staff.map((x, i) => (
            <div class="line-row extras-row">
              <input value={x.name} onInput={(e) => setPerson(i, 'name', e.currentTarget.value)} />
              <span />
              <span />
              <button type="button" class="icon-btn" onClick={() => setStaff(staff.filter((_, j) => j !== i))} aria-label="Remove">✕</button>
            </div>
          ))}
          <button type="button" class="btn sm" onClick={() => setStaff([...staff, { name: '' }])}>+ Add person</button>
        </div>
      </Card>
      <Card title="Rental extras">
        <div class="lines">
          <div class="line-row head extras-row"><span>Name</span><span>Price</span><span>Charged</span><span /></div>
          {extras.map((x, i) => (
            <div class="line-row extras-row">
              <input value={x.name} onInput={(e) => setExtra(i, 'name', e.currentTarget.value)} />
              <input type="number" step="0.01" value={x.price} onInput={(e) => setExtra(i, 'price', e.currentTarget.value)} />
              <Select options={[{ value: '1', label: 'Per day' }, { value: '', label: 'Once' }]} value={x.perDay ? '1' : ''} onChange={(e) => setExtra(i, 'perDay', !!e.currentTarget.value)} />
              <button type="button" class="icon-btn" onClick={() => setExtras(extras.filter((_, j) => j !== i))} aria-label="Remove">✕</button>
            </div>
          ))}
          <button type="button" class="btn sm" onClick={() => setExtras([...extras, { name: '', price: 0, perDay: true }])}>+ Add extra</button>
        </div>
      </Card>
      <div class="grid g2 cards">
        {keys.map(([k, label]) => (
          <Card title={label}>
            <textarea rows="8" value={v[k]} onInput={(e) => setV({ ...v, [k]: e.currentTarget.value })} />
            <p class="muted sm">One per line.</p>
          </Card>
        ))}
      </div>
      <div class="form-actions"><span class="grow" /><button class="btn primary">Save lists</button></div>
    </form>
  );
}

function UserForm({ user, onClose }) {
  const f = useForm(user ? { ...user, password: '' } : { role: 'staff', active: true, password: '' });
  const save = async () => {
    const body = { ...f.v };
    if (!body.password) delete body.password;
    if (await act(() => (user ? api.put(`/api/users/${user.id}`, body) : api.post('/api/users', body)), user ? 'User updated' : 'User added')) onClose();
  };
  return (
    <FormModal title={user ? `Edit ${user.username}` : 'Add user'} onClose={onClose} onSubmit={save}>
      <div class="grid g2">
        <Field label="Full name *"><input required {...f.bind('name')} /></Field>
        <Field label="Username *"><input required autocomplete="off" {...f.bind('username')} /></Field>
        <Field label="Role"><Select options={[{ value: 'staff', label: 'Staff — daily operations' }, { value: 'admin', label: 'Admin — everything incl. settings & deletes' }]} {...f.bind('role')} /></Field>
        <Field label={user ? 'New password' : 'Password *'} hint={user ? 'Leave empty to keep current' : 'At least 6 characters'}><input type="password" autocomplete="new-password" required={!user} minLength={6} {...f.bind('password')} /></Field>
      </div>
      <label class="check"><input type="checkbox" {...f.bind('active', 'checkbox')} /> Active (can sign in)</label>
    </FormModal>
  );
}

function Users() {
  const [edit, setEdit] = useState(null);
  const remove = (u) => confirm(`Delete user ${u.username}?`) && act(() => api.del(`/api/users/${u.id}`), 'User deleted');
  return (
    <Card title="Users" actions={<button class="btn primary sm" onClick={() => setEdit({})}>+ Add user</button>} flush>
      <div class="table-wrap"><table>
        <thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Status</th><th>Last sign-in</th><th /></tr></thead>
        <tbody>{data.value.users.map((u) => (
          <tr>
            <td><strong>{u.name}</strong></td><td>{u.username}</td><td><Badge status={u.role} /></td>
            <td>{u.active === false ? <Badge status="cancelled">disabled</Badge> : <Badge status="available">active</Badge>}</td>
            <td>{fmtDateTime(u.lastLoginAt)}</td>
            <td class="r nowrap"><button class="btn sm" onClick={() => setEdit(u)}>Edit</button> {u.id !== me.value.id && <button class="btn sm ghost danger" onClick={() => remove(u)}>Delete</button>}</td>
          </tr>
        ))}</tbody>
      </table></div>
      {edit && <UserForm user={edit.id ? edit : null} onClose={() => setEdit(null)} />}
    </Card>
  );
}

function Backup() {
  const download = async () => {
    try { await downloadAuth('/api/backup', `gorent-backup-${todayStr()}.sqlite`); }
    catch (e) { toast(e.message, 'error'); }
  };
  const restore = async (e) => {
    const file = e.currentTarget.files[0];
    e.currentTarget.value = '';
    if (!file || !confirm('Restoring replaces ALL current data with the backup. Continue?')) return;
    try {
      const res = await fetch('/api/restore', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token.value}`, 'Content-Type': 'application/octet-stream' },
        body: await file.arrayBuffer(),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || 'Restore failed');
      await reload();
      toast('Backup restored');
    } catch (err) { toast(err.message, 'error'); }
  };
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.get('/api/backup/status').then(setStatus).catch(() => {}); }, []);
  const runNow = async () => {
    setBusy(true);
    try {
      const s = await api.post('/api/backup/run');
      setStatus(s);
      toast(s.error ? s.error : s.copyDir ? 'Backed up, and copied to the off-site folder' : 'Backed up on this PC', s.error ? 'error' : 'ok');
    } catch (e) { toast(e.message, 'error'); }
    setBusy(false);
  };
  return (
    <Card title="Backup & restore">
      <p>Every 6 hours the database and the uploaded files (ID scans, agency papers) are copied to <code>data/backups/</code>, keeping the last 30 days. When an off-site folder is set (Google Drive), the same copies go there too.</p>
      <dl class="kv tight">
        <dt>Last backup</dt><dd>{status?.at ? fmtDateTime(status.at) : 'Not yet since the server started'}</dd>
        <dt>Off-site copy</dt><dd>{!status?.copyDir
          ? <span class="neg">Not set up. Add BACKUP_COPY_DIR to the .env file.</span>
          : status.error ? <span class="neg">{status.error}</span>
            : status.copied ? <span class="pos">OK · {status.copyDir}</span> : status.copyDir}</dd>
      </dl>
      <div class="form-actions">
        <button class="btn" disabled={busy} onClick={runNow}>{busy ? 'Backing up…' : 'Back up now'}</button>
        <button class="btn primary" onClick={download}>Download backup</button>
        <label class="btn danger ghost">Restore from file…<input type="file" accept=".sqlite,application/vnd.sqlite3,application/octet-stream" hidden onChange={restore} /></label>
      </div>
    </Card>
  );
}

export function Settings() {
  const [tab, setTab] = useState('general');
  return (
    <>
      <PageHeader title="Settings" />
      <div class="toolbar"><Tabs value={tab} onChange={setTab} tabs={[{ value: 'general', label: 'General' }, { value: 'lists', label: 'Extras & lists' }, { value: 'tracking', label: 'GPS tracking' }, { value: 'users', label: 'Users' }, { value: 'backup', label: 'Backup' }]} /></div>
      {tab === 'general' && <General />}
      {tab === 'lists' && <Lists />}
      {tab === 'tracking' && <Tracking />}
      {tab === 'users' && <Users />}
      {tab === 'backup' && <Backup />}
    </>
  );
}
