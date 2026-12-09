import { invoiceTotals, rentalTotals, round2, isPaidByCustomer } from './calc.js';
import { toUsd } from './currency.js';

/** Km driven on one rental, or null when unknown. A pick-up reading of 0 means it was never entered, not a new car. */
export function rentalDriven(r) {
  if (r.endMileage == null || r.endMileage === '' || r.startMileage == null || r.startMileage === '' || !(+r.startMileage > 0)) return null;
  return Math.max(0, +r.endMileage - +r.startMileage);
}

const inPeriod = (value, from, to) => !!value && (!from || value.slice(0, 10) >= from) && (!to || value.slice(0, 10) <= to);

const DAY = 864e5;
const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const num = (v) => (Number.isFinite(+v) ? +v : 0);
/** Invoice lines a rental writes itself; anything else on its invoice was added by hand. */
const rentalLine = (r, line) => {
  const d = String(line.description || '');
  return d.startsWith('Car rental –') || d.startsWith('Pre-paid') || d.startsWith('Extra mileage')
    || (r.extras || []).some((e) => d === e.name || d === `${e.name} (per day)`)
    || (r.extraCharges || []).some((c) => d === (c.description || 'Extra charge'));
};

/**
 * Rent a rental has earned, split into billing units: one per day for daily rentals, one per 30-day month for
 * monthly ones. A unit is earned on the day it starts. The day or month in progress counts in full, the same way
 * it is billed. A finished monthly rental's last part-month counts as billed (e.g. 0.6 of a month).
 * Each unit: { date: 'YYYY-MM-DD', days, amount } (net of VAT).
 */
export function rentalEarnings(r, graceHours = 1, now = new Date()) {
  if (!r || !(r.status === 'active' || r.status === 'completed') || !r.startDate) return [];
  const t = rentalTotals(r, 0, graceHours);
  const start = new Date(r.startDate);
  if (isNaN(start)) return [];
  const perDayExtras = (r.extras || []).reduce((s, e) => s + (e.perDay ? num(e.price) : 0), 0);
  const oneOff = (r.extras || []).reduce((s, e) => s + (e.perDay ? 0 : num(e.price)), 0);
  const at = (days) => localDay(new Date(+start + days * DAY));
  const units = [];
  if (t.rateMode === 'monthly') {
    const rate = num(r.monthlyRate);
    const done = r.status === 'completed';
    const full = done ? Math.floor(t.months + 1e-9) : Math.max(1, Math.ceil(t.days / 30));
    for (let k = 0; k < full; k++) units.push({ date: at(k * 30), days: 30, amount: rate + perDayExtras * 30 });
    const part = done ? round2(t.months - full) : 0;
    if (part > 0.004) {
      const days = Math.round(part * 30);
      units.push({ date: at(full * 30), days, amount: round2(part * rate + perDayExtras * days) });
    }
    // A finished monthly rental is billed at least a month, but the car was only out for its real days.
    if (done) {
      let left = t.days;
      units.forEach((u, k) => { u.days = k === units.length - 1 ? Math.max(0, left) : Math.min(30, Math.max(0, left)); left -= u.days; });
    }
  } else {
    const rate = num(r.dailyRate) + perDayExtras;
    for (let k = 0; k < t.days; k++) units.push({ date: at(k), days: 1, amount: rate });
  }
  if (!units.length) units.push({ date: at(0), days: 0, amount: 0 });
  // One-off extras and the discount belong to the start; extra charges and extra km to the return.
  units[0].amount = round2(units[0].amount + oneOff - t.discount);
  const end = r.status === 'completed' && r.returnDate ? localDay(new Date(r.returnDate)) : localDay(now > start ? now : start);
  if (t.charges || t.kmCharge) units.push({ date: end, days: 0, amount: round2(t.charges + t.kmCharge) });
  return units;
}

