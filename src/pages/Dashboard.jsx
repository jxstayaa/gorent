import { useState } from 'preact/hooks';
import { data, byId, me } from '../store.js';
import { Badge, Link, monthRange } from '../components/ui.jsx';
import { money, fmtDate, sortBy, todayStr, isOverdue, daysUntil } from '../util.js';
import { revenueIn, collectedIn, maintenanceCostIn, expensesIn, outstanding, carAlerts, invTotals, rentalsOwing } from '../finance.js';
import { Alerts } from './Cars.jsx';
import { RentalForm } from './Rentals.jsx';
import { ExpenseForm } from './Expenses.jsx';
import { MaintenanceForm } from './Maintenance.jsx';

// Small line icons (24×24 paths) for the KPI tiles and card headers
const I = {
  car: 'M5 17h14M5 17a2 2 0 1 0 4 0M15 17a2 2 0 1 0 4 0M3 17v-5l2-5h14l2 5v5M3 12h18',
  gauge: 'M12 14l4-4M3.5 17a9 9 0 1 1 17 0',
  wallet: 'M3 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7zm0 0V6a2 2 0 0 1 2-2h11M16 13.5h2',
  trend: 'M3 17l6-6 4 4 8-8M15 7h6v6',
  receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2V3zM9 8h6M9 12h6',
  cost: 'M12 3v18M17 7H9.5a3 3 0 0 0 0 6h5a3 3 0 0 1 0 6H6',
  alert: 'M12 9v4M12 17h.01M10.3 4l-8 14a2 2 0 0 0 1.7 3h16a2 2 0 0 0 1.7-3l-8-14a2 2 0 0 0-3.4 0z',
  up: 'M12 19V5M5 12l7-7 7 7',
  down: 'M12 5v14M19 12l-7 7-7-7',
  cal: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  back: 'M9 14l-5-5 5-5M4 9h11a5 5 0 0 1 0 10h-3',
  check: 'M5 12l5 5L20 7',
};
const Icon = ({ d, size = 18 }) => <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={d} /></svg>;

function Kpi({ icon, tone = 'gray', label, value, sub, href, meter, valueTone }) {
  return (
    <a class={`kpi-tile ${tone}`} href={'#' + href}>
      <div class="kpi-top">
        <span class="kpi-icon"><Icon d={icon} /></span>
        <span class="kpi-label">{label}</span>
      </div>
      <strong class={`kpi-value ${valueTone || ''}`}>{value}</strong>
      {meter != null && <div class="kpi-meter"><span style={{ width: `${Math.min(100, Math.max(0, meter))}%` }} /></div>}
      {sub && <span class="kpi-sub">{sub}</span>}
    </a>
  );
}

