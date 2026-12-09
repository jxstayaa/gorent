import { useState } from 'preact/hooks';
import { api } from '../api.js';
import { data, byId, act, settings, isAdmin } from '../store.js';
import { PageHeader, Card, Search, Empty, FormModal, Field, Select, useForm, Link, DateRange, Stat, monthRange, DateInput, go } from '../components/ui.jsx';
import { moneyAmount, fmtDate, matches, sortBy, carLabel, todayStr, inRange, downloadFile, toCsv, looksLikeLbp } from '../util.js';
import { agencyExpenses } from '../../shared/reporting.js';
import { trackerHint } from '../components/Live.jsx';
import { PaidByField, PaidByNote, paidByText } from './Staff.jsx';

export function ExpenseForm({ item, preset = {}, onClose }) {
  const s = settings.value;
  const init = item ? { ...item } : { date: todayStr(), category: s.expenseCategories?.[0] || '', paymentMethod: s.paymentMethods?.[0] || '', currency: 'USD', ...preset };
  if (!init.currency) init.currency = 'USD';
  const f = useForm(init);
  const vendors = sortBy(data.value.vendors || [], (v) => v.name.toLowerCase());
  const currentVendor = f.v.vendor || '';
  const vendorOptions = [
    ...(currentVendor && !vendors.some((v) => v.name === currentVendor) ? [{ value: currentVendor, label: currentVendor }] : []),
    ...vendors.map((v) => ({ value: v.name, label: v.category ? `${v.name} · ${v.category}` : v.name })),
  ];
  const save = async () => {
    if (!looksLikeLbp(f.v.amount, f.v.currency)) return;
    if (await act(() => (item ? api.put(`/api/expenses/${item.id}`, f.v) : api.post('/api/expenses', f.v)), item ? 'Expense updated' : 'Expense added')) onClose();
  };
  const remove = async () => {
    if (confirm('Delete this expense?') && (await act(() => api.del(`/api/expenses/${item.id}`), 'Deleted'))) onClose();
  };
  return (
    <FormModal title={item ? 'Edit expense' : 'Add expense'} onClose={onClose} onSubmit={save}
      extraButtons={item && isAdmin.value && <button type="button" class="btn ghost danger" onClick={remove}>Delete</button>}>
      <div class="grid g2">
        <Field label="Date *"><DateInput required {...f.bind('date')} /></Field>
        <Field label="Cost *">
          <div class="money-line">
            <input type="number" step={f.v.currency === 'LBP' ? '1' : '0.01'} min="0" required {...f.bind('amount')} />
            <Select aria-label="Cost currency" options={[{ value: 'USD', label: 'US$' }, { value: 'LBP', label: 'L.L' }]} {...f.bind('currency')} />
          </div>
        </Field>
        <Field label="Category *"><Select required options={s.expenseCategories || []} {...f.bind('category')} /></Field>
        <Field label="Car" hint="Leave empty for general overhead"><Select placeholder="— General —" options={sortBy(data.value.cars, (c) => c.plate).map((c) => ({ value: c.id, label: carLabel(c) }))} {...f.bind('carId')} /></Field>
        <Field label="Vendor / paid to" hint={<>Saved vendors. <Link href="/vendors">Add one</Link> if it is missing.</>}>
          <Select placeholder="— Select vendor —" options={vendorOptions} {...f.bind('vendor')} />
        </Field>
        {!(f.v.byCustomer ?? !!f.v.rentalId) && <Field label="Payment method"><Select options={s.paymentMethods || []} placeholder="—" {...f.bind('paymentMethod')} /></Field>}
        <PaidByField f={f} />
        {f.v.carId && <Field label="Odometer (km)" hint={trackerHint(f.v.carId) || 'Optional. Saved in the car’s mileage history (e.g. at a fuel stop).'}><input type="number" step="any" min="0" {...f.bind('mileage')} /></Field>}
        <Field label="Description" span="2"><input {...f.bind('description')} /></Field>
        <Field label="Reference / receipt no." span="2"><input {...f.bind('reference')} /></Field>
      </div>
      {f.v.carId && !f.v.rentalId && <label class="check"><input type="checkbox" {...f.bind('initialCost', 'checkbox')} /> Initial cost of this car (buying it, first registration, plates). Not a monthly expense: it stays out of the monthly profit.</label>}
    </FormModal>
  );
}

