import { useEffect, useState } from 'preact/hooks';
import { api } from '../api.js';
import { data, byId, act, settings, isAdmin } from '../store.js';
import { PageHeader, Card, Tabs, Search, Empty, FormModal, Field, Select, useForm, Link, DateInput } from '../components/ui.jsx';
import { DateTimeInput } from '../components/DateTimeInput.jsx';
import { moneyAmount, money, num, fmtDate, fmtDateTime, matches, sortBy, carLabel, nowLocal, todayStr, downloadFile, toCsv } from '../util.js';

const CURRENCY = [{ value: 'USD', label: 'US$' }, { value: 'LBP', label: 'L.L' }];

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

export function FineForm({ item, preset = {}, onClose }) {
  const s = settings.value;
  const f = useForm(item ? { ...item } : { at: nowLocal(), violation: s.fineTypes?.[0] || '', currency: 'USD', ...preset });
  const place = usePlacement(f.v.carId, f.v.at);
  const rental = place?.rentalId && byId('rentals', place.rentalId);
  const charged = item && item.chargedAmount != null;
  const save = async () => {
    if (await act(() => (item ? api.put(`/api/fines/${item.id}`, f.v) : api.post('/api/fines', f.v)), item ? 'Fine updated' : 'Fine recorded')) onClose();
  };
  return (
    <FormModal title={item ? 'Edit traffic fine' : 'Record a traffic fine'} onClose={onClose} onSubmit={save} size="lg">
      <div class="rental-form">
        <div class="grid g2">
          <Field label="Car *" span="2">
            <Select required disabled={charged} placeholder="Select…" options={sortBy(data.value.cars, (c) => c.plate).map((c) => ({ value: c.id, label: carLabel(c) }))} {...f.bind('carId')} />
          </Field>
          <Field label="Date and time of the offence *" hint={charged ? 'On the customer’s bill: remove it there first to change' : 'As printed on the ticket'}>
            {charged ? <input disabled value={fmtDateTime(f.v.at)} /> : <DateTimeInput required {...f.bind('at')} />}
          </Field>
          <Field label="Violation"><Select options={s.fineTypes?.length ? s.fineTypes : ['Other']} {...f.bind('violation')} /></Field>
          <Field label="Amount *">
            <div class="money-line">
              <input type="number" step={f.v.currency === 'LBP' ? '1' : '0.01'} min="0" required disabled={!!item?.expenseId} {...f.bind('amount')} />
              <Select aria-label="Currency" disabled={!!item?.expenseId} options={CURRENCY} {...f.bind('currency')} />
            </div>
          </Field>
          <Field label="Ticket / reference no."><input {...f.bind('reference')} /></Field>
          <Field label="Location" span="2" hint={place?.address && place.address !== f.v.location ? <>GPS near that time: <button type="button" class="linkish" onClick={() => f.set('location', place.address)}>{place.address}</button></> : 'Leave empty to use the GPS position near that time'}>
            <input {...f.bind('location')} />
          </Field>
          <Field label="Notes" span="2"><textarea rows="2" {...f.bind('notes')} /></Field>
        </div>
        <aside class="summary">
          <h4>At that moment</h4>
          {!f.v.carId ? <p class="muted">Pick the car and the time on the ticket.</p> : !place ? <p class="muted">Looking it up…</p> : <>
            <dl class="kv tight">
              <dt>Driver</dt>
              <dd>{rental ? <><Link href={`/customers/${rental.customerId}`}>{byId('customers', rental.customerId)?.name}</Link> · <Link href={`/rentals/${rental.id}`}>{rental.number}</Link></> : <span class="muted">No rental: the car was with the company</span>}</dd>
              <dt>Odometer</dt><dd>{place.km == null ? '—' : `≈ ${num(Math.round(place.km))} km`}</dd>
            </dl>
            {place.note && <p class="muted sm">{place.note}</p>}
          </>}
        </aside>
      </div>
    </FormModal>
  );
}

