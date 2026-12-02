import { PhoneInput } from '../components/PhoneInput.jsx';
import { normalizePhone, phoneParts } from '../../shared/phone.js';
import { IdDocument } from '../components/IdDocument.jsx';
import { useState } from 'preact/hooks';
import { api } from '../api.js';
import { data, byId, act, isAdmin, settings, toast } from '../store.js';
import { PageHeader, Card, Badge, Search, Empty, FormModal, Field, Select, useForm, RowLink, Stat, Link, go, Tabs, DateInput } from '../components/ui.jsx';
import { money, fmtDate, fmtDateTime, todayStr, matches, sortBy } from '../util.js';
import { customerAccount, openInvoices, allocate } from '../../shared/accounts.js';
import { CollectedFields } from './Staff.jsx';
import { customerAlerts, outstanding, revenueIn } from '../finance.js';
import { Alerts, RentalTable, InvoiceMiniTable } from './Cars.jsx';
import { RentalForm } from './Rentals.jsx';

export function CustomerForm({ customer, onClose, onSaved }) {
  const f = useForm({ ...(customer || { type: 'individual', blacklisted: false }), ...phoneParts(customer, settings.value.phoneCountry || 'LB') });
  const save = async () => {
    let phone;
    try { phone = normalizePhone(f.v.phone, f.v.phoneCountry); }
    catch (e) { toast(e.message, 'error'); return; }
    const body = { ...f.v, ...phone };
    const res = await act(() => (customer ? api.put(`/api/customers/${customer.id}`, body) : api.post('/api/customers', body)), customer ? 'Customer updated' : 'Customer added');
    if (res) { onSaved?.(res); onClose(); }
  };
  return (
    <FormModal title={customer ? `Edit ${customer.name}` : 'Add customer'} onClose={onClose} onSubmit={save} size="lg">
      <div class="grid g3">
        <Field label="Type"><Select options={[{ value: 'individual', label: 'Individual' }, { value: 'company', label: 'Company' }]} {...f.bind('type')} /></Field>
        <Field label="Full name *"><input required {...f.bind('name')} /></Field>
        {f.v.type === 'company' ? <Field label="Company name"><input {...f.bind('companyName')} /></Field> : <Field label="Date of birth"><DateInput {...f.bind('dateOfBirth')} /></Field>}
        <Field label="Phone *" hint="Select the country code; enter the national number."><PhoneInput country={f.v.phoneCountry} value={f.v.phone} onCountry={(v) => f.set('phoneCountry', v)} onInput={(v) => f.set('phone', v)} /></Field>
        <Field label="Email"><input type="email" {...f.bind('email')} /></Field>
        <Field label="Nationality"><input {...f.bind('nationality')} /></Field>
        <Field label="ID / passport number"><input {...f.bind('idNumber')} /></Field>
        <Field label="Driving license number"><input {...f.bind('licenseNumber')} /></Field>
        <Field label="License expiry"><DateInput {...f.bind('licenseExpiry')} /></Field>
        <Field label="Address" span="3"><input {...f.bind('address')} /></Field>
      </div>
      <IdDocument form={f} customer={customer} />
      <Field label="Notes"><textarea rows="2" {...f.bind('notes')} /></Field>
      <label class="check"><input type="checkbox" {...f.bind('account', 'checkbox')} /> Account customer: rents all the time and pays on account every now and then</label>
      <label class="check"><input type="checkbox" {...f.bind('blacklisted', 'checkbox')} /> Blacklisted — block new rentals for this customer</label>
    </FormModal>
  );
}

export function Customers() {
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState(null);
  const [tab, setTab] = useState('all');
  const d = data.value;
  const accounts = d.customers.filter((c) => c.account);
  const rows = sortBy(d.customers.filter((c) => (tab === 'all' || c.account) && matches(c, q, ['name', 'companyName', 'phone', 'email', 'idNumber', 'licenseNumber'])), (c) => c.name.toLowerCase());
  return (
    <>
      <PageHeader title="Customers" sub={`${d.customers.length} customers`}>
        <button class="btn primary" onClick={() => setEdit({})}>+ Add customer</button>
      </PageHeader>
      <div class="toolbar">
        <Tabs value={tab} onChange={setTab} tabs={[{ value: 'all', label: 'All customers', count: d.customers.length }, { value: 'accounts', label: 'Accounts', count: accounts.length }]} />
        <span class="grow" /><Search value={q} onInput={setQ} placeholder="Name, phone, ID, license…" />
      </div>
      {tab === 'accounts' ? <AccountsTable rows={rows} /> : <Card flush>
        {rows.length ? (
          <div class="table-wrap"><table>
            <thead><tr><th>Name</th><th>Phone</th><th>ID / license</th><th class="r">Rentals</th><th class="r">Balance due</th><th>Attention</th></tr></thead>
            <tbody>
              {rows.map((c) => {
                const n = d.rentals.filter((r) => r.customerId === c.id && r.status !== 'cancelled').length;
                const due = outstanding((i) => i.customerId === c.id);
                return (
                  <RowLink href={`/customers/${c.id}`}>
                    <td><strong>{c.name}</strong> {c.account && <Badge status="active">account</Badge>}{c.companyName && <div class="muted sm">{c.companyName}</div>}</td>
                    <td>{c.phone}</td>
                    <td>{c.idNumber || '—'}<div class="muted sm">{c.licenseNumber}</div></td>
                    <td class="r">{n}</td>
                    <td class={`r ${due > 0 ? 'neg' : ''}`}>{due > 0 ? money(due) : '—'}</td>
                    <td><Alerts list={customerAlerts(c)} /></td>
                  </RowLink>
                );
              })}
            </tbody>
          </table></div>
        ) : <Empty>{d.customers.length ? 'No customers match.' : 'No customers yet.'}</Empty>}
      </Card>}
      {edit && <CustomerForm customer={edit.id ? edit : null} onClose={() => setEdit(null)} />}
    </>
  );
}

