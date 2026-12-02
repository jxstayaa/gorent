import { agencyExpenses, carReport, earnedRevenue } from '../shared/reporting.js';
import { toUsd } from '../shared/currency.js';
// Derived numbers used by the dashboard, car pages and reports.

import { invoiceTotals, rentalTotals, prepaidPlan, periodPrice, rentalSegments, round2 } from '../shared/calc.js';
import { data, settings } from './store.js';
import { inRange, daysUntil, todayStr } from './util.js';

export const invTotals = (inv) => invoiceTotals(inv);
const rentInvoice = (r) => data.value?.invoices.find((i) => i.id === r.invoiceId && i.status !== 'void');
const rentTaxRate = (r) => {
  const invoice = rentInvoice(r);
  return invoice ? (invoice.applyVat === false ? 0 : invoice.taxRate) : (settings.value.vatDefault === false ? 0 : settings.value.taxRate);
};

export const rentTotals = (r) => rentalTotals(r, rentTaxRate(r), settings.value.graceHours);

/** Pre-paid period, paid-through date and next payment of a rental (null if not pre-paid). */
export const rentPrepaid = (r) => {
  const invoice = rentInvoice(r);
  const recorded = (invoice?.payments || []).filter((p) => p.reference === 'Pre-paid').reduce((s, p) => s + (+p.amount || 0), 0);
  return prepaidPlan(r, rentTaxRate(r), settings.value.graceHours, invoice ? invoiceTotals(invoice).paid : 0, recorded);
};

/** What is still owed. A reservation invoice may only hold the pre-payment, so the rest of a dated rental still counts. An open return owes the next period. */
export function amountLeft(r, plan = rentPrepaid(r)) {
  if (!plan || plan.whole) return 0;
  if (r.openEnded) return plan.nextAmount;
  const invoice = rentInvoice(r);
  const paid = invoice ? invoiceTotals(invoice).paid : plan.paid || 0;
  if (invoice && r.status !== 'reserved') return round2(Math.max(0, invoiceTotals(invoice).balance));
  return round2(Math.max(0, rentTotals(r).total - paid));
}

/** When that amount is due. A known return date means the end of the rental. */
export function nextPaymentWhen(r, plan = rentPrepaid(r)) {
  if (!plan) return null;
  if (!r.openEnded && r.endDate) return r.endDate;
  return plan.paidThrough;
}

/** Suggested price of a new pre-payment for `count` days or months. */
export const rentPeriodPrice = (r, count, unit) => periodPrice(r, rentTaxRate(r), count, unit);

/** Reserved or active pre-paid rentals that still have a payment coming, soonest first. */
export function nextPayments() {
  return (data.value?.rentals || [])
    .filter((r) => r.prepaid && (r.status === 'reserved' || r.status === 'active'))
    .map((r) => ({ r, p: rentPrepaid(r) }))
    .filter((x) => x.p && !x.p.full && amountLeft(x.r, x.p) > 0.004)
    .sort((a, b) => String(nextPaymentWhen(a.r, a.p)).localeCompare(String(nextPaymentWhen(b.r, b.p))));
}

/** Revenue earned in the period, net of tax: rent as it is earned, other invoices on their date. Rows have carId and customerId. */
export function revenueIn(from, to, filter = () => true) {
  return round2(earnedRevenue(data.value, from, to).filter(filter).reduce((s, x) => s + x.amount, 0));
}
export const revenueRows = (from, to) => earnedRevenue(data.value, from, to);
export function collectedIn(from, to, filter = () => true) {
  let sum = 0;
  for (const i of data.value.invoices) {
    if (i.status === 'void' || !filter(i)) continue;
    for (const p of i.payments || []) if (inRange(p.date, from, to)) sum += +p.amount || 0;
  }
  return round2(sum);
}
/**
 * Cost totals by currency. `currency` is 'USD' (dollar rows only), 'LBP' (L.L rows only)
 * or 'merged' (every row, L.L converted to US$ at the office rate).
 */
