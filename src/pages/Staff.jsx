import { useState, useEffect } from 'preact/hooks';
import { api } from '../api.js';
import { data, byId, settings, isAdmin, act } from '../store.js';
import { PageHeader, Card, Empty, Link, Stat, Tabs, DateRange, Search, Badge, Field, Select, FormModal, useForm } from '../components/ui.jsx';
import { DateTimeInput } from '../components/DateTimeInput.jsx';
import { StaffPeriodReport } from '../components/StaffReport.jsx';
import { moneyAmount, money, num, fmtDate, fmtDateTime, todayStr, nowLocal, downloadFile, toCsv, inRange, matches } from '../util.js';
import { LBP_PER_USD, toUsd } from '../../shared/currency.js';
import { round2, rentalSegments } from '../../shared/calc.js';
import { staffPayments, staffCollections, groupPayments, paymentTotals, missingDetails, collectionFlags, entryDelayHours, staffMember, weekOf, monthOf } from '../../shared/staff.js';

const KIND = {
  expense: { label: 'Expense', href: '/expenses' },
  maintenance: { label: 'Maintenance', href: '/maintenance' },
  agency: { label: 'Agency paper', href: '/agency' },
};
const MODE_KEY = 'staff_currency';
const RATE_NOTE = `L.L converted at ${num(LBP_PER_USD)} L.L = 1 US$`;

/** "$1,200.00 · 50,000 L.L": only the currencies that are not zero (US$ shown when both are zero). */
export function bothCurrencies(amounts) {
  const usd = amounts?.USD || 0;
  const lbp = amounts?.LBP || 0;
  return [(usd || !lbp) && moneyAmount(usd, 'USD'), lbp && moneyAmount(lbp, 'LBP')].filter(Boolean).join(' · ');
}

/** Employees to pick from (an old name already on the record stays in the list). */
const hasEmployees = () => !!data.value?.employees?.length;
const staffNames = (current) => {
  const names = (data.value?.employees || []).map((p) => p.name);
  if (current && !names.includes(current)) names.push(current);
  return names;
};

/** "Paid by" for a cost form bound to `f`: the company, or a staff member (out of his own pocket). */
const CUSTOMER = '@customer';

/** Rentals of this car that can take a cost: out now first, then the most recent returns. */
export function carRentals(carId) {
  if (!carId) return [];
  return (data.value?.rentals || [])
    .filter((r) => (r.status === 'active' || r.status === 'completed') && rentalSegments(r).some((s) => s.carId === carId))
    .sort((a, b) => (a.status === 'active' ? 0 : 1) - (b.status === 'active' ? 0 : 1) || String(b.startDate).localeCompare(String(a.startDate)));
}
const rentalOption = (r) => `${r.number} · ${byId('customers', r.customerId)?.name || '—'} · ${fmtDate(r.startDate)} → ${r.status === 'active' ? 'still out' : fmtDate(r.returnDate)}`;

/**
 * "Paid by" for a cost form bound to `f`: the company, a staff member (out of his own pocket), or the customer
 * who had the car (taken off what he owes on that rental). `onCustomer` lets the form adjust itself (e.g. status).
 */
export function PaidByField({ f, onCustomer }) {
  const byCustomer = f.v.byCustomer ?? !!f.v.rentalId;
  const rentals = carRentals(f.v.carId);
  // A different car has different rentals: point at the one out now, or the latest
  useEffect(() => {
    if (byCustomer && !rentals.some((r) => r.id === f.v.rentalId)) f.setV((v) => ({ ...v, rentalId: rentals[0]?.id || '' }));
  }, [byCustomer, f.v.carId]);
  const pick = (e) => {
    const who = e.currentTarget.value;
    if (who === CUSTOMER) f.setV((v) => ({ ...v, byCustomer: true, paidBy: '', currency: 'USD', rentalId: v.rentalId || rentals[0]?.id || '', ...(onCustomer?.(v) || {}) }));
    else f.setV((v) => ({ ...v, byCustomer: false, paidBy: who, rentalId: '' }));
  };
  const hint = byCustomer ? 'No cash moves: it is taken off what the customer owes'
    : f.v.paidBy ? `${f.v.paidBy} paid it from his own pocket` : 'Paid by the office';
  return (
    <>
      <Field label="Paid by" hint={hint}>
        <Select options={[{ value: '', label: 'Company' }, ...staffNames(f.v.paidBy).map((n) => ({ value: n, label: n })), { value: CUSTOMER, label: 'Customer – take off the rental' }]}
          value={byCustomer ? CUSTOMER : f.v.paidBy || ''} onChange={pick} />
      </Field>
      {byCustomer && (
        <Field label="Rental *" hint={!f.v.carId ? 'Pick the car first' : rentals.length ? 'The customer who had the car' : 'This car has no rental to take it off'}>
          <Select required placeholder="Select…" options={rentals.map((r) => ({ value: r.id, label: rentalOption(r) }))} value={f.v.rentalId || ''}
            onChange={(e) => { const id = e.currentTarget.value; f.setV((v) => ({ ...v, rentalId: id })); }} />
        </Field>
      )}
    </>
  );
}

