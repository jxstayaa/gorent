import { useEffect, useState } from 'preact/hooks';
import { api } from '../api.js';
import { data, byId, act, settings, isAdmin } from '../store.js';
import { PageHeader, Card, Search, Empty, FormModal, Field, Select, useForm, Link } from '../components/ui.jsx';
import { DateInput, DateTimeInput } from '../components/DateTimeInput.jsx';
import { money, fmtDate, fmtDateTime, matches, sortBy, carLabel, nowLocal, todayStr } from '../util.js';
import { CollectedFields } from './Staff.jsx';

/** Who had the car and the odometer at that moment, as the server works it out. */
export function usePlacement(carId, at) {
  const [place, setPlace] = useState(null);
  useEffect(() => {
    setPlace(null);
    if (!carId || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(at || '')) return;
    let live = true;
    const timer = setTimeout(() => {
      api.get(`/api/cars/${carId}/km-at?at=${encodeURIComponent(at)}`).then((p) => live && setPlace(p)).catch(() => {});
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [carId, at]);
  return place;
}

export function DamageForm({ item, preset = {}, onClose }) {
  const f = useForm(item ? { ...item } : { at: nowLocal(), paidOn: todayStr(), method: settings.value.paymentMethods?.[0] || 'Cash', description: '', amount: '', outside: false, payerName: '', payerPhone: '', collectedBy: '', collectedAt: '', ...preset });
  const place = usePlacement(f.v.outside ? '' : f.v.carId, f.v.outside ? '' : f.v.at);
  const rental = !f.v.outside && place?.rentalId && byId('rentals', place.rentalId);
  const save = async () => {
    if (await act(() => (item ? api.put(`/api/damages/${item.id}`, f.v) : api.post('/api/damages', f.v)), item ? 'Damage payment updated' : 'Damage payment recorded')) onClose();
  };
  return (
    <FormModal title={item ? 'Edit damage payment' : 'Damage payment'} onClose={onClose} onSubmit={save} submitLabel={item ? 'Save' : 'Record payment'} size="lg">
      <div class="rental-form">
        <div class="grid g2">
          <Field label="Who damaged it *" span="2">
            <div class="seg" role="group" aria-label="Who damaged it">
              <button type="button" class={!f.v.outside ? 'on' : ''} onClick={() => f.set('outside', false)}>Customer</button>
              <button type="button" class={f.v.outside ? 'on' : ''} onClick={() => f.set('outside', true)}>Someone from outside</button>
            </div>
          </Field>
          <Field label="Car *" span="2">
            <Select required placeholder="Select…" options={sortBy(data.value.cars, (c) => c.plate).map((c) => ({ value: c.id, label: carLabel(c) }))} {...f.bind('carId')} />
          </Field>
          <Field label="When *" hint={f.v.outside ? 'When it happened' : 'While that customer had the car'}>
            <DateTimeInput required {...f.bind('at')} />
          </Field>
          {f.v.outside ? <>
            <Field label="Their name *"><input required placeholder="Who paid" {...f.bind('payerName')} /></Field>
            <Field label="Phone" hint="Optional"><input {...f.bind('payerPhone')} /></Field>
          </> : <span />}
          <Field label="What was damaged *"><input required placeholder="Dented door, broken mirror…" {...f.bind('description')} /></Field>
          <Field label="Money received *" hint="What they handed over"><input type="number" step="0.01" min="0" required {...f.bind('amount')} /></Field>
          <Field label="Paid on"><DateInput required {...f.bind('paidOn')} /></Field>
          <Field label="Method"><Select options={settings.value.paymentMethods?.length ? settings.value.paymentMethods : ['Cash']} {...f.bind('method')} /></Field>
          <CollectedFields f={f} />
          <Field label="Notes" span="2"><textarea rows="2" {...f.bind('notes')} /></Field>
        </div>
        <aside class="summary">
          <h4>Who pays</h4>
          {f.v.outside ? <>
            <p>{f.v.payerName || 'Someone from outside'} was not renting the car.</p>
            <p class="muted sm">The amount is invoiced to them and marked paid, so it counts as money received.</p>
          </> : !f.v.carId ? <p class="muted">Pick the car and when it happened.</p> : !place ? <p class="muted">Looking it up…</p> : rental ? <>
            <dl class="kv tight">
              <dt>Customer</dt><dd><Link href={`/customers/${rental.customerId}`}>{byId('customers', rental.customerId)?.name}</Link></dd>
              <dt>Rental</dt><dd><Link href={`/rentals/${rental.id}`}>{rental.number}</Link></dd>
            </dl>
            <p class="muted sm">The amount is added to the rental invoice and recorded as paid, so it counts as money received.</p>
          </> : <p class="muted">No rental had this car at that time. Choose “Someone from outside” if they were not a customer.</p>}
        </aside>
      </div>
    </FormModal>
  );
}

export function DamageTable({ rows, onEdit, hideCar }) {
  if (!rows.length) return <Empty>No damage payments.</Empty>;
  const remove = (x) => confirm(`Delete this damage payment? It is taken off ${x.outside ? 'their invoice' : `${byId('rentals', x.rentalId)?.number || 'the rental'} and its invoice`}.`) && act(() => api.del(`/api/damages/${x.id}`), 'Damage payment deleted');
  return (
    <div class="table-wrap"><table>
      <thead><tr><th>When</th>{!hideCar && <th>Car</th>}<th>Damage</th><th>Customer</th><th class="r">Paid</th><th>Paid on</th><th /></tr></thead>
      <tbody>{rows.map((x) => {
        const r = x.rentalId && byId('rentals', x.rentalId);
        const cust = x.customerId && byId('customers', x.customerId);
        return (
          <tr class="clickable" onClick={(e) => !e.target.closest('button,a') && onEdit?.(x)}>
            <td class="nowrap">{fmtDateTime(x.at)}</td>
            {!hideCar && <td><Link href={`/cars/${x.carId}`}>{carLabel(byId('cars', x.carId))}</Link></td>}
            <td>{x.description || '—'}{x.notes && <div class="muted sm">{x.notes}</div>}</td>
            <td>{x.outside
              ? <>{x.payerName || cust?.name || 'Someone from outside'}<div class="muted sm">Outside{x.payerPhone ? ` · ${x.payerPhone}` : ''}</div></>
              : cust ? <><Link href={`/customers/${cust.id}`}>{cust.name}</Link>{r && <div class="sm"><Link href={`/rentals/${r.id}`}>{r.number}</Link></div>}</> : '—'}</td>
            <td class="r nowrap">{money(x.amount)}{x.method && <div class="muted sm">{x.method}</div>}{x.collectedBy && <div class="sm"><Link href={`/employees/${encodeURIComponent(x.collectedBy)}`}>Collected by {x.collectedBy}</Link></div>}</td>
            <td class="nowrap">{fmtDate(x.paidOn)}</td>
            <td class="r nowrap">{isAdmin.value && <button class="btn sm ghost danger" onClick={() => remove(x)}>Delete</button>}</td>
          </tr>
        );
      })}</tbody>
    </table></div>
  );
}

export function Damages() {
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState(null);
  const all = data.value.damages || [];
  const rows = sortBy(all.filter((x) => matches(x, q, ['description', 'notes', 'method', 'payerName', 'payerPhone', (y) => carLabel(byId('cars', y.carId)), (y) => byId('customers', y.customerId)?.name, (y) => byId('rentals', y.rentalId)?.number])), (x) => x.at, -1);
  const total = rows.reduce((s, x) => s + (+x.amount || 0), 0);
  return (
    <>
      <PageHeader title="Damage" sub="When a customer or someone from outside damages a car and pays for it. The money is marked paid.">
        <button class="btn primary" onClick={() => setEdit({})}>+ Record damage payment</button>
      </PageHeader>
      <div class="toolbar">
        <span class="muted">{rows.length} payment{rows.length === 1 ? '' : 's'} · {money(total)}</span>
        <span class="grow" />
        <Search value={q} onInput={setQ} placeholder="Plate, customer, damage…" />
      </div>
      <Card flush><DamageTable rows={rows} onEdit={setEdit} /></Card>
      {edit && <DamageForm item={edit.id ? edit : null} onClose={() => setEdit(null)} />}
    </>
  );
}
