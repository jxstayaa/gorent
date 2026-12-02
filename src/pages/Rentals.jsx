import { DateInput, DateTimeInput } from '../components/DateTimeInput.jsx';
import { useState, useEffect } from 'preact/hooks';
import { api } from '../api.js';
import { data, byId, act, settings, isAdmin } from '../store.js';
import { PageHeader, Card, Badge, Tabs, Search, Empty, FormModal, Field, Select, useForm, Link, go } from '../components/ui.jsx';
import { money, num, fmtDate, matches, sortBy, carLabel, nowLocal, localDateTime, addDays, isOverdue, todayStr } from '../util.js';
import { rentalDays, isBlocking, round2, bookingEnd, OPEN_RETURN, carClash, currentOutMileage } from '../../shared/calc.js';
import { rentTotals, rentPrepaid, rentPeriodPrice, invTotals, customerAlerts, amountLeft } from '../finance.js';
import { RentalTable, Alerts } from './Cars.jsx';
import { CustomerForm } from './Customers.jsx';
import { LiveStatus, trackOf, trackerHint } from '../components/Live.jsx';
import { DamageForm, DamageTable } from './Damages.jsx';
import { CollectedFields } from './Staff.jsx';

/** Odometer to suggest for a car: its live (GPS) mileage, rounded to 0.1 km. */
const liveKm = (car) => (car?.mileage == null ? '' : Math.round(+car.mileage * 10) / 10);

const FUEL = ['Empty', '1/4', '1/2', '3/4', 'Full'];

function suggestRate(car, days) {
  if (!car) return '';
  if (days >= 30 && car.monthlyRate) return round2(car.monthlyRate / 30);
  if (days >= 7 && car.weeklyRate) return round2(car.weeklyRate / 7);
  return car.dailyRate || 0;
}

function chargeLabel(r, t) {
  if (r.rateMode === 'monthly') {
    const n = t.months;
    return `${n} month${n === 1 ? '' : 's'} × ${money(r.monthlyRate)} / month`;
  }
  return `${t.days} day${t.days === 1 ? '' : 's'} × ${money(r.dailyRate)}`;
}

function periodLabel(p) {
  if (p.whole) return 'whole rental';
  if (!p.count) return money(p.amount);
  const unit = p.unit === 'months' ? 'month' : 'day';
  return `${p.count} ${unit}${p.count === 1 ? '' : 's'} · ${money(p.amount)}`;
}

/** Pre-paid period, paid-through date and next payment, as definition-list rows. */
function PrepaidRows({ r, showNext = true }) {
  const p = rentPrepaid(r);
  if (!p) return null;
  const closed = r.status === 'completed' || r.status === 'cancelled';
  return (
    <>
      <dt>Pre-paid</dt><dd>{periodLabel(p)}</dd>
      {!p.whole && p.paid > p.amount + 0.004 && <><dt>Paid so far</dt><dd>{money(p.paid)}</dd></>}
      {!p.whole && <><dt>Paid until</dt><dd>{p.full ? 'End of rental' : fmtDate(p.paidThrough)}</dd></>}
      {showNext && r.openEnded && !p.full && !closed && <><dt>Next payment</dt><dd class={new Date(p.paidThrough) < new Date() ? 'neg' : ''}>{fmtDate(p.paidThrough)} · {money(p.nextAmount)} {p.nextDays === 30 ? 'for 1 month' : `for ${p.nextDays} day${p.nextDays === 1 ? '' : 's'}`}</dd></>}
    </>
  );
}

function defaultStart() {
  const d = new Date();
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  return d;
}

