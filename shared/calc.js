// Pricing and accounting rules shared by the API server and the UI,
// so the numbers shown on screen always match what gets invoiced.

const HOUR = 36e5;
const DAY = 24 * HOUR;

export const round2 = (n) => Math.round((+n || 0) * 100) / 100;
const num = (v) => (v === '' || v == null ? 0 : +v || 0);

/**
 * The customer paid one of our costs himself (a repair, fuel while the car was out) and it was taken off what he
 * owes. It is recorded as a payment on the rental's invoice so his balance drops, but no money came in, so cash
 * totals ("Collected") leave it out. costRef points at the cost: "maintenance:<id>" or "expenses:<id>".
 */
export const PAID_BY_CUSTOMER = 'Paid by customer';
export const isPaidByCustomer = (payment) => !!payment?.costRef;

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

/**
 * Money summary of a rental: Total, Paid and Balance.
 * - Fixed return date: Total = the booked (or, once back, the actual) days × the rate.
 * - Open return: Total = the days since pick-up × the rate, counted up to today.
 * - Once the car is back, Total is what its invoice billed (staff may have changed the invoice by hand).
 * - Paid = every payment recorded on the rental's invoice. Upfront ("pre-paid") money is one of those payments,
 *   so it is counted once. A pre-paid amount is money only: it is never turned into days.
 * - Balance = Total − Paid, never below zero.
 */
export function rentalAccount(r, invoice = null, taxRate = 0, graceHours = 1) {
  const t = rentalTotals(r, taxRate, graceHours);
  const inv = invoice && invoice.status !== 'void' ? invoiceTotals(invoice) : null;
  const open = !!r.openEnded && r.status !== 'completed';
  let total = t.total;
  if (r.status === 'cancelled') total = 0;
  else if (r.status === 'completed' && inv) total = inv.total;
  const paid = inv ? inv.paid : 0;
  return { ...t, open, rentalTotal: t.total, total: round2(total), paid: round2(paid), balance: round2(Math.max(0, total - paid)) };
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
