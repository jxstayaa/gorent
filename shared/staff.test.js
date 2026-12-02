import test from 'node:test';
import assert from 'node:assert/strict';
import { staffPayments, staffCollections, periodStatement, collectionFlags, entryDelayHours, groupPayments, paymentTotals, weekOf, monthOf, missingDetails } from './staff.js';

const data = {
  expenses: [
    { id: 'e1', date: '2026-11-03', category: 'Fuel', amount: 50, currency: 'USD', vendor: 'Total', reference: 'R-1', paidBy: 'Hasan' },
    { id: 'e2', date: '2026-11-04', category: 'Parking', amount: 450000, currency: 'LBP', paidBy: 'Hasan' },
    { id: 'e3', date: '2026-11-05', category: 'Fuel', amount: 70, currency: 'USD', paidBy: '' },
    { id: 'e4', date: '2026-11-06', category: 'Fuel', amount: 0, currency: 'USD', paidBy: 'Hasan' },
    { id: 'e5', date: '2026-12-01', category: 'Cleaning', amount: 15, currency: 'USD', vendor: 'Wash', reference: 'W9', paidBy: 'Sami' },
  ],
  maintenance: [
    { id: 'm1', date: '2026-11-10', carId: 'c1', type: 'Brakes', cost: 200, currency: 'USD', vendor: 'Garage', status: 'completed', paidBy: 'Hasan' },
    { id: 'm2', date: '2026-11-20', carId: 'c1', type: 'Tires', cost: 300, currency: 'USD', status: 'scheduled', paidBy: 'Hasan' },
  ],
  documents: [
    { id: 'd1', title: 'Trade license', category: 'License', cost: 120, currency: 'USD', costDate: '2026-12-02', paidBy: 'Hasan' },
    { id: 'd2', title: 'Lease', category: 'Lease', cost: 500, currency: 'USD', costDate: '2026-11-09', paidBy: '' },
  ],
};

test('weeks run Monday to Sunday, months from the first to the last day', () => {
  assert.deepEqual(weekOf('2026-12-01'), { from: '2026-11-30', to: '2026-12-06' }); // a Tuesday
  assert.deepEqual(weekOf('2026-11-30'), { from: '2026-11-30', to: '2026-12-06' }); // the Monday
  assert.deepEqual(weekOf('2026-12-06'), { from: '2026-11-30', to: '2026-12-06' }); // the Sunday
  assert.deepEqual(weekOf('2027-01-01'), { from: '2026-12-28', to: '2027-01-03' });
  assert.deepEqual(monthOf('2028-02-10'), { from: '2028-02-01', to: '2028-02-29' });
});

test('only what this person paid is listed; unfinished garage jobs are kept apart', () => {
  const { paid, waiting } = staffPayments('Hasan', data);
  assert.deepEqual(paid.map((p) => [p.kind, p.id]), [['expense', 'e1'], ['expense', 'e2'], ['maintenance', 'm1'], ['agency', 'd1']]);
  assert.deepEqual(waiting.map((w) => w.id), ['m2']);
  assert.deepEqual(staffPayments('Sami', data).paid.map((p) => p.id), ['e5']);
});

test('payments are totalled by week and by month, per currency and per kind', () => {
  const { paid } = staffPayments('Hasan', data);
  assert.deepEqual(paymentTotals(paid).total, { USD: 370, LBP: 450000 });

  const weeks = groupPayments(paid, 'week');
  assert.deepEqual(weeks.map((w) => [w.from, w.count, w.total.USD]), [['2026-11-30', 1, 120], ['2026-11-09', 1, 200], ['2026-11-02', 2, 50]]);
  assert.deepEqual(weeks[2].total, { USD: 50, LBP: 450000 });

  const months = groupPayments(paid, 'month');
  assert.deepEqual(months.map((m) => [m.from, m.to, m.count]), [['2026-12-01', '2026-12-31', 1], ['2026-11-01', '2026-11-30', 3]]);
  assert.deepEqual(months[1].byKind.maintenance, { USD: 200, LBP: 0 });
  assert.deepEqual(months[1].byKind.expense, { USD: 50, LBP: 450000 });
  assert.deepEqual(months[0].byKind.agency, { USD: 120, LBP: 0 });
});

