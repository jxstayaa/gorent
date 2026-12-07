import { useState } from 'preact/hooks';
import { api } from '../api.js';
import { data, byId, act, settings, isAdmin } from '../store.js';
import { PageHeader, Card, Badge, Tabs, Search, Empty, FormModal, Field, Select, useForm, RowLink, Link, go, DateRange, Stat, DateInput } from '../components/ui.jsx';
import { money, fmtDate, matches, sortBy, carLabel, todayStr, inRange, downloadFile, toCsv, daysUntil } from '../util.js';
import { invoiceTotals, isPaidByCustomer, round2 } from '../../shared/calc.js';
import { CollectedFields, CollectorForm, collectedLabel } from './Staff.jsx';

export function InvoiceForm({ invoice, onClose }) {
  const s = settings.value;
  const existingTotals = invoice && invoiceTotals(invoice);
  const initialRate = invoice?.discountRate ?? (existingTotals?.subtotal ? existingTotals.discount / existingTotals.subtotal * 100 : 0);
  const f = useForm(invoice ? { ...structuredClone(invoice), discountRate: initialRate, applyVat: invoice.applyVat ?? (+invoice.taxRate > 0) } : { date: todayStr(), dueDate: todayStr(), taxRate: s.taxRate || 0, applyVat: s.vatDefault !== false, discountRate: 0, items: [{ description: '', qty: 1, unitPrice: '' }] });
  const items = f.v.items || [];
  const setItem = (i, k, val) => f.set('items', items.map((it, j) => (j === i ? { ...it, [k]: val } : it)));
  const t = invoiceTotals(f.v);
  const d = data.value;
  const save = async () => {
    const res = await act(() => (invoice ? api.put(`/api/invoices/${invoice.id}`, f.v) : api.post('/api/invoices', f.v)), invoice ? 'Invoice updated' : 'Invoice created');
    if (res) { onClose(); if (!invoice) go(`/invoices/${res.id}`); }
  };
  return (
    <FormModal title={invoice ? `Edit ${invoice.number}` : 'New invoice'} onClose={onClose} onSubmit={save} size="lg">
      {invoice?.rentalId && <p class="notice">This invoice belongs to a rental. Its lines are refreshed automatically when the rental is edited or returned.</p>}
      <div class="grid g4">
        <Field label="Customer *" span="2"><Select required placeholder="Select…" options={sortBy(d.customers, (c) => c.name.toLowerCase()).map((c) => ({ value: c.id, label: `${c.name} · ${c.phone}` }))} {...f.bind('customerId')} /></Field>
        <Field label="Car (optional)" span="2" hint="Links revenue to a car in reports"><Select placeholder="—" options={sortBy(d.cars, (c) => c.plate).map((c) => ({ value: c.id, label: carLabel(c) }))} {...f.bind('carId')} /></Field>
        <Field label="Date *"><DateInput required {...f.bind('date')} /></Field>
        <Field label="Due date"><DateInput {...f.bind('dueDate')} /></Field>
        <Field label="VAT"><span class="check"><input type="checkbox" checked={f.v.applyVat} onChange={(e) => f.setV((v) => ({ ...v, applyVat: e.currentTarget.checked, taxRate: e.currentTarget.checked ? s.taxRate || 0 : v.taxRate }))} /> Apply VAT ({f.v.applyVat ? f.v.taxRate : s.taxRate || 0}%)</span></Field>
        <Field label="Discount %"><input type="number" step="any" min="0" max="100" {...f.bind('discountRate')} /></Field>
      </div>
      <h4 class="form-section">Lines</h4>
      <div class="lines">
        <div class="line-row head"><span>Description</span><span>Qty</span><span>Unit price</span><span class="r">Amount</span><span /></div>
        {items.map((it, i) => (
          <div class="line-row">
            <input placeholder="Description" value={it.description} onInput={(e) => setItem(i, 'description', e.currentTarget.value)} />
            <input type="number" step="any" value={it.qty} onInput={(e) => setItem(i, 'qty', e.currentTarget.value)} />
            <input type="number" step="0.01" value={it.unitPrice} onInput={(e) => setItem(i, 'unitPrice', e.currentTarget.value)} />
            <span class="r">{money((+it.qty || 0) * (+it.unitPrice || 0))}</span>
            <button type="button" class="icon-btn" onClick={() => f.set('items', items.filter((_, j) => j !== i))} aria-label="Remove line">✕</button>
          </div>
        ))}
        <button type="button" class="btn sm" onClick={() => f.set('items', [...items, { description: '', qty: 1, unitPrice: '' }])}>+ Add line</button>
      </div>
      <div class="totals-box">
        <span>Subtotal</span><span>{money(t.subtotal)}</span>
        {t.discount > 0 && <><span>Discount{t.discountRate != null ? ` (${t.discountRate}%)` : ''}</span><span>−{money(t.discount)}</span></>}
        <span>VAT</span><span>{money(t.tax)}</span>
        <strong>Total</strong><strong>{money(t.total)}</strong>
      </div>
      <Field label="Notes"><textarea rows="2" {...f.bind('notes')} /></Field>
    </FormModal>
  );
}