export function RentalForm({ rental, preset = {}, onClose }) {
  const start = defaultStart();
  const f = useForm(rental ? structuredClone(rental) : {
    startDate: localDateTime(start), endDate: localDateTime(addDays(start, 1)), extras: [], discount: 0,
    rateMode: 'daily', kmLimitPerDay: '', extraKmRate: '', ...preset,
  });
  const [rateTouched, setRateTouched] = useState(!!rental);
  const [newCustomer, setNewCustomer] = useState(false);
  const d = data.value;
  const s = settings.value;
  const car = byId('cars', f.v.carId);
  const customer = byId('customers', f.v.customerId);
  const openReturn = !!f.v.openEnded;
  const days = openReturn ? 0 : rentalDays(f.v.startDate, f.v.endDate, s.graceHours);

  const monthly = f.v.rateMode === 'monthly';
  const prepaidUnit = f.v.prepaidUnit || (monthly ? 'months' : 'days');
  const formPlan = f.v.prepaid ? rentPrepaid({ ...f.v, prepaidUnit, status: rental?.status || 'reserved' }) : null;
  const suggestedPrepaid =f.v.prepaid && +f.v.prepaidCount > 0 ? rentPrepaid({ ...f.v, prepaidUnit, prepaidAmount: null, status: 'reserved' })?.amount : 0;
  useEffect(() => {
    if (rateTouched || !car) return;
    if (monthly) f.set('monthlyRate', car.monthlyRate || 0);
    else f.set('dailyRate', suggestRate(car, days));
  }, [f.v.carId, days, monthly]);
  useEffect(() => {
    if (!rental && car && (f.v.deposit === undefined || f.v.deposit === '')) f.set('deposit', car.deposit || 0);
  }, [f.v.carId]);

  const formEnd = openReturn ? OPEN_RETURN : f.v.endDate;
  const busyCar = (c) => c.status === 'out_of_service' || !!carClash(d.rentals, c.id, f.v.startDate, formEnd, rental?.id);
  const carOptions = sortBy(d.cars, (c) => c.plate).map((c) => {
    const busy = busyCar(c);
    const quoted = !monthly && c.id === f.v.carId && f.v.dailyRate !== '' && f.v.dailyRate != null
      ? f.v.dailyRate
      : suggestRate(c, days) || c.dailyRate || 0;
    const price = monthly ? `${money(c.monthlyRate || 0)}/month` : `${money(quoted)}/day`;
    return { value: c.id, label: `${c.plate} · ${c.make} ${c.model} · ${price}${busy ? ' — unavailable' : c.status === 'maintenance' ? ' — in maintenance' : ''}`, disabled: busy && c.id !== rental?.carId };
  });

  const setMode = (mode) => {
    setRateTouched(false);
    const grace = s.graceHours;
    f.setV((current) => {
      const next = { ...current, rateMode: mode };
      if (!rental && mode === 'monthly' && !current.openEnded) {
        const startAt = new Date(current.startDate);
        if (!isNaN(startAt)) next.endDate = localDateTime(addDays(startAt, 30));
      }
      if (car && mode === 'monthly') next.monthlyRate = car.monthlyRate || 0;
      if (car && mode === 'daily') next.dailyRate = suggestRate(car, rentalDays(current.startDate, next.endDate, grace));
      return next;
    });
  };

  const hasExtra = (name) => (f.v.extras || []).some((e) => e.name === name);
  const toggleExtra = (x) => f.set('extras', hasExtra(x.name) ? f.v.extras.filter((e) => e.name !== x.name) : [...(f.v.extras || []), { ...x }]);
  const t = rentTotals({ ...f.v, status: 'reserved' });

  const save = async () => {
    const res = await act(() => (rental ? api.put(`/api/rentals/${rental.id}`, f.v) : api.post('/api/rentals', f.v)), rental ? 'Rental updated' : 'Reservation created');
    if (res) { onClose(); if (!rental) go(`/rentals/${res.id}`); }
  };

  return (
    <>
      <FormModal title={rental ? `Edit ${rental.number}` : 'New rental'} onClose={onClose} onSubmit={save} submitLabel={rental ? 'Save' : 'Create reservation'} size="xl">
        <div class="rental-form">
          <div>
            <div class="grid g2">
              <Field label="Customer *" span="2">
                <div class="inline">
                  <Select required placeholder="Select customer…" options={sortBy(d.customers, (c) => c.name.toLowerCase()).map((c) => ({ value: c.id, label: `${c.name} · ${c.phone}${c.blacklisted ? ' — BLACKLISTED' : ''}`, disabled: c.blacklisted }))} {...f.bind('customerId')} />
                  <button type="button" class="btn" onClick={() => setNewCustomer(true)}>+ New</button>
                </div>
              </Field>
              {customer && <div class="span-2"><Alerts list={customerAlerts(customer)} /></div>}
              <Field label="Pick-up *"><DateTimeInput required {...f.bind('startDate')} /></Field>
              {openReturn ? <Field label="Return" hint={monthly ? 'The customer pays the monthly rate for the time the car is out (under 30 days counts as one month). The invoice is made when it comes back.' : 'The customer pays the daily rate for each day the car is out. The invoice is made when it comes back.'}><span class="muted">Not set</span></Field>
                : <Field label="Return *"><DateTimeInput required min={f.v.startDate} {...f.bind('endDate')} /></Field>}
              <Field label="Return date" span="2">
                <span class="check"><input type="checkbox" checked={openReturn} onChange={(e) => {
                  const on = e.currentTarget.checked;
                  setRateTouched(false);
                  f.setV((v) => {
                    const next = { ...v, openEnded: on };
                    if (!on && (!v.endDate || String(v.endDate).startsWith('9999'))) {
                      const startAt = new Date(v.startDate);
                      next.endDate = Number.isNaN(+startAt) ? '' : localDateTime(addDays(startAt, v.rateMode === 'monthly' ? 30 : 1));
                    }
                    return next;
                  });
                }} /> Return date not set</span>
              </Field>
              <Field label="Payment" span="2">
                <span class="check"><input type="checkbox" {...f.bind('prepaid', 'checkbox')} /> Pre-paid</span>
                <span class="field-hint">Leave both empty if the whole rental is pre-paid. The pre-paid amount is recorded on the invoice: at check-out for a known return, when the car comes back for an open return. Later payments on the invoice move the next payment date. A month is 30 days.</span>
              </Field>
              {f.v.prepaid && (
                <Field label="Pre-paid for" span="2">
                  <div class="inline">
                    <input type="number" min="1" step="1" class="w-amt" placeholder="Whole rental" value={f.v.prepaidCount ?? ''} onInput={(e) => f.set('prepaidCount', e.currentTarget.value)} />
                    <div class="seg" role="group" aria-label="Pre-paid unit">
                      <button type="button" class={prepaidUnit === 'days' ? 'on' : ''} onClick={() => f.set('prepaidUnit', 'days')}>Days</button>
                      <button type="button" class={prepaidUnit === 'months' ? 'on' : ''} onClick={() => f.set('prepaidUnit', 'months')}>Months</button>
                    </div>
                  </div>
                </Field>
              )}
              {f.v.prepaid && (
                <Field label="Amount pre-paid" span="2" hint="The money the customer paid in advance. Leave empty to use the rate × the period.">
                  <input type="number" step="0.01" min="0" class="w-amt" placeholder={suggestedPrepaid ? String(suggestedPrepaid) : 'Whole rental'} value={f.v.prepaidAmount ?? ''} onInput={(e) => f.set('prepaidAmount', e.currentTarget.value)} />
                </Field>
              )}
              <Field label="Car *" span="2" hint="Cars already booked for these dates are disabled."><Select required placeholder="Select car…" options={carOptions} {...f.bind('carId')} /></Field>
              <Field label="Billing" span="2">
                <div class="seg" role="group" aria-label="Billing">
                  <button type="button" class={!monthly ? 'on' : ''} onClick={() => setMode('daily')}>Per day</button>
                  <button type="button" class={monthly ? 'on' : ''} onClick={() => setMode('monthly')}>Per month</button>
                </div>
              </Field>
              {monthly ? (
                <Field label="Monthly rate *" hint="Under 30 days is billed as one full month. Extra days are a fraction of this price.">
                  <input type="number" step="0.01" min="0" required value={f.v.monthlyRate ?? ''} onInput={(e) => { setRateTouched(true); f.set('monthlyRate', e.currentTarget.value); }} />
                </Field>
              ) : (
                <Field label="Daily rate *" hint={car && (car.weeklyRate || car.monthlyRate) ? 'A week or more uses the weekly price, and 30 days or more uses the monthly price, spread per day' : ''}>
                  <input type="number" step="0.01" min="0" required value={f.v.dailyRate ?? ''} onInput={(e) => { setRateTouched(true); f.set('dailyRate', e.currentTarget.value); }} />
                </Field>
              )}
              <Field label="Discount (amount)"><input type="number" step="0.01" min="0" {...f.bind('discount')} /></Field>
              <Field label="Security deposit"><input type="number" step="0.01" min="0" {...f.bind('deposit')} /></Field>
              <Field label="Additional driver"><input {...f.bind('additionalDriver')} /></Field>
              <Field label="Km limit per day" hint="Empty = unlimited"><input type="number" min="0" {...f.bind('kmLimitPerDay')} /></Field>
              <Field label="Price per extra km"><input type="number" step="0.01" min="0" {...f.bind('extraKmRate')} /></Field>
              <Field label="Pick-up location"><input {...f.bind('pickupLocation')} /></Field>
              <Field label="Return location"><input {...f.bind('returnLocation')} /></Field>
            </div>
            {!!(s.extrasCatalog || []).length && (
              <>
                <h4 class="form-section">Extras</h4>
                <div class="extras">
                  {s.extrasCatalog.map((x) => (
                    <label class={`extra ${hasExtra(x.name) ? 'on' : ''}`}>
                      <input type="checkbox" checked={hasExtra(x.name)} onChange={() => toggleExtra(x)} />
                      <span>{x.name}</span>
                      <span class="muted">{money(x.price)}{x.perDay ? '/day' : ''}</span>
                    </label>
                  ))}
                </div>
              </>
            )}
            <Field label="Notes"><textarea rows="2" {...f.bind('notes')} /></Field>
          </div>
          <aside class="summary">
            <h4>Summary</h4>
            {car && <p class="muted sm">{carLabel(car)}</p>}
            {openReturn && <p class="muted sm">No return date. {monthly ? `Charged ${money(f.v.monthlyRate || 0)} per month while the car is out.` : `Charged ${money(f.v.dailyRate || 0)} for each day the car is out.`}</p>}
            {f.v.prepaid && <dl class="kv tight"><PrepaidRows r={{ ...f.v, prepaidUnit, status: rental?.status || 'reserved' }} showNext={false} /></dl>}
            {!openReturn && <dl class="kv tight">
              <dt>{chargeLabel(f.v, t)}</dt><dd>{money(t.base)}</dd>
              {t.extras > 0 && <><dt>Extras</dt><dd>{money(t.extras)}</dd></>}
              {t.discount > 0 && <><dt>Discount</dt><dd>−{money(t.discount)}</dd></>}
              <dt>Subtotal</dt><dd>{money(t.subtotal)}</dd>
              {t.tax > 0 && <><dt>VAT ({t.taxRate}%)</dt><dd>{money(t.tax)}</dd></>}
            </dl>}
            {!openReturn && <div class="summary-total"><span>Estimated total</span><strong>{money(t.total)}</strong></div>}
            {+f.v.deposit > 0 && <p class="muted sm">+ {money(f.v.deposit)} refundable deposit</p>}
            {formPlan && !formPlan.whole && !openReturn && round2(t.total - formPlan.amount) > 0.004 && (
              <div class="summary-total"><span>Next payment due {fmtDate(f.v.endDate)}</span><strong>{money(round2(t.total - formPlan.amount))}</strong></div>
            )}
            {formPlan && openReturn && !formPlan.full && (
              <div class="summary-total"><span>Next payment due {fmtDate(formPlan.paidThrough)} ({monthly ? 'monthly' : 'daily'})</span><strong>{money(formPlan.nextAmount)}</strong></div>
            )}
          </aside>
        </div>
      </FormModal>
      {newCustomer && <CustomerForm onClose={() => setNewCustomer(false)} onSaved={(c) => f.set('customerId', c.id)} />}
    </>
  );
}

