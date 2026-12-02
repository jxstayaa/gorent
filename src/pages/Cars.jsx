import { useState } from 'preact/hooks';
import { api } from '../api.js';
import { data, byId, act, settings, isAdmin } from '../store.js';
import { PageHeader, Card, Badge, Tabs, Search, Empty, FormModal, Field, Select, useForm, RowLink, Stat, Link, go, DateRange, DateInput } from '../components/ui.jsx';
import { money, moneyAmount, num, fmtDate, fmtDateTime, matches, sortBy, carLabel } from '../util.js';
import { amountLeft, carAlerts, carFinancials, invTotals, nextPaymentWhen, rentPrepaid } from '../finance.js';
import { RentalForm } from './Rentals.jsx';
import { MaintenanceForm } from './Maintenance.jsx';
import { ExpenseForm } from './Expenses.jsx';
import { FineForm, FineTable } from './Fines.jsx';
import { DamageForm, DamageTable } from './Damages.jsx';
import { LiveStatus, MileageHistory, OdometerForm, trackOf, unrentedMove, ago } from '../components/Live.jsx';

export function CarForm({ car, onClose }) {
  const f = useForm(car || { status: 'available', transmission: 'Automatic', fuel: 'Petrol', seats: 5, category: settings.value.carCategories?.[0] || '' });
  const save = async () => {
    const body = { ...f.v };
    // The odometer may have moved with the GPS while the form was open: only send it if it was typed
    if (car && +body.mileage === +car.mileage) delete body.mileage;
    const ok = await act(() => (car ? api.put(`/api/cars/${car.id}`, body) : api.post('/api/cars', body)), car ? 'Car updated' : 'Car added');
    if (ok) onClose();
  };
  return (
    <FormModal title={car ? `Edit ${car.plate}` : 'Add car'} onClose={onClose} onSubmit={save} size="lg">
      <h4 class="form-section">Vehicle</h4>
      <div class="grid g4">
        <Field label="Plate number *"><input required {...f.bind('plate')} /></Field>
        <Field label="Make *"><input required placeholder="Toyota" {...f.bind('make')} /></Field>
        <Field label="Model *"><input required placeholder="Corolla" {...f.bind('model')} /></Field>
        <Field label="Year"><input type="number" min="1980" max="2100" {...f.bind('year')} /></Field>
        <Field label="Category"><Select options={settings.value.carCategories || []} placeholder="—" {...f.bind('category')} /></Field>
        <Field label="Color"><input {...f.bind('color')} /></Field>
        <Field label="Transmission"><Select options={['Automatic', 'Manual']} {...f.bind('transmission')} /></Field>
        <Field label="Fuel"><Select options={['Petrol', 'Diesel', 'Hybrid', 'Electric', 'LPG']} {...f.bind('fuel')} /></Field>
        <Field label="Seats"><input type="number" min="1" {...f.bind('seats')} /></Field>
        <Field label="VIN / chassis" span="2"><input {...f.bind('vin')} /></Field>
        <Field label="Current mileage (km)" hint={car && trackOf(car.id) ? 'Follows the GPS tracker. Changing it here corrects it.' : ''}><input type="number" step="any" min="0" {...f.bind('mileage')} /></Field>
      </div>
      <h4 class="form-section">Pricing</h4>
      <div class="grid g4">
        <Field label="Daily rate"><input type="number" step="0.01" min="0" {...f.bind('dailyRate')} /></Field>
        <Field label="Weekly rate" hint="Used for 7+ days"><input type="number" step="0.01" min="0" {...f.bind('weeklyRate')} /></Field>
        <Field label="Monthly rate" hint="Used when a rental is billed per month"><input type="number" step="0.01" min="0" {...f.bind('monthlyRate')} /></Field>
        <Field label="Security deposit"><input type="number" step="0.01" min="0" {...f.bind('deposit')} /></Field>
      </div>
      <h4 class="form-section">Documents & service</h4>
      <div class="grid g4">
        <Field label="Insurance expiry"><DateInput {...f.bind('insuranceExpiry')} /></Field>
        <Field label="Registration expiry"><DateInput {...f.bind('registrationExpiry')} /></Field>
        <Field label="Next service date"><DateInput {...f.bind('nextServiceDate')} /></Field>
        <Field label="Next service at (km)"><input type="number" min="0" {...f.bind('nextServiceKm')} /></Field>
        <Field label="Purchase date"><DateInput {...f.bind('purchaseDate')} /></Field>
        <Field label="Purchase price"><input type="number" step="0.01" min="0" {...f.bind('purchasePrice')} /></Field>
        {(!car || car.status === 'available' || car.status === 'out_of_service') && (
          <Field label="Status"><Select options={[{ value: 'available', label: 'Available' }, { value: 'out_of_service', label: 'Out of service' }]} {...f.bind('status')} /></Field>
        )}
      </div>
      <Field label="Notes"><textarea rows="2" {...f.bind('notes')} /></Field>
    </FormModal>
  );
}