function PaymentForm({ invoice, onClose }) {
  const t = invoiceTotals(invoice);
  const f = useForm({ amount: t.balance > 0 ? t.balance : '', date: todayStr(), method: settings.value.paymentMethods?.[0] || 'Cash', reference: '', collectedBy: '', collectedAt: '' });
  const save = async () => {
    if (await act(() => api.post(`/api/invoices/${invoice.id}/payments`, f.v), 'Payment recorded')) onClose();
  };
  return (
    <FormModal title={`Record payment · ${invoice.number}`} onClose={onClose} onSubmit={save} submitLabel="Record payment">
      <div class="grid g2">
        <Field label="Amount *" hint={`Balance ${money(t.balance)}`}><input type="number" step="0.01" min="0.01" required autoFocus {...f.bind('amount')} /></Field>
        <Field label="Date"><DateInput required {...f.bind('date')} /></Field>
        <Field label="Method"><Select options={settings.value.paymentMethods || ['Cash']} {...f.bind('method')} /></Field>
        <Field label="Reference"><input placeholder="Receipt / transaction no." {...f.bind('reference')} /></Field>
        <CollectedFields f={f} />
      </div>
    </FormModal>
  );
}

export function Invoices() {
  const [tab, setTab] = useState('open');
  const [q, setQ] = useState('');
  const [range, setRange] = useState(['', '']);
  const [modal, setModal] = useState(false);
  const d = data.value;
  const withT = d.invoices.map((i) => ({ ...i, t: invoiceTotals(i) }));
  const groups = {
    open: (i) => i.t.status === 'unpaid' || i.t.status === 'partial',
    overdue: (i) => (i.t.status === 'unpaid' || i.t.status === 'partial') && daysUntil(i.dueDate) < 0,
    paid: (i) => i.t.status === 'paid',
    void: (i) => i.t.status === 'void',
    all: () => true,
  };
  const rows = sortBy(withT.filter((i) => groups[tab](i) && (range[0] || range[1] ? inRange(i.date, ...range) : true) && matches(i, q, ['number', (x) => byId('customers', x.customerId)?.name, (x) => byId('cars', x.carId)?.plate])), (i) => i.number, -1);
  const live = rows.filter((i) => i.t.status !== 'void');
  const sum = (k) => live.reduce((s, i) => s + i.t[k], 0);

  const exportCsv = () => downloadFile(`invoices-${todayStr()}.csv`, toCsv([
    ['Number', 'Date', 'Due', 'Customer', 'Car', 'Subtotal', 'Discount %', 'Discount amount', 'Tax', 'Total', 'Paid', 'Balance', 'Status'],
    ...rows.map((i) => [i.number, i.date, i.dueDate, byId('customers', i.customerId)?.name, byId('cars', i.carId)?.plate, i.t.subtotal, i.t.discountRate ?? '', i.t.discount, i.t.tax, i.t.total, i.t.paid, i.t.balance, i.t.status]),
  ]), 'text/csv');

  return (
    <>
      <PageHeader title="Invoices" sub="Rental invoices are created automatically when a car is returned.">
        <button class="btn" onClick={exportCsv}>Export CSV</button>
        <button class="btn primary" onClick={() => setModal(true)}>+ New invoice</button>
      </PageHeader>
      <div class="toolbar">
        <Tabs value={tab} onChange={setTab} tabs={[
          { value: 'open', label: 'Open', count: withT.filter(groups.open).length },
          { value: 'overdue', label: 'Overdue', count: withT.filter(groups.overdue).length },
          { value: 'paid', label: 'Paid' }, { value: 'void', label: 'Void' }, { value: 'all', label: 'All' },
        ]} />
        <span class="grow" />
        <Search value={q} onInput={setQ} placeholder="Number, customer, plate…" />
      </div>
      <div class="toolbar"><DateRange from={range[0]} to={range[1]} onChange={(a, b) => setRange([a, b])} /></div>
      <div class="stats">
        <Stat label="Invoiced" value={money(sum('total'))} sub={`${live.length} invoices`} />
        <Stat label="Collected" value={money(sum('paid'))} />
        <Stat label="Outstanding" value={money(sum('balance'))} tone={sum('balance') > 0 ? 'neg' : ''} />
      </div>
      <Card flush>
        {rows.length ? (
          <div class="table-wrap"><table>
            <thead><tr><th>#</th><th>Date</th><th>Customer</th><th>Car</th><th>Rental</th><th>Status</th><th class="r">Total</th><th class="r">Balance</th></tr></thead>
            <tbody>{rows.map((i) => (
              <RowLink href={`/invoices/${i.id}`}>
                <td><strong>{i.number}</strong></td><td>{fmtDate(i.date)}</td><td>{byId('customers', i.customerId)?.name || '—'}</td>
                <td>{byId('cars', i.carId)?.plate || '—'}</td>
                <td>{(() => { const r = data.value.rentals.find((x) => x.invoiceId === i.id || (i.rentalId && x.id === i.rentalId)); return r ? <>{r.number}{r.status === 'reserved' && <div class="sm amber-text">reservation · starts {fmtDate(r.startDate)}</div>}</> : <span class="muted">not a rental</span>; })()}</td>
                <td><Badge status={i.t.status} />{groups.overdue(i) && <> <Badge status="overdue">overdue</Badge></>}</td>
                <td class="r">{money(i.t.total)}</td><td class="r">{money(i.t.balance)}</td>
              </RowLink>
            ))}</tbody>
          </table></div>
        ) : <Empty>No invoices.</Empty>}
      </Card>
      {modal && <InvoiceForm onClose={() => setModal(false)} />}
    </>
  );
}