function ChargeForm({ fine, onClose }) {
  const sameCurrency = (fine.currency || 'USD') === (settings.value.currency || 'USD');
  const f = useForm({ amount: sameCurrency ? fine.amount : '' });
  const r = byId('rentals', fine.rentalId);
  const save = async () => {
    if (await act(() => api.post(`/api/fines/${fine.id}/charge`, f.v), `Added to ${r?.number || 'the rental'}`)) onClose();
  };
  return (
    <FormModal title="Charge the fine to the customer" onClose={onClose} onSubmit={save} submitLabel="Add to the bill">
      <p>The fine is added as an extra charge on <strong>{r?.number}</strong> ({byId('customers', fine.customerId)?.name}). {r?.status === 'completed' ? 'Its invoice is updated now.' : 'It will be on the invoice when the car is returned.'}</p>
      <Field label={`Amount to charge (${settings.value.currency || 'USD'}) *`} hint={sameCurrency ? 'You can add an admin fee on top of the ticket' : `The ticket is ${moneyAmount(fine.amount, fine.currency)}. Enter it in the invoice currency.`}>
        <input type="number" step="0.01" min="0" required autofocus {...f.bind('amount')} />
      </Field>
    </FormModal>
  );
}

function PayForm({ fine, onClose }) {
  const f = useForm({ date: todayStr(), method: settings.value.paymentMethods?.[0] || 'Cash' });
  const save = async () => {
    if (await act(() => api.post(`/api/fines/${fine.id}/pay`, f.v), 'Marked paid · added to expenses')) onClose();
  };
  return (
    <FormModal title="Fine paid to the authority" onClose={onClose} onSubmit={save} submitLabel="Mark paid">
      <p class="muted">This records {moneyAmount(fine.amount, fine.currency)} as a “Traffic fines” expense on {byId('cars', fine.carId)?.plate}.</p>
      <div class="grid g2">
        <Field label="Paid on"><DateInput required {...f.bind('date')} /></Field>
        <Field label="Method"><Select options={settings.value.paymentMethods?.length ? settings.value.paymentMethods : ['Cash']} {...f.bind('method')} /></Field>
      </div>
    </FormModal>
  );
}

export function FineTable({ rows, onEdit, hideCar }) {
  const [charge, setCharge] = useState(null);
  const [pay, setPay] = useState(null);
  if (!rows.length) return <Empty>No traffic fines.</Empty>;
  const remove = (x) => confirm(`Delete this fine?${x.chargedAmount != null ? ' It is taken off the customer’s bill.' : ''}${x.expenseId ? ' Its expense is deleted too.' : ''}`) && act(() => api.del(`/api/fines/${x.id}`), 'Fine deleted');
  return (
    <>
      <div class="table-wrap"><table>
        <thead><tr><th>When</th>{!hideCar && <th>Car</th>}<th>Violation</th><th>Driver</th><th class="r">Odometer</th><th class="r">Fine</th><th>Customer bill</th><th>Paid</th><th /></tr></thead>
        <tbody>{rows.map((x) => {
          const r = x.rentalId && byId('rentals', x.rentalId);
          const cust = x.customerId && byId('customers', x.customerId);
          return (
            <tr class="clickable" onClick={(e) => !e.target.closest('button,a') && onEdit?.(x)}>
              <td class="nowrap">{fmtDateTime(x.at)}{x.reference && <div class="muted sm">{x.reference}</div>}</td>
              {!hideCar && <td><Link href={`/cars/${x.carId}`}>{carLabel(byId('cars', x.carId))}</Link></td>}
              <td>{x.violation || '—'}{x.location && <div class="muted sm">{x.location}</div>}</td>
              <td>{cust ? <><Link href={`/customers/${cust.id}`}>{cust.name}</Link><div class="sm"><Link href={`/rentals/${r?.id}`}>{r?.number}</Link></div></> : <span class="muted">Company</span>}</td>
              <td class="r nowrap" title={x.kmNote}>{x.km == null ? '—' : `≈ ${num(Math.round(x.km))} km`}</td>
              <td class="r nowrap">{moneyAmount(x.amount, x.currency)}</td>
              <td class="nowrap">{x.chargedAmount != null
                ? <><span class="badge green">{money(x.chargedAmount)}</span> <button class="btn sm ghost" onClick={() => act(() => api.post(`/api/fines/${x.id}/uncharge`), 'Taken off the bill')}>Undo</button></>
                : r ? <button class="btn sm" onClick={() => setCharge(x)}>Charge {r.number}</button> : <span class="muted sm">—</span>}</td>
              <td class="nowrap">{x.paidOn
                ? <><span class="badge green">{fmtDate(x.paidOn)}</span> <button class="btn sm ghost" onClick={() => act(() => api.post(`/api/fines/${x.id}/unpay`), 'Marked unpaid')}>Undo</button></>
                : <button class="btn sm" onClick={() => setPay(x)}>Mark paid</button>}</td>
              <td class="r nowrap">{isAdmin.value && <button class="btn sm ghost danger" onClick={() => remove(x)}>Delete</button>}</td>
            </tr>
          );
        })}</tbody>
      </table></div>
      {charge && <ChargeForm fine={charge} onClose={() => setCharge(null)} />}
      {pay && <PayForm fine={pay} onClose={() => setPay(null)} />}
    </>
  );
}

