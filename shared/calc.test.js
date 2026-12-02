import test from 'node:test';
import assert from 'node:assert/strict';
import { invoiceTotals, rentalTotals, rentalSegments } from './calc.js';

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
