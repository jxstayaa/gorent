import test from 'node:test';
import assert from 'node:assert/strict';
import { openInvoices, allocate, customerAccount } from './accounts.js';

const inv = (id, number, date, total, payments = [], extra = {}) => ({
  id, number, date, customerId: 'elie', status: 'issued', applyVat: false, items: [{ qty: 1, unitPrice: total }], payments, ...extra,
});

test('a payment on account goes to his oldest unpaid rentals first', () => {
  const invoices = [
    inv('i3', 'INV-3', '2026-11-20', 400),
    inv('i1', 'INV-1', '2026-11-01', 300, [{ id: 'p0', amount: 300 }]), // already paid
    inv('i2', 'INV-2', '2026-11-10', 500, [{ id: 'p1', amount: 200 }]),
    inv('i4', 'INV-4', '2026-11-25', 100, [], { status: 'void' }),
    inv('x1', 'INV-9', '2026-11-05', 999, [], { customerId: 'someone else' }),
  ];
  const open = openInvoices('elie', invoices);
  assert.deepEqual(open.map((x) => [x.invoice.id, x.due]), [['i2', 300], ['i3', 400]]);
  assert.deepEqual(allocate(450, open), { parts: [{ invoiceId: 'i2', amount: 300 }, { invoiceId: 'i3', amount: 150 }], left: 0 });
  assert.deepEqual(allocate(100, open), { parts: [{ invoiceId: 'i2', amount: 100 }], left: 0 });
  assert.deepEqual(allocate(800, open).left, 100);
});

test('his account shows billed, paid, owed, the cars he has now, and one line per payment on account', () => {
  const data = {
    cars: [{ id: 'c1', plate: 'A1', make: 'Kia', model: 'Rio' }, { id: 'c2', plate: 'B2', make: 'GMC', model: 'Yukon' }],
    rentals: [
      { id: 'r1', number: 'RA-1', customerId: 'elie', carId: 'c1', status: 'completed', invoiceId: 'i1', startDate: '2026-11-01T10:00' },
      { id: 'r2', number: 'RA-2', customerId: 'elie', carId: 'c2', status: 'active', invoiceId: 'i2', startDate: '2026-11-10T10:00', openEnded: true },
      { id: 'r9', number: 'RA-9', customerId: 'other', carId: 'c1', status: 'active', invoiceId: 'x', startDate: '2026-11-10T10:00' },
    ],
    invoices: [
      inv('i1', 'INV-1', '2026-11-01', 300, [{ id: 'p1', date: '2026-11-03', amount: 300, method: 'Cash' }], { rentalId: 'r1' }),
      inv('i2', 'INV-2', '2026-11-10', 500, [
        { id: 'p2', date: '2026-11-15', amount: 100, method: 'Cash', accountPaymentId: 'acc1', collectedBy: 'Hasan', collectedAt: '2026-11-15T09:00' },
      ], { rentalId: 'r2' }),
      inv('i3', 'INV-3', '2026-11-12', 50, [
        { id: 'p3', date: '2026-11-15', amount: 50, method: 'Cash', accountPaymentId: 'acc1' },
      ]),
    ],
  };
  const acc = customerAccount('elie', data);
  assert.deepEqual([acc.billed, acc.paid, acc.owed, acc.credit], [850, 450, 400, 0]);
  assert.deepEqual(acc.carsOut.map((x) => [x.rental.number, x.car.plate]), [['RA-2', 'B2']]);
  assert.deepEqual(acc.payments.map((p) => [p.id, p.amount, p.onAccount, p.parts.length]), [['p1', 300, false, 1], ['acc1', 150, true, 2]]);
  assert.equal(acc.payments[1].collectedBy, 'Hasan');
  assert.deepEqual(acc.statement.map((r) => [r.type, r.date, r.amount, r.balance]), [
    ['bill', '2026-11-01', 300, 300], ['payment', '2026-11-03', 300, 0], ['bill', '2026-11-10', 500, 500], ['bill', '2026-11-12', 50, 550], ['payment', '2026-11-15', 150, 400],
  ]);
});