/** Service and paper alerts, plus a car moving with nobody renting it. */
export function liveAlerts(car) {
  return [...carAlerts(car), ...(unrentedMove(car) ? [{ level: 'red', text: 'Moving with no rental' }] : [])];
}

export function Alerts({ list }) {
  return list.length ? <div class="alerts">{list.map((a) => <span class={`badge ${a.level}`}>{a.text}</span>)}</div> : null;
}

export function Cars() {
  const [tab, setTab] = useState('all');
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [edit, setEdit] = useState(null);
  const cars = data.value.cars;
  const tracked = Object.keys(data.value.tracking || {}).length > 0;
  const count = (s) => cars.filter((c) => c.status === s).length;
  const rows = sortBy(cars.filter((c) => (tab === 'all' || c.status === tab) && (!cat || c.category === cat) && matches(c, q, ['plate', 'make', 'model', 'color', 'vin'])), (c) => c.plate);

  return (
    <>
      <PageHeader title="Fleet" sub={`${cars.length} vehicles`}>
        <button class="btn primary" onClick={() => setEdit({})}>+ Add car</button>
      </PageHeader>
      <div class="toolbar">
        <Tabs value={tab} onChange={setTab} tabs={[
          { value: 'all', label: 'All', count: cars.length },
          { value: 'available', label: 'Available', count: count('available') },
          { value: 'rented', label: 'Rented', count: count('rented') },
          { value: 'maintenance', label: 'Maintenance', count: count('maintenance') },
          { value: 'out_of_service', label: 'Out of service', count: count('out_of_service') },
        ]} />
        <span class="grow" />
        <Select options={settings.value.carCategories || []} placeholder="All categories" value={cat} onChange={(e) => setCat(e.currentTarget.value)} />
        <Search value={q} onInput={setQ} placeholder="Plate, make, model…" />
      </div>
      <Card flush>
        {rows.length ? (
          <div class="table-wrap"><table>
            <thead><tr><th>Plate</th><th>Vehicle</th><th>Category</th><th>Status</th>{tracked && <th>GPS</th>}<th class="r">Mileage</th><th class="r">Daily rate</th><th>Attention</th></tr></thead>
            <tbody>
              {rows.map((c) => (
                <RowLink href={`/cars/${c.id}`}>
                  <td><strong class="plate">{c.plate}</strong></td>
                  <td>{c.make} {c.model} <span class="muted">{c.year}</span></td>
                  <td>{c.category || '—'}</td>
                  <td><Badge status={c.status} /></td>
                  {tracked && <td><LiveStatus carId={c.id} /></td>}
                  <td class="r nowrap">{num(Math.round(c.mileage || 0))} km</td>
                  <td class="r">{money(c.dailyRate)}</td>
                  <td><Alerts list={liveAlerts(c)} /></td>
                </RowLink>
              ))}
            </tbody>
          </table></div>
        ) : <Empty>{cars.length ? 'No cars match.' : 'No cars yet — add your first vehicle.'}</Empty>}
      </Card>
      {edit && <CarForm car={edit.id ? edit : null} onClose={() => setEdit(null)} />}
    </>
  );
}

