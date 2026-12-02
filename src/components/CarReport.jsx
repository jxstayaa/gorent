import { createPortal } from 'preact/compat';
import { Card, Stat, Link, Badge, Empty } from './ui.jsx';
import { money, moneyAmount, num, fmtDate, downloadFile, toCsv, todayStr } from '../util.js';
import { carReport, rentalDriven } from '../../shared/reporting.js';
import { invoiceTotals } from '../../shared/calc.js';
import { LBP_PER_USD, toUsd } from '../../shared/currency.js';
import { settings } from '../store.js';

const inPeriod = (value, from, to) => !!value && (!from || String(value).slice(0, 10) >= from) && (!to || String(value).slice(0, 10) <= to);
const label = (s) => (s ? String(s).replaceAll('_', ' ') : '—');
const lbp = (n) => moneyAmount(n, 'LBP');
const RATE_NOTE = `L.L converted at ${num(LBP_PER_USD)} L.L = 1 US$`;
/** One cost: L.L stays in L.L; when merged, its US$ value is shown beside it. */
const costOf = (amount, currency, merged) => (currency === 'LBP' ? `${lbp(amount)}${merged ? ` (≈ ${money(toUsd(amount, 'LBP'))})` : ''}` : money(amount));
/** The rental an invoice belongs to (null for damage paid by an outsider, fines or invoices made by hand). */
const rentalOfInvoice = (data, inv) => (data.rentals || []).find((r) => r.invoiceId === inv.id || (inv.rentalId && r.id === inv.rentalId)) || null;
/** What an invoice is for, in a few words. */
function invoiceFor(data, inv) {
  const r = rentalOfInvoice(data, inv);
  if (!r) return { r: null, text: 'Not a rental (damage, fine or added by hand)' };
  const from = fmtDate(r.startDate);
  const to = r.status === 'completed' ? fmtDate(r.returnDate) : r.openEnded ? 'open' : fmtDate(r.endDate);
  if (r.status === 'reserved') return { r, text: `Reservation, car goes out ${from}. Paid in advance; counts as revenue from that date`, reserved: true };
  if (r.status === 'cancelled') return { r, text: `Cancelled rental (${from})` };
  return { r, text: `${from} → ${to} · ${r.status === 'active' ? 'car out now' : 'returned'}` };
}

/** The figures to show: dollar-only when separate, L.L converted in when merged. */
const shownTotals = (report, merged) => (merged ? { ...report, ...report.merged } : report);

export function printCarPdf() {
  document.body.classList.add('printing-car');
  const done = () => {
    document.body.classList.remove('printing-car');
    window.removeEventListener('afterprint', done);
  };
  window.addEventListener('afterprint', done);
  window.print();
}