/** "Paid by Hasan" link under a cost in a list, or nothing. */
export const PaidByNote = ({ row }) => {
  const r = row.rentalId && byId('rentals', row.rentalId);
  if (r) return <div class="sm"><Link href={`/rentals/${r.id}`}>Paid by customer · {r.number}</Link></div>;
  return row.paidBy ? <div class="sm"><Link href={`/employees/${encodeURIComponent(row.paidBy)}`}>Paid by {row.paidBy}</Link></div> : null;
};

/** "Paid by" in a CSV export. */
export const paidByText = (row) => {
  const r = row.rentalId && byId('rentals', row.rentalId);
  return r ? `Customer (${r.number})` : row.paidBy || 'Company';
};

/**
 * "Collected by" and "Collected at" for a payment form bound to `f`. Picking a person fills in the time now;
 * change it to when he actually took the money.
 */
export function CollectedFields({ f }) {
  if (!hasEmployees() && !f.v.collectedBy) return null;
  const pick = (e) => {
    const who = e.currentTarget.value;
    f.setV((v) => ({ ...v, collectedBy: who, collectedAt: who ? v.collectedAt || nowLocal() : '' }));
  };
  return (
    <>
      <Field label="Collected by" hint={f.v.collectedBy ? `Shows on ${f.v.collectedBy}’s page` : 'Taken at the office'}>
        <Select options={[{ value: '', label: 'Office' }, ...staffNames(f.v.collectedBy).map((n) => ({ value: n, label: n }))]} value={f.v.collectedBy || ''} onChange={pick} />
      </Field>
      {f.v.collectedBy
        ? <Field label="Collected at *" hint="When he took the money from the customer"><DateTimeInput required {...f.bind('collectedAt')} /></Field>
        : <span />}
    </>
  );
}

/** Set who collected an existing payment, and when. */
export function CollectorForm({ invoice, payment, onClose }) {
  const f = useForm({ collectedBy: payment.collectedBy || '', collectedAt: payment.collectedAt || '' });
  const save = async () => {
    if (await act(() => api.put(`/api/invoices/${invoice.id}/payments/${payment.id}`, f.v), 'Collection saved')) onClose();
  };
  return (
    <FormModal title={`Who collected ${money(payment.amount)}?`} onClose={onClose} onSubmit={save}>
      <p class="muted sm">{invoice.number} · paid {fmtDate(payment.date)} · {payment.method}{payment.reference && ` · ${payment.reference}`} · entered {fmtDateTime(payment.createdAt)}{payment.receivedBy && ` by ${payment.receivedBy}`}</p>
      <div class="grid g2"><CollectedFields f={f} /></div>
    </FormModal>
  );
}

/** "Collected by Hasan · 01/12/2026 18:30" under a payment, or nothing. */
export const collectedLabel = (p) => (p.collectedBy ? `Collected by ${p.collectedBy} · ${fmtDateTime(p.collectedAt)}` : '');