/**
 * Revenue earned between `from` and `to` (YYYY-MM-DD, either may be empty), net of VAT.
 * Rentals count the rent earned in the period (see rentalEarnings), not the invoice: a pre-payment for
 * next month counts next month, a reservation deposit counts once the car is out.
 * Other invoices (damage, manual) count on their invoice date, as do lines added by hand to a rental invoice.
 * Rows: { carId, customerId, rentalId, invoiceId, amount, days }.
 */
export function earnedRevenue(data, from, to, now = new Date()) {
  const grace = data.settings?.graceHours ?? 1;
  const rows = [];
  const rentalByInvoice = new Map();
  for (const r of data.rentals || []) if (r.invoiceId) rentalByInvoice.set(r.invoiceId, r);
  const invoiceById = new Map((data.invoices || []).map((i) => [i.id, i]));
  for (const r of data.rentals || []) {
    let all = rentalEarnings(r, grace, now);
    // A finished rental earned what its invoice billed (a flat pre-paid price, a changed rate, ...):
    // spread that amount over its days or months instead of rebuilding it from the rate.
    const inv = r.status === 'completed' && r.invoiceId ? invoiceById.get(r.invoiceId) : null;
    if (inv && inv.status !== 'void' && all.length) {
      const manual = (inv.items || []).filter((line) => !rentalLine(r, line)).reduce((s, line) => s + num(line.qty) * num(line.unitPrice), 0);
      const billed = round2(invoiceTotals(inv).taxable - manual);
      const rebuilt = all.reduce((s, u) => s + u.amount, 0);
      if (Math.abs(billed - rebuilt) > 0.004) {
        const weights = all.map((u) => (rebuilt > 0.004 ? Math.max(0, u.amount) : u.days || 1));
        const total = weights.reduce((s, w) => s + w, 0) || 1;
        let left = billed;
        all = all.map((u, k) => {
          const amount = k === all.length - 1 ? round2(left) : round2((billed * weights[k]) / total);
          left -= amount;
          return { ...u, amount };
        });
      }
    }
    const units = all.filter((u) => inPeriod(u.date, from, to));
    if (!units.length) continue;
    rows.push({ carId: r.carId, customerId: r.customerId, rentalId: r.id, invoiceId: r.invoiceId || null, amount: round2(units.reduce((s, u) => s + u.amount, 0)), days: units.reduce((s, u) => s + u.days, 0) });
  }
  for (const inv of data.invoices || []) {
    if (inv.status === 'void' || !inPeriod(inv.date, from, to)) continue;
    const r = rentalByInvoice.get(inv.id) || (inv.rentalId && (data.rentals || []).find((x) => x.id === inv.rentalId));
    let amount;
    if (!r || r.status === 'cancelled') amount = invoiceTotals(inv).taxable;
    else if (r.status === 'reserved') continue;
    else amount = round2((inv.items || []).filter((line) => !rentalLine(r, line)).reduce((s, line) => s + num(line.qty) * num(line.unitPrice), 0));
    if (Math.abs(amount) > 0.004) rows.push({ carId: inv.carId || r?.carId || null, customerId: inv.customerId, rentalId: null, invoiceId: inv.id, amount, days: 0 });
  }
  return rows;
}

/** What the office paid for an agency paper, shaped like an expense with no car. */
export function agencyExpenses(documents = []) {
  return documents.filter((doc) => +doc.cost > 0).map((doc) => ({
    id: `agency:${doc.id}`,
    documentId: doc.id,
    date: String(doc.costDate || doc.createdAt || '').slice(0, 10),
    category: doc.category || 'Other',
    amount: +doc.cost || 0,
    currency: doc.currency === 'LBP' ? 'LBP' : 'USD',
    description: doc.title || 'Agency document',
    vendor: '',
    paymentMethod: '',
    reference: 'Agency',
    paidBy: doc.paidBy || '',
    agency: true,
  }));
}

