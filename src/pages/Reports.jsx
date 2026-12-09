import { CarReport, printCarPdf } from '../components/CarReport.jsx';
import { useState } from 'preact/hooks';
import { data, byId, settings } from '../store.js';
import { PageHeader, Card, DateRange, Link, Select } from '../components/ui.jsx';
import { money, moneyAmount, num, sortBy, inRange, downloadFile, toCsv, todayStr, fmtDate, localDate } from '../util.js';
import { lbpRate, toUsd } from '../../shared/currency.js';
import { revenueIn, revenueRows, collectedIn, maintenanceCostIn, expensesIn, carFinancials, invTotals, rentAccount } from '../finance.js';
import { agencyExpenses } from '../../shared/reporting.js';
import { round2 } from '../../shared/calc.js';

const lbp = (n) => moneyAmount(n, 'LBP');
const rateNote = () => `L.L converted at ${num(lbpRate())} L.L = 1 US$`;
const MODE_KEY = 'reports_currency';
const pct = (part, whole) => (whole ? Math.round((part / whole) * 100) : 0);

function compactMoney(n) {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: settings.value.currency || 'USD', notation: 'compact', maximumFractionDigits: 1 }).format(n);
  } catch {
    return money(n);
  }
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** Time from `from` to `to` as whole days, and as calendar months + days (17/11/2025 → 30/11/2026 = 12 months 13 days). */
function elapsed(from, to = new Date()) {
  const a = new Date(from), b = new Date(to);
  if (isNaN(a) || b < a) return { days: 0, label: '0 days' };
  const days = Math.floor((b - a) / 864e5);
  let months = (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth();
  const anchor = (m) => new Date(a.getFullYear(), a.getMonth() + m, a.getDate(), a.getHours(), a.getMinutes());
  if (anchor(months) > b) months -= 1;
  const rest = Math.floor((b - anchor(months)) / 864e5);
  const label = months > 0 ? `${plural(months, 'month')}${rest ? ` ${plural(rest, 'day')}` : ''}` : plural(days, 'day');
  return { days, months, label };
}

const ymd = (y, m, d) => `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

function months(from, to) {
  const out = [];
  const end = to ? new Date(to + 'T00:00') : new Date();
  let cur = from ? new Date(from + 'T00:00') : new Date(end.getFullYear(), end.getMonth() - 11, 1);
  cur = new Date(cur.getFullYear(), cur.getMonth(), 1);
  while (cur <= end && out.length < 36) {
    const y = cur.getFullYear(), m = cur.getMonth();
    out.push({ label: cur.toLocaleDateString(undefined, { month: 'short', year: '2-digit' }), from: ymd(y, m, 1), to: ymd(y, m, new Date(y, m + 1, 0).getDate()) });
    cur = new Date(y, m + 1, 1);
  }
  return out;
}

/** The period just before [from, to]: whole months shift by months, anything else by the same number of days. */
function previousRange(from, to) {
  if (!from || !to || from > to) return null;
  const a = new Date(`${from}T00:00`), b = new Date(`${to}T00:00`);
  const lastOfMonth = new Date(b.getFullYear(), b.getMonth() + 1, 0).getDate() === b.getDate();
  if (a.getDate() === 1 && lastOfMonth) {
    const n = (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth() + 1;
    return [localDate(new Date(a.getFullYear(), a.getMonth() - n, 1)), localDate(new Date(a.getFullYear(), a.getMonth(), 0))];
  }
  const days = Math.round((b - a) / 864e5) + 1;
  const end = new Date(a); end.setDate(end.getDate() - 1);
  const start = new Date(end); start.setDate(start.getDate() - days + 1);
  return [localDate(start), localDate(end)];
}

/** Change against the previous period. For costs, going up is bad. */
function Delta({ now, before, invert = false, range }) {
  if (before == null || !range) return null;
  if (Math.abs(before) < 0.005) return <span class="delta flat" title={`Previous period ${fmtDate(range[0])} – ${fmtDate(range[1])}: nothing recorded`}>new vs previous period</span>;
  const change = ((now - before) / Math.abs(before)) * 100;
  const flat = Math.abs(change) < 0.5;
  const good = invert ? change < 0 : change > 0;
  return (
    <span class={`delta ${flat ? 'flat' : good ? 'up' : 'down'}`} title={`Previous period ${fmtDate(range[0])} – ${fmtDate(range[1])}: ${money(before)}`}>
      {flat ? '■' : change > 0 ? '▲' : '▼'} {Math.abs(change).toFixed(change && Math.abs(change) < 10 ? 1 : 0)}% <span class="muted">vs previous period</span>
    </span>
  );
}

function Kpi({ label, value, alt, sub, tone = '', delta, hero }) {
  return (
    <div class={`kpi ${tone} ${hero ? 'hero' : ''}`}>
      <span class="kpi-label">{label}</span>
      <strong class="kpi-value">{value}</strong>
      {alt && <span class="kpi-alt">{alt}</span>}
      {delta}
      {sub && <span class="kpi-sub">{sub}</span>}
    </div>
  );
}

/** A dollar amount with its L.L part on a second line, kept apart. */
function Split({ usd, lbpAmount, sign = '' }) {
  return <>{sign}{money(usd)}{lbpAmount > 0 && <div class="alt-amount">{sign || '+ '}{lbp(lbpAmount)}</div>}</>;
}

function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const step = [1, 2, 2.5, 5, 10].find((s) => s * p * 4 >= v) * p;
  return step * 4;
}

function MonthlyChart({ rows, merged }) {
  const top = niceMax(Math.max(...rows.flatMap((r) => [r.revenue, r.costs]), 0));
  const ticks = [0, 1, 2, 3, 4].map((i) => (top / 4) * i);
  const h = (v) => `${Math.max(0, (v / top) * 100)}%`;
  const empty = rows.every((r) => !r.revenue && !r.costs);
  return (
    <div class="rchart">
      <div class="rchart-legend">
        <span><i class="sw rev" /> Revenue (net)</span>
        <span><i class="sw cost" /> Costs</span>
        <span class="muted">{merged ? `L.L included, ${rateNote()}` : 'US$ costs only. L.L costs are not drawn.'}</span>
      </div>
      <div class="rchart-body">
        <div class="rchart-y">{ticks.map((t) => <span style={{ bottom: h(t) }}>{compactMoney(t)}</span>)}</div>
        <div class="rchart-plot">
          {ticks.map((t) => <div class="rchart-grid" style={{ bottom: h(t) }} />)}
          {empty && <div class="rchart-empty">No revenue or costs in this period</div>}
          <div class="rchart-cols" style={{ '--n': rows.length }}>
            {rows.map((r) => {
              const profit = r.revenue - r.costs;
              return (
                <div class="rchart-col" tabIndex={0} aria-label={`${r.label}: revenue ${money(r.revenue)}, costs ${money(r.costs)}, profit ${money(profit)}`}>
                  <span class="b rev" style={{ height: h(r.revenue) }} />
                  <span class="b cost" style={{ height: h(r.costs) }} />
                  <div class="rchart-tip">
                    <strong>{r.label}</strong>
                    <span><i class="sw rev" /> Revenue <b>{money(r.revenue)}</b></span>
                    <span><i class="sw cost" /> Costs <b>{money(r.costs)}</b></span>
                    <span class={profit < 0 ? 'neg' : 'pos'}>Profit <b>{money(profit)}</b></span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div class="rchart-x" style={{ '--n': rows.length }}>{rows.map((r) => <span>{r.label}</span>)}</div>
    </div>
  );
}

function ShareBars({ rows, format, total, linkOf }) {
  const max = rows[0]?.[1] || 1;
  return (
    <ol class="share-list">
      {rows.map(([k, v], i) => (
        <li>
          <span class="share-rank">{i + 1}</span>
          <span class="share-label">{linkOf ? linkOf(k) : k}</span>
          <span class="share-val">{format(v)}<span class="share-pct">{pct(v, total)}%</span></span>
          <span class="share-bar"><span style={{ width: `${(v / max) * 100}%` }} /></span>
        </li>
      ))}
    </ol>
  );
}

const COLUMNS = [
  ['car', 'Car', (x) => x.c.plate],
  ['rentals', 'Rentals', (x) => x.rentals],
  ['days', 'Days', (x) => x.days],
  ['utilization', 'Utilization', (x) => x.utilization],
  ['revenue', 'Revenue', (x) => x.revenue],
  ['maintenance', 'Maintenance', (x) => x.maintenance],
  ['expenses', 'Expenses', (x) => x.expenses],
  ['profit', 'Profit', (x) => x.profit],
  ['margin', 'Margin', (x) => (x.revenue ? x.margin : -Infinity)],
];

export function Reports() {
  const y = new Date().getFullYear();
  const [range, setRange] = useState([`${y}-01-01`, `${y}-12-31`]);
  const [carId, setCarId] = useState('');
  const [sort, setSort] = useState({ key: 'profit', dir: -1 });
  const [mode, setModeState] = useState(() => (localStorage.getItem(MODE_KEY) === 'merged' ? 'merged' : 'separate'));
  const setMode = (m) => { localStorage.setItem(MODE_KEY, m); setModeState(m); };
  const merged = mode === 'merged';
  const cur = merged ? 'merged' : 'USD';
  const [from, to] = range;
  const d = data.value;
  const company = settings.value.company?.name || 'GoRent';
  const matchesCar = (row) => !carId || row.carId === carId;
  const selectedCar = d.cars.find((c) => c.id === carId);
  const badRange = from && to && from > to;

  const totalsFor = (lo, hi) => {
    const revenue = revenueIn(lo, hi, matchesCar);
    const maint = maintenanceCostIn(lo, hi, matchesCar, cur);
    const exp = expensesIn(lo, hi, matchesCar, cur);
    return { revenue, maint, exp, costs: maint + exp, profit: revenue - maint - exp };
  };
  const now = totalsFor(from, to);
  const prevRange = previousRange(from, to);
  const prev = prevRange && totalsFor(...prevRange);
  const { revenue, maint, exp, costs, profit } = now;
  const collected = collectedIn(from, to, matchesCar);
  const periodInvoices = d.invoices.filter((i) => matchesCar(i) && i.status !== 'void' && inRange(i.date, from, to));
  const tax = periodInvoices.reduce((s, i) => s + invTotals(i).tax, 0);
  const owed = periodInvoices.reduce((s, i) => s + Math.max(0, invTotals(i).balance), 0);
  const maintLbp = maintenanceCostIn(from, to, matchesCar, 'LBP');
  const expLbp = expensesIn(from, to, matchesCar, 'LBP');
  const costsLbp = maintLbp + expLbp;
  const margin = revenue ? (profit / revenue) * 100 : null;

  const monthly = months(from, to).map((m) => {
    const lo = from && from > m.from ? from : m.from;
    const hi = to && to < m.to ? to : m.to;
    return { ...m, revenue: revenueIn(lo, hi, matchesCar), costs: maintenanceCostIn(lo, hi, matchesCar, cur) + expensesIn(lo, hi, matchesCar, cur) };
  });

  // Cars out right now: how long since pick-up, the booked return, what they paid and what they still owe.
  const today = todayStr();
  const outNow = sortBy(d.rentals.filter((r) => r.status === 'active' && matchesCar(r)).map((r) => {
    const open = r.openEnded || !r.endDate || String(r.endDate).startsWith('9999');
    const out = elapsed(r.startDate);
    const daysLeft = open ? null : Math.round((new Date(`${String(r.endDate).slice(0, 10)}T00:00`) - new Date(`${today}T00:00`)) / 864e5);
    return { r, car: byId('cars', r.carId), customer: byId('customers', r.customerId), out, open, daysLeft, account: rentAccount(r) };
  }), (x) => x.out.days, -1);

  const perCarRows = d.cars.filter((c) => !carId || c.id === carId).map((c) => {
    const fin = carFinancials(c, from, to);
    const shown = merged ? { ...fin, ...fin.merged, maintenance: fin.merged.maintenanceCost, expenses: fin.merged.expenseCost } : fin;
    return { c, ...shown, report: fin, days: fin.billedDays, rentals: fin.rentalCount };
  });
  const sortFn = COLUMNS.find(([k]) => k === sort.key)[2];
  const perCar = sortBy(perCarRows, sortFn, sort.dir);
  const sum = (fn) => perCar.reduce((s, x) => s + (+fn(x) || 0), 0);
  const fleet = {
    rentals: sum((x) => x.rentals), days: sum((x) => x.days), revenue: sum((x) => x.revenue), maintenance: sum((x) => x.maintenance), expenses: sum((x) => x.expenses), profit: sum((x) => x.profit),
    maintenanceLbp: sum((x) => x.maintenanceLbp), expenseLbp: sum((x) => x.expenseLbp), costsLbp: sum((x) => x.costsLbp),
  };
  const general = carId ? 0 : expensesIn(from, to, (e) => !e.carId, cur);
  const generalLbp = carId || merged ? 0 : expensesIn(from, to, (e) => !e.carId, 'LBP');
  const unassignedRevenue = carId ? 0 : revenueIn(from, to, (i) => !i.carId);
  const sortHead = (key, label, right = true) => (
    <th class={`${right ? 'r' : ''} sortable ${sort.key === key ? 'sorted' : ''}`} aria-sort={sort.key === key ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none'}>
      <button type="button" onClick={() => setSort({ key, dir: sort.key === key ? -sort.dir : key === 'car' ? 1 : -1 })}>
        {label}<span class="sort-ind">{sort.key === key ? (sort.dir > 0 ? '↑' : '↓') : '↕'}</span>
      </button>
    </th>
  );

  // Cost categories: one US$ list when merged, otherwise a US$ list and a separate L.L list.
  const byCat = { USD: {}, LBP: {} };
  const addCat = (key, amount, currency) => {
    const bucket = merged || currency !== 'LBP' ? byCat.USD : byCat.LBP;
    bucket[key] = (bucket[key] || 0) + (merged ? toUsd(amount, currency) : +amount || 0);
  };
  for (const e of [...d.expenses, ...agencyExpenses(d.documents)]) if (!e.initialCost && matchesCar(e) && inRange(e.date, from, to)) addCat(e.category, e.amount, e.currency);
  for (const m of d.maintenance) if (matchesCar(m) && m.status === 'completed' && inRange(m.date, from, to)) addCat(`Maintenance · ${m.type}`, m.cost, m.currency);
  const sortCats = (o) => Object.entries(o).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const cats = sortCats(byCat.USD);
  const catsLbp = sortCats(byCat.LBP);
  const total = (rows) => rows.reduce((s, [, v]) => s + v, 0);

  // Employees: only accounts that were closed in the period count here. What is still open stays on the Employees page.
  const pair = (a) => (merged ? money(round2((a?.USD || 0) + toUsd(a?.LBP || 0, 'LBP'))) : [(a?.USD || !a?.LBP) && money(a?.USD || 0), a?.LBP && lbp(a.LBP)].filter(Boolean).join(' · '));
  const addPair = (x, y) => ({ USD: round2((x.USD || 0) + (y?.USD || 0)), LBP: round2((x.LBP || 0) + (y?.LBP || 0)) });
  const closedByEmployee = new Map();
  for (const st of d.staffSettlements || []) {
    if (!inRange(localDate(new Date(st.closedAt)), from, to)) continue;
    const row = closedByEmployee.get(st.person) || { person: st.person, closings: 0, collected: { USD: 0, LBP: 0 }, paid: { USD: 0, LBP: 0 }, last: '' };
    row.closings += 1;
    row.collected = addPair(row.collected, st.collected);
    row.paid = addPair(row.paid, st.paid);
    if (st.closedAt > row.last) row.last = st.closedAt;
    closedByEmployee.set(st.person, row);
  }
  const employeeRows = sortBy([...closedByEmployee.values()], (x) => x.person);
  const employeeTotal = employeeRows.reduce((t, x) => ({ collected: addPair(t.collected, x.collected), paid: addPair(t.paid, x.paid) }), { collected: { USD: 0, LBP: 0 }, paid: { USD: 0, LBP: 0 } });

  const custRev = {};
  for (const x of revenueRows(from, to)) if (matchesCar(x) && x.customerId) custRev[x.customerId] = (custRev[x.customerId] || 0) + x.amount;
  const topCust = Object.entries(custRev).sort((a, b) => b[1] - a[1]).slice(0, 10);

  const exportCars = () => downloadFile(`car-profitability-${todayStr()}.csv`, toCsv(merged ? [
    [`Period ${from || 'start'} to ${to || 'today'}`, `Costs in US$, ${rateNote()}`],
    ['Plate', 'Car', 'Rentals', 'Days rented', 'Utilization %', 'Revenue US$', 'Maintenance US$ (incl. L.L)', 'Expenses US$ (incl. L.L)', 'Profit US$', 'Receipts in period US$', 'Balance on period invoices US$', 'Driven km on returns', 'Margin %'],
    ...perCar.map((x) => [x.c.plate, `${x.c.make} ${x.c.model}`, x.rentals, x.days, x.utilization, x.revenue, x.maintenance, x.expenses, x.profit, x.report.collected, x.report.balance, x.report.distance, x.margin]),
  ] : [
    [`Period ${from || 'start'} to ${to || 'today'}`, 'US$ and L.L kept separate'],
    ['Plate', 'Car', 'Rentals', 'Days rented', 'Utilization %', 'Revenue US$', 'Maintenance US$', 'Maintenance L.L', 'Expenses US$', 'Expenses L.L', 'Profit US$ (L.L costs not included)', 'Receipts in period US$', 'Balance on period invoices US$', 'Driven km on returns', 'Margin %'],
    ...perCar.map((x) => [x.c.plate, `${x.c.make} ${x.c.model}`, x.rentals, x.days, x.utilization, x.revenue, x.maintenance, x.maintenanceLbp, x.expenses, x.expenseLbp, x.profit, x.report.collected, x.report.balance, x.report.distance, x.margin]),
  ]), 'text/csv');

  const periodText = `${from ? fmtDate(from) : 'Start'} – ${to ? fmtDate(to) : 'Today'}`;
  const scopeText = selectedCar ? `${selectedCar.plate} · ${selectedCar.make} ${selectedCar.model}` : `All cars (${d.cars.length})`;
  const showLbp = !merged && costsLbp > 0;

  return (
    <div class="report-page">
      <PageHeader title="Financial report" sub="Profit and loss, car profitability and where the money goes. Revenue is net of VAT. Rent counts in the period it is earned: each rented day, or each month of a monthly rental.">
        <button class="btn" onClick={exportCars}>Export CSV</button>
        {selectedCar && <button class="btn" onClick={printCarPdf}>Car PDF</button>}
        <button class="btn primary" onClick={() => window.print()}>Print report</button>
      </PageHeader>

      <section class="report-filters no-print" aria-label="Report filters">
        <div class="rf-group">
          <span class="rf-label">Car</span>
          <Select aria-label="Report car" placeholder="All cars" options={sortBy(d.cars, (c) => c.plate).map((c) => ({ value: c.id, label: `${c.plate} · ${c.make} ${c.model}` }))} value={carId} onChange={(e) => setCarId(e.currentTarget.value)} />
        </div>
        <div class="rf-group rf-grow">
          <span class="rf-label">Period</span>
          <DateRange from={from} to={to} onChange={(a, b) => setRange([a, b])} />
        </div>
        <div class="rf-group">
          <span class="rf-label">Currency</span>
          <div class="seg" role="radiogroup" aria-label="Report currency">
            <button type="button" role="radio" aria-checked={!merged} class={!merged ? 'active' : ''} onClick={() => setMode('separate')}>US$ and L.L separate</button>
            <button type="button" role="radio" aria-checked={merged} class={merged ? 'active' : ''} onClick={() => setMode('merged')} title={rateNote()}>Merged in US$</button>
          </div>
          <span class="rf-hint">{num(lbpRate())} L.L = 1 US$</span>
        </div>
      </section>

      <header class="report-meta">
        <div class="print-only report-brand"><strong>{company}</strong> · Financial report</div>
        <span><b>Period</b> {periodText}</span>
        <span><b>Scope</b> {scopeText}{selectedCar && <button class="link-btn no-print" onClick={() => setCarId('')}>Show all cars</button>}</span>
        <span><b>Currency</b> {merged ? `US$ (${rateNote()})` : 'US$, with L.L shown separately'}</span>
        <span class="print-only"><b>Printed</b> {fmtDate(todayStr())}</span>
      </header>
      {badRange && <p class="notice">The start date must be on or before the end date.</p>}

      <div class="stats kpis">
        <Kpi label="Revenue (net of VAT)" value={money(revenue)} delta={<Delta now={revenue} before={prev?.revenue} range={prevRange} />} sub={`${periodInvoices.length} invoice${periodInvoices.length === 1 ? '' : 's'}`} />
        <Kpi label="Total costs" value={money(costs)} alt={showLbp ? `+ ${lbp(costsLbp)}` : ''} delta={<Delta now={costs} before={prev?.costs} invert range={prevRange} />}
          sub={`${money(maint)} maintenance · ${money(exp)} expenses`} />
        <Kpi hero label={merged ? 'Net profit (L.L merged)' : 'Net profit in US$'} value={money(profit)} tone={profit >= 0 ? 'pos' : 'neg'}
          alt={showLbp ? `− ${lbp(costsLbp)} in L.L costs` : ''} delta={<Delta now={profit} before={prev?.profit} range={prevRange} />}
          sub={margin == null ? 'No revenue in this period' : `${margin.toFixed(1)}% margin`} />
        <Kpi label="Collected" value={money(collected)} sub={owed > 0.004 ? `${money(owed)} still owed on period invoices` : 'Period invoices fully paid'} tone={owed > 0.004 ? 'warn' : ''} />
        <Kpi label="VAT invoiced" value={money(tax)} sub="Owed to the tax authority" />
      </div>

      <div class="report-top">
        <Card title="Monthly revenue and costs" class="report-chart"><MonthlyChart rows={monthly} merged={merged} /></Card>
        <Card title="Profit and loss" class="pnl" flush>
          <table>
            <thead><tr><th /><th class="r">US$</th>{showLbp && <th class="r">L.L</th>}</tr></thead>
            <tbody>
              <tr><td>Revenue (net of VAT)</td><td class="r">{money(revenue)}</td>{showLbp && <td class="r muted">—</td>}</tr>
              <tr><td class="indent">Maintenance</td><td class="r">−{money(maint)}</td>{showLbp && <td class="r">{maintLbp ? `−${lbp(maintLbp)}` : '—'}</td>}</tr>
              <tr><td class="indent">Other expenses</td><td class="r">−{money(exp)}</td>{showLbp && <td class="r">{expLbp ? `−${lbp(expLbp)}` : '—'}</td>}</tr>
              <tr class="pnl-sub"><td>Total costs</td><td class="r">−{money(costs)}</td>{showLbp && <td class="r">−{lbp(costsLbp)}</td>}</tr>
              <tr class="pnl-total"><td>Net profit</td><td class={`r ${profit < 0 ? 'neg' : 'pos'}`}>{money(profit)}</td>{showLbp && <td class="r neg">−{lbp(costsLbp)}</td>}</tr>
              <tr><td class="muted">Margin</td><td class="r muted">{margin == null ? '—' : `${margin.toFixed(1)}%`}</td>{showLbp && <td />}</tr>
            </tbody>
            <tbody class="pnl-cash">
              <tr><td>Collected in period</td><td class="r">{money(collected)}</td>{showLbp && <td />}</tr>
              <tr><td>Still owed on period invoices</td><td class="r">{money(owed)}</td>{showLbp && <td />}</tr>
              <tr><td>VAT invoiced</td><td class="r">{money(tax)}</td>{showLbp && <td />}</tr>
            </tbody>
          </table>
          <p class="pnl-note">{merged
            ? (costsLbp ? `Costs include ${lbp(costsLbp)} converted at ${num(lbpRate())} L.L = 1 US$ (${money(costs - maintenanceCostIn(from, to, matchesCar, 'USD') - expensesIn(from, to, matchesCar, 'USD'))}).` : 'No L.L costs in this period.')
            : showLbp ? 'L.L costs are listed apart and are not subtracted from the US$ profit. Switch the currency to "Merged in US$" to include them.' : 'No L.L costs in this period.'}</p>
        </Card>
      </div>

      <Card title={selectedCar ? 'Car profitability' : `Profitability by car (${perCar.length})`} actions={<span class="muted sm no-print">Click a column to sort</span>} flush class="car-table">
        <div class="table-wrap"><table>
          <thead><tr>
            {sortHead('car', 'Car', false)}{sortHead('rentals', 'Rentals')}{sortHead('days', 'Days')}{sortHead('utilization', 'Utilization')}
            {sortHead('revenue', 'Revenue')}{sortHead('maintenance', 'Maintenance')}{sortHead('expenses', 'Expenses')}{sortHead('profit', 'Profit')}{sortHead('margin', 'Margin')}
            <th class="no-print" />
          </tr></thead>
          <tbody>
            {perCar.map((x) => (
              <tr class={x.c.id === carId ? 'selected' : ''}>
                <td><Link href={`/cars/${x.c.id}`}><strong class="plate">{x.c.plate}</strong></Link><div class="muted sm">{x.c.make} {x.c.model}</div></td>
                <td class="r">{x.rentals}</td><td class="r">{num(x.days)}</td>
                <td class="r"><span class="meter"><span style={{ width: `${x.utilization}%` }} /></span>{x.utilization}%</td>
                <td class="r">{money(x.revenue)}</td>
                <td class="r"><Split usd={x.maintenance} lbpAmount={merged ? 0 : x.maintenanceLbp} /></td>
                <td class="r"><Split usd={x.expenses} lbpAmount={merged ? 0 : x.expenseLbp} /></td>
                <td class={`r ${x.profit < 0 ? 'neg' : 'pos'}`}><strong>{money(x.profit)}</strong>{!merged && x.costsLbp > 0 && <div class="alt-amount neg">−{lbp(x.costsLbp)}</div>}</td>
                <td class={`r ${x.revenue && x.margin < 0 ? 'neg' : ''}`}>{x.revenue ? `${Math.round(x.margin)}%` : '—'}</td>
                <td class="r no-print">{x.c.id !== carId && <button class="btn sm ghost" onClick={() => setCarId(x.c.id)}>Details →</button>}</td>
              </tr>
            ))}
            {!perCar.length && <tr><td colspan="10" class="empty">No cars to report on.</td></tr>}
          </tbody>
          {!selectedCar && perCar.length > 0 && <tfoot>
            <tr class="foot-sub"><td>All cars</td><td class="r">{fleet.rentals}</td><td class="r">{num(fleet.days)}</td><td />
              <td class="r">{money(fleet.revenue)}</td>
              <td class="r"><Split usd={fleet.maintenance} lbpAmount={merged ? 0 : fleet.maintenanceLbp} /></td>
              <td class="r"><Split usd={fleet.expenses} lbpAmount={merged ? 0 : fleet.expenseLbp} /></td>
              <td class="r">{money(fleet.profit)}{!merged && fleet.costsLbp > 0 && <div class="alt-amount">−{lbp(fleet.costsLbp)}</div>}</td><td /><td class="no-print" /></tr>
            {unassignedRevenue > 0.004 && <tr class="foot-line"><td colspan="4">Revenue on invoices not linked to a car</td><td class="r">{money(unassignedRevenue)}</td><td /><td /><td class="r">{money(unassignedRevenue)}</td><td /><td class="no-print" /></tr>}
            <tr class="foot-line"><td colspan="6">General overhead (expenses not linked to a car)</td><td class="r"><Split usd={general} lbpAmount={generalLbp} /></td><td class="r neg">−{money(general)}{generalLbp > 0 && <div class="alt-amount">−{lbp(generalLbp)}</div>}</td><td /><td class="no-print" /></tr>
            <tr class="foot-total"><td colspan="7">Net profit{merged ? ' (L.L merged)' : ' in US$'}</td><td class={`r ${profit < 0 ? 'neg' : 'pos'}`}>{money(profit)}{showLbp && <div class="alt-amount neg">−{lbp(costsLbp)}</div>}</td><td class="r">{margin == null ? '—' : `${Math.round(margin)}%`}</td><td class="no-print" /></tr>
          </tfoot>}
        </table></div>
      </Card>

      <Card title={`Cars out now (${outNow.length})`} actions={<span class="muted sm">From pick-up until today, {fmtDate(today)}</span>} flush class="car-table out-now">
        {outNow.length ? <div class="table-wrap"><table>
          <thead><tr><th>Customer</th><th>Car</th><th>Rental</th><th>Picked up</th><th class="r">Had it for</th><th>Booked return</th><th class="r">Time left</th><th class="r">Paid</th><th class="r">Balance</th></tr></thead>
          <tbody>{outNow.map((x) => {
            return <tr>
              <td>{x.customer ? <Link href={`/customers/${x.customer.id}`}>{x.customer.name}</Link> : '—'}</td>
              <td><Link href={`/cars/${x.r.carId}`}><strong class="plate">{x.car?.plate || '—'}</strong></Link><div class="muted sm">{x.car ? `${x.car.make} ${x.car.model}` : ''}</div></td>
              <td><Link href={`/rentals/${x.r.id}`}>{x.r.number}</Link><div class="muted sm">{x.r.rateMode === 'monthly' ? 'Monthly' : 'Daily'}</div></td>
              <td>{fmtDate(x.r.startDate)}</td>
              <td class="r"><strong>{plural(x.out.days, 'day')}</strong>{x.out.months > 0 && <div class="alt-amount">{x.out.label}</div>}</td>
              <td>{x.open ? <span class="muted">Open, no return date</span> : fmtDate(x.r.endDate)}</td>
              <td class={`r ${x.daysLeft != null && x.daysLeft < 0 ? 'neg' : ''}`}>{x.daysLeft == null ? '—' : x.daysLeft < 0 ? `${plural(-x.daysLeft, 'day')} overdue` : x.daysLeft === 0 ? 'Due today' : `${plural(x.daysLeft, 'day')} left`}</td>
              <td class="r">{money(x.account.paid)}</td>
              <td class={`r ${x.account.balance > 0.004 ? 'neg' : ''}`}>{money(x.account.balance)}</td>
            </tr>;
          })}</tbody>
        </table></div> : <p class="empty">No cars are out right now.</p>}
      </Card>

      {selectedCar && <CarReport car={selectedCar} data={d} from={from} to={to} merged={merged} />}

      <div class="grid g2 cards">
        <Card title="Where the money goes">
          {cats.length || catsLbp.length ? <>
            {catsLbp.length > 0 && cats.length > 0 && <h4 class="share-head">In US$ <span>{money(total(cats))}</span></h4>}
            {cats.length > 0 && <ShareBars rows={cats} format={money} total={total(cats)} />}
            {catsLbp.length > 0 && <><h4 class="share-head">In L.L <span>{lbp(total(catsLbp))}</span></h4><ShareBars rows={catsLbp} format={lbp} total={total(catsLbp)} /></>}
            {merged && <p class="muted sm">{rateNote()}</p>}
          </> : <p class="empty">No costs in this period.</p>}
        </Card>
        <Card title="Top customers by revenue">
          {topCust.length
            ? <ShareBars rows={topCust} format={money} total={revenue} linkOf={(id) => <Link href={`/customers/${id}`}>{byId('customers', id)?.name || '—'}</Link>} />
            : <p class="empty">No revenue in this period.</p>}
        </Card>
      </div>
      {!selectedCar && (
        <Card title="Employees · closed accounts" actions={<span class="muted sm">Accounts closed in this period. Open amounts are on the <Link href="/employees">Employees</Link> page.</span>} flush class="car-table">
          {employeeRows.length ? <div class="table-wrap"><table>
            <thead><tr><th>Employee</th><th class="r">Accounts closed</th><th class="r">Collected from customers</th><th class="r">Paid from pocket</th><th>Last closed</th></tr></thead>
            <tbody>{employeeRows.map((x) => (
              <tr>
                <td><Link href={`/employees/${encodeURIComponent(x.person)}`}>{x.person}</Link></td>
                <td class="r">{x.closings}</td>
                <td class="r nowrap">{pair(x.collected)}</td>
                <td class="r nowrap">{pair(x.paid)}</td>
                <td class="nowrap">{fmtDate(x.last)}</td>
              </tr>
            ))}</tbody>
            {employeeRows.length > 1 && <tfoot><tr><th>Total</th><th /><th class="r nowrap">{pair(employeeTotal.collected)}</th><th class="r nowrap">{pair(employeeTotal.paid)}</th><th /></tr></tfoot>}
          </table></div> : <p class="empty">No employee account was closed in this period.</p>}
        </Card>
      )}
      <p class="print-only report-foot">{company} · {periodText} · Revenue net of VAT, rent counted when earned · {merged ? rateNote() : 'US$ and L.L kept separate'}</p>
    </div>
  );
}
