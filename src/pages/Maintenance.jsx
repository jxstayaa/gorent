import { useState } from 'preact/hooks';
import { api } from '../api.js';
import { data, byId, act, settings, isAdmin } from '../store.js';
import { PageHeader, Card, Badge, Tabs, Search, Empty, FormModal, Field, Select, useForm, Link, DateRange, Stat, DateInput } from '../components/ui.jsx';
import { moneyAmount, num, fmtDate, matches, sortBy, carLabel, todayStr, inRange, downloadFile, toCsv, looksLikeLbp } from '../util.js';
import { carAlerts } from '../finance.js';
import { Alerts } from './Cars.jsx';
import { trackerHint } from '../components/Live.jsx';
import { PaidByField, PaidByNote } from './Staff.jsx';

export function MaintenanceForm({ item, preset = {}, onClose }) {
  const s = settings.value;
  const init = item ? { ...item } : { date: todayStr(), status: 'scheduled', type: s.maintenanceTypes?.[0] || '', currency: 'USD', ...preset };
  if (!init.currency) init.currency = 'USD';
  if (!item && init.carId && init.mileage == null) init.mileage = byId('cars', init.carId)?.mileage ?? '';
  const f = useForm(init);
  const vendors = sortBy(data.value.vendors || [], (v) => v.name.toLowerCase());
  const currentVendor = f.v.vendor || '';
  const vendorOptions = [
    ...(currentVendor && !vendors.some((v) => v.name === currentVendor) ? [{ value: currentVendor, label: currentVendor }] : []),
    ...vendors.map((v) => ({ value: v.name, label: v.category ? `${v.name} · ${v.category}` : v.name })),
  ];
  const save = async () => {
    if (!looksLikeLbp(f.v.cost, f.v.currency)) return;
    if (await act(() => (item ? api.put(`/api/maintenance/${item.id}`, f.v) : api.post('/api/maintenance', f.v)), item ? 'Maintenance updated' : 'Maintenance added')) onClose();
  };
  const remove = async () => {
    if (confirm('Delete this maintenance record?') && (await act(() => api.del(`/api/maintenance/${item.id}`), 'Deleted'))) onClose();
  };
  return (
    <FormModal title={item ? 'Edit maintenance' : 'Add maintenance'} onClose={onClose} onSubmit={save} size="lg"
      extraButtons={item && isAdmin.value && <button type="button" class="btn ghost danger" onClick={remove}>Delete</button>}>
      <div class="grid g3">
        <Field label="Car *" span="2"><Select required placeholder="Select…" options={sortBy(data.value.cars, (c) => c.plate).map((c) => ({ value: c.id, label: carLabel(c) }))} value={f.v.carId || ''}
          onChange={(e) => { const c = byId('cars', e.currentTarget.value); f.setV((v) => ({ ...v, carId: e.currentTarget.value, mileage: v.mileage || c?.mileage || '' })); }} /></Field>
        <Field label="Status"><Select options={[{ value: 'scheduled', label: 'Scheduled' }, { value: 'in_progress', label: 'In progress (car unavailable)' }, { value: 'completed', label: 'Completed' }]} {...f.bind('status')} /></Field>
        <Field label="Type *"><Select required options={s.maintenanceTypes || []} {...f.bind('type')} /></Field>
        <Field label="Date *"><DateInput required {...f.bind('date')} /></Field>
        <Field label="Odometer (km)" hint={trackerHint(f.v.carId) || (f.v.status === 'scheduled' ? 'Recorded once the car is at the garage' : '')}><input type="number" step="any" min="0" {...f.bind('mileage')} /></Field>
        <Field label="Garage / vendor" hint={<>Saved vendors. <Link href="/vendors">Add one</Link> if it is missing.</>}>
          <Select placeholder="— Select vendor —" options={vendorOptions} {...f.bind('vendor')} />
        </Field>
        <Field label="Cost">
          <div class="money-line">
            <input type="number" step={f.v.currency === 'LBP' ? '1' : '0.01'} min="0" {...f.bind('cost')} />
            <Select aria-label="Cost currency" options={[{ value: 'USD', label: 'US$' }, { value: 'LBP', label: 'L.L' }]} {...f.bind('currency')} />
          </div>
        </Field>
        {(!!data.value.employees?.length || f.v.paidBy) ? <PaidByField f={f} /> : <span />}
        <Field label="Next service date" hint="Updates the car when completed"><DateInput {...f.bind('nextServiceDate')} /></Field>
        <Field label="Next service at (km)"><input type="number" min="0" {...f.bind('nextServiceKm')} /></Field>
        <Field label="Description" span="3"><input placeholder="Work done, parts replaced…" {...f.bind('description')} /></Field>
      </div>
      <Field label="Notes"><textarea rows="2" {...f.bind('notes')} /></Field>
    </FormModal>
  );
}