export function CarReport({ car, data, from, to, merged = false }) {
  const raw = carReport(data, car.id, from, to);
  const report = shownTotals(raw, merged);
  const customer = (id) => data.customers.find((c) => c.id === id)?.name || '—';
  const csv = (kind, header, rows) => downloadFile(`${car.plate}-${kind}-${todayStr()}.csv`, toCsv([header, ...rows]), 'text/csv');
  const exportInvoices = () => csv('invoices', ['Invoice', 'Rental', 'For', 'Date', 'Due', 'Customer', 'Net revenue', 'VAT', 'Total', 'Paid to date', 'Balance', 'Status'], report.invoices.map((i) => [i.number, invoiceFor(data, i).r?.number || '', invoiceFor(data, i).text, i.date, i.dueDate, customer(i.customerId), i.totals.taxable, i.totals.tax, i.totals.total, i.totals.paid, i.totals.balance, i.totals.status]));
  const exportPayments = () => csv('receipts', ['Date', 'Invoice', 'Customer', 'Method', 'Reference', 'Amount'], report.payments.map((p) => [p.date, p.invoiceNumber, customer(p.customerId), p.method, p.reference, p.amount]));
  const exportRentals = () => csv('rentals', ['Rental', 'Customer', 'Pick-up', 'Return', 'Status', 'Km out', 'Km in', 'Driven km', 'Driven m'], report.rentals.map((r) => [r.number, customer(r.customerId), fmtDate(r.startDate), fmtDate(r.returnDate || r.endDate), r.status, r.startMileage, r.endMileage, rentalDriven(r) ?? '', rentalDriven(r) == null ? '' : Math.round(rentalDriven(r) * 1000)]));
  const costs = [...report.maintenance.map((m) => ({ date: m.date, type: `Maintenance · ${m.type}`, description: m.description, vendor: m.vendor, amount: m.cost, currency: m.currency })), ...report.expenses.map((e) => ({ date: e.date, type: e.category, description: e.description, vendor: e.vendor, amount: e.amount, currency: e.currency }))].sort((a, b) => b.date.localeCompare(a.date));
  const exportCosts = () => csv('costs', ['Date', 'Type', 'Description', 'Vendor', 'Amount', 'Currency', ...(merged ? ['US$ value'] : [])], costs.map((c) => [c.date, c.type, c.description, c.vendor, c.amount, c.currency === 'LBP' ? 'L.L' : 'US$', ...(merged ? [Math.round(toUsd(c.amount, c.currency) * 100) / 100] : [])]));
  const lbpNote = !merged && raw.costsLbp ? ` · L.L costs not included: ${lbp(raw.costsLbp)}` : '';
  return <section class="car-report">
    <h2>{car.plate} · {car.make} {car.model} — detailed report <button class="btn sm no-print" onClick={printCarPdf}>Save PDF</button></h2>
    <p class="muted">{fmtDate(from) === '—' ? 'Start' : fmtDate(from)} → {to ? fmtDate(to) : 'Today'}. Rent counts in the period it is earned (per day, or per month for monthly rentals); other revenue and costs use document dates. Receipts use payment dates. Balances include payments recorded to date. General overhead is excluded. {merged ? `Costs in US$, ${RATE_NOTE}.` : 'US$ and L.L costs are kept separate.'}</p>
    <div class="stats">
      <Stat label="Net revenue" value={money(report.revenue)} sub={`${money(report.tax)} VAT invoiced`} />
      <Stat label="Receipts in period" value={money(report.collected)} />
      <Stat label="Balance on period invoices" value={money(report.balance)} />
      <Stat label={merged ? 'Direct costs (L.L merged)' : 'Direct costs (US$)'} value={money(report.costs)} sub={merged
        ? `${money(report.maintenanceCost)} maintenance · ${money(report.expenseCost)} expenses`
        : `${money(raw.maintenanceCost)}${raw.maintenanceLbp ? ` + ${lbp(raw.maintenanceLbp)}` : ''} maintenance · ${money(raw.expenseCost)}${raw.expenseLbp ? ` + ${lbp(raw.expenseLbp)}` : ''} expenses`} />
      {!merged && raw.costsLbp > 0 && <Stat label="Direct costs (L.L)" value={lbp(raw.costsLbp)} sub={`${lbp(raw.maintenanceLbp)} maintenance · ${lbp(raw.expenseLbp)} expenses`} />}
      <Stat label={merged ? 'Direct profit (L.L merged)' : 'Direct profit (US$)'} value={money(report.profit)} sub={`${report.margin}% margin${lbpNote}`} tone={report.profit < 0 ? 'neg' : 'pos'} />
      <Stat label="Days rented" value={num(report.billedDays)} sub={`${report.rentalCount} rental${report.rentalCount === 1 ? "" : "s"} · ${report.utilization}% utilization through today`} />
      <Stat label="Distance on returns in period" value={`${num(report.distance)} km`} sub={`${num(Math.round(report.distance * 1000))} m · ${report.returned} returns${report.unknownKm ? ` · ${report.unknownKm} without pick-up km, not counted` : ''}`} />
      <Stat label="Revenue / rented day" value={money(report.revenuePerDay)} sub={`${money(report.costPerKm)} cost / km on returns in period`} />
    </div>
    <Card title="Rental history (overlapping the period)" actions={<button class="btn sm" onClick={exportRentals}>Export rentals</button>} flush>
      {report.rentals.length ? <div class="table-wrap"><table>
        <thead><tr><th>Rental</th><th>Customer</th><th>Pick-up</th><th>Return</th><th>Status</th><th class="r">Odometer out / in</th><th class="r">Driven</th></tr></thead>
        <tbody>{report.rentals.map((r) => <tr>
          <td><Link href={`/rentals/${r.id}`}>{r.number}</Link></td><td>{customer(r.customerId)}</td>
          <td>{fmtDate(r.startDate)}</td><td>{r.openEnded && r.status !== 'completed' ? 'Open' : fmtDate(r.returnDate || r.endDate)}</td><td><Badge status={r.status} /></td>
          <td class="r">{r.startMileage == null ? '—' : num(r.startMileage)} / {r.endMileage == null ? '—' : num(r.endMileage)}</td>
          <td class="r">{rentalDriven(r) == null ? (r.endMileage != null && !(+r.startMileage > 0) ? <span class="muted" title="No odometer reading was entered at pick-up">— no km at pick-up</span> : '—') : `${num(rentalDriven(r))} km / ${num(Math.round(rentalDriven(r) * 1000))} m`}</td>
        </tr>)}</tbody>
      </table></div> : <Empty>No rentals in this period.</Empty>}
    </Card>
    <Card title="Invoices" actions={<button class="btn sm" onClick={exportInvoices}>Export invoices</button>} flush>
      {report.invoices.length ? <div class="table-wrap"><table>
        <thead><tr><th>Invoice</th><th>Rental</th><th>Date</th><th>Customer</th><th>Status</th><th class="r">Net</th><th class="r">VAT</th><th class="r">Total</th><th class="r">Paid to date</th><th class="r">Balance</th></tr></thead>
        <tbody>{report.invoices.map((i) => { const f = invoiceFor(data, i); return <tr><td><Link href={`/invoices/${i.id}`}>{i.number}</Link></td>
          <td>{f.r ? <Link href={`/rentals/${f.r.id}`}>{f.r.number}</Link> : '—'}<div class={`sm ${f.reserved ? 'amber-text' : 'muted'}`}>{f.text}</div></td><td>{fmtDate(i.date)}</td><td>{customer(i.customerId)}</td><td><Badge status={i.totals.status} /></td>
          <td class="r">{money(i.totals.taxable)}</td><td class="r">{money(i.totals.tax)}</td><td class="r">{money(i.totals.total)}</td><td class="r">{money(i.totals.paid)}</td><td class="r">{money(i.totals.balance)}</td></tr>; })}</tbody>
      </table></div> : <Empty>No invoices in this period.</Empty>}
    </Card>
    <Card title="Receipts in period" actions={<button class="btn sm" onClick={exportPayments}>Export receipts</button>} flush>
      {report.payments.length ? <div class="table-wrap"><table>
        <thead><tr><th>Date</th><th>Invoice</th><th>Customer</th><th>Method</th><th>Reference</th><th class="r">Amount</th></tr></thead>
        <tbody>{report.payments.map((p) => <tr><td>{fmtDate(p.date)}</td><td><Link href={`/invoices/${p.invoiceId}`}>{p.invoiceNumber}</Link></td><td>{customer(p.customerId)}</td><td>{p.method}</td><td>{p.reference || '—'}</td><td class="r">{money(p.amount)}</td></tr>)}</tbody>
      </table></div> : <Empty>No receipts in this period.</Empty>}
    </Card>
    <Card title="Maintenance & expense ledger" actions={<button class="btn sm" onClick={exportCosts}>Export costs</button>} flush>
      {costs.length ? <div class="table-wrap"><table>
        <thead><tr><th>Date</th><th>Type</th><th>Description</th><th>Vendor</th><th class="r">Cost</th></tr></thead>
        <tbody>{costs.map((c) => <tr><td>{fmtDate(c.date)}</td><td>{c.type}</td><td>{c.description || '—'}</td><td>{c.vendor || '—'}</td><td class="r">{costOf(c.amount, c.currency, merged)}</td></tr>)}</tbody>
        <tfoot>{merged
          ? <tr><th colspan="4">Total direct costs ({RATE_NOTE})</th><th class="r">{money(report.costs)}</th></tr>
          : <>
            <tr><th colspan="4">Total direct costs in US$</th><th class="r">{money(raw.costs)}</th></tr>
            {raw.costsLbp > 0 && <tr><th colspan="4">Total direct costs in L.L</th><th class="r">{lbp(raw.costsLbp)}</th></tr>}
          </>}</tfoot>
      </table></div> : <Empty>No costs in this period.</Empty>}
    </Card>
    {createPortal(<CarPdf car={car} data={data} from={from} to={to} report={report} raw={raw} merged={merged} />, document.body)}
  </section>;
}