export function Rentals() {
  const [tab, setTab] = useState('active');
  const [q, setQ] = useState('');
  const [modal, setModal] = useState(false);
  const all = data.value.rentals;
  const groups = {
    reserved: (r) => r.status === 'reserved',
    active: (r) => r.status === 'active',
    overdue: isOverdue,
    completed: (r) => r.status === 'completed',
    cancelled: (r) => r.status === 'cancelled',
    all: () => true,
  };
  const search = (r) => matches(r, q, ['number', (x) => byId('customers', x.customerId)?.name, (x) => byId('customers', x.customerId)?.phone, (x) => carLabel(byId('cars', x.carId))]);
  const open = tab === 'reserved' || tab === 'active' || tab === 'overdue';
  const rows = sortBy(all.filter((r) => groups[tab](r) && search(r)), (r) => (tab === 'reserved' ? r.startDate : open ? r.endDate : r.startDate), open ? 1 : -1);
  const count = (k) => all.filter(groups[k]).length;
  return (
    <>
      <PageHeader title="Rentals" sub="Reservations, cars out, returns">
        <button class="btn primary" onClick={() => setModal(true)}>+ New rental</button>
      </PageHeader>
      <div class="toolbar">
        <Tabs value={tab} onChange={setTab} tabs={[
          { value: 'reserved', label: 'Reserved', count: count('reserved') },
          { value: 'active', label: 'Out now', count: count('active') },
          { value: 'overdue', label: 'Overdue', count: count('overdue') },
          { value: 'completed', label: 'Completed', count: count('completed') },
          { value: 'cancelled', label: 'Cancelled' },
          { value: 'all', label: 'All' },
        ]} />
        <span class="grow" />
        <Search value={q} onInput={setQ} placeholder="Number, customer, plate…" />
      </div>
      <Card flush><RentalTable rows={rows} /></Card>
      {modal && <RentalForm onClose={() => setModal(false)} />}
    </>
  );
}