export function Maintenance() {
  const [tab, setTab] = useState('open');
  const [q, setQ] = useState('');
  const [range, setRange] = useState(['', '']);
  const [edit, setEdit] = useState(null);
  const d = data.value;
  const groups = {
    open: (m) => m.status !== 'completed',
    in_progress: (m) => m.status === 'in_progress',
    completed: (m) => m.status === 'completed',
    all: () => true,
  };
  const rows = sortBy(d.maintenance.filter((m) => groups[tab](m) && (range[0] || range[1] ? inRange(m.date, ...range) : true) && matches(m, q, ['type', 'description', 'vendor', (x) => carLabel(byId('cars', x.carId))])), (m) => m.date, tab === 'open' ? 1 : -1);
  const due = d.cars.map((c) => ({ c, a: carAlerts(c) })).filter((x) => x.a.length);
  const done = rows.filter((m) => m.status === 'completed');
  const usdCost = done.filter((m) => m.currency !== 'LBP').reduce((s, m) => s + (+m.cost || 0), 0);
  const lbpCost = done.filter((m) => m.currency === 'LBP').reduce((s, m) => s + (+m.cost || 0), 0);
  const costLabel = [(!lbpCost || usdCost) && moneyAmount(usdCost, 'USD'), lbpCost && moneyAmount(lbpCost, 'LBP')].filter(Boolean).join(' · ');

  const setStatus = (m, status) => (status === 'completed' ? setEdit({ ...m, status: 'completed' }) : act(() => api.put(`/api/maintenance/${m.id}`, { status }), 'Status updated'));
  const exportCsv = () => downloadFile(`maintenance-${todayStr()}.csv`, toCsv([
    ['Date', 'Plate', 'Car', 'Type', 'Description', 'Status', 'Km', 'Vendor', 'Paid by', 'Cost', 'Currency'],
    ...rows.map((m) => { const c = byId('cars', m.carId); return [m.date, c?.plate, c && `${c.make} ${c.model}`, m.type, m.description, m.status, m.mileage, m.vendor, m.paidBy || 'Company', m.cost, m.currency === 'LBP' ? 'L.L' : 'US$']; }),
  ]), 'text/csv');

  return (
    <>
      <PageHeader title="Maintenance" sub="Service schedule, repairs and their cost">
        <button class="btn" onClick={exportCsv}>Export CSV</button>
        <button class="btn primary" onClick={() => setEdit({})}>+ Add maintenance</button>
      </PageHeader>

      {!!due.length && (
        <Card title={`Needs attention (${due.length})`}>
          <ul class="attention">
            {due.map(({ c, a }) => (
              <li><Link href={`/cars/${c.id}`}><strong class="plate">{c.plate}</strong> {c.make} {c.model}</Link> <span class="muted sm">{num(c.mileage)} km</span> <Alerts list={a} />
                <button class="btn sm" onClick={() => setEdit({ _new: true, carId: c.id })}>Schedule</button></li>
            ))}
          </ul>
        </Card>
      )}

      <div class="toolbar">
        <Tabs value={tab} onChange={setTab} tabs={[
          { value: 'open', label: 'Open', count: d.maintenance.filter(groups.open).length },
          { value: 'in_progress', label: 'In garage', count: d.maintenance.filter(groups.in_progress).length },
          { value: 'completed', label: 'Completed' }, { value: 'all', label: 'All' },
        ]} />
        <span class="grow" />
        <Search value={q} onInput={setQ} />
      </div>
      <div class="toolbar"><DateRange from={range[0]} to={range[1]} onChange={(a, b) => setRange([a, b])} /><span class="grow" /><Stat label="Completed cost (shown)" value={costLabel} /></div>
      <Card flush>
        {rows.length ? (
          <div class="table-wrap"><table>
            <thead><tr><th>Date</th><th>Car</th><th>Description</th><th>Status</th><th class="r">Km</th><th>Vendor</th><th class="r">Cost</th><th /></tr></thead>
            <tbody>{rows.map((m) => (
              <tr class="clickable" onClick={(e) => !e.target.closest('button,a') && setEdit(m)}>
                <td>{fmtDate(m.date)}</td>
                <td><Link href={`/cars/${m.carId}`}>{carLabel(byId('cars', m.carId))}</Link></td>
                <td><strong>{m.description || m.type}</strong></td>
                <td><Badge status={m.status} /></td>
                <td class="r">{m.mileage ? num(m.mileage) : '—'}</td>
                <td>{m.vendor || '—'}<PaidByNote row={m} /></td>
                <td class="r">{moneyAmount(m.cost, m.currency || 'USD')}</td>
                <td class="r nowrap">
                  <button class="btn sm" onClick={() => setEdit(m)}>Edit</button>
                  {m.status === 'scheduled' && <button class="btn sm" onClick={() => setStatus(m, 'in_progress')}>Start</button>}
                  {m.status !== 'completed' && <button class="btn sm" onClick={() => setStatus(m, 'completed')}>Complete</button>}
                  {isAdmin.value && <button class="btn sm ghost danger" onClick={() => { if (confirm('Delete this maintenance record?')) act(() => api.del(`/api/maintenance/${m.id}`), 'Deleted'); }}>Delete</button>}
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <Empty>No maintenance records.</Empty>}
      </Card>
      {edit && <MaintenanceForm item={edit.id ? edit : null} preset={edit._new ? { carId: edit.carId } : {}} onClose={() => setEdit(null)} />}
    </>
  );
}
