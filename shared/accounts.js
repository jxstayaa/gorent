// Account customers: loyal customers who rent all the time (often switching cars) and pay "on account"
// every now and then, against everything they owe. The money is still recorded under the rentals: a payment
// on account is split over their unpaid invoices, oldest first, and the pieces share an accountPaymentId.

import { invoiceTotals, round2 } from './calc.js';

/** The customer's invoices that still have money due, oldest first. */
export function openInvoices(customerId, invoices) {
  return (invoices || [])
    .filter((i) => i.customerId === customerId && i.status !== 'void')
    .map((i) => ({ invoice: i, due: invoiceTotals(i).balance }))
    .filter((x) => x.due > 0.004)
    .sort((a, b) => String(a.invoice.date).localeCompare(String(b.invoice.date)) || String(a.invoice.number).localeCompare(String(b.invoice.number)));
}

/** Split an amount over open invoices, oldest first: [{ invoiceId, amount }]. Whatever is left over is returned too. */
export function allocate(amount, open) {
  let left = round2(amount);
  const parts = [];
  for (const { invoice, due } of open) {
    if (left <= 0.004) break;
    const take = round2(Math.min(left, due));
    parts.push({ invoiceId: invoice.id, amount: take });
    left = round2(left - take);
  }
  return { parts, left };
}

/**
 * Everything about one customer's account: billed, paid, owed, the cars he has out now, every rental,
 * payments (a payment on account shown once, with how it was split) and a running statement.
 */
export function customerAccount(customerId, data) {
  const cars = new Map((data.cars || []).map((c) => [c.id, c]));
  const rentals = (data.rentals || []).filter((r) => r.customerId === customerId);
  const rentalOf = new Map(rentals.map((r) => [r.id, r]));
  const invoices = (data.invoices || []).filter((i) => i.customerId === customerId && i.status !== 'void')
    .map((i) => ({ ...i, totals: invoiceTotals(i), rental: i.rentalId ? rentalOf.get(i.rentalId) || null : null }));

  const billed = round2(invoices.reduce((s, i) => s + i.totals.total, 0));
  const paid = round2(invoices.reduce((s, i) => s + i.totals.paid, 0));
  const owed = round2(invoices.reduce((s, i) => s + Math.max(0, i.totals.balance), 0));
  const credit = round2(invoices.reduce((s, i) => s + Math.max(0, -i.totals.balance), 0));

  const carsOut = rentals.filter((r) => r.status === 'active').map((r) => ({ rental: r, car: cars.get(r.carId) || null }))
    .sort((a, b) => String(a.rental.startDate).localeCompare(String(b.rental.startDate)));

  // Payments: the pieces of one payment on account become a single row
  const groups = new Map();
  for (const inv of invoices) {
    for (const p of inv.payments || []) {
      const key = p.accountPaymentId || p.id;
      if (!groups.has(key)) {
        groups.set(key, {
          id: key, onAccount: !!p.accountPaymentId, date: p.date, amount: 0, method: p.method || '', reference: p.reference || '',
          collectedBy: p.collectedBy || '', collectedAt: p.collectedAt || '', receivedBy: p.receivedBy || '', createdAt: p.createdAt || '', parts: [],
        });
      }
      const g = groups.get(key);
      g.amount = round2(g.amount + (+p.amount || 0));
      g.parts.push({ paymentId: p.id, invoiceId: inv.id, invoiceNumber: inv.number, rentalId: inv.rental?.id || null, rentalNumber: inv.rental?.number || '', amount: +p.amount || 0 });
    }
  }
  const payments = [...groups.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.createdAt).localeCompare(String(b.createdAt)));

  // Statement, oldest first: what was billed (+) and what he paid (−), with what he owes after each line
  const rows = [
    ...invoices.map((i) => ({ type: 'bill', date: String(i.date).slice(0, 10), invoice: i, amount: i.totals.total })),
    ...payments.map((p) => ({ type: 'payment', date: String(p.date).slice(0, 10), payment: p, amount: p.amount })),
  ].sort((a, b) => a.date.localeCompare(b.date) || (a.type === 'bill' ? -1 : 1));
  let balance = 0;
  for (const r of rows) {
    balance = round2(balance + (r.type === 'bill' ? r.amount : -r.amount));
    r.balance = balance;
  }

  return { billed, paid, owed, credit, carsOut, rentals, invoices, payments, statement: rows };
}