function CheckoutForm({ rental, onClose }) {
  const car = byId('cars', rental.carId);
  const f = useForm({ startMileage: liveKm(car) || 0, fuelOut: 'Full', conditionOut: '', startDate: rental.startDate });
  const save = async () => {
    if (await act(() => api.post(`/api/rentals/${rental.id}/checkout`, f.v), 'Car checked out')) onClose();
  };
  return (
    <FormModal title={`Check out ${car?.plate || ''}`} onClose={onClose} onSubmit={save} submitLabel="Hand over car">
      <div class="grid g2">
        <Field label="Pick-up time"><DateTimeInput required {...f.bind('startDate')} /></Field>
        <Field label="Odometer (km)" hint={trackerHint(car?.id) || 'Read it off the dashboard'}><input type="number" step="any" min="0" required {...f.bind('startMileage')} /></Field>
        <Field label="Fuel level"><Select options={FUEL} {...f.bind('fuelOut')} /></Field>
        <span />
        <Field label="Condition / existing damage" span="2"><textarea rows="3" placeholder="Scratches, dents, missing items…" {...f.bind('conditionOut')} /></Field>
      </div>
    </FormModal>
  );
}

function vehicleName(id) {
  const c = byId('cars', id);
  return c ? `${c.make} ${c.model} (${c.plate})` : 'another car';
}

function SwitchForm({ rental, onClose }) {
  const d = data.value;
  const from = byId('cars', rental.carId);
  const outAt = +currentOutMileage(rental) || 0;
  const f = useForm({ carId: '', at: nowLocal(), fromMileage: trackOf(from?.id) ? liveKm(from) : '', toMileage: '' });
  const to = byId('cars', f.v.carId);
  useEffect(() => {
    if (to) f.set('toMileage', liveKm(to) || 0);
  }, [f.v.carId]);
  const end = bookingEnd(rental);
  const options = sortBy(d.cars.filter((c) => c.id !== rental.carId), (c) => c.plate).map((c) => {
    const blocked = c.status === 'out_of_service' || c.status === 'maintenance' || c.status === 'rented' || !!carClash(d.rentals, c.id, f.v.at || rental.startDate, end, rental.id);
    return { value: c.id, label: `${c.plate} · ${c.make} ${c.model}${blocked ? ' — unavailable' : ''}`, disabled: blocked };
  });
  const save = async () => {
    if (!f.v.carId) return;
    if (await act(() => api.post(`/api/rentals/${rental.id}/switch`, f.v), 'Car switched')) onClose();
  };
  return (
    <FormModal title={`Switch car · ${rental.number}`} onClose={onClose} onSubmit={save} submitLabel="Switch car" size="lg">
      <div class="rental-form">
        <div class="grid g2">
          <Field label="New car" span="2"><Select options={options} placeholder="Choose a car" required {...f.bind('carId')} /></Field>
          <Field label="Switched at"><DateTimeInput required min={rental.startDate} {...f.bind('at')} /></Field>
          <span />
          <Field label={`${from?.plate || 'Current car'} returned at (km)`} hint={`Went out at ${num(outAt)} km${trackerHint(from?.id) ? ` · ${trackerHint(from?.id)}` : ''}`}><input type="number" step="any" min={outAt} required {...f.bind('fromMileage')} /></Field>
          <Field label={`${to?.plate || 'New car'} going out at (km)`} hint={trackerHint(to?.id)}><input type="number" step="any" min="0" required {...f.bind('toMileage')} /></Field>
        </div>
        <aside class="summary">
          <h4>Switch</h4>
          {to ? <>
            <p><strong>{vehicleName(from?.id)} → {vehicleName(to.id)}</strong></p>
            <p class="muted">{from?.plate} is returned and becomes available. The rental continues on {to.plate}.</p>
          </> : <p class="muted">Pick the car the customer is taking. The car they have now is returned.</p>}
        </aside>
      </div>
    </FormModal>
  );
}