export function CustomerDetail({ id }) {
  const c = byId('customers', id);
  const [modal, setModal] = useState(null);
  const [tab, setTab] = useState('rentals');
  if (!c) return <Empty>Customer not found. <Link href="/customers">Back</Link></Empty>;
  const d = data.value;
  const rentals = sortBy(d.rentals.filter((r) => r.customerId === id), (r) => r.startDate, -1);
  const invs = sortBy(d.invoices.filter((i) => i.customerId === id), (i) => i.date, -1);
  const remove = async () => {
    if (!confirm(`Delete ${c.name}?`)) return;
    if (await act(() => api.del(`/api/customers/${id}`), 'Customer deleted')) go('/customers');
  };
  return (
    <>
      <div class="crumbs"><Link href="/customers">Customers</Link> / {c.name}</div>
      <PageHeader title={c.name} sub={<>{c.phone}{c.email && ` · ${c.email}`} {c.account && <Badge status="active">account</Badge>} {c.blacklisted && <Badge status="blacklisted">blacklisted</Badge>}</>}>
        {!c.blacklisted && <button class="btn primary" onClick={() => setModal('rental')}>+ New rental</button>}
        <button class="btn" onClick={() => setModal('edit')}>Edit</button>
        {isAdmin.value && <button class="btn ghost danger" onClick={remove}>Delete</button>}
      </PageHeader>
      <Alerts list={customerAlerts(c)} />
      <IdDocument customer={c} />
      {c.account ? <CustomerAccount customer={c} /> : <div class="stats">
        <Stat label="Rentals" value={rentals.filter((r) => r.status !== 'cancelled').length} />
        <Stat label="Total billed (net)" value={money(revenueIn('', '', (i) => i.customerId === id))} />
        <Stat label="Balance due" value={money(outstanding((i) => i.customerId === id))} tone={outstanding((i) => i.customerId === id) > 0 ? 'neg' : ''} />
      </div>}
      <div class="cols">
        <Card title="Details" class="side">
          <dl class="kv">
            <dt>Type</dt><dd>{c.type === 'company' ? `Company${c.companyName ? ' · ' + c.companyName : ''}` : 'Individual'}</dd>
            <dt>ID / passport</dt><dd>{c.idNumber || '—'}</dd>
            <dt>Nationality</dt><dd>{c.nationality || '—'}</dd>
            <dt>Date of birth</dt><dd>{fmtDate(c.dateOfBirth)}</dd>
            <dt>Driving license</dt><dd>{c.licenseNumber || '—'} · exp. {fmtDate(c.licenseExpiry)}</dd>
            <dt>Address</dt><dd>{c.address || '—'}</dd>
            {c.notes && <><dt>Notes</dt><dd class="pre">{c.notes}</dd></>}
          </dl>
        </Card>
        <Card flush class="main-col">
          <div class="card-tabs"><Tabs value={tab} onChange={setTab} tabs={[{ value: 'rentals', label: 'Rentals', count: rentals.length }, { value: 'inv', label: 'Invoices', count: invs.length }]} /></div>
          {tab === 'rentals' ? <RentalTable rows={rentals} hideCustomer /> : <InvoiceMiniTable rows={invs} />}
        </Card>
      </div>
      {modal === 'edit' && <CustomerForm customer={c} onClose={() => setModal(null)} />}
      {modal === 'rental' && <RentalForm preset={{ customerId: id }} onClose={() => setModal(null)} />}
    </>
  );
}

// ---------------------------------------------------------------- account customers