test('rental money he collected is listed by the time he took it, with how long it took to be entered', () => {
  const at = (local) => new Date(local).toISOString(); // createdAt is stored as a UTC instant
  const invoices = [
    { id: 'i1', number: 'INV-1', status: 'issued', customerId: 'k1', carId: 'c1', rentalId: 'r1', payments: [
      { id: 'p1', date: '2026-11-03', amount: 300, method: 'Cash', collectedBy: 'Hasan', collectedAt: '2026-11-03T10:00', createdAt: at('2026-11-03T12:30'), receivedBy: 'Admin' },
      { id: 'p2', date: '2026-11-05', amount: 200, method: 'Cash', collectedBy: '', collectedAt: '', createdAt: at('2026-11-05T09:00') },
      { id: 'p3', date: '2026-11-09', amount: 150, method: 'Cash', collectedBy: 'Hasan', collectedAt: '2026-11-06T18:00', createdAt: at('2026-11-09T08:00') },
    ] },
    { id: 'i2', number: 'INV-2', status: 'void', payments: [{ id: 'p4', amount: 99, collectedBy: 'Hasan', collectedAt: '2026-11-04T10:00', createdAt: at('2026-11-04T10:00') }] },
    { id: 'i3', number: 'INV-3', status: 'issued', payments: [{ id: 'p5', amount: 80, collectedBy: 'Hasan', collectedAt: '2026-11-04T20:00', createdAt: at('2026-11-04T17:00') }] },
  ];
  const rows = staffCollections('Hasan', { invoices, rentals: [{ id: 'r1', number: 'RA-1', carId: 'c1' }] });
  assert.deepEqual(rows.map((r) => [r.id, r.date, r.rentalNumber]), [['p1', '2026-11-03', 'RA-1'], ['p5', '2026-11-04', ''], ['p3', '2026-11-06', 'RA-1']]);
  assert.deepEqual(rows.map(entryDelayHours), [2.5, -3, 62]);
  assert.deepEqual(rows.map(collectionFlags), [[], ['collected after it was entered'], ['entered 2 days after collecting']]);
  assert.deepEqual(paymentTotals(rows).byKind.collection, { USD: 530, LBP: 0 });
  assert.deepEqual(groupPayments(rows, 'week').map((w) => [w.from, w.total.USD]), [['2026-11-02', 530]]);
});

test('a payment with no vendor or no receipt number is flagged', () => {
  const { paid } = staffPayments('Hasan', data);
  assert.deepEqual(paid.map(missingDetails), [[], ['no vendor', 'no receipt no.'], [], []]);
});

test('a period report lists what he collected by customer and what he paid by type and category', () => {
  const c = (id, date, amount, customerId) => ({ kind: 'collection', id, date, amount, currency: 'USD', customerId });
  const x = (id, kind, category, date, amount, currency = 'USD') => ({ kind, id, category, date, amount, currency });
  const all = {
    collected: [c('c0', '2026-11-28', 100, 'k1'), c('c1', '2026-12-01', 300, 'k1'), c('c2', '2026-12-02', 500, 'k2'), c('c3', '2026-12-03', 50, 'k1'), c('c9', '2026-12-08', 999, 'k1')],
    paid: [
      x('p0', 'expense', 'Fuel', '2026-11-29', 20),
      x('p1', 'maintenance', 'Brakes', '2026-12-01', 200),
      x('p2', 'expense', 'Fuel', '2026-12-02', 30),
      x('p3', 'expense', 'Fuel', '2026-12-04', 450000, 'LBP'),
      x('p4', 'maintenance', 'Oil', '2026-12-05', 60),
      x('p5', 'agency', 'License', '2026-12-06', 40),
    ],
  };
  const st = periodStatement(all, '2026-11-30', '2026-12-06');
  assert.deepEqual(st.totals.collected, { USD: 850, LBP: 0 });
  assert.deepEqual(st.totals.paid, { USD: 330, LBP: 450000 });
  assert.deepEqual(st.byCustomer.map((g) => [g.customerId, g.total.USD, g.rows.length]), [['k2', 500, 1], ['k1', 350, 2]]);
  assert.deepEqual(st.byCategory.map((g) => [g.kind, g.category, g.total.USD, g.total.LBP]), [
    ['maintenance', 'Brakes', 200, 0], ['maintenance', 'Oil', 60, 0], ['expense', 'Fuel', 30, 450000], ['agency', 'License', 40, 0],
  ]);
});
