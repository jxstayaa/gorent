import test from 'node:test';
import assert from 'node:assert/strict';
import { invoiceTotals, rentalTotals, rentalSegments, rentalAccount } from './calc.js';

test('percentage discount is applied before tax and payments', () => {
 const t = invoiceTotals({items:[{qty:2,unitPrice:125}], discountRate:12.5, taxRate:11, payments:[{amount:100}]});
 assert.equal(t.discount,31.25);
 assert.equal(t.tax,24.06);
 assert.equal(t.total,242.81);
 assert.equal(t.balance,142.81);
});
test('existing amount discounts remain unchanged and percentage overrides them', () => {
 const inv = {items:[{qty:1,unitPrice:200}],discount:15};
 assert.equal(invoiceTotals(inv).total,185);
 assert.equal(invoiceTotals({...inv,discountRate:10}).total,180);
 assert.equal(invoiceTotals({...inv,discountRate:0}).total,200);
 assert.equal(invoiceTotals({...inv,discountRate:100}).total,0);
});
test('monthly rentals bill one month minimum and prorate days after that', () => {
  const short = rentalTotals({ rateMode: 'monthly', monthlyRate: 900, startDate: '2026-10-01T09:00', endDate: '2026-10-11T09:00' });
  assert.equal(short.days, 10);
  assert.equal(short.months, 1);
  assert.equal(short.base, 900);
  assert.equal(short.total, 900);
  const extra = rentalTotals({ rateMode: 'monthly', monthlyRate: 900, startDate: '2026-10-01T09:00', endDate: '2026-11-15T09:00', discount: 50 });
  assert.equal(extra.days, 45);
  assert.equal(extra.months, 1.5);
  assert.equal(extra.base, 1350);
  assert.equal(extra.total, 1300);
  const daily = rentalTotals({ startDate: '2026-10-01T09:00', endDate: '2026-10-03T09:00', dailyRate: 40 });
  assert.equal(daily.rateMode, 'daily');
  assert.equal(daily.months, 0);
  assert.equal(daily.base, 80);
});
test('an open return is not billed until the car is out, then by the days so far', () => {
  const reserved = rentalTotals({ openEnded: true, status: 'reserved', startDate: '2026-10-01T09:00', endDate: '9999-12-31T23:59', dailyRate: 40 });
  assert.equal(reserved.days, 0);
  assert.equal(reserved.total, 0);
  const done = rentalTotals({ openEnded: true, status: 'completed', startDate: '2026-10-01T09:00', returnDate: '2026-10-04T09:00', endDate: '9999-12-31T23:59', dailyRate: 40 });
  assert.equal(done.days, 3);
  assert.equal(done.base, 120);
});
test('decimal odometer readings contribute to extra mileage charges', () => {
 const t=rentalTotals({startDate:'2026-10-01T09:00',endDate:'2026-10-02T09:00',dailyRate:50,startMileage:100.25,endMileage:201.75,kmLimitPerDay:100,extraKmRate:2});
 assert.equal(t.driven,101.5);
 assert.equal(t.kmCharge,3);
 assert.equal(t.total,53);
});
test('a mid-rental car switch keeps each car’s kilometres', () => {
  const r = {
    carId: 'b', startDate: '2026-11-01T10:00', endDate: '2026-11-05T10:00', status: 'completed', returnDate: '2026-11-05T10:00',
    startMileage: 100, endMileage: 540, dailyRate: 10,
    switches: [{ fromCarId: 'a', toCarId: 'b', at: '2026-11-03T10:00', fromMileage: 180, toMileage: 500 }],
  };
  const segs = rentalSegments(r);
  assert.equal(segs.length, 2);
  assert.equal(segs[0].carId, 'a');
  assert.equal(segs[0].to, '2026-11-03T10:00');
  assert.equal(segs[1].carId, 'b');
  assert.equal(segs[1].from, '2026-11-03T10:00');
  assert.equal(rentalTotals(r).driven, 120);
});

