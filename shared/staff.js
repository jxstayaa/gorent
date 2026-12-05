// Staff who collect rental money from customers and pay for the company out of their own pocket (e.g. Hasan).
// When the account is closed, the numbers start again from zero (records keep a settledId). This only shows what each one collected ("Collected by") and what each one paid ("Paid by"), so it can be checked.

import { round2 } from './calc.js';
import { agencyExpenses } from './reporting.js';

/** The employee called `name`, if any. `data` holds the employees list. */
export const staffMember = (data, name) => (data?.employees || []).find((p) => p.name === name) || null;

/**
 * Everything marked "Paid by <name>", oldest first.
 * Maintenance counts once the job is completed; jobs not completed yet come back in `waiting`.
 */
export function staffPayments(name, data) {
  const paid = [];
  const waiting = [];
  for (const e of data.expenses || []) {
    if (e.paidBy !== name || !(+e.amount > 0)) continue;
    paid.push({
      kind: 'expense', id: e.id, date: e.date, category: e.category || '', what: e.description || e.category || '', vendor: e.vendor || '',
      reference: e.reference || '', method: e.paymentMethod || '', carId: e.carId || null, amount: +e.amount, currency: e.currency === 'LBP' ? 'LBP' : 'USD',
      createdAt: e.createdAt || '', createdBy: e.createdBy || '', settledId: e.settledId || '',
    });
  }
  for (const m of data.maintenance || []) {
    if (m.paidBy !== name || !(+m.cost > 0)) continue;
    const row = {
      kind: 'maintenance', id: m.id, date: m.date, category: m.type || '', what: m.description || m.type || '', vendor: m.vendor || '',
      reference: '', method: '', carId: m.carId || null, amount: +m.cost, currency: m.currency === 'LBP' ? 'LBP' : 'USD', status: m.status,
      mileage: m.mileage ?? null, createdAt: m.createdAt || '', createdBy: m.createdBy || '', settledId: m.settledId || '',
    };
    (m.status === 'completed' ? paid : waiting).push(row);
  }
  const docs = new Map((data.documents || []).map((d) => [d.id, d]));
  for (const a of agencyExpenses(data.documents)) {
    if (a.paidBy !== name) continue;
    const doc = docs.get(a.documentId) || {};
    paid.push({
      kind: 'agency', id: a.documentId, date: a.date, category: a.category, what: a.description, vendor: '', reference: '', method: '',
      carId: null, amount: a.amount, currency: a.currency, createdAt: doc.createdAt || '', createdBy: doc.createdBy || '', settledId: doc.settledId || '',
    });
  }
  const byDate = (a, b) => a.date.localeCompare(b.date) || String(a.createdAt).localeCompare(String(b.createdAt));
  return { paid: paid.sort(byDate), waiting: waiting.sort(byDate) };
}

/**
 * Rental money this person took from customers (payments marked "Collected by <name>"), oldest first.
 * Void invoices are left out. `date` is the day he collected it; `enteredAt` is when it was put in the system.
 */
export function staffCollections(name, data) {
  const rentals = new Map((data.rentals || []).map((r) => [r.id, r]));
  const rows = [];
  for (const inv of data.invoices || []) {
    if (inv.status === 'void') continue;
    for (const p of inv.payments || []) {
      if (p.collectedBy !== name || !(+p.amount > 0)) continue;
      const rental = inv.rentalId ? rentals.get(inv.rentalId) : null;
      rows.push({
        kind: 'collection', id: p.id, invoiceId: inv.id, invoiceNumber: inv.number, rentalId: rental?.id || null, rentalNumber: rental?.number || '',
        customerId: inv.customerId || null, carId: inv.carId || rental?.carId || null, collectedAt: p.collectedAt, date: String(p.collectedAt).slice(0, 10),
        amount: +p.amount, currency: 'USD', method: p.method || '', reference: p.reference || '', paymentDate: p.date || '',
        enteredAt: p.createdAt || '', enteredBy: p.receivedBy || '', settledId: p.settledId || '',
      });
    }
  }
  return rows.sort((a, b) => a.collectedAt.localeCompare(b.collectedAt));
}

/** Hours between collecting the money and entering it in the system (negative: entered before the stated time). */
export function entryDelayHours(row) {
  const collected = new Date(row.collectedAt).getTime();
  const entered = new Date(row.enteredAt).getTime();
  if (!Number.isFinite(collected) || !Number.isFinite(entered)) return null;
  return Math.round(((entered - collected) / 36e5) * 10) / 10;
}