function PrepayForm({ rental, onClose }) {
  const plan = rentPrepaid(rental);
  const f = useForm({ count: 1, unit: plan && !plan.whole ? plan.unit : rental.rateMode === 'monthly' ? 'months' : 'days', amount: '', date: todayStr(), method: settings.value.paymentMethods?.[0] || 'Cash', collectedBy: '', collectedAt: '' });
  const suggested = rentPeriodPrice(rental, f.v.count, f.v.unit);
  const amount = f.v.amount === '' ? suggested : +f.v.amount || 0;
  // Where the paid-until date lands after this payment
  const after = plan && !plan.whole
    ? rentPrepaid({ ...rental, prepaidAmount: plan.amount + amount })
    : rentPrepaid({ ...rental, prepaid: true, prepaidCount: f.v.count, prepaidUnit: f.v.unit, prepaidAmount: amount });
  const save = async () => {
    if (await act(() => api.post(`/api/rentals/${rental.id}/prepay`, f.v), 'Pre-payment added')) onClose();
  };
  return (
    <FormModal title={`Add pre-payment · ${rental.number}`} onClose={onClose} onSubmit={save} submitLabel="Add pre-payment">
      <div class="grid g2">
        <Field label="Paid for *">
          <div class="inline">
            <input type="number" min="1" step="1" required class="w-amt" {...f.bind('count')} />
            <div class="seg" role="group" aria-label="Unit">
              <button type="button" class={f.v.unit === 'days' ? 'on' : ''} onClick={() => f.set('unit', 'days')}>Days</button>
              <button type="button" class={f.v.unit === 'months' ? 'on' : ''} onClick={() => f.set('unit', 'months')}>Months</button>
            </div>
          </div>
        </Field>
        <Field label="Amount" hint="Empty = the rate × the period"><input type="number" step="0.01" min="0" placeholder={String(suggested)} {...f.bind('amount')} /></Field>
        <Field label="Date"><DateInput {...f.bind('date')} /></Field>
        <Field label="Method"><Select options={settings.value.paymentMethods?.length ? settings.value.paymentMethods : ['Cash']} {...f.bind('method')} /></Field>
        <CollectedFields f={f} />
      </div>
      {after && <p class="muted">{plan && !plan.full && !plan.whole && <>Paid until now: {fmtDate(plan.paidThrough)}. </>}
        {after.full ? 'This covers the rest of the rental.' : <>After this payment: paid until <strong>{fmtDate(after.paidThrough)}</strong>, next payment {money(after.nextAmount)}.</>}</p>}
    </FormModal>
  );
}

const QUICK_CHARGES =['Fuel refill', 'Cleaning', 'Damage', 'Late return', 'Traffic fine', 'Tolls'];

function ReturnForm({ rental, onClose }) {
  const car = byId('cars', rental.carId);
  const outKm = +currentOutMileage(rental) || 0;
  // A tracked car comes back with its GPS odometer filled in; staff check it against the dashboard
  const suggested = trackOf(rental.carId) && +car?.mileage >= outKm ? liveKm(car) : '';
  const f = useForm({ returnDate: nowLocal(), endMileage: suggested, fuelIn: rental.fuelOut || 'Full', conditionIn: '', damageNotes: '', extraCharges: [], depositRefunded: true });
  const charges = f.v.extraCharges;
  const setCharge = (i, k, val) => f.set('extraCharges', charges.map((c, j) => (j === i ? { ...c, [k]: val } : c)));
  // Traffic fines already charged to this rental stay on the bill
  const fineCharges = (rental.extraCharges || []).filter((c) => c.fineId);
  const t = rentTotals({ ...rental, ...f.v, extraCharges: [...fineCharges, ...charges], status: 'completed' });
  const planned = rentalDays(rental.startDate, rental.endDate, settings.value.graceHours);
  const save = async () => {
    const res = await act(() => api.post(`/api/rentals/${rental.id}/return`, f.v), 'Car returned · invoice ready');
    if (res) { onClose(); go(`/invoices/${res.invoice.id}`); }
  };
  return (
    <FormModal title={`Return ${rental.number}`} onClose={onClose} onSubmit={save} submitLabel="Complete return & invoice" size="lg">
      <div class="rental-form">
        <div>
          <div class="grid g2">
            <Field label="Returned at"><DateTimeInput required min={rental.startDate} {...f.bind('returnDate')} /></Field>
            <Field label="Odometer (km)" hint={`Out at ${num(outKm)} km${trackerHint(rental.carId) ? ` · ${trackerHint(rental.carId)}` : ''}`}><input type="number" step="any" required min={outKm} {...f.bind('endMileage')} /></Field>
            <Field label="Fuel level" hint={`Out: ${rental.fuelOut || '—'}`}><Select options={FUEL} {...f.bind('fuelIn')} /></Field>
            <span />
            <Field label="Condition on return" span="2"><textarea rows="2" {...f.bind('conditionIn')} /></Field>
            <Field label="New damage" span="2"><textarea rows="2" placeholder="Leave empty if none" {...f.bind('damageNotes')} /></Field>
          </div>
          <h4 class="form-section">Extra charges</h4>
          {fineCharges.map((c) => <div class="inline line-row"><span class="grow">{c.description}</span><strong>{money(c.amount)}</strong></div>)}
          {charges.map((c, i) => (
            <div class="inline line-row">
              <input placeholder="Description" value={c.description} onInput={(e) => setCharge(i, 'description', e.currentTarget.value)} />
              <input type="number" step="0.01" placeholder="Amount" class="w-amt" value={c.amount} onInput={(e) => setCharge(i, 'amount', e.currentTarget.value)} />
              <button type="button" class="icon-btn" onClick={() => f.set('extraCharges', charges.filter((_, j) => j !== i))} aria-label="Remove">✕</button>
            </div>
          ))}
          <div class="chips">
            {QUICK_CHARGES.map((q) => <button type="button" class="chip" onClick={() => f.set('extraCharges', [...charges, { description: q, amount: '' }])}>+ {q}</button>)}
          </div>
          {+rental.deposit > 0 && <label class="check"><input type="checkbox" {...f.bind('depositRefunded', 'checkbox')} /> Deposit of {money(rental.deposit)} refunded to customer</label>}
        </div>
        <aside class="summary">
          <h4>Final bill</h4>
          <dl class="kv tight">
            <dt>{chargeLabel(rental, t)}</dt><dd>{money(t.base)}</dd>
            {t.days > planned && <><dt class="neg">↳ {t.days - planned} day(s) late</dt><dd /></>}
            {t.extras > 0 && <><dt>Extras</dt><dd>{money(t.extras)}</dd></>}
            {t.driven > 0 && <><dt>Driven</dt><dd>{num(t.driven)} km / {num(Math.round(t.driven * 1000))} m</dd></>}
            {t.kmCharge > 0 && <><dt>Extra km ({num(t.extraKm)})</dt><dd>{money(t.kmCharge)}</dd></>}
            {t.charges > 0 && <><dt>Extra charges</dt><dd>{money(t.charges)}</dd></>}
            {t.discount > 0 && <><dt>Discount</dt><dd>−{money(t.discount)}</dd></>}
            {t.tax > 0 && <><dt>Tax</dt><dd>{money(t.tax)}</dd></>}
          </dl>
          <div class="summary-total"><span>Total</span><strong>{money(t.total)}</strong></div>
        </aside>
      </div>
    </FormModal>
  );
}

