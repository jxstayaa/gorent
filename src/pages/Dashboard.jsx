import { useState } from 'preact/hooks';
import { data, byId, me } from '../store.js';
import { PageHeader, Card, Stat, Badge, Link, Empty, monthRange } from '../components/ui.jsx';
import { money, fmtDate, sortBy, todayStr, isOverdue, daysUntil } from '../util.js';
import { revenueIn, collectedIn, maintenanceCostIn, expensesIn, outstanding, carAlerts, invTotals, rentalsOwing } from '../finance.js';
import { Alerts } from './Cars.jsx';
import { RentalForm } from './Rentals.jsx';
import { ExpenseForm } from './Expenses.jsx';
import { MaintenanceForm } from './Maintenance.jsx';

function MovementList({ rows, empty, when }) {
  if (!rows.length) return <p class="muted">{empty}</p>;
  return (
    <ul class="moves">
      {rows.map((r) => {
        const car = byId('cars', r.carId);
        const cust = byId('customers', r.customerId);
        return (
          <li>
            <a href={`#/rentals/${r.id}`}>
              <span class="time">{when(r)}</span>
              <span><strong class="plate">{car?.plate}</strong> {car?.make} {car?.model}<div class="muted sm">{cust?.name} · {cust?.phone}</div></span>
              {isOverdue(r) && <Badge status="overdue">overdue</Badge>}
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
  const revenue = revenueIn(from, to);
  // Every cost, L.L included (converted to US$ at the office rate), the same as Reports with “Merged in US$”
  const costs = maintenanceCostIn(from, to, undefined, 'merged') + expensesIn(from, to, undefined, 'merged');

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

  return (
    <>
      <PageHeader title={`Good ${hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening'}, ${me.value.name.split(' ')[0]}`} sub={new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}>
        <button class="btn" onClick={() => setModal('exp')}>+ Expense</button>
        <button class="btn" onClick={() => setModal('maint')}>+ Maintenance</button>
        <button class="btn primary" onClick={() => setModal('rental')}>+ New rental</button>
      </PageHeader>

      <div class="stats">
        <Stat label="Fleet" value={cars.length} sub={`${cars.filter((c) => c.status === 'available').length} available · ${rented} out · ${cars.filter((c) => c.status === 'maintenance').length} in garage`} href="/cars" />
        <Stat label="Utilization now" value={`${inService.length ? Math.round((rented / inService.length) * 100) : 0}%`} sub={`${rented} of ${inService.length} cars rented`} href="/planner" />
        <Stat label="Revenue this month" value={money(revenue)} sub={`${money(collectedIn(from, to))} collected`} href="/reports" />
        <Stat label="Costs this month" value={money(costs)} sub="L.L costs included in US$" href="/reports" />
        <Stat label="Profit this month" value={money(revenue - costs)} tone={revenue - costs >= 0 ? 'pos' : 'neg'} href="/reports" />
        <Stat label="Customers owe us" value={money(outstanding())} tone={outstanding() > 0 ? 'neg' : ''} href="/invoices" />
        <Stat label="Owed on cars out" value={money(owingOutTotal)} tone={owingOutTotal > 0 ? 'neg' : ''} sub={`${owingOut.length} rental${owingOut.length === 1 ? '' : 's'} with a balance`} href="/rentals" />
      </div>

      <div class="grid g3 cards">
        <Card title={`Pick-ups due (${pickups.length})`}>
          <MovementList rows={pickups} empty="No pick-ups due today." when={(r) => (r.startDate.slice(0, 10) === today ? 'Today' : fmtDate(r.startDate))} />
        </Card>
        <Card title={`Returns due (${returns.length})`}>
          <MovementList rows={returns} empty="No returns due today." when={(r) => (r.endDate.slice(0, 10) === today ? 'Today' : fmtDate(r.endDate))} />
        </Card>
        <Card title="Next 7 days">
          <MovementList rows={upcoming} empty="No upcoming reservations." when={(r) => fmtDate(r.startDate)} />
        </Card>
      </div>

      <div class="grid g3 cards">
        <Card title={`Balances on rentals (${owing.length})`} flush>
          {owing.length ? (
            <div class="table-wrap"><table>
              <tbody>{owing.slice(0, 8).map(({ r, a }) => {
                const car = byId('cars', r.carId);
                return (
                  <tr class="clickable" onClick={() => (location.hash = `/rentals/${r.id}`)}>
                    <td><strong class="plate">{car?.plate}</strong> {r.number}<div class="muted sm">{byId('customers', r.customerId)?.name}</div></td>
                    <td><span class="muted sm">{r.status === 'reserved' ? 'reserved' : a.open ? 'out · open return' : `back ${fmtDate(r.endDate)}`}</span></td>
                    <td class="r"><strong>{money(a.balance)}</strong></td>
                  </tr>
                );
              })}</tbody>
            </table></div>
          ) : <Empty>No reserved or out rental owes money.</Empty>}
        </Card>
        <Card title={`Fleet alerts (${alerts.length})`} actions={<Link href="/maintenance">Maintenance</Link>}>
          {alerts.length ? (
            <ul class="attention">{alerts.map(({ c, a }) => <li><Link href={`/cars/${c.id}`}><strong class="plate">{c.plate}</strong> {c.make} {c.model}</Link> <Alerts list={a} /></li>)}</ul>
          ) : <p class="muted">All insurance, registration and services are up to date.</p>}
        </Card>
        <Card title="Unpaid invoices" actions={<Link href="/invoices">All invoices</Link>} flush>
          {unpaid.length ? (
            <div class="table-wrap"><table>
              <tbody>{unpaid.map(({ i, t }) => (
                <tr class="clickable" onClick={() => (location.hash = `/invoices/${i.id}`)}>
                  <td><strong>{i.number}</strong><div class="muted sm">{byId('customers', i.customerId)?.name}</div></td>
                  <td>{daysUntil(i.dueDate) < 0 ? <Badge status="overdue">due {fmtDate(i.dueDate)}</Badge> : <span class="muted sm">due {fmtDate(i.dueDate)}</span>}</td>
                  <td class="r"><strong>{money(t.balance)}</strong></td>
                </tr>
              ))}</tbody>
            </table></div>
          ) : <Empty>Nothing outstanding.</Empty>}
        </Card>
      </div>

      <div class="grid cards">
        <Card title={`Overpaid invoices — we owe customers (${overpaid.length})`} actions={overpaid.length ? <strong>{money(overpaidTotal)}</strong> : null} flush>
          {overpaid.length ? (
            <div class="table-wrap"><table>
              <thead><tr><th>Customer</th><th>Car</th><th>Invoice</th><th class="r">Total</th><th class="r">Paid</th><th class="r">We owe</th></tr></thead>
              <tbody>{overpaid.map(({ i, t }) => {
                const rental = rentalOf(i);
                const car = byId('cars', i.carId || rental?.carId);
                return (
                  <tr class="clickable" onClick={() => (location.hash = `/invoices/${i.id}`)}>
                    <td><strong>{byId('customers', i.customerId)?.name || '—'}</strong></td>
                    <td>{car ? <><strong class="plate">{car.plate}</strong> {car.make} {car.model}</> : <span class="muted">—</span>}</td>
                    <td>{i.number}{rental && <div class="muted sm">{rental.number}</div>}</td>
                    <td class="r">{money(t.total)}</td>
                    <td class="r">{money(t.paid)}</td>
                    <td class="r"><strong class="neg">{money(-t.balance)}</strong></td>
                  </tr>
                );
              })}</tbody>
            </table></div>
          ) : <Empty>No customer has paid more than their invoice.</Empty>}
        </Card>
      </div>

      {modal === 'rental' && <RentalForm onClose={() => setModal(null)} />}
      {modal === 'exp' && <ExpenseForm onClose={() => setModal(null)} />}
      {modal === 'maint' && <MaintenanceForm onClose={() => setModal(null)} />}
    </>
  );
}