export function CarDetail({ id }) {
  const car = byId('cars', id);
  const [modal, setModal] = useState(null);
  const [maintItem, setMaintItem] = useState(null);
  const [expItem, setExpItem] = useState(null);
  const [tab, setTab] = useState('rentals');
  const [range, setRange] = useState(['', '']);
  const [fineItem, setFineItem] = useState(null);
  const [damageItem, setDamageItem] = useState(null);
  if (!car) return <Empty>Car not found. <Link href="/cars">Back to fleet</Link></Empty>;

  const d = data.value;
  const fin = carFinancials(car, ...range);
  const rentals = sortBy(d.rentals.filter((r) => r.carId === id), (r) => r.startDate, -1);
  const maint = sortBy(d.maintenance.filter((m) => m.carId === id), (m) => m.date, -1);
  const exps = sortBy(d.expenses.filter((e) => e.carId === id), (e) => e.date, -1);
  const invs = sortBy(d.invoices.filter((i) => i.carId === id), (i) => i.date, -1);
  const fines = sortBy((d.fines || []).filter((x) => x.carId === id), (x) => x.at, -1);
  const damages = sortBy((d.damages || []).filter((x) => x.carId === id), (x) => x.at, -1);
  const current = rentals.find((r) => r.status === 'active');
  const track = trackOf(id);

  const toggleService = () => act(() => api.put(`/api/cars/${id}`, { status: car.status === 'out_of_service' ? 'available' : 'out_of_service' }), 'Status updated');
  const remove = async () => {
    if (!confirm(`Delete ${car.plate}? This cannot be undone.`)) return;
    if (await act(() => api.del(`/api/cars/${id}`), 'Car deleted')) go('/cars');
  };

  return (
    <>
      <div class="crumbs"><Link href="/cars">Fleet</Link> / {car.plate}</div>
      <PageHeader title={`${car.make} ${car.model} ${car.year || ''}`} sub={<><strong class="plate">{car.plate}</strong> · {car.category || 'No category'} · {car.color || ''} <Badge status={car.status} /></>}>
        {car.status !== 'out_of_service' && <button class="btn primary" onClick={() => setModal('rental')}>+ New rental</button>}
        <button class="btn" onClick={() => setModal('maint')}>+ Maintenance</button>
        <button class="btn" onClick={() => setModal('expense')}>+ Expense</button>
        <button class="btn" onClick={() => setFineItem({})}>+ Fine</button>
        <button class="btn" onClick={() => setDamageItem({})}>+ Damage</button>
        <button class="btn" onClick={() => setModal('odometer')}>Record odometer</button>
        <button class="btn" onClick={() => setModal('edit')}>Edit</button>
        {(car.status === 'available' || car.status === 'out_of_service') && <button class="btn ghost" onClick={toggleService}>{car.status === 'out_of_service' ? 'Return to service' : 'Take out of service'}</button>}
        {isAdmin.value && <button class="btn ghost danger" onClick={remove}>Delete</button>}
      </PageHeader>

      <Alerts list={liveAlerts(car)} />
      {current && <p class="notice">Currently rented to <Link href={`/customers/${current.customerId}`}>{byId('customers', current.customerId)?.name}</Link> {current.openEnded ? 'with no return date' : <>until {fmtDate(current.endDate)}</>} — <Link href={`/rentals/${current.id}`}>{current.number}</Link></p>}

      <div class="toolbar"><DateRange from={range[0]} to={range[1]} onChange={(a, b) => setRange([a, b])} /></div>
      <div class="stats">
        <Stat label="Revenue (net)" value={money(fin.revenue)} />
        <Stat label="Maintenance" value={money(fin.maintenance)} />
        <Stat label="Other expenses" value={money(fin.expenses)} />
        <Stat label="Profit" value={money(fin.profit)} tone={fin.profit >= 0 ? 'pos' : 'neg'} />
        <Stat label="Days rented" value={num(fin.billedDays)} sub={`${fin.utilization}% utilization`} />
      </div>

      <div class="cols">
        <Card title="Details" class="side">
          <dl class="kv">
            <dt>Mileage</dt><dd><strong>{num(Math.round(car.mileage || 0))} km</strong>{track && <div class="muted sm">{track.obd ? 'From the car’s OBD' : track.lastReadingKm != null ? `${num(Math.round(track.lastReadingKm))} km read ${ago(track.lastReadingAt)} + ${num(track.gpsKmSinceReading || 0)} km GPS` : 'GPS'}</div>}</dd>
            {track && <><dt>GPS</dt><dd><LiveStatus carId={id} full />{track.driver && <div class="muted sm">Driver on the unit: {track.driver}</div>}</dd></>}
            <dt>Daily / weekly / monthly</dt><dd>{money(car.dailyRate)} / {car.weeklyRate ? money(car.weeklyRate) : '—'} / {car.monthlyRate ? money(car.monthlyRate) : '—'}</dd>
            <dt>Deposit</dt><dd>{money(car.deposit)}</dd>
            <dt>Transmission · fuel</dt><dd>{car.transmission || '—'} · {car.fuel || '—'} · {car.seats || '—'} seats</dd>
            <dt>VIN</dt><dd>{car.vin || '—'}</dd>
            <dt>Insurance expiry</dt><dd>{fmtDate(car.insuranceExpiry)}</dd>
            <dt>Registration expiry</dt><dd>{fmtDate(car.registrationExpiry)}</dd>
            <dt>Next service</dt><dd>{fmtDate(car.nextServiceDate)}{car.nextServiceKm ? ` · ${num(car.nextServiceKm)} km` : ''}</dd>
            <dt>Purchased</dt><dd>{fmtDate(car.purchaseDate)}{car.purchasePrice ? ` · ${money(car.purchasePrice)}` : ''}</dd>
            {car.notes && <><dt>Notes</dt><dd class="pre">{car.notes}</dd></>}
          </dl>
        </Card>
        <Card flush class="main-col">
          <div class="card-tabs"><Tabs value={tab} onChange={setTab} tabs={[
            { value: 'rentals', label: 'Rentals', count: rentals.length },
            { value: 'maint', label: 'Maintenance', count: maint.length },
            { value: 'exp', label: 'Expenses', count: exps.length },
            { value: 'inv', label: 'Invoices', count: invs.length },
            { value: 'km', label: 'Mileage' },
            { value: 'fines', label: 'Fines', count: fines.length },
            { value: 'damages', label: 'Damage', count: damages.length },
          ]} /></div>
          {tab === 'rentals' && <RentalTable rows={rentals} hideCar />}
          {tab === 'maint' && (maint.length ? <div class="table-wrap"><table>
            <thead><tr><th>Date</th><th>Description</th><th>Status</th><th class="r">Km</th><th>Vendor</th><th class="r">Cost</th><th /></tr></thead>
            <tbody>{maint.map((m) => (
              <tr class="clickable" onClick={() => setMaintItem(m)}>
                <td>{fmtDate(m.date)}</td>
                <td><strong>{m.description || m.type}</strong>{m.notes && <div class="muted sm">{m.notes}</div>}</td>
                <td><Badge status={m.status} /></td>
                <td class="r">{m.mileage ? num(m.mileage) : '—'}</td>
                <td>{m.vendor || '—'}</td>
                <td class="r">{moneyAmount(m.cost, m.currency || 'USD')}</td>
                <td class="r nowrap">
                  <button class="btn sm" onClick={(e) => { e.stopPropagation(); setMaintItem(m); }}>Edit</button>
                  {isAdmin.value && <button class="btn sm ghost danger" onClick={(e) => { e.stopPropagation(); if (confirm('Delete this maintenance record?')) act(() => api.del(`/api/maintenance/${m.id}`), 'Deleted'); }}>Delete</button>}
                </td>
              </tr>
            ))}</tbody>
          </table></div> : <Empty />)}
          {tab === 'exp' && (exps.length ? <div class="table-wrap"><table>
            <thead><tr><th>Date</th><th>Category</th><th>Description</th><th class="r">Cost</th><th /></tr></thead>
            <tbody>{exps.map((e) => (
              <tr class="clickable" onClick={() => setExpItem(e)}>
                <td>{fmtDate(e.date)}</td><td>{e.category}</td><td>{e.description || e.vendor || '—'}</td>
                <td class="r">{moneyAmount(e.amount, e.currency || 'USD')}</td>
                <td class="r nowrap">
                  <button class="btn sm" onClick={(ev) => { ev.stopPropagation(); setExpItem(e); }}>Edit</button>
                  {isAdmin.value && <button class="btn sm ghost danger" onClick={(ev) => { ev.stopPropagation(); if (confirm('Delete this expense?')) act(() => api.del(`/api/expenses/${e.id}`), 'Deleted'); }}>Delete</button>}
                </td>
              </tr>
            ))}</tbody>
          </table></div> : <Empty />)}
          {tab === 'inv' && <InvoiceMiniTable rows={invs} />}
          {tab === 'km' && <MileageHistory car={car} />}
          {tab === 'fines' && <FineTable rows={fines} hideCar onEdit={setFineItem} />}
          {tab === 'damages' && <DamageTable rows={damages} hideCar onEdit={setDamageItem} />}
        </Card>
      </div>

      {modal === 'edit' && <CarForm car={car} onClose={() => setModal(null)} />}
      {modal === 'rental' && <RentalForm preset={{ carId: id }} onClose={() => setModal(null)} />}
      {modal === 'maint' && <MaintenanceForm preset={{ carId: id }} onClose={() => setModal(null)} />}
      {maintItem && <MaintenanceForm item={maintItem} onClose={() => setMaintItem(null)} />}
      {modal === 'expense' && <ExpenseForm preset={{ carId: id }} onClose={() => setModal(null)} />}
      {expItem && <ExpenseForm item={expItem} onClose={() => setExpItem(null)} />}
      {modal === 'odometer' && <OdometerForm car={car} onClose={() => setModal(null)} />}
      {fineItem && <FineForm item={fineItem.id ? fineItem : null} preset={{ carId: id }} onClose={() => setFineItem(null)} />}
      {damageItem && <DamageForm item={damageItem.id ? damageItem : null} preset={{ carId: id }} onClose={() => setDamageItem(null)} />}
    </>
  );
}