export function RentalDetail({ id }) {
  const r = byId('rentals', id);
  const [modal, setModal] = useState(null);
  const [damageEdit, setDamageEdit] = useState(null);
  if (!r) return <Empty>Rental not found. <Link href="/rentals">Back</Link></Empty>;
  const car = byId('cars', r.carId);
  const cust = byId('customers', r.customerId);
  const inv = r.invoiceId && byId('invoices', r.invoiceId);
  const it = inv && invTotals(inv);
  const t = rentTotals(r);
  const s = settings.value;
  const plan = isBlocking(r) ? rentPrepaid(r) : null;
  const nextDue = plan && r.openEnded && !plan.full ? ` · next payment ${fmtDate(plan.paidThrough)} (${money(plan.nextAmount)})` : '';
  const switched = (r.switches || []).map((s) => `${vehicleName(s.fromCarId)} → ${vehicleName(s.toCarId)}`).join(', then ');
  // While the car is out, the GPS odometer shows how far the customer has driven so far
  const live = r.status === 'active' && car && trackOf(car.id);
  const drivenNow = live ? rentTotals({ ...r, status: 'completed', returnDate: nowLocal(), endMileage: Math.max(+car.mileage || 0, +currentOutMileage(r) || 0) }) : null;
  const allowance = drivenNow && +r.kmLimitPerDay > 0 ? +r.kmLimitPerDay * drivenNow.days : null;

  const cancel = async () => {
    const reason = prompt('Cancel this rental? Reason (optional):');
    if (reason === null) return;
    act(() => api.post(`/api/rentals/${id}/cancel`, { reason }), 'Rental cancelled');
  };
  const invoiceNow = async () => {
    const res = await act(() => api.post(`/api/rentals/${id}/invoice`), 'Invoice created');
    if (res) go(`/invoices/${res.id}`);
  };
  const remove = async () => {
    if (!confirm(`Delete ${r.number}?`)) return;
    if (await act(() => api.del(`/api/rentals/${id}`), 'Rental deleted')) go('/rentals');
  };
  const undoReturn = async () => {
    if (!confirm('Put this car back out? The return was a mistake and the rental continues.')) return;
    await act(() => api.post(`/api/rentals/${id}/reopen`), 'Rental is out again');
  };

  return (
    <>
      <div class="crumbs"><Link href="/rentals">Rentals</Link> / {r.number}</div>
      <PageHeader title={<>Rental {r.number} <RentalBadgeInline r={r} /></>} sub={`${fmtDate(r.startDate)} → ${r.openEnded && r.status !== 'completed' ? 'Open return' : fmtDate(r.returnDate || r.endDate)} · ${r.openEnded && r.status !== 'completed' ? (r.status === 'active' ? `${t.days} day${t.days === 1 ? '' : 's'} so far` : 'billed for the days out') : `${t.days} day${t.days === 1 ? '' : 's'}`}${r.rateMode === 'monthly' ? ` · ${t.months} month${t.months === 1 ? '' : 's'}` : ''}${r.prepaid ? ' · pre-paid' : ''}${switched ? ` · switched from ${switched}` : ''}${nextDue}`}>
        {r.status === 'reserved' && <button class="btn primary" onClick={() => setModal('out')}>Check out car</button>}
        {r.status === 'active' && <button class="btn primary" onClick={() => setModal('in')}>Return car</button>}
        {r.status === 'active' && <button class="btn" onClick={() => setModal('switch')}>Switch car</button>}
        {isBlocking(r) && <button class="btn" onClick={() => setModal('prepay')}>Add pre-payment</button>}
        {isBlocking(r) && <button class="btn" onClick={() => setModal('edit')}>{r.status === 'active' ? 'Edit / extend' : 'Edit'}</button>}
        {inv ? <Link class="btn" href={`/invoices/${inv.id}`}>Invoice {inv.number}</Link> : r.status !== 'cancelled' && <button class="btn" onClick={invoiceNow}>Create invoice</button>}
        {r.status === 'completed' && <button class="btn" onClick={undoReturn}>Undo return</button>}
        <button class="btn" onClick={() => window.print()}>Print contract</button>
        {isBlocking(r) && <button class="btn ghost danger" onClick={cancel}>Cancel rental</button>}
        {isAdmin.value && (r.status === 'cancelled' || r.status === 'reserved') && <button class="btn ghost danger" onClick={remove}>Delete</button>}
      </PageHeader>

      {r.status === 'cancelled' && <p class="notice">Cancelled{r.cancelReason ? `: ${r.cancelReason}` : ''}</p>}

      <div class="grid g3 cards">
        <Card title="Customer" actions={cust && <Link href={`/customers/${cust.id}`}>Open</Link>}>
          {cust ? <dl class="kv tight">
            <dt>Name</dt><dd>{cust.name}</dd><dt>Phone</dt><dd>{cust.phone}</dd>
            <dt>License</dt><dd>{cust.licenseNumber || '—'} · {fmtDate(cust.licenseExpiry)}</dd>
            {r.additionalDriver && <><dt>Add. driver</dt><dd>{r.additionalDriver}</dd></>}
          </dl> : '—'}
          {cust && <Alerts list={customerAlerts(cust)} />}
        </Card>
        <Card title="Car" actions={car && <Link href={`/cars/${car.id}`}>Open</Link>}>
          {car ? <dl class="kv tight">
            <dt>Vehicle</dt><dd>{car.make} {car.model} {car.year}</dd><dt>Plate</dt><dd class="plate">{car.plate}</dd>
            <dt>Pick-up</dt><dd>{r.pickupLocation || '—'}</dd><dt>Return</dt><dd>{r.returnLocation || '—'}</dd>
            {(r.switches || []).map((s) => <><dt>Switched</dt><dd>{fmtDate(s.at)} · {vehicleName(s.fromCarId)} → {vehicleName(s.toCarId)}</dd></>)}
          </dl> : '—'}
        </Card>
        <Card title="Charges">
          <dl class="kv tight">
            <dt>{chargeLabel(r, t)}</dt><dd>{money(t.base)}</dd>
            {(r.extras || []).map((e) => <><dt>{e.name}</dt><dd>{money(e.price * (e.perDay ? t.days : 1))}</dd></>)}
            {t.kmCharge > 0 && <><dt>Extra km ({num(t.extraKm)})</dt><dd>{money(t.kmCharge)}</dd></>}
            {(r.extraCharges || []).map((c) => <><dt>{c.description}</dt><dd>{money(c.amount)}</dd></>)}
            {t.discount > 0 && <><dt>Discount</dt><dd>−{money(t.discount)}</dd></>}
            {t.tax > 0 && <><dt>VAT ({t.taxRate}%)</dt><dd>{money(t.tax)}</dd></>}
            <dt><strong>Total</strong></dt><dd><strong>{money(t.total)}</strong></dd>
<PrepaidRows r={r} />
            {+r.deposit > 0 && <><dt>Deposit</dt><dd>{money(r.deposit)}{r.status === 'completed' ? (r.depositRefunded ? ' · refunded' : ' · held') : ''}</dd></>}
            {it && <><dt>Paid</dt><dd>{money(it.paid)}</dd><dt>Balance</dt><dd class={(r.prepaid && !r.openEnded ? amountLeft(r) : it.balance) > 0 ? 'neg' : ''}>{money(r.prepaid && !r.openEnded ? amountLeft(r) : it.balance)}</dd></>}
          </dl>
        </Card>
      </div>

      <div class="grid g2 cards">
        <Card title="Check-out">
          {r.checkedOutAt ? <dl class="kv tight">
            <dt>Odometer</dt><dd>{num(r.startMileage)} km</dd><dt>Fuel</dt><dd>{r.fuelOut || '—'}</dd>
            <dt>Condition</dt><dd class="pre">{r.conditionOut || '—'}</dd><dt>By</dt><dd>{r.checkedOutBy} · {fmtDate(r.checkedOutAt)}</dd>
          </dl> : <p class="muted">Not checked out yet.</p>}
        </Card>
        <Card title="Return">
          {r.returnedAt ? <dl class="kv tight">
            <dt>Odometer</dt><dd>{num(r.endMileage)} km ({num(t.driven)} km / {num(Math.round(t.driven * 1000))} m driven)</dd><dt>Fuel</dt><dd>{r.fuelIn || '—'}</dd>
            <dt>Condition</dt><dd class="pre">{r.conditionIn || '—'}</dd><dt>Damage</dt><dd class="pre">{r.damageNotes || 'None'}</dd>
            <dt>By</dt><dd>{r.returnedBy} · {fmtDate(r.returnedAt)}</dd>
          </dl> : <p class="muted">{r.openEnded ? 'Return date not set. Charged for the days the car is out.' : isOverdue(r) ? <span class="neg">Overdue since {fmtDate(r.endDate)}</span> : `Due ${fmtDate(r.endDate)}`}</p>}
          {drivenNow && <dl class="kv tight">
            <dt>Live</dt><dd><LiveStatus carId={car.id} full /></dd>
            <dt>Driven so far</dt><dd><strong>{num(Math.round(drivenNow.driven))} km</strong> · odometer {num(Math.round(car.mileage))} km</dd>
            {allowance != null && <><dt>Allowance</dt><dd class={drivenNow.driven > allowance ? 'neg' : ''}>{num(allowance)} km for {drivenNow.days} day{drivenNow.days === 1 ? "" : "s"} so far{drivenNow.driven > allowance ? ` · ${num(Math.round(drivenNow.driven - allowance))} km over (${money((drivenNow.driven - allowance) * (+r.extraKmRate || 0))})` : ''}</dd></>}
          </dl>}
        </Card>
      </div>
      <Card title="Damage paid" actions={(r.status === 'active' || r.status === 'completed') && <button class="btn sm" onClick={() => setModal('damage')}>Record payment</button>}>
        <DamageTable rows={sortBy((data.value.damages || []).filter((d) => d.rentalId === r.id), (d) => d.at, -1)} hideCar onEdit={setDamageEdit} />
      </Card>
      {r.notes && <Card title="Notes"><p class="pre">{r.notes}</p></Card>}

      <Contract r={r} car={car} cust={cust} t={t} />

      {modal === 'out' && <CheckoutForm rental={r} onClose={() => setModal(null)} />}
      {modal === 'in' && <ReturnForm rental={r} onClose={() => setModal(null)} />}
      {modal === 'edit' && <RentalForm rental={r} onClose={() => setModal(null)} />}
      {modal === 'prepay' && <PrepayForm rental={r} onClose={() => setModal(null)} />}
      {modal === 'switch' && <SwitchForm rental={r} onClose={() => setModal(null)} />}
      {modal === 'damage' && <DamageForm preset={{ carId: r.carId, at: r.status === 'completed' ? (r.returnDate || r.endDate) : nowLocal() }} onClose={() => setModal(null)} />}
      {damageEdit && <DamageForm item={damageEdit} onClose={() => setDamageEdit(null)} />}
    </>
  );
}