/** A collection worth a second look: entered more than a day after he took it, or a collection time later than its entry. */
export function collectionFlags(row) {
  const h = entryDelayHours(row);
  if (h == null) return [];
  if (h > 24) {
    const days = Math.floor(h / 24);
    return [`entered ${days} day${days === 1 ? '' : 's'} after collecting`];
  }
  if (h < -1) return ['collected after it was entered'];
  return [];
}

/** Things worth a second look: no shop named, or an expense with no receipt number. */
export const missingDetails = (r) => [!r.vendor && r.kind !== 'agency' && 'no vendor', r.kind === 'expense' && !r.reference && 'no receipt no.'].filter(Boolean);

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

/** Monday and Sunday (YYYY-MM-DD) of the week a date falls in. */
export function weekOf(date) {
  const d = new Date(`${String(date).slice(0, 10)}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7; // days since Monday
  const monday = new Date(d.getTime() - back * 864e5);
  return { from: ymd(monday), to: ymd(new Date(monday.getTime() + 6 * 864e5)) };
}

/** First and last day (YYYY-MM-DD) of the month a date falls in. */
export function monthOf(date) {
  const [y, m] = String(date).slice(0, 7).split('-').map(Number);
  return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}` };
}

/** Totals per currency, and per currency for each kind (expense, maintenance, agency, collection). */
export function paymentTotals(rows) {
  const total = { USD: 0, LBP: 0 };
  const byKind = { expense: { USD: 0, LBP: 0 }, maintenance: { USD: 0, LBP: 0 }, agency: { USD: 0, LBP: 0 }, collection: { USD: 0, LBP: 0 } };
  for (const r of rows) {
    total[r.currency] = round2(total[r.currency] + r.amount);
    byKind[r.kind] ||= { USD: 0, LBP: 0 };
    byKind[r.kind][r.currency] = round2(byKind[r.kind][r.currency] + r.amount);
  }
  return { total, byKind, count: rows.length };
}

/** Rows grouped by week (Monday to Sunday) or by month, newest period first, each with totals per currency and per kind. */
export function groupPayments(rows, by = 'week') {
  const groups = new Map();
  for (const r of rows) {
    const span = by === 'month' ? monthOf(r.date) : weekOf(r.date);
    if (!groups.has(span.from)) groups.set(span.from, { ...span, rows: [] });
    groups.get(span.from).rows.push(r);
  }
  return [...groups.values()].sort((a, b) => b.from.localeCompare(a.from)).map((g) => ({ ...g, ...paymentTotals(g.rows) }));
}

/**
 * One period (from..to, YYYY-MM-DD, both included) for a period report: what he collected, by customer,
 * and what he paid, by type and category. `all` = { collected, paid } with every row of the person.
 */
export function periodStatement(all, from, to) {
  const inPeriod = (r) => r.date >= from && r.date <= to;
  const collected = (all.collected || []).filter(inPeriod);
  const paid = (all.paid || []).filter(inPeriod);
  const sum = (rows) => paymentTotals(rows).total;

  const customers = new Map();
  for (const r of collected) {
    const key = r.customerId || '';
    if (!customers.has(key)) customers.set(key, { customerId: r.customerId || null, rows: [] });
    customers.get(key).rows.push(r);
  }
  const byCustomer = [...customers.values()].map((g) => ({ ...g, total: sum(g.rows) })).sort((x, y) => y.total.USD - x.total.USD);

  const ORDER = { maintenance: 0, expense: 1, agency: 2 };
  const cats = new Map();
  for (const r of paid) {
    const key = `${r.kind}|${r.category || ''}`;
    if (!cats.has(key)) cats.set(key, { kind: r.kind, category: r.category || '', rows: [] });
    cats.get(key).rows.push(r);
  }
  const byCategory = [...cats.values()].map((g) => ({ ...g, total: sum(g.rows) }))
    .sort((x, y) => ORDER[x.kind] - ORDER[y.kind] || (y.total.USD + y.total.LBP / 1e5) - (x.total.USD + x.total.LBP / 1e5));

  return { from, to, rows: { collected, paid }, byCustomer, byCategory, totals: { collected: sum(collected), paid: sum(paid) } };
}