export function InvoiceDetail({ id }) {
  const inv = byId('invoices', id);
  const [modal, setModal] = useState(null);
  if (!inv) return <Empty>Invoice not found. <Link href="/invoices">Back</Link></Empty>;
  const t = invoiceTotals(inv);
  const cust = byId('customers', inv.customerId);
  const car = byId('cars', inv.carId);
  const rental = inv.rentalId && byId('rentals', inv.rentalId);
  const s = settings.value;
  // Costs the customer paid himself are taken off the bill; "Paid" is then the money he actually handed over
  const byCustomer = (inv.payments || []).filter(isPaidByCustomer);
  const cashPaid = round2(t.paid - byCustomer.reduce((sum, p) => sum + (+p.amount || 0), 0));
  const co = s.company || {};
  const isVoid = inv.status === 'void';

  const voidIt = () => { const reason = prompt('Void this invoice? Reason:'); if (reason !== null) act(() => api.post(`/api/invoices/${id}/void`, { reason }), 'Invoice voided'); };
  const delPayment = (p) => confirm(`Remove payment of ${money(p.amount)}?`) && act(() => api.del(`/api/invoices/${id}/payments/${p.id}`), 'Payment removed');
  const remove = async () => { if (confirm(`Delete ${inv.number}?`) && (await act(() => api.del(`/api/invoices/${id}`), 'Invoice deleted'))) go('/invoices'); };

  return (
    <>
      <div class="crumbs no-print"><Link href="/invoices">Invoices</Link> / {inv.number}</div>
      <PageHeader title={<>Invoice {inv.number} <Badge status={t.status} /></>} sub={rental && <>For rental <Link href={`/rentals/${rental.id}`}>{rental.number}</Link></>}>
        {!isVoid && t.balance > 0 && <button class="btn primary" onClick={() => setModal('pay')}>Record payment</button>}
        {!isVoid && <button class="btn" onClick={() => setModal('edit')}>Edit</button>}
        <button class="btn" onClick={() => window.print()}>Print / PDF</button>
        {isAdmin.value && !isVoid && t.paid === 0 && <button class="btn ghost danger" onClick={voidIt}>Void</button>}
        {isAdmin.value && t.paid === 0 && <button class="btn ghost danger" onClick={remove}>Delete</button>}
      </PageHeader>
      {isVoid && <p class="notice">This invoice is void{inv.voidReason ? `: ${inv.voidReason}` : ''}.</p>}

      <div class="cols">
        <div class="main-col">
          <div class="doc paper">
            <header class="doc-head">
              <div><img class="doc-logo" src="/logo.png" alt={co.name} /><p><strong>{co.name}</strong><br />{co.address}<br />{co.phone}{co.email && ` · ${co.email}`}{co.website && <><br />{co.website}</>}{co.taxNumber && <><br />Tax no. {co.taxNumber}</>}</p></div>
              <div class="r"><h2>{isVoid ? 'VOID INVOICE' : 'INVOICE'}</h2><p><strong>{inv.number}</strong><br />Date: {fmtDate(inv.date)}<br />Due: {fmtDate(inv.dueDate)}</p></div>
            </header>
            <div class="doc-cols">
              <div><h4>Bill to</h4><p>{cust?.name}{cust?.companyName && <><br />{cust.companyName}</>}<br />{cust?.phone}{cust?.email && <><br />{cust.email}</>}{cust?.address && <><br />{cust.address}</>}</p></div>
              {car && <div><h4>Vehicle</h4><p>{car.make} {car.model} · {car.plate}{rental && <><br />Agreement {rental.number}</>}</p></div>}
            </div>
            <table class="doc-table lines-table">
              <thead><tr><th>Description</th><th class="r">Qty</th><th class="r">Unit price</th><th class="r">Amount</th></tr></thead>
              <tbody>{(inv.items || []).map((it) => <tr><td>{it.description}</td><td class="r">{it.qty}</td><td class="r">{money(it.unitPrice)}</td><td class="r">{money(it.qty * it.unitPrice)}</td></tr>)}</tbody>
            </table>
            <div class="totals-box doc-totals">
              <span>Subtotal</span><span>{money(t.subtotal)}</span>
              {t.discount > 0 && <><span>Discount{t.discountRate != null ? ` (${t.discountRate}%)` : ''}</span><span>−{money(t.discount)}</span></>}
              {inv.applyVat !== false && +inv.taxRate > 0 && <><span>VAT ({inv.taxRate}%)</span><span>{money(t.tax)}</span></>}
              <strong>Total</strong><strong>{money(t.total)}</strong>
              {byCustomer.map((p) => <><span>Less: {p.reference} · paid by customer on {fmtDate(p.date)}</span><span>−{money(p.amount)}</span></>)}
              {(cashPaid > 0 || !byCustomer.length) && <><span>Paid</span><span>{money(cashPaid)}</span></>}
              <strong>Balance due</strong><strong>{money(t.balance)}</strong>
            </div>
            {inv.notes && <p class="pre">{inv.notes}</p>}
            {s.invoiceFooter && <p class="doc-foot">{s.invoiceFooter}</p>}
          </div>
        </div>
        <Card title="Payments" class="side no-print">
          {(inv.payments || []).length ? (
            <ul class="payments">
              {inv.payments.map((p) => (
                <li>
                  <div><strong>{money(p.amount)}</strong> · {p.method}<div class="muted sm">{fmtDate(p.date)}{p.reference && ` · ${p.reference}`}{p.receivedBy && ` · ${p.receivedBy}`}</div>
                    {p.collectedBy && <div class="sm"><Link href={`/employees/${encodeURIComponent(p.collectedBy)}`}>{collectedLabel(p)}</Link></div>}</div>
                  {isPaidByCustomer(p) ? <span class="muted sm nowrap" title="Change or delete it on the Maintenance or Expenses page">From a cost</span> : <>
                  {(!!data.value.employees?.length || p.collectedBy) && <button class="btn sm ghost" onClick={() => setModal({ collector: p })} title="Who collected this money, and when">{p.collectedBy ? 'Change' : 'Collected by…'}</button>}
                  {isAdmin.value && <button class="icon-btn" onClick={() => delPayment(p)} aria-label="Remove payment">✕</button>}</>}
                </li>
              ))}
            </ul>
          ) : <p class="muted">No payments yet.</p>}
          <dl class="kv tight"><dt>Total</dt><dd>{money(t.total)}</dd><dt>Paid</dt><dd>{money(t.paid)}</dd><dt>Balance</dt><dd class={t.balance > 0 ? 'neg' : ''}>{money(t.balance)}</dd></dl>
        </Card>
      </div>
      {modal === 'pay' && <PaymentForm invoice={inv} onClose={() => setModal(null)} />}
      {modal === 'edit' && <InvoiceForm invoice={inv} onClose={() => setModal(null)} />}
      {modal?.collector && <CollectorForm invoice={inv} payment={modal.collector} onClose={() => setModal(null)} />}
    </>
  );
}
