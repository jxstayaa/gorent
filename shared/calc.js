// Pricing and accounting rules shared by the API server and the UI,
// so the numbers shown on screen always match what gets invoiced.

const HOUR = 36e5;
const DAY = 24 * HOUR;

export const round2 = (n) => Math.round((+n || 0) * 100) / 100;
const num = (v) => (v === '' || v == null ? 0 : +v || 0);

/** Stored return for a rental whose end is not agreed yet. The car stays booked until it is back. */
export const OPEN_RETURN = '9999-12-31T23:59';

/** End used for clashes and the planner. An open rental blocks the car until it is returned. */
export function bookingEnd(r) {
  if (r?.openEnded && r.status !== 'completed') return OPEN_RETURN;
  return r?.endDate;
}

/**
 * Each car this rental actually used.
 * A switch ends the previous car at that moment and starts the next one.
 * The current car's `to` is null while the return date is still open.
 */
export function rentalSegments(r) {
  if (!r) return [];
  const switches = [...(r.switches || [])].filter((s) => s && s.at && s.fromCarId && s.toCarId)
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const segments = [];
  let from = r.startDate;
  for (let i = 0; i < switches.length; i++) {
    const s = switches[i];
    segments.push({
      carId: s.fromCarId,
      from,
      to: s.at,
      startMileage: i === 0 ? r.startMileage : switches[i - 1].toMileage,
      endMileage: s.fromMileage,
    });
    from = s.at;
  }
  const done = r.status === 'completed' && r.returnDate;
  segments.push({
    carId: r.carId,
    from,
    to: done ? r.returnDate : (r.openEnded ? null : (r.endDate || null)),
    startMileage: switches.length ? switches[switches.length - 1].toMileage : r.startMileage,
    endMileage: r.endMileage === '' || r.endMileage == null ? null : r.endMileage,
    current: true,
  });
  return segments;
}

/** Odometer the customer drove the current car away with. */
export function currentOutMileage(r) {
  const last = rentalSegments(r).at(-1);
  return last ? last.startMileage : r?.startMileage;
}

/** A non-cancelled rental already has this car between the two times. */
export function carClash(rentals, carId, from, to, selfId) {
  const end = to || OPEN_RETURN;
  return (rentals || []).find((r) => r.id !== selfId && r.status !== 'cancelled' && rentalSegments(r).some((s) => s.carId === carId && overlaps(from, end, s.from, s.to || OPEN_RETURN)));
}

/** Number of billable days between two datetimes. Anything past the grace period counts as an extra day. */
export function rentalDays(start, end, graceHours = 1) {
  if (!start || !end) return 0;
  const ms = new Date(end) - new Date(start);
  if (!(ms > 0)) return 1;
  const full = Math.floor(ms / DAY);
  const rest = ms - full * DAY;
  return Math.max(1, full + (rest > graceHours * HOUR ? 1 : 0));
}

/**
 * Billable months for a per-month rental.
 * Anything up to 30 days is one month. Days past that are a fraction of the monthly price (30 days = 1).
 */
export function rentalMonths(days) {
  return round2(Math.max(days, 30) / 30);
}

/** Price breakdown of a rental. Uses the actual return date once the car is back. */
export function rentalTotals(r, taxRate = 0, graceHours = 1) {
  let days;
  if (r.openEnded && r.status !== 'completed') {
    days = r.status === 'active' ? rentalDays(r.startDate, new Date().toISOString(), graceHours) : 0;
  } else {
    const end = r.status === 'completed' && r.returnDate ? r.returnDate : r.endDate;
    days = rentalDays(r.startDate, end, graceHours);
  }
  const rateMode = r.rateMode === 'monthly' ? 'monthly' : 'daily';
  const months = rateMode === 'monthly' ? rentalMonths(days) : 0;
  const base = rateMode === 'monthly' ? months * num(r.monthlyRate) : days * num(r.dailyRate);
  const extras = (r.extras || []).reduce((s, e) => s + num(e.price) * (e.perDay ? days : 1), 0);

  let driven = 0, extraKm = 0, kmCharge = 0;
  driven = rentalSegments(r).reduce((sum, s) => {
    if (s.endMileage === '' || s.endMileage == null || s.startMileage === '' || s.startMileage == null) return sum;
    return sum + Math.max(0, num(s.endMileage) - num(s.startMileage));
  }, 0);
  if (driven > 0 && num(r.kmLimitPerDay) > 0) {
    extraKm = Math.max(0, driven - num(r.kmLimitPerDay) * days);
    kmCharge = extraKm * num(r.extraKmRate);
  }
  const charges = (r.extraCharges || []).reduce((s, c) => s + num(c.amount), 0);
  const discount = num(r.discount);
  const subtotal = round2(base + extras + kmCharge + charges - discount);
  const tax = round2((subtotal * num(taxRate)) / 100);
  return { days, months, rateMode, base, extras, driven, extraKm, kmCharge, charges, discount, subtotal, taxRate: num(taxRate), tax, total: round2(subtotal + tax) };
}