function costSum(rows, amountOf, currency) {
  if (currency === 'merged') return round2(rows.reduce((s, r) => s + toUsd(amountOf(r), r.currency), 0));
  const want = currency === 'LBP';
  return round2(rows.filter((r) => (r.currency === 'LBP') === want).reduce((s, r) => s + (+amountOf(r) || 0), 0));
}
export function maintenanceCostIn(from, to, filter = () => true, currency = 'USD') {
  return costSum(data.value.maintenance.filter((m) => m.status === 'completed' && inRange(m.date, from, to) && filter(m)), (m) => m.cost, currency);
}
export function expensesIn(from, to, filter = () => true, currency = 'USD') {
  const rows = [...(data.value.expenses || []), ...agencyExpenses(data.value.documents)];
  return costSum(rows.filter((e) => inRange(e.date, from, to) && filter(e)), (e) => e.amount, currency);
}
export function outstanding(filter = () => true) {
  return round2(data.value.invoices.filter((i) => i.status !== 'void' && filter(i)).reduce((s, i) => s + Math.max(0, invTotals(i).balance), 0));
}

/** Days a car was out on rental within [from, to]. */
export function rentedDays(carId, from, to) {
  const lo = from ? new Date(from + 'T00:00') : new Date(0);
  const hi = to ? new Date(to + 'T23:59:59') : new Date();
  let ms = 0;
  for (const r of data.value.rentals) {
    if (!(r.status === 'active' || r.status === 'completed')) continue;
    for (const seg of rentalSegments(r)) {
      if (seg.carId !== carId) continue;
      const s = new Date(seg.from);
      const e = seg.current && r.status !== 'completed' ? new Date() : new Date(seg.to);
      const a = Math.max(s, lo), b = Math.min(e, hi);
      if (b > a) ms += b - a;
    }
  }
  return Math.round(ms / 864e5);
}

export function periodDays(from, to) {
  const lo = from ? new Date(from + 'T00:00') : earliest();
  const hi = to ? new Date(to + 'T23:59:59') : new Date();
  return Math.max(1, Math.round((Math.min(hi, new Date()) - lo) / 864e5));
}
function earliest() {
  const ds = data.value.rentals.map((r) => new Date(r.startDate)).filter((d) => !isNaN(d));
  return ds.length ? new Date(Math.min(...ds)) : new Date();
}

export function carFinancials(car, from, to) {
  const report = carReport(data.value, car.id, from, to);
  return { ...report, maintenance: report.maintenanceCost, expenses: report.expenseCost };
}

/** Things about a car that need attention soon. */
export function carAlerts(car) {
  const out = [];
  const exp = (label, date) => {
    const d = daysUntil(date);
    if (d == null) return;
    if (d < 0) out.push({ level: 'red', text: `${label} expired ${-d}d ago` });
    else if (d <= 30) out.push({ level: 'amber', text: `${label} expires in ${d}d` });
  };
  exp('Insurance', car.insuranceExpiry);
  exp('Registration', car.registrationExpiry);
  const sd = daysUntil(car.nextServiceDate);
  if (sd != null && sd <= 14) out.push({ level: sd < 0 ? 'red' : 'amber', text: sd < 0 ? `Service overdue ${-sd}d` : `Service due in ${sd}d` });
  if (car.nextServiceKm) {
    const left = car.nextServiceKm - (car.mileage || 0);
    if (left <= 1000) out.push({ level: left < 0 ? 'red' : 'amber', text: left < 0 ? `Service overdue by ${-left} km` : `Service due in ${left} km` });
  }
  return out;
}

export function customerAlerts(c) {
  const out = [];
  const d = daysUntil(c.licenseExpiry);
  if (d != null && d < 0) out.push({ level: 'red', text: 'Driving license expired' });
  else if (d != null && d <= 30) out.push({ level: 'amber', text: `License expires in ${d}d` });
  if (c.blacklisted) out.push({ level: 'red', text: 'Blacklisted' });
  return out;
}

export { todayStr };