const rentalSpan = (r) => `${fmtDateTime(r.startDate)} → ${r.returnDate ? fmtDateTime(r.returnDate) : r.openEnded ? 'open return' : fmtDateTime(r.endDate)}`;
const carName = (car) => (car ? `${car.plate} · ${car.make} ${car.model}` : '—');

/** Account customers: what each owes, has paid, and the cars he has out now. */
function AccountsTable({ rows }) {
  const d = data.value;
  const list = rows.map((c) => ({ c, acc: customerAccount(c.id, d) })).sort((a, b) => b.acc.owed - a.acc.owed);
  if (!list.length) return <Card><Empty>No account customers yet. Open a loyal customer, click Edit and tick “Account customer”.</Empty></Card>;
  return (
    <Card flush>
      <div class="table-wrap"><table>
        <thead><tr><th>Customer</th><th>Cars with him now</th><th class="r">Billed</th><th class="r">Paid</th><th class="r">Owes now</th></tr></thead>
        <tbody>{list.map(({ c, acc }) => (
          <RowLink href={`/customers/${c.id}`}>
            <td><strong>{c.name}</strong><div class="muted sm">{c.phone}</div></td>
            <td>{acc.carsOut.length ? acc.carsOut.map((x) => <div class="sm">{carName(x.car)}</div>) : <span class="muted">—</span>}</td>
            <td class="r">{money(acc.billed)}</td>
            <td class="r">{money(acc.paid)}</td>
            <td class={`r ${acc.owed > 0.004 ? 'neg' : ''}`}><strong>{money(acc.owed)}</strong></td>
          </RowLink>
        ))}</tbody>
      </table></div>
    </Card>
  );
}

/** He pays something on account: split over his unpaid rentals, oldest first. */
function AccountPaymentForm({ customer, owed, onClose }) {
  const f = useForm({ amount: owed > 0 ? owed : '', date: todayStr(), method: settings.value.paymentMethods?.[0] || 'Cash', reference: '', collectedBy: '', collectedAt: '' });
  const open = openInvoices(customer.id, data.value.invoices);
  const { parts } = allocate(+f.v.amount || 0, open);
  const rentalNo = (inv) => byId('rentals', inv.rentalId)?.number;
  const save = async () => {
    if (await act(() => api.post(`/api/customers/${customer.id}/account-payment`, f.v), 'Payment on account recorded')) onClose();
  };
  return (
    <FormModal title={`Payment on account · ${customer.name}`} onClose={onClose} onSubmit={save} submitLabel="Record payment">
      <div class="grid g2">
        <Field label="Amount *" hint={`He owes ${money(owed)} in total`}><input type="number" step="0.01" min="0.01" max={owed || undefined} required autoFocus {...f.bind('amount')} /></Field>
        <Field label="Date"><DateInput required {...f.bind('date')} /></Field>
        <Field label="Method"><Select options={settings.value.paymentMethods || ['Cash']} {...f.bind('method')} /></Field>
        <Field label="Reference"><input placeholder="Receipt no. (optional)" {...f.bind('reference')} /></Field>
        <CollectedFields f={f} />
      </div>
      {!!parts.length && <>
        <p class="muted sm">It is recorded on his rentals, oldest unpaid first:</p>
        <ul class="attention">{parts.map((p) => {
          const inv = byId('invoices', p.invoiceId);
          const due = open.find((x) => x.invoice.id === p.invoiceId)?.due || 0;
          return <li>{rentalNo(inv) || inv.number} <span class="muted sm">{inv.number} · {fmtDate(inv.date)}</span> · <strong>{money(p.amount)}</strong>{p.amount + 0.004 < due && <span class="muted sm"> of {money(due)} due</span>}</li>;
        })}</ul>
      </>}
    </FormModal>
  );
}