export function Fines() {
  const [tab, setTab] = useState('open');
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState(null);
  const all = data.value.fines || [];
  const groups = {
    open: (x) => !x.paidOn || (x.rentalId && x.chargedAmount == null),
    charge: (x) => x.rentalId && x.chargedAmount == null,
    unpaid: (x) => !x.paidOn,
    all: () => true,
  };
  const rows = sortBy(all.filter((x) => groups[tab](x) && matches(x, q, ['violation', 'reference', 'location', 'notes', (y) => carLabel(byId('cars', y.carId)), (y) => byId('customers', y.customerId)?.name])), (x) => x.at, -1);
  const exportCsv = () => downloadFile(`traffic-fines-${todayStr()}.csv`, toCsv([
    ['Date', 'Plate', 'Violation', 'Reference', 'Location', 'Amount', 'Currency', 'Rental', 'Customer', 'Odometer km', 'Odometer note', 'Charged to customer', 'Paid on'],
    ...rows.map((x) => [x.at.replace('T', ' '), byId('cars', x.carId)?.plate, x.violation, x.reference, x.location, x.amount, x.currency === 'LBP' ? 'L.L' : 'US$',
      byId('rentals', x.rentalId)?.number, byId('customers', x.customerId)?.name, x.km, x.kmNote, x.chargedAmount, x.paidOn]),
  ]), 'text/csv');
  return (
    <>
      <PageHeader title="Traffic fines" sub="Each ticket is matched to the rental that had the car, with the odometer at that moment">
        <button class="btn" onClick={exportCsv}>Export CSV</button>
        <button class="btn primary" onClick={() => setEdit({})}>+ Record fine</button>
      </PageHeader>
      <div class="toolbar">
        <Tabs value={tab} onChange={setTab} tabs={[
          { value: 'open', label: 'Open', count: all.filter(groups.open).length },
          { value: 'charge', label: 'To charge', count: all.filter(groups.charge).length },
          { value: 'unpaid', label: 'Unpaid', count: all.filter(groups.unpaid).length },
          { value: 'all', label: 'All', count: all.length },
        ]} />
        <span class="grow" />
        <Search value={q} onInput={setQ} placeholder="Plate, customer, ticket…" />
      </div>
      <Card flush><FineTable rows={rows} onEdit={setEdit} /></Card>
      {edit && <FineForm item={edit.id ? edit : null} onClose={() => setEdit(null)} />}
    </>
  );
}