/** Accounting is by invoice/cost date; receipts are independently by payment date. */
export function carReport(data, carId, from, to, now = new Date()) {
  const byCar = (row) => row.carId === carId;
  const invoices = data.invoices.filter((i) => byCar(i) && i.status !== 'void' && inPeriod(i.date, from, to)).map((i) => ({ ...i, totals: invoiceTotals(i) }));
  const payments = data.invoices.filter((i) => byCar(i) && i.status !== 'void').flatMap((i) => (i.payments || []).filter((p) => inPeriod(p.date, from, to)).map((p) => ({ ...p, invoiceId: i.id, invoiceNumber: i.number, customerId: i.customerId })));
  const maintenance = data.maintenance.filter((m) => byCar(m) && m.status === 'completed' && inPeriod(m.date, from, to));
  // Fees ticked as the car's initial cost are capital, not a running cost: see carLifetime.
  const expenses = data.expenses.filter((e) => byCar(e) && !e.initialCost && inPeriod(e.date, from, to));
  const rentals = data.rentals.filter((r) => byCar(r) && (!to || r.startDate.slice(0, 10) <= to) && (!from || (r.returnDate || (r.status === 'active' ? '9999-12-31' : r.endDate)).slice(0, 10) >= from));
  const returned = data.rentals.filter((r) => byCar(r) && r.status === 'completed' && inPeriod(r.returnDate, from, to));
  const distance = round2(returned.reduce((sum, r) => sum + (rentalDriven(r) ?? 0), 0));
  const unknownKm = returned.filter((r) => rentalDriven(r) == null).length;
  const sum = (rows, fn) => round2(rows.reduce((s, r) => s + fn(r), 0));
  const earned = earnedRevenue(data, from, to, now).filter(byCar);
  const revenue = sum(earned, (x) => x.amount);
  /** Days billed to customers in the period (a monthly rental counts 30 per month) and how many rentals they came from. */
  const billedDays = earned.reduce((s, x) => s + x.days, 0);
  const rentalCount = new Set(earned.filter((x) => x.rentalId).map((x) => x.rentalId)).size;
  const tax = sum(invoices, (i) => i.totals.tax);
  const inDollars = (m) => m.currency !== 'LBP';
  const maintenanceCost = sum(maintenance.filter(inDollars), (m) => +m.cost || 0);
  const maintenanceLbp = sum(maintenance.filter((m) => !inDollars(m)), (m) => +m.cost || 0);
  const expenseUsd = (e) => e.currency !== 'LBP';
  const expenseCost = sum(expenses.filter(expenseUsd), (e) => +e.amount || 0);
  const expenseLbp = sum(expenses.filter((e) => !expenseUsd(e)), (e) => +e.amount || 0);
  const costs = round2(maintenanceCost + expenseCost);
  const profit = round2(revenue - costs);
  const collected = sum(payments.filter((p) => !isPaidByCustomer(p)), (p) => +p.amount || 0);
  const balance = sum(invoices, (i) => Math.max(0, i.totals.balance));
  const car = data.cars.find((c) => c.id === carId);
  const actual = data.rentals.filter((r) => byCar(r) && ['active', 'completed'].includes(r.status));
  const start = from ? new Date(`${from}T00:00`) : new Date(Math.min(now.getTime(), ...actual.map((r) => +new Date(r.startDate))));
  if (car?.purchaseDate) start.setTime(Math.max(+start, +new Date(`${car.purchaseDate}T00:00`)));
  // Utilization is measured from when the car joined the fleet (added, or first rented if that was earlier), not from 1 January.
  const joined = Math.min(car?.createdAt ? +new Date(car.createdAt) : Infinity, ...actual.map((r) => +new Date(r.startDate)));
  if (Number.isFinite(joined)) start.setTime(Math.max(+start, joined));
  const end = new Date(Math.min(+now, to ? +new Date(`${to}T23:59:59.999`) : +now));
  const intervals = actual.map((r) => [Math.max(+start, +new Date(r.startDate)), Math.min(+end, r.status === 'active' ? +now : +new Date(r.returnDate || r.endDate))]).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
  // Merge intervals so historical overlapping records cannot inflate utilization.
  let ms = 0, lastStart = 0, lastEnd = 0;
  for (const [a, b] of intervals) {
    if (a > lastEnd) { ms += lastEnd - lastStart; lastStart = a; lastEnd = b; }
    else lastEnd = Math.max(lastEnd, b);
  }
  ms += lastEnd - lastStart;
  // Whole days only: part of a day is rounded to the nearest day.
  const days = Math.round(ms / 864e5);
  const utilization = +end > +start ? Math.min(100, Math.round(ms / (+end - +start) * 100)) : 0;
  // L.L costs stay separate from the dollar figures; the merged figures convert them at the office rate.
  const costsLbp = round2(maintenanceLbp + expenseLbp);
  // Each L.L entry is converted and rounded to the cent on its own, so every merged total adds up line by line.
  const mergedMaintenance = sum(maintenance, (m) => toUsd(m.cost, m.currency));
  const mergedExpenses = sum(expenses, (e) => toUsd(e.amount, e.currency));
  const mergedCosts = round2(mergedMaintenance + mergedExpenses);
  const mergedProfit = round2(revenue - mergedCosts);
  const merged = { maintenanceCost: mergedMaintenance, expenseCost: mergedExpenses, costs: mergedCosts, profit: mergedProfit, margin: revenue ? round2(mergedProfit / revenue * 100) : 0, costPerKm: distance ? round2(mergedCosts / distance) : 0 };
  return { merged, costsLbp, invoices, payments, maintenance, expenses, rentals, returned: returned.length, distance, unknownKm, billedDays, rentalCount, revenue, tax, maintenanceCost, maintenanceLbp, expenseCost, expenseLbp, costs, profit, collected, balance, days, utilization, margin: revenue ? round2(profit / revenue * 100) : 0, revenuePerDay: billedDays ? round2(revenue / billedDays) : 0, costPerKm: distance ? round2(costs / distance) : 0 };
}