function RentalBadgeInline({ r }) {
  return isOverdue(r) ? <Badge status="overdue">overdue</Badge> : <Badge status={r.status} />;
}

/** Printable rental agreement (hidden on screen). */
function Contract({ r, car, cust, t }) {
  const s = settings.value;
  const co = s.company || {};
  return (
    <div class="print-only doc">
      <header class="doc-head">
        <div><img class="doc-logo" src="/logo.png" alt={co.name} /><p><strong>{co.name}</strong><br />{co.address}<br />{co.phone} {co.email && `· ${co.email}`}{co.taxNumber && <><br />Tax no. {co.taxNumber}</>}</p></div>
        <div class="r"><h2>Rental agreement</h2><p><strong>{r.number}</strong><br />{fmtDate(r.createdAt)}</p></div>
      </header>
      <div class="doc-cols">
        <div><h4>Renter</h4><p>{cust?.name}<br />Phone: {cust?.phone}<br />ID: {cust?.idNumber || '—'}<br />License: {cust?.licenseNumber || '—'} (exp. {fmtDate(cust?.licenseExpiry)})<br />{cust?.address}</p>
          {r.additionalDriver && <p>Additional driver: {r.additionalDriver}</p>}</div>
        <div><h4>Vehicle</h4><p>{car?.make} {car?.model} {car?.year} · {car?.color}<br />Plate: {car?.plate}<br />VIN: {car?.vin || '—'}</p></div>
      </div>
      <table class="doc-table">
        <tbody>
          <tr><th>Pick-up</th><td>{fmtDate(r.startDate)} {r.pickupLocation && `· ${r.pickupLocation}`}</td><th>Return</th><td>{r.openEnded ? 'Not set' : fmtDate(r.endDate)} {r.returnLocation && `· ${r.returnLocation}`}{r.prepaid ? ' · pre-paid' : ''}</td></tr>
          <tr><th>Km out</th><td>{r.startMileage != null ? num(r.startMileage) : '________'}</td><th>Km in</th><td>{r.endMileage != null ? num(r.endMileage) : '________'}</td></tr>
          <tr><th>Fuel out</th><td>{r.fuelOut || '________'}</td><th>Fuel in</th><td>{r.fuelIn || '________'}</td></tr>
          <tr><th>{r.rateMode === 'monthly' ? 'Monthly rate' : 'Daily rate'}</th><td>{r.rateMode === 'monthly' ? `${money(r.monthlyRate)} / month` : money(r.dailyRate)}</td><th>Km limit</th><td>{+r.kmLimitPerDay ? `${r.kmLimitPerDay} km/day, ${money(r.extraKmRate)} per extra km` : 'Unlimited'}</td></tr>
          <tr><th>Extras</th><td colspan="3">{(r.extras || []).map((e) => e.name).join(', ') || 'None'}</td></tr>
          <tr><th>Estimated total</th><td>{money(t.total)}</td><th>Deposit</th><td>{money(r.deposit)}</td></tr>
          {r.prepaid && (() => {
            const p = rentPrepaid(r);
            const until = p.whole || p.full ? 'End of rental' : fmtDate(p.paidThrough);
            return <tr><th>Pre-paid</th><td>{periodLabel(p)}</td><th>{r.openEnded && !p.full && !p.whole ? 'Next payment' : 'Paid until'}</th><td>{r.openEnded && !p.full && !p.whole ? `${fmtDate(p.paidThrough)} · ${money(p.nextAmount)}` : until}</td></tr>;
          })()}
          {(r.switches || []).map((s) => <tr><th>Switched</th><td colspan="3">{fmtDate(s.at)} · {vehicleName(s.fromCarId)} → {vehicleName(s.toCarId)}</td></tr>)}
          <tr><th>Condition</th><td colspan="3">{r.conditionOut || ' '}</td></tr>
        </tbody>
      </table>
      <h4>Terms</h4>
      <p class="terms">{s.contractTerms}</p>
      <div class="signatures"><div>Renter signature</div><div>For {co.name}</div></div>
    </div>
  );
}