/** Close his account: what he collected and paid so far is settled and his numbers start again from zero. */
function CloseForm({ person, collected, paid, show, onClose }) {
  const f = useForm({ note: '' });
  const save = async () => {
    if (await act(() => api.post(`/api/staff/${encodeURIComponent(person)}/close`, f.v), `${person}’s account closed`)) onClose();
  };
  const c = paymentTotals(collected);
  const p = paymentTotals(paid);
  return (
    <FormModal title={`Close ${person}’s account`} onClose={onClose} onSubmit={save} submitLabel="Close account">
      <table class="sr-sum"><tbody>
        <tr><td>Collected from customers ({c.count})</td><td class="r"><strong>{show(c.total)}</strong></td></tr>
        <tr><td>Paid from his pocket ({p.count})</td><td class="r"><strong>{show(p.total)}</strong></td></tr>
      </tbody></table>
      <p class="muted sm">His numbers start again from zero. Nothing is deleted: the payments and costs stay on the cars, invoices and reports, and this closing is kept under “Closed accounts”.</p>
      <Field label="Note"><input placeholder="e.g. settled with the boss" {...f.bind('note')} /></Field>
    </FormModal>
  );
}

const short = (d) => fmtDate(d).slice(0, 5); // dd/mm
const periodTitle = (g, by) => {
  if (by === 'month') return new Date(`${g.from}T00:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  return `Week ${short(g.from)} – ${fmtDate(g.to)}`;
};
const delayText = (h) => (h == null ? '' : h < 1 ? 'same hour' : h < 24 ? `${Math.round(h)} h later` : `${Math.floor(h / 24)} d ${Math.round(h % 24)} h later`);

export function StaffPage({ name }) {
  const [view, setView] = useState('collected');
  const [by, setBy] = useState('week');
  const [range, setRange] = useState(['', '']);
  const [q, setQ] = useState('');
  const [report, setReport] = useState(null); // { from, to, title, all? }
  const [account, setAccount] = useState('open'); // open | closed
  const [closing, setClosing] = useState(false);
  const [mode, setModeState] = useState(() => (localStorage.getItem(MODE_KEY) === 'merged' ? 'merged' : 'separate'));
  const setMode = (m) => { localStorage.setItem(MODE_KEY, m); setModeState(m); };
  const merged = mode === 'merged';
  /** A {USD, LBP} total: one US$ figure when merged, otherwise both currencies. */
  const show = (amounts) => (merged ? money(round2((amounts?.USD || 0) + toUsd(amounts?.LBP || 0, 'LBP'))) : bothCurrencies(amounts));
  /** One amount: an L.L amount turns into US$ when merged, with the L.L kept underneath. */
  const showOne = (amount, currency) => (merged && currency === 'LBP'
    ? <>{money(toUsd(amount, 'LBP'))}<div class="muted sm">{moneyAmount(amount, 'LBP')}</div></>
    : moneyAmount(amount, currency));

  const d = data.value;
  const person = staffMember(d, name);
  if (!person) return <div class="empty">{name} is not an employee. <Link href="/employees">Employees</Link></div>;

  const plate = (carId) => byId('cars', carId)?.plate || '';
  const customer = (id) => byId('customers', id)?.name || '';
  const inPeriod = (r) => inRange(r.date, range[0] || '0000', range[1] || '9999');

  // Only what is still open: a closed account starts his numbers again from zero
  const everything = staffPayments(person.name, d);
  const waiting = everything.waiting;
  const allPaid = everything.paid.filter((r) => !r.settledId);
  const everCollected = staffCollections(person.name, d);
  const allCollected = everCollected.filter((r) => !r.settledId);
  const closings = (d.staffSettlements || []).filter((st) => st.person === person.name).sort((a, b) => b.closedAt.localeCompare(a.closedAt));
  const lastClose = closings[0] || null;
  const closingReport = (st) => {
    const all = { collected: everCollected.filter((r) => r.settledId === st.id), paid: everything.paid.filter((r) => r.settledId === st.id) };
    const dates = [...all.collected, ...all.paid].map((r) => r.date).sort();
    setReport({ from: dates[0] || st.closedAt.slice(0, 10), to: dates.at(-1) || st.closedAt.slice(0, 10), title: `Account closed ${fmtDate(st.closedAt)}`, all });
  };
  const undoClose = (st) => confirm(`Undo the closing of ${fmtDateTime(st.closedAt)}? Its ${st.collectedCount + st.paidCount} records count again in ${person.name}’s open numbers.`)
    && act(() => api.del(`/api/staffSettlements/${st.id}`), 'Closing undone');
  const paid = allPaid.filter((r) => inPeriod(r) && matches(r, q, ['what', 'category', 'vendor', 'reference', (x) => plate(x.carId), (x) => KIND[x.kind].label]));
  const collected = allCollected.filter((r) => inPeriod(r) && matches(r, q, ['invoiceNumber', 'rentalNumber', 'method', 'reference', (x) => plate(x.carId), (x) => customer(x.customerId)]));
  const inTotals = paymentTotals(collected);
  const paidTotals = paymentTotals(paid);
  // Week by week / month by month: collected and paid in each period
  const span = (date) => (by === 'month' ? monthOf(date) : weekOf(date));
  const periods = new Map();
  for (const r of [...collected, ...paid]) {
    const s = span(r.date);
    if (!periods.has(s.from)) periods.set(s.from, { ...s, inRows: [], outRows: [] });
    periods.get(s.from)[r.kind === 'collection' ? 'inRows' : 'outRows'].push(r);
  }
  const summary = [...periods.values()].sort((a, b) => b.from.localeCompare(a.from))
    .map((p) => ({ ...p, in: paymentTotals(p.inRows).total, out: paymentTotals(p.outRows).total }));
  const groups = groupPayments(view === 'collected' ? collected : paid, by);
  const carCell = (carId) => (carId ? <Link href={`/cars/${carId}`}>{plate(carId) || '—'}</Link> : <span class="muted">General</span>);
  const openReport = (p) => setReport({ from: p.from, to: p.to, title: periodTitle(p, by) });
  const reportButton = (p) => <button class="btn sm" onClick={() => openReport(p)}>Report</button>;

  const exportCsv = () => downloadFile(`${person.name.toLowerCase()}-${view}-${todayStr()}.csv`, toCsv(view === 'collected' ? [
    ['Collected at', 'Week starting', 'Rental', 'Invoice', 'Customer', 'Car', 'Method', 'Reference', 'Amount', 'Entered at', 'Entered by', 'Hours until entered', 'Check'],
    ...collected.map((r) => [r.collectedAt, weekOf(r.date).from, r.rentalNumber, r.invoiceNumber, customer(r.customerId), plate(r.carId), r.method, r.reference, r.amount,
      r.enteredAt, r.enteredBy, entryDelayHours(r), collectionFlags(r).join(', ')]),
  ] : [
    ['Date', 'Week starting', 'Type', 'Category', 'What', 'Car', 'Vendor', 'Receipt no.', 'Amount', 'Currency', 'Entered by', 'Entered at', 'Missing', ...(merged ? [`In US$ (${num(LBP_PER_USD)} L.L = 1 US$)`] : [])],
    ...paid.map((r) => [r.date, weekOf(r.date).from, KIND[r.kind].label, r.category, r.what, plate(r.carId), r.vendor, r.reference,
      r.amount, r.currency === 'LBP' ? 'L.L' : 'US$', r.createdBy, r.createdAt, missingDetails(r).join(', '), ...(merged ? [toUsd(r.amount, r.currency)] : [])]),
  ]), 'text/csv');

  return (
    <>
      <PageHeader title={person.name} sub={`What ${person.name} collected from customers, and what he paid from his own pocket: expenses, garage bills and agency papers.`}>
        {account === 'open' && <button class="btn" onClick={exportCsv}>Export CSV</button>}
        {account === 'open' && <button class="btn primary" disabled={!allPaid.length && !allCollected.length} onClick={() => setClosing(true)}>Close account</button>}
      </PageHeader>
      <div class="toolbar">
        <Tabs value={account} onChange={setAccount} tabs={[
          { value: 'open', label: lastClose ? `Open since ${fmtDate(lastClose.closedAt)}` : 'Open' },
          { value: 'closed', label: 'Closed accounts', count: closings.length },
        ]} />
      </div>
      {closing && <CloseForm person={person.name} collected={allCollected} paid={allPaid} show={show} onClose={() => setClosing(false)} />}
      {report && <StaffPeriodReport person={person.name} {...report} all={report.all || { collected: allCollected, paid: allPaid }}
        show={show} showOne={showOne} rateNote={merged ? RATE_NOTE : ''} onClose={() => setReport(null)} />}

      {account === 'closed' && (closings.length ? (
        <Card title="Closed accounts" flush>
          <div class="table-wrap"><table>
            <thead><tr><th>Closed at</th><th>By</th><th class="r">Collected</th><th class="r">Paid from his pocket</th><th>Note</th><th /></tr></thead>
            <tbody>{closings.map((st) => (
              <tr>
                <td class="nowrap">{fmtDateTime(st.closedAt)}</td>
                <td>{st.createdBy || '—'}</td>
                <td class="r nowrap">{show(st.collected)}<div class="muted sm">{st.collectedCount} payment{st.collectedCount === 1 ? '' : 's'}</div></td>
                <td class="r nowrap">{show(st.paid)}<div class="muted sm">{st.paidCount} item{st.paidCount === 1 ? '' : 's'}</div></td>
                <td>{st.note || <span class="muted">—</span>}</td>
                <td class="r nowrap">
                  <button class="btn sm" onClick={() => closingReport(st)}>Report</button>
                  {isAdmin.value && <button class="btn sm ghost danger" onClick={() => undoClose(st)}>Undo</button>}
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        </Card>
      ) : <Card><Empty>No account closed yet. Use “Close account” when you settle with {person.name}: his numbers start again from zero.</Empty></Card>)}

      {account === 'open' && <>
      <div class="toolbar">
        <DateRange from={range[0]} to={range[1]} onChange={(a, b) => setRange([a, b])} />
        <Tabs value={by} onChange={setBy} tabs={[{ value: 'week', label: 'By week' }, { value: 'month', label: 'By month' }]} />
        <span class="grow" />
        <div class="seg" role="radiogroup" aria-label="Currency">
          <button type="button" role="radio" aria-checked={!merged} class={!merged ? 'active' : ''} onClick={() => setMode('separate')}>US$ and L.L separate</button>
          <button type="button" role="radio" aria-checked={merged} class={merged ? 'active' : ''} onClick={() => setMode('merged')} title={RATE_NOTE}>Merged in US$</button>
        </div>
        <Search value={q} onInput={setQ} />
      </div>
      {merged && <p class="muted sm">{RATE_NOTE}</p>}
      <div class="stats">
        <Stat label="Collected" value={show(inTotals.total)} sub={`${inTotals.count} payment${inTotals.count === 1 ? '' : 's'} from customers`} />
        <Stat label="Paid from his pocket" value={show(paidTotals.total)} sub={`${paidTotals.count} expense${paidTotals.count === 1 ? '' : 's'}, bills and papers`} />      </div>

      {!!summary.length && (
        <Card title={by === 'week' ? 'Week by week' : 'Month by month'} actions={<span class="muted sm">Click a {by} for its full report</span>} flush>
          <div class="table-wrap"><table>
            <thead><tr><th>{by === 'week' ? 'Week' : 'Month'}</th><th class="r">Collected</th><th class="r">Paid from his pocket</th></tr></thead>
            <tbody>{summary.map((p) => (
              <tr>
                <td><a href="#" onClick={(e) => { e.preventDefault(); openReport(p); }}>{periodTitle(p, by)}</a></td>
                <td class="r nowrap">{p.inRows.length ? show(p.in) : <span class="muted">—</span>}<div class="muted sm">{p.inRows.length} payment{p.inRows.length === 1 ? '' : 's'}</div></td>
                <td class="r nowrap">{p.outRows.length ? show(p.out) : <span class="muted">—</span>}<div class="muted sm">{p.outRows.length} item{p.outRows.length === 1 ? '' : 's'}</div></td>
              </tr>
            ))}</tbody>
          </table></div>
        </Card>
      )}

      <div class="toolbar">
        <Tabs value={view} onChange={setView} tabs={[
          { value: 'collected', label: 'Collected from customers', count: collected.length },
          { value: 'paid', label: 'Paid from his pocket', count: paid.length },
        ]} />
      </div>

      {view === 'collected' && (groups.length ? groups.map((g) => (
        <Card title={`${periodTitle(g, by)} · collected ${show(g.total)} · ${g.count} payment${g.count === 1 ? '' : 's'}`} actions={reportButton(g)} flush>
          <div class="table-wrap"><table>
            <thead><tr><th>Collected at</th><th>Rental</th><th>Customer</th><th>Car</th><th>Method</th><th>Entered</th><th class="r">Amount</th><th /></tr></thead>
            <tbody>{g.rows.map((r) => {
              const flags = collectionFlags(r);
              return (
                <tr>
                  <td class="nowrap">{fmtDateTime(r.collectedAt)}</td>
                  <td>{r.rentalId ? <Link href={`/rentals/${r.rentalId}`}>{r.rentalNumber}</Link> : <span class="muted">—</span>}<div class="muted sm">{r.invoiceNumber}</div></td>
                  <td>{r.customerId ? <Link href={`/customers/${r.customerId}`}>{customer(r.customerId) || '—'}</Link> : '—'}</td>
                  <td>{r.carId ? carCell(r.carId) : '—'}</td>
                  <td>{r.method || '—'}{r.reference && <div class="muted sm">{r.reference}</div>}</td>
                  <td class="nowrap">{fmtDateTime(r.enteredAt)}<div class="muted sm">{[r.enteredBy, delayText(entryDelayHours(r))].filter(Boolean).join(' · ')}</div></td>
                  <td class="r nowrap"><strong>{money(r.amount)}</strong>{!!flags.length && <div><Badge status="partial">{flags.join(', ')}</Badge></div>}</td>
                  <td class="r"><Link class="btn sm" href={`/invoices/${r.invoiceId}`}>Open</Link></td>
                </tr>
              );
            })}</tbody>
          </table></div>
        </Card>
      )) : <Card><Empty>{allCollected.length ? 'Nothing collected in this period.' : `Nothing yet. Choose “${person.name}” under “Collected by” when you record a payment on an invoice or a pre-payment on a rental, or on a payment already recorded on the invoice page.`}</Empty></Card>)}

      {view === 'paid' && (groups.length ? groups.map((g) => (
        <Card title={`${periodTitle(g, by)} · paid ${show(g.total)} · ${g.count} item${g.count === 1 ? '' : 's'}`} actions={reportButton(g)} flush>
          <div class="table-wrap"><table>
            <thead><tr><th>Date</th><th>Type</th><th>What</th><th>Car</th><th>Vendor</th><th>Receipt no.</th><th>Entered by</th><th class="r">Amount</th><th /></tr></thead>
            <tbody>{g.rows.map((r) => {
              const missing = missingDetails(r);
              return (
                <tr>
                  <td class="nowrap">{fmtDate(r.date)}</td>
                  <td>{KIND[r.kind].label}{r.category && r.category !== r.what && <div class="muted sm">{r.category}</div>}</td>
                  <td>{r.what || '—'}{r.mileage ? <div class="muted sm">{Math.round(r.mileage)} km</div> : null}</td>
                  <td>{r.kind === 'agency' ? '' : carCell(r.carId)}</td>
                  <td>{r.vendor || (r.kind === 'agency' ? '' : <span class="muted">—</span>)}</td>
                  <td>{r.kind === 'expense' ? r.reference || <span class="muted">—</span> : ''}</td>
                  <td class="nowrap">{r.createdBy || '—'}<div class="muted sm">{fmtDateTime(r.createdAt)}</div></td>
                  <td class="r nowrap"><strong>{showOne(r.amount, r.currency)}</strong>{!!missing.length && <div><Badge status="partial">{missing.join(', ')}</Badge></div>}</td>
                  <td class="r"><Link class="btn sm" href={KIND[r.kind].href}>Open</Link></td>
                </tr>
              );
            })}</tbody>
          </table></div>
        </Card>
      )) : <Card><Empty>{allPaid.length ? 'Nothing paid in this period.' : `Nothing yet. Choose “${person.name}” under “Paid by” when you add an expense, a maintenance job or an agency paper.`}</Empty></Card>)}

      {view === 'paid' && !!waiting.length && (
        <Card title="Maintenance paid by him but not completed yet">
          <p class="muted sm">Not counted above until the job is marked completed in Maintenance.</p>
          <ul class="attention">
            {waiting.map((m) => <li>{fmtDate(m.date)} · {carCell(m.carId)} · {m.what} · <Badge status={m.status} /> · <strong>{showOne(m.amount, m.currency)}</strong></li>)}
          </ul>
        </Card>
      )}
      </>}
    </>
  );
}