export function Expenses() {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [range, setRange] = useState(monthRange());
  const [edit, setEdit] = useState(null);
  const d = data.value;
  const rows = sortBy([...d.expenses, ...agencyExpenses(d.documents)].filter((e) => (!cat || e.category === cat) && inRange(e.date, range[0] || '0000', range[1] || '9999') && matches(e, q, ['description', 'vendor', 'reference', 'category', (x) => byId('cars', x.carId)?.plate])), (e) => e.date, -1);
  // A car's initial cost is listed but not counted in the period's totals.
  const counted = rows.filter((e) => !e.initialCost);
  const usdRows = counted.filter((e) => e.currency !== 'LBP');
  const usdTotal = usdRows.reduce((s, e) => s + (+e.amount || 0), 0);
  const lbpTotal = counted.filter((e) => e.currency === 'LBP').reduce((s, e) => s + (+e.amount || 0), 0);
  const totalLabel = [(!lbpTotal || usdTotal) && moneyAmount(usdTotal, 'USD'), lbpTotal && moneyAmount(lbpTotal, 'LBP')].filter(Boolean).join(' · ');
  const byCat = {};
  for (const e of usdRows) byCat[e.category] = (byCat[e.category] || 0) + (+e.amount || 0);
  const top = Object.entries(byCat).sort((a, b) => b[1] - a[1]);

  const exportCsv = () => downloadFile(`expenses-${todayStr()}.csv`, toCsv([
    ['Date', 'Category', 'Car', 'Vendor', 'Description', 'Method', 'Paid by', 'Reference', 'Cost', 'Currency', 'Initial cost'],
    ...rows.map((e) => [e.date, e.category, byId('cars', e.carId)?.plate, e.vendor, e.description, e.paymentMethod, paidByText(e), e.reference, e.amount, e.currency === 'LBP' ? 'L.L' : 'US$', e.initialCost ? 'Yes' : '']),
  ]), 'text/csv');

  return (
    <>
      <PageHeader title="Expenses" sub="Fuel, insurance, salaries, rent and other costs (repairs go in Maintenance)">
        <button class="btn" onClick={exportCsv}>Export CSV</button>
        <button class="btn primary" onClick={() => setEdit({})}>+ Add expense</button>
      </PageHeader>
      <div class="toolbar">
        <DateRange from={range[0]} to={range[1]} onChange={(a, b) => setRange([a, b])} />
        <span class="grow" />
        <Select options={settings.value.expenseCategories || []} placeholder="All categories" value={cat} onChange={(e) => setCat(e.currentTarget.value)} />
        <Search value={q} onInput={setQ} />
      </div>
      <div class="stats">
        <Stat label="Total" value={totalLabel} sub={`${counted.length} entries${rows.length > counted.length ? ` · ${rows.length - counted.length} initial cost not counted` : ''}`} />
        {top.slice(0, 4).map(([k, v]) => <Stat label={k} value={moneyAmount(v, 'USD')} sub={`${Math.round((v / (usdTotal || 1)) * 100)}%`} />)}
      </div>
      <Card flush>
        {rows.length ? (
          <div class="table-wrap"><table>
            <thead><tr><th>Date</th><th>Category</th><th>Car</th><th>Description</th><th>Method</th><th class="r">Cost</th><th /></tr></thead>
            <tbody>{rows.map((e) => (
              <tr class="clickable" onClick={(ev) => { if (ev.target.closest('button,a')) return; e.agency ? go('/agency') : setEdit(e); }}>
                <td>{fmtDate(e.date)}</td><td>{e.category}</td>
                <td>{e.carId ? <Link href={`/cars/${e.carId}`}>{byId('cars', e.carId)?.plate}</Link> : <span class="muted">General</span>}</td>
                <td>{e.description || '—'}{e.vendor && <div class="muted sm">{e.vendor}</div>}{e.agency && <div class="muted sm">Agency paper</div>}{e.initialCost && <div class="muted sm">Initial cost of the car · not in monthly profit</div>}</td>
                <td>{e.paymentMethod || '—'}<PaidByNote row={e} /></td>
                <td class="r">{moneyAmount(e.amount, e.currency || 'USD')}</td>
                <td class="r nowrap">
                  {e.agency ? <Link class="btn sm" href="/agency">Agency</Link> : <>
                    <button class="btn sm" onClick={(ev) => { ev.stopPropagation(); setEdit(e); }}>Edit</button>
                    {isAdmin.value && <button class="btn sm ghost danger" onClick={(ev) => { ev.stopPropagation(); if (confirm('Delete this expense?')) act(() => api.del(`/api/expenses/${e.id}`), 'Deleted'); }}>Delete</button>}
                  </>}
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        ) : <Empty>No expenses in this period.</Empty>}
      </Card>
      {edit && <ExpenseForm item={edit.id ? edit : null} onClose={() => setEdit(null)} />}
    </>
  );
}