/** The account of a loyal customer: what he owes and paid, the cars he has now, a statement and his payments. */
function CustomerAccount({ customer }) {
  const [pay, setPay] = useState(false);
  const [view, setView] = useState('statement');
  const acc = customerAccount(customer.id, data.value);
  const rentalCount = acc.rentals.filter((r) => r.status !== 'cancelled').length;
  const undo = (p) => confirm(`Take back the payment of ${money(p.amount)} on ${fmtDate(p.date)}? It is removed from ${p.parts.length} rental${p.parts.length === 1 ? '' : 's'}.`)
    && act(() => api.del(`/api/customers/${customer.id}/account-payment/${p.id}`), 'Payment removed');
  const newest = [...acc.statement].reverse();
  return (
    <>
      <div class="stats">
        <Stat label="Owes us now" value={money(acc.owed)} tone={acc.owed > 0.004 ? 'neg' : ''} sub={acc.credit > 0.004 ? `${money(acc.credit)} paid ahead on some rentals` : 'Across all his rentals'} />
        <Stat label="Paid us" value={money(acc.paid)} sub={`${acc.payments.length} payment${acc.payments.length === 1 ? '' : 's'}`} />
        <Stat label="Billed" value={money(acc.billed)} sub={`${rentalCount} rental${rentalCount === 1 ? '' : 's'}`} />
        <Stat label="Cars with him now" value={String(acc.carsOut.length)} />
      </div>
      <Card title="Cars with him now" actions={<button class="btn primary sm" disabled={!(acc.owed > 0.004)} onClick={() => setPay(true)}>+ Payment on account</button>} flush>
        {acc.carsOut.length ? (
          <div class="table-wrap"><table>
            <thead><tr><th>Car</th><th>Rental</th><th>Since</th><th class="r">Billed so far</th><th class="r">Still due</th></tr></thead>
            <tbody>{acc.carsOut.map(({ rental, car }) => {
              const inv = acc.invoices.find((i) => i.id === rental.invoiceId);
              return (
                <tr>
                  <td>{car ? <Link href={`/cars/${car.id}`}>{carName(car)}</Link> : '—'}</td>
                  <td><Link href={`/rentals/${rental.id}`}>{rental.number}</Link><div class="muted sm">{rentalSpan(rental)}</div></td>
                  <td class="nowrap">{fmtDate(rental.startDate)}</td>
                  <td class="r">{inv ? money(inv.totals.total) : '—'}</td>
                  <td class="r">{inv ? money(Math.max(0, inv.totals.balance)) : '—'}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
        ) : <p class="muted" style="padding: 0 16px 12px">No car with him right now.</p>}
      </Card>
      <Card flush>
        <div class="card-tabs"><Tabs value={view} onChange={setView} tabs={[{ value: 'statement', label: 'Statement' }, { value: 'payments', label: 'Payments', count: acc.payments.length }]} /></div>
        {view === 'statement' ? (newest.length ? (
          <div class="table-wrap"><table>
            <thead><tr><th>Date</th><th>What</th><th class="r">Billed</th><th class="r">Paid</th><th class="r">He owed after</th></tr></thead>
            <tbody>{newest.map((r) => r.type === 'bill' ? (
              <tr>
                <td class="nowrap">{fmtDate(r.date)}</td>
                <td>{r.invoice.rental
                  ? <><Link href={`/rentals/${r.invoice.rental.id}`}>{r.invoice.rental.number}</Link> · {carName(byId('cars', r.invoice.rental.carId))}<div class="muted sm">{rentalSpan(r.invoice.rental)} · <Link href={`/invoices/${r.invoice.id}`}>{r.invoice.number}</Link></div></>
                  : <Link href={`/invoices/${r.invoice.id}`}>{r.invoice.number}</Link>}</td>
                <td class="r nowrap">{money(r.amount)}</td>
                <td />
                <td class="r nowrap">{money(r.balance)}</td>
              </tr>
            ) : (
              <tr>
                <td class="nowrap">{fmtDate(r.date)}</td>
                <td>{r.payment.onAccount ? 'Payment on account' : 'Payment'} · {r.payment.method || '—'}{r.payment.collectedBy && <span class="muted sm"> · collected by {r.payment.collectedBy}</span>}
                  <div class="muted sm">{r.payment.parts.map((p) => `${p.rentalNumber || p.invoiceNumber} ${money(p.amount)}`).join(' · ')}</div></td>
                <td />
                <td class="r nowrap pos">{money(r.amount)}</td>
                <td class="r nowrap">{money(r.balance)}</td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <Empty>No rentals or payments yet.</Empty>) : (acc.payments.length ? (
          <div class="table-wrap"><table>
            <thead><tr><th>Date</th><th>Method</th><th>Paid towards</th><th>Collected</th><th class="r">Amount</th><th /></tr></thead>
            <tbody>{[...acc.payments].reverse().map((p) => (
              <tr>
                <td class="nowrap">{fmtDate(p.date)}<div class="muted sm">{p.onAccount ? 'on account' : 'on one rental'}</div></td>
                <td>{p.method || '—'}{p.reference && <div class="muted sm">{p.reference}</div>}</td>
                <td>{p.parts.map((x) => <div class="sm"><Link href={`/invoices/${x.invoiceId}`}>{x.rentalNumber || x.invoiceNumber}</Link> {money(x.amount)}</div>)}</td>
                <td>{p.collectedBy ? <>{p.collectedBy}<div class="muted sm">{fmtDateTime(p.collectedAt)}</div></> : <span class="muted">Office</span>}</td>
                <td class="r nowrap"><strong>{money(p.amount)}</strong></td>
                <td class="r">{p.onAccount && isAdmin.value && <button class="btn sm ghost danger" onClick={() => undo(p)}>Undo</button>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <Empty>No payments yet.</Empty>)}
      </Card>
      {pay && <AccountPaymentForm customer={customer} owed={acc.owed} onClose={() => setPay(false)} />}
    </>
  );
}