export function RentalTable({ rows, hideCar, hideCustomer }) {
  if (!rows.length) return <Empty>No rentals.</Empty>;
  return (
    <div class="table-wrap"><table>
      <thead><tr><th>#</th>{!hideCar && <th>Car</th>}{!hideCustomer && <th>Customer</th>}<th>Pick-up</th><th>Return</th><th>Billing</th><th>Next payment</th><th>Status</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <RowLink href={`/rentals/${r.id}`}>
            <td><strong>{r.number}</strong></td>
            {!hideCar && <td>{carLabel(byId('cars', r.carId))}</td>}
            {!hideCustomer && <td>{byId('customers', r.customerId)?.name || '—'}</td>}
            <td>{fmtDate(r.startDate)}</td>
            <td>{r.openEnded && r.status !== 'completed' ? 'Open' : fmtDate(r.returnDate || r.endDate)}</td>
            <td>{r.rateMode === 'monthly' ? `${money(r.monthlyRate)} / mo` : `${money(r.dailyRate)} / day`}</td>
            <td><NextPayment r={r} /></td>
            <td><RentalBadge r={r} /></td>
          </RowLink>
        ))}
      </tbody>
    </table></div>
  );
}

/** Next payment of a pre-paid rental that is reserved or out; a dash otherwise. */
function NextPayment({ r }) {
  const p = r.prepaid && (r.status === 'reserved' || r.status === 'active') ? rentPrepaid(r) : null;
  if (!p) return <span class="muted">—</span>;
  const left = amountLeft(r, p);
  if (p.whole || left <= 0.004) return <span class="muted sm">Paid in full</span>;
  const when = nextPaymentWhen(r, p);
  const late = new Date(when) < new Date();
  return <span class={late ? 'neg' : ''}>{fmtDate(when)} · {money(left)}{late && <div class="sm">late</div>}</span>;
}

export function RentalBadge({ r }) {
  if (r.status === 'active' && !r.openEnded && new Date(r.endDate) < new Date()) return <Badge status="overdue">overdue</Badge>;
  return <Badge status={r.status} />;
}

export function InvoiceMiniTable({ rows }) {
  if (!rows.length) return <Empty>No invoices.</Empty>;
  return (
    <div class="table-wrap"><table>
      <thead><tr><th>#</th><th>Date</th><th>Status</th><th class="r">Total</th><th class="r">Balance</th></tr></thead>
      <tbody>{rows.map((i) => { const t = invTotals(i); return (
        <RowLink href={`/invoices/${i.id}`}><td><strong>{i.number}</strong></td><td>{fmtDate(i.date)}</td><td><Badge status={t.status} /></td><td class="r">{money(t.total)}</td><td class="r">{money(t.balance)}</td></RowLink>
      ); })}</tbody>
    </table></div>
  );
}