function Panel({ title, icon, count, actions, children, flush }) {
  return (
    <section class={`panel ${flush ? 'flush' : ''}`}>
      <header class="panel-head">
        <h3>{icon && <span class="panel-icon"><Icon d={icon} size={16} /></span>}{title}{count != null && <span class="count">{count}</span>}</h3>
        {actions && <div class="panel-actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

const AllClear = ({ children }) => <div class="all-clear"><span><Icon d={I.check} size={16} /></span>{children}</div>;

function MovementList({ rows, empty, when, today }) {
  if (!rows.length) return <AllClear>{empty}</AllClear>;
  return (
    <ul class="dash-list">
      {rows.map((r) => {
        const car = byId('cars', r.carId);
        const cust = byId('customers', r.customerId);
        const w = when(r);
        return (
          <li>
            <a href={`#/rentals/${r.id}`}>
              <span class="plate-chip">{car?.plate || '—'}</span>
              <span class="grow"><strong>{car?.make} {car?.model}</strong><div class="muted sm">{cust?.name} · {cust?.phone}</div></span>
              {isOverdue(r) ? <Badge status="overdue">overdue</Badge> : <span class={`when-chip ${w === 'Today' ? 'today' : ''}`}>{w}</span>}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

export function Dashboard() {
  const [modal, setModal] = useState(null);
  const d = data.value;
  const today = todayStr();
  const [from, to] = monthRange();
  const cars = d.cars;
  const inService = cars.filter((c) => c.status !== 'out_of_service');
  const rented = cars.filter((c) => c.status === 'rented').length;
  const utilization = inService.length ? Math.round((rented / inService.length) * 100) : 0;
  const revenue = revenueIn(from, to);
  // Every cost, L.L included (converted to US$ at the office rate), the same as Reports with “Merged in US$”
  const costs = maintenanceCostIn(from, to, undefined, 'merged') + expensesIn(from, to, undefined, 'merged');
  const profit = revenue - costs;
  const owedToUs = outstanding();

  const pickups = sortBy(d.rentals.filter((r) => r.status === 'reserved' && r.startDate.slice(0, 10) <= today), (r) => r.startDate);
  const returns = sortBy(d.rentals.filter((r) => r.status === 'active' && !r.openEnded && r.endDate.slice(0, 10) <= today), (r) => r.endDate);
  const upcoming = sortBy(d.rentals.filter((r) => r.status === 'reserved' && r.startDate.slice(0, 10) > today && daysUntil(r.startDate) <= 7), (r) => r.startDate);
  const alerts = cars.map((c) => ({ c, a: carAlerts(c) })).filter((x) => x.a.length);
  const unpaid = sortBy(d.invoices.map((i) => ({ i, t: invTotals(i) })).filter((x) => x.t.status === 'unpaid' || x.t.status === 'partial'), (x) => x.i.dueDate).slice(0, 8);
  // Invoices paid more than their total: we owe the customer the difference.
  // Rentals still reserved or out are skipped: money paid ahead (e.g. 3 months up front) is not owed back yet.
  const rentalOf = (i) => d.rentals.find((x) => x.invoiceId === i.id || (i.rentalId && x.id === i.rentalId));
  const stillRunning = (i) => ['reserved', 'active'].includes(rentalOf(i)?.status);
  const overpaid = sortBy(d.invoices.filter((i) => i.status !== 'void' && !stillRunning(i)).map((i) => ({ i, t: invTotals(i) })).filter((x) => x.t.balance < -0.004), (x) => x.t.balance);
  const overpaidTotal = overpaid.reduce((s, { t }) => s - t.balance, 0);
  const owing = rentalsOwing();
  const owingOut = owing.filter(({ r }) => r.status === 'active');
  const owingOutTotal = owingOut.reduce((s, { a }) => s + a.balance, 0);
  const hour = new Date().getHours();
  const monthName = new Date().toLocaleDateString('en-GB', { month: 'long' });

  return (
    <div class="dash">
      <div class="dash-head">
        <div>
          <h1>Good {hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening'}, {me.value.name.split(' ')[0]}</h1>
          <p class="muted">{new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p>
        </div>
        <div class="page-actions">
          <button class="btn soft" onClick={() => setModal('exp')}>+ Expense</button>
          <button class="btn soft" onClick={() => setModal('maint')}>+ Maintenance</button>
          <button class="btn primary" onClick={() => setModal('rental')}>+ New rental</button>
        </div>
      </div>

      <h2 class="dash-section">Today</h2>
      <div class="kpi-row three">
        <Kpi icon={I.car} tone="blue" label="Fleet" value={cars.length} href="/cars"
          sub={`${cars.filter((c) => c.status === 'available').length} available · ${rented} out · ${cars.filter((c) => c.status === 'maintenance').length} in garage`} />
        <Kpi icon={I.gauge} tone="blue" label="Utilization now" value={`${utilization}%`} meter={utilization} href="/planner" sub={`${rented} of ${inService.length} cars rented`} />
        <Kpi icon={I.wallet} tone={owingOutTotal > 0 ? 'red' : 'gray'} label="Owed on cars out" value={money(owingOutTotal)} valueTone={owingOutTotal > 0 ? 'neg' : ''} href="/rentals"
          sub={`${owingOut.length} rental${owingOut.length === 1 ? '' : 's'} with a balance`} />
      </div>

      <h2 class="dash-section">This month · {monthName}</h2>
      <div class="kpi-row four">
        <Kpi icon={I.trend} tone="green" label="Revenue" value={money(revenue)} href="/reports" sub={`${money(collectedIn(from, to))} collected`} />
        <Kpi icon={I.cost} tone="amber" label="Costs" value={money(costs)} href="/reports" sub="L.L costs included in US$" />
        <Kpi icon={I.trend} tone={profit >= 0 ? 'green' : 'red'} label="Profit" value={money(profit)} valueTone={profit >= 0 ? 'pos' : 'neg'} href="/reports" sub="Revenue minus costs" />
        <Kpi icon={I.receipt} tone={owedToUs > 0 ? 'red' : 'gray'} label="Customers owe us" value={money(owedToUs)} valueTone={owedToUs > 0 ? 'neg' : ''} href="/invoices" sub="Unpaid invoice balances" />
      </div>

      <div class="dash-grid three">
        <Panel title="Pick-ups due" icon={I.up} count={pickups.length}>
          <MovementList rows={pickups} empty="No pick-ups due today." when={(r) => (r.startDate.slice(0, 10) === today ? 'Today' : fmtDate(r.startDate))} />
        </Panel>
        <Panel title="Returns due" icon={I.back} count={returns.length}>
          <MovementList rows={returns} empty="No returns due today." when={(r) => (r.endDate.slice(0, 10) === today ? 'Today' : fmtDate(r.endDate))} />
        </Panel>
        <Panel title="Next 7 days" icon={I.cal} count={upcoming.length}>
          <MovementList rows={upcoming} empty="No upcoming reservations." when={(r) => fmtDate(r.startDate)} />
        </Panel>
      </div>

      <div class="dash-grid three">
        <Panel title="Balances on rentals" icon={I.wallet} count={owing.length} flush>
          {owing.length ? (
            <div class="table-wrap"><table class="dash-table">
              <tbody>{owing.slice(0, 8).map(({ r, a }) => {
                const car = byId('cars', r.carId);
                return (
                  <tr class="clickable" onClick={() => (location.hash = `/rentals/${r.id}`)}>
                    <td><span class="plate-chip">{car?.plate || '—'}</span></td>
                    <td><strong>{byId('customers', r.customerId)?.name}</strong><div class="muted sm">{r.number} · {r.status === 'reserved' ? 'reserved' : a.open ? 'out · open return' : `back ${fmtDate(r.endDate)}`}</div></td>
                    <td class="r amount">{money(a.balance)}</td>
                  </tr>
                );
              })}</tbody>
            </table></div>
          ) : <AllClear>No reserved or out rental owes money.</AllClear>}
        </Panel>
        <Panel title="Fleet alerts" icon={I.alert} count={alerts.length} actions={<Link href="/maintenance">Maintenance →</Link>}>
          {alerts.length ? (
            <ul class="dash-list alerts-list">{alerts.map(({ c, a }) => (
              <li><a href={`#/cars/${c.id}`}>
                <span class="plate-chip">{c.plate}</span>
                <span class="grow"><strong>{c.make} {c.model}</strong><Alerts list={a} /></span>
              </a></li>
            ))}</ul>
          ) : <AllClear>Insurance, registration and services are all up to date.</AllClear>}
        </Panel>
        <Panel title="Unpaid invoices" icon={I.receipt} count={unpaid.length} actions={<Link href="/invoices">All invoices →</Link>} flush>
          {unpaid.length ? (
            <div class="table-wrap"><table class="dash-table">
              <tbody>{unpaid.map(({ i, t }) => (
                <tr class="clickable" onClick={() => (location.hash = `/invoices/${i.id}`)}>
                  <td><strong>{byId('customers', i.customerId)?.name}</strong><div class="muted sm">{i.number}</div></td>
                  <td>{daysUntil(i.dueDate) < 0 ? <Badge status="overdue">due {fmtDate(i.dueDate)}</Badge> : <span class="when-chip">due {fmtDate(i.dueDate)}</span>}</td>
                  <td class="r amount">{money(t.balance)}</td>
                </tr>
              ))}</tbody>
            </table></div>
          ) : <AllClear>Nothing outstanding.</AllClear>}
        </Panel>
      </div>

      <Panel title="Overpaid invoices — we owe customers" icon={I.wallet} count={overpaid.length} actions={overpaid.length ? <span class="pill red">{money(overpaidTotal)} to give back</span> : null} flush>
        {overpaid.length ? (
          <div class="table-wrap"><table class="dash-table">
            <thead><tr><th>Customer</th><th>Car</th><th>Invoice</th><th class="r">Total</th><th class="r">Paid</th><th class="r">We owe</th></tr></thead>
            <tbody>{overpaid.map(({ i, t }) => {
              const rental = rentalOf(i);
              const car = byId('cars', i.carId || rental?.carId);
              return (
                <tr class="clickable" onClick={() => (location.hash = `/invoices/${i.id}`)}>
                  <td><strong>{byId('customers', i.customerId)?.name || '—'}</strong></td>
                  <td>{car ? <><span class="plate-chip">{car.plate}</span> {car.make} {car.model}</> : <span class="muted">—</span>}</td>
                  <td>{i.number}{rental && <div class="muted sm">{rental.number}</div>}</td>
                  <td class="r">{money(t.total)}</td>
                  <td class="r">{money(t.paid)}</td>
                  <td class="r amount neg">{money(-t.balance)}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
        ) : <AllClear>No customer has paid more than their invoice.</AllClear>}
      </Panel>

      {modal === 'rental' && <RentalForm onClose={() => setModal(null)} />}
      {modal === 'exp' && <ExpenseForm onClose={() => setModal(null)} />}
      {modal === 'maint' && <MaintenanceForm onClose={() => setModal(null)} />}
    </div>
  );
}