/**
 * A car's whole life: what it cost to buy (purchase price + fees ticked as initial cost), what it earned and
 * cost to run, and, once sold, how much value it lost. Initial cost never enters the monthly profit.
 */
export function carLifetime(data, carId, now = new Date()) {
  const car = data.cars.find((c) => c.id === carId) || {};
  const fees = data.expenses.filter((e) => e.carId === carId && e.initialCost).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const feesTotal = round2(fees.reduce((s, e) => s + toUsd(e.amount, e.currency), 0));
  const purchasePrice = num(car.purchasePrice);
  const initialCost = round2(purchasePrice + feesTotal);
  const report = carReport(data, carId, '', '', now);
  const revenue = report.revenue;
  const runningCosts = report.merged.costs;
  const operating = round2(revenue - runningCosts);
  const sold = !!car.saleDate && car.salePrice != null && car.salePrice !== '';
  const salePrice = sold ? num(car.salePrice) : null;
  const end = sold ? new Date(`${car.saleDate}T00:00`) : now;
  const years = car.purchaseDate ? Math.max(0, (+end - +new Date(`${car.purchaseDate}T00:00`)) / (365.25 * DAY)) : null;
  const depreciation = sold ? round2(initialCost - salePrice) : null;
  // Under a month owned, a yearly figure would mean nothing.
  const perYear = sold && years >= 1 / 12 ? round2(depreciation / years) : null;
  const net = sold ? round2(operating - depreciation) : null;
  const toEarnBack = sold ? null : round2(Math.max(0, initialCost - operating));
  return { purchasePrice, fees, feesTotal, initialCost, revenue, runningCosts, operating, sold, salePrice, years, depreciation, perYear, net, toEarnBack };
}