/** Move a local "YYYY-MM-DDTHH:mm" datetime by a number of days. */
function shiftDays(local, days) {
  const d = new Date(local);
  d.setDate(d.getDate() + days);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * Pre-payment of a rental: what the customer paid, until when it covers, and the next payment.
 * A month is 30 days, the same as rentalMonths.
 * - amount: the money pre-paid (entered, or the period × rate when left empty)
 * - paid: everything paid so far on the rental's invoice; the paid-until date follows it,
 *   so recording a payment moves the next payment forward
 * - whole: no period and no amount entered = the whole rental is pre-paid
 * Returns null when the rental is not pre-paid.
 */
/** Price of one rented day (rate + per-day extras, with VAT). A month is 30 days. */
export function dayPrice(r, taxRate = 0) {
  return ((r.rateMode === 'monthly' ? num(r.monthlyRate) / 30 : num(r.dailyRate))
    + (r.extras || []).reduce((s, e) => s + (e.perDay ? num(e.price) : 0), 0)) * (1 + num(taxRate) / 100);
}

/** Price of a period of `count` days or months. */
export const periodPrice = (r, taxRate, count, unit) => round2(dayPrice(r, taxRate) * Math.floor(num(count)) * (unit === 'months' ? 30 : 1));

/**
 * `paid` is everything paid on the rental's invoice; `recorded` is the part of it that is the
 * first pre-payment (reference "Pre-paid"), so a first pre-payment not yet on the invoice still counts.
 * After the pre-paid time, the next payment is one month for per-month billing, one day for per-day billing.
 */
export function prepaidPlan(r, taxRate = 0, graceHours = 1, paid = 0, recorded = 0) {
  if (!r?.prepaid) return null;
  const count = Math.floor(num(r.prepaidCount));
  const unit = r.prepaidUnit === 'months' ? 'months' : 'days';
  const periodDays = count > 0 ? count * (unit === 'months' ? 30 : 1) : 0;
  const entered = r.prepaidAmount !== '' && r.prepaidAmount != null;
  if (!periodDays && !entered) return { whole: true, full: true, count, unit, amount: 0 };

  const vat = 1 + num(taxRate) / 100;
  const perDay = dayPrice(r, taxRate);
  // One-off extras and the discount are settled out of the first payment
  const oneOff = ((r.extras || []).reduce((s, e) => s + (e.perDay ? 0 : num(e.price)), 0) - num(r.discount)) * vat;
  const amount = entered ? round2(num(r.prepaidAmount)) : round2(Math.max(0, periodDays * perDay + oneOff));

  const end = r.status === 'completed' && r.returnDate ? r.returnDate : r.openEnded ? null : r.endDate;
  const totalDays = end ? rentalDays(r.startDate, end, graceHours) : Infinity;
  const total = num(paid) + Math.max(0, amount - num(recorded));
  const credit = Math.max(0, total - oneOff);
  // A stated period is what that pre-payment covers, even when the cash is not the rack rate.
  // Money paid on top of it extends the cover at the normal daily rate.
  const extra = periodDays > 0 ? Math.max(0, credit - amount) : credit;
  const extraDays = perDay > 0 ? Math.floor(extra / perDay + 1e-4) : 0;
  const days = (periodDays > 0 ? periodDays : 0) + extraDays;
  const base = { whole: false, count, unit, amount, paid: round2(total), days, perDay };
  if (days >= totalDays) return { ...base, full: true };

  const leftover = Math.max(0, credit - days * perDay);
  // The next payment follows the billing: one month for per-month rentals, one day for per-day rentals
  const nextDays = Math.min(r.rateMode === 'monthly' ? 30 : 1, totalDays - days);
  return {
    ...base, full: false,
    paidThrough: shiftDays(r.startDate, days),
    nextDays, nextAmount: round2(Math.max(0, nextDays * perDay - leftover)),
  };
}

/** What is still owed on a payable (money the business has to pay someone). */
export function payableBalance(p) {
  const amount = round2(num(p.amount));
  const paid = round2((p.payments || []).reduce((s, x) => s + num(x.amount), 0));
  const balance = round2(amount - paid);
  let status = 'open';
  if (balance <= 0.004) status = 'paid';
  else if (paid > 0) status = 'partial';
  return { amount, paid, balance: Math.max(0, balance), status };
}

/** Totals and payment status of an invoice. */
export function invoiceTotals(inv) {
  const subtotal = round2((inv.items || []).reduce((s, i) => s + num(i.qty) * num(i.unitPrice), 0));
  // Preserve fixed discounts on older and rental-generated invoices.
  const discountRate = inv.discountRate == null ? null : num(inv.discountRate);
  const discount = discountRate == null ? num(inv.discount) : round2(subtotal * discountRate / 100);
  const taxable = round2(subtotal - discount);
  const tax = inv.applyVat === false ? 0 : round2((taxable * num(inv.taxRate)) / 100);
  const total = round2(taxable + tax);
  const paid = round2((inv.payments || []).reduce((s, p) => s + num(p.amount), 0));
  const balance = round2(total - paid);
  let status = 'unpaid';
  if (inv.status === 'void') status = 'void';
  else if (balance <= 0.004 && total > 0) status = 'paid';
  else if (total <= 0) status = 'paid';
  else if (paid > 0) status = 'partial';
  return { subtotal, discountRate, discount, taxable, tax, total, paid, balance, status };
}

export function overlaps(aStart, aEnd, bStart, bEnd) {
  return new Date(aStart) < new Date(bEnd) && new Date(bStart) < new Date(aEnd);
}

/** Rentals that occupy a car (and therefore block other bookings). */
export const isBlocking = (r) => r.status === 'reserved' || r.status === 'active';