// Upfront ("pre-paid") money is a payment on the invoice, nothing more: Total = days × rate, Balance = Total − Paid (never < 0)
const paidInvoice = (amount) => ({ items: [], payments: amount ? [{ amount }] : [], taxRate: 0 });
const daysAgo = (days) => new Date(Date.now() - days * 864e5 + 30 * 60e3).toISOString(); // a little under N days ago

test('fixed rental paid in full: 7 days × $140, $980 paid, nothing owed', () => {
  const r = { status: 'active', startDate: '2026-12-01T10:00', endDate: '2026-12-08T10:00', dailyRate: 140 };
  const a = rentalAccount(r, paidInvoice(980));
  assert.deepEqual([a.days, a.total, a.paid, a.balance], [7, 980, 980, 0]);
});

test('fixed rental with part paid upfront: 10 days × $140, $980 paid, $420 owed', () => {
  const r = { status: 'reserved', startDate: '2026-12-01T10:00', endDate: '2026-12-11T10:00', dailyRate: 140 };
  const a = rentalAccount(r, paidInvoice(980));
  assert.deepEqual([a.days, a.total, a.paid, a.balance], [10, 1400, 980, 420]);
});

test('open rental still inside the upfront money: day 3, $980 paid, balance $0 (not negative)', () => {
  const r = { status: 'active', openEnded: true, startDate: daysAgo(3), endDate: '9999-12-31T23:59', dailyRate: 140 };
  const a = rentalAccount(r, paidInvoice(980));
  assert.deepEqual([a.open, a.days, a.total, a.paid, a.balance], [true, 3, 420, 980, 0]);
});

test('open rental past the upfront money: day 10, $980 paid, $420 owed', () => {
  const r = { status: 'active', openEnded: true, startDate: daysAgo(10), endDate: null, dailyRate: 140 };
  const a = rentalAccount(r, paidInvoice(980));
  assert.deepEqual([a.days, a.total, a.paid, a.balance], [10, 1400, 980, 420]);
});

test('missing dates and no invoice do not break the summary', () => {
  for (const r of [
    { status: 'active', openEnded: true, startDate: null, endDate: null, dailyRate: 140 },
    { status: 'reserved', openEnded: true, startDate: '2026-12-01T10:00', endDate: '', dailyRate: 140 },
    { status: 'reserved', startDate: '2026-12-01T10:00', endDate: '', dailyRate: 140 },
  ]) {
    const a = rentalAccount(r, null);
    assert.ok(Number.isFinite(a.total) && a.paid === 0 && a.balance >= 0);
  }
});

test('the old pre-paid amount on a rental is never added to what was paid', () => {
  const r = { status: 'active', startDate: '2026-12-01T10:00', endDate: '2026-12-08T10:00', dailyRate: 140, prepaid: true, prepaidAmount: 980, prepaidCount: 7, prepaidUnit: 'days' };
  assert.equal(rentalAccount(r, paidInvoice(980)).paid, 980);
  assert.equal(rentalAccount(r, paidInvoice(0)).balance, 980, 'an agreed amount that was never recorded is still owed');
});

test('a returned rental keeps what its invoice billed, a cancelled one owes nothing', () => {
  // An older flat pre-paid price: $0 rate, invoice raised to $1,500 by a "Pre-paid" line, $1,500 paid
  const r = { status: 'completed', startDate: '2026-11-06T20:00', endDate: '2026-11-17T20:00', returnDate: '2026-11-17T14:39', dailyRate: 0 };
  const inv = { items: [{ description: 'Car rental', qty: 11, unitPrice: 0 }, { description: 'Pre-paid · RA-000005', qty: 1, unitPrice: 1500 }], payments: [{ amount: 1500 }] };
  const a = rentalAccount(r, inv);
  assert.deepEqual([a.rentalTotal, a.total, a.paid, a.balance], [0, 1500, 1500, 0]);
  assert.equal(rentalAccount({ ...r, status: 'cancelled' }, paidInvoice(100)).balance, 0);
});