function CarPdf({ car, data, from, to, report, raw, merged }) {
  const co = settings.value.company || {};
  const customer = (id) => data.customers.find((c) => c.id === id);
  const byDate = (a, b, key) => String(a[key] || '').localeCompare(String(b[key] || ''));
  const rentals = [...report.rentals].sort((a, b) => byDate(a, b, 'startDate'));
  const invoices = [
    ...report.invoices,
    ...data.invoices.filter((i) => i.carId === car.id && i.status === 'void' && inPeriod(i.date, from, to)).map((i) => ({ ...i, totals: invoiceTotals(i) })),
  ].sort((a, b) => byDate(a, b, 'date'));
  const payments = [...report.payments].sort((a, b) => byDate(a, b, 'date'));
  const jobs = data.maintenance.filter((m) => m.carId === car.id && inPeriod(m.date, from, to)).sort((a, b) => byDate(a, b, 'date'));
  const expenses = [...report.expenses].sort((a, b) => byDate(a, b, 'date'));
  const driven = rentalDriven;
  const fact = (name, value) => <div><dt>{name}</dt><dd>{value || '—'}</dd></div>;
  return (
    <article class="car-pdf">
      <header class="pdf-head">
        <div>
          <strong>{co.name || 'GoRent'}</strong>
          <p>{[co.address, co.phone, co.email, co.taxNumber && `Tax no. ${co.taxNumber}`].filter(Boolean).join(' · ') || 'Car report'}</p>
        </div>
        <div class="r">
          <h1>Car report</h1>
          <p>{fmtDate(from) === '—' ? 'From the start' : fmtDate(from)} → {to ? fmtDate(to) : 'today'}<br />Printed {fmtDate(todayStr())}</p>
        </div>
      </header>
      <h2>{car.plate} · {car.make} {car.model} {car.year || ''}</h2>
      <dl class="pdf-facts">
        {fact('Plate', car.plate)}
        {fact('Vehicle', `${car.make} ${car.model}`)}
        {fact('Year', car.year)}
        {fact('Color', car.color)}
        {fact('Category', car.category)}
        {fact('Transmission', car.transmission)}
        {fact('Fuel', car.fuel)}
        {fact('Seats', car.seats)}
        {fact('VIN', car.vin)}
        {fact('Status', label(car.status))}
        {fact('Odometer', car.mileage != null ? `${num(car.mileage)} km` : '')}
        {fact('Daily rate', money(car.dailyRate))}
        {fact('Weekly rate', car.weeklyRate ? money(car.weeklyRate) : '')}
        {fact('Monthly rate', car.monthlyRate ? money(car.monthlyRate) : '')}
        {fact('Deposit', money(car.deposit))}
        {fact('Purchased', [fmtDate(car.purchaseDate) === '—' ? '' : fmtDate(car.purchaseDate), car.purchasePrice ? money(car.purchasePrice) : ''].filter(Boolean).join(' · '))}
        {fact('Insurance until', fmtDate(car.insuranceExpiry) === '—' ? '' : fmtDate(car.insuranceExpiry))}
        {fact('Registration until', fmtDate(car.registrationExpiry) === '—' ? '' : fmtDate(car.registrationExpiry))}
        {fact('Next service', [fmtDate(car.nextServiceDate) === '—' ? '' : fmtDate(car.nextServiceDate), car.nextServiceKm ? `${num(car.nextServiceKm)} km` : ''].filter(Boolean).join(' · '))}
      </dl>
      {car.notes && <p class="pdf-note"><strong>Notes. </strong>{car.notes}</p>}

      <h2>Summary</h2>
      <p class="pdf-note">Revenue is before tax. Rent counts in the period it is earned: each rented day, or each 30-day month of a monthly rental, with the month in progress counted in full. Pre-payments for later months count when those months start. Receipts are payments received in the period. {merged ? `Profit uses completed maintenance and expenses, with ${RATE_NOTE}.` : 'Dollar profit uses completed maintenance and expenses in US$. Amounts in L.L are listed separately and are not added into the dollar profit.'} Void invoices are shown below and are not included in the totals.</p>
      <table class="pdf-table">
        <tbody>
          <tr><th>Net revenue</th><td>{money(report.revenue)}</td><th>VAT invoiced</th><td>{money(report.tax)}</td></tr>
          <tr><th>Receipts</th><td>{money(report.collected)}</td><th>Balance still due</th><td>{money(report.balance)}</td></tr>
          <tr><th>Maintenance (US$)</th><td>{money(raw.maintenanceCost)}</td><th>Maintenance (L.L)</th><td>{lbp(raw.maintenanceLbp)}</td></tr>
          <tr><th>Expenses (US$)</th><td>{money(raw.expenseCost)}</td><th>Expenses (L.L)</th><td>{lbp(raw.expenseLbp)}</td></tr>
          {merged && <tr><th>Total costs, L.L merged</th><td>{money(report.costs)}</td><th>Rate</th><td>{num(LBP_PER_USD)} L.L = 1 US$</td></tr>}
          <tr><th>Direct profit</th><td>{money(report.profit)}</td><th>Margin</th><td>{report.margin}%</td></tr>
          <tr><th>Days rented</th><td>{num(report.billedDays)}</td><th>Utilization</th><td>{report.utilization}%</td></tr>
          <tr><th>Distance on returns</th><td>{num(report.distance)} km</td><th>Returns</th><td>{report.returned}</td></tr>
          <tr><th>Revenue / rented day</th><td>{money(report.revenuePerDay)}</td><th>Cost / km</th><td>{money(report.costPerKm)}</td></tr>
        </tbody>
      </table>

      <h2>Rentals ({rentals.length})</h2>
      {rentals.length ? <table class="pdf-table">
        <thead><tr><th>Agreement</th><th>Status</th><th>Customer</th><th>Pick-up</th><th>Return</th><th>Rate</th><th class="r">Km out / in</th><th class="r">Driven</th></tr></thead>
        <tbody>{rentals.map((r) => {
          const c = customer(r.customerId);
          const km = driven(r);
          const extra = [
            r.pickupLocation && `Out: ${r.pickupLocation}`,
            r.returnLocation && `In: ${r.returnLocation}`,
            r.fuelOut && `Fuel out ${r.fuelOut}`,
            r.fuelIn && `Fuel in ${r.fuelIn}`,
            r.conditionOut && `Condition out: ${r.conditionOut}`,
            r.conditionIn && `Condition in: ${r.conditionIn}`,
            r.damageNotes && `Damage: ${r.damageNotes}`,
            r.additionalDriver && `Additional driver: ${r.additionalDriver}`,
            r.discount ? `Discount ${money(r.discount)}` : '',
            r.deposit ? `Deposit ${money(r.deposit)}${r.depositRefunded ? ' (refunded)' : ''}` : '',
            r.kmLimitPerDay ? `Km limit ${num(r.kmLimitPerDay)}/day` : '',
            r.extraKmRate ? `Extra km ${money(r.extraKmRate)}` : '',
            ...(r.extras || []).map((x) => `${x.name} ${money(x.price)}${x.perDay ? '/day' : ''}`),
            ...(r.extraCharges || []).map((x) => `${x.description} ${money(x.amount)}`),
            r.notes,
            r.cancelReason && `Cancelled: ${r.cancelReason}`,
          ].filter(Boolean).join(' · ');
          return <>
            <tr>
              <td>{r.number}</td>
              <td>{label(r.status)}</td>
              <td>{c?.name || '—'}{c?.phone && <div class="pdf-sub">{c.phone}</div>}{c?.idNumber && <div class="pdf-sub">ID {c.idNumber}</div>}</td>
              <td>{fmtDate(r.startDate)}</td>
              <td>{r.openEnded && !r.returnDate ? 'Open' : fmtDate(r.returnDate || r.endDate)}</td>
              <td>{r.rateMode === 'monthly' ? `${money(r.monthlyRate)} / month` : `${money(r.dailyRate)} / day`}</td>
              <td class="r">{r.startMileage == null ? '—' : num(r.startMileage)} / {r.endMileage == null ? '—' : num(r.endMileage)}</td>
              <td class="r">{km == null ? '—' : `${num(km)} km`}</td>
            </tr>
            {extra && <tr><td colspan="8" class="pdf-sub">{extra}</td></tr>}
          </>;
        })}</tbody>
      </table> : <p class="pdf-note">No rentals in this period.</p>}

      <h2>Invoices ({invoices.length})</h2>
      {invoices.length ? <table class="pdf-table">
        <thead><tr><th>Invoice</th><th>Rental</th><th>Date</th><th>Customer</th><th>Status</th><th class="r">Net</th><th class="r">VAT</th><th class="r">Total</th><th class="r">Paid</th><th class="r">Balance</th></tr></thead>
        <tbody>{invoices.map((i) => {
          const c = customer(i.customerId);
          const f = invoiceFor(data, i);
          return <>
            <tr>
              <td>{i.number}</td><td>{f.r?.number || '—'}<div class="pdf-sub">{f.text}</div></td><td>{fmtDate(i.date)}{i.dueDate && <div class="pdf-sub">Due {fmtDate(i.dueDate)}</div>}</td>
              <td>{c?.name || '—'}</td><td>{i.status === 'void' ? 'void' : label(i.totals.status)}</td>
              <td class="r">{money(i.totals.taxable)}</td><td class="r">{money(i.totals.tax)}</td><td class="r">{money(i.totals.total)}</td><td class="r">{money(i.totals.paid)}</td><td class="r">{money(i.totals.balance)}</td>
            </tr>
            {(i.items || []).map((line) => <tr><td colspan="10" class="pdf-sub">{line.description || 'Item'} · qty {num(line.qty)} · {money(line.unitPrice)} each · {money((+line.qty || 0) * (+line.unitPrice || 0))}</td></tr>)}
            {i.notes && <tr><td colspan="10" class="pdf-sub">Note: {i.notes}</td></tr>}
            {i.voidReason && <tr><td colspan="10" class="pdf-sub">Void: {i.voidReason}</td></tr>}
          </>;
        })}</tbody>
      </table> : <p class="pdf-note">No invoices in this period.</p>}

      <h2>Receipts ({payments.length})</h2>
      {payments.length ? <table class="pdf-table">
        <thead><tr><th>Date</th><th>Invoice</th><th>Customer</th><th>Method</th><th>Reference</th><th class="r">Amount</th></tr></thead>
        <tbody>{payments.map((p) => <tr><td>{fmtDate(p.date)}</td><td>{p.invoiceNumber}</td><td>{customer(p.customerId)?.name || '—'}</td><td>{p.method || '—'}</td><td>{p.reference || '—'}</td><td class="r">{money(p.amount)}</td></tr>)}</tbody>
      </table> : <p class="pdf-note">No receipts in this period.</p>}

      <h2>Maintenance ({jobs.length})</h2>
      {jobs.length ? <table class="pdf-table">
        <thead><tr><th>Date</th><th>Status</th><th>Type</th><th>Description</th><th>Vendor</th><th class="r">Km</th><th class="r">Cost</th></tr></thead>
        <tbody>{jobs.map((m) => <>
          <tr><td>{fmtDate(m.date)}</td><td>{label(m.status)}</td><td>{m.type}</td><td>{m.description || '—'}</td><td>{m.vendor || '—'}</td><td class="r">{m.mileage ? num(m.mileage) : '—'}</td><td class="r">{costOf(m.cost, m.currency, merged)}</td></tr>
          {(m.notes || m.nextServiceDate || m.nextServiceKm) && <tr><td colspan="7" class="pdf-sub">{[m.notes, m.nextServiceDate && `Next service ${fmtDate(m.nextServiceDate)}`, m.nextServiceKm && `Next service ${num(m.nextServiceKm)} km`].filter(Boolean).join(' · ')}</td></tr>}
        </>)}</tbody>
      </table> : <p class="pdf-note">No maintenance in this period.</p>}

      <h2>Expenses ({expenses.length})</h2>
      {expenses.length ? <table class="pdf-table">
        <thead><tr><th>Date</th><th>Category</th><th>Description</th><th>Vendor</th><th>Method</th><th>Reference</th><th class="r">Cost</th></tr></thead>
        <tbody>{expenses.map((e) => <tr><td>{fmtDate(e.date)}</td><td>{e.category}</td><td>{e.description || '—'}</td><td>{e.vendor || '—'}</td><td>{e.paymentMethod || '—'}</td><td>{e.reference || '—'}</td><td class="r">{costOf(e.amount, e.currency, merged)}</td></tr>)}</tbody>
      </table> : <p class="pdf-note">No expenses in this period.</p>}
    </article>
  );
}
