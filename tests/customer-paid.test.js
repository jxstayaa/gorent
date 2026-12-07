import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { invoiceTotals, isPaidByCustomer, PAID_BY_CUSTOMER } from '../shared/calc.js';
import { carReport } from '../shared/reporting.js';

// A repair and fuel the customer paid himself are company costs, taken off what he owes on the rental.
test('costs the customer paid are taken off his rental bill and are not cash', { timeout: 60000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gorent-test-'));
  const port = 19000 + Math.floor(Math.random() * 10000);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, ENV_FILE: path.join(dir, '.env'), BACKUP_DISABLED: '1', ADMIN_PASSWORD: 'test-password-123' },
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errors = '';
  child.stderr.on('data', (data) => { errors += data; });
  t.after(async () => {
    if (child.exitCode == null) {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill(); await exited;
    }
    const resolved = path.resolve(dir);
    if (path.dirname(resolved) === path.resolve(os.tmpdir()) && path.basename(resolved).startsWith('gorent-test-')) await rm(resolved, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server did not start: ${errors}`)), 10000);
    child.once('error', (e) => { clearTimeout(timer); reject(e); });
    child.stdout.on('data', (data) => { if (String(data).includes('back-office running')) { clearTimeout(timer); resolve(); } });
    child.once('exit', () => { clearTimeout(timer); reject(new Error(errors)); });
  });
  let token = '';
  const api = async (method, url, body, status = 200) => {
    const res = await fetch(`http://localhost:${port}${url}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = await res.json();
    assert.equal(res.status, status, `${method} ${url}: ${JSON.stringify(json)}`);
    return json;
  };
  token = (await api('POST', '/api/login', { username: 'admin', password: 'test-password-123' })).token;
  await api('PUT', '/api/settings', { taxRate: 0, vatDefault: false, phoneCountry: 'LB' });
  const books = async () => api('GET', '/api/bootstrap');
  const invoiceOf = async (rentalId) => { const d = await books(); return d.invoices.find((i) => i.id === d.rentals.find((r) => r.id === rentalId).invoiceId); };

  const customer = await api('POST', '/api/customers', { name: 'Paying Customer', phone: '71 123 456', phoneCountry: 'LB' });
  const car = await api('POST', '/api/cars', { plate: 'CP-001', make: 'Test', model: 'Car', mileage: 1000, dailyRate: 140 });
  const other = await api('POST', '/api/cars', { plate: 'CP-002', make: 'Test', model: 'Other', mileage: 1000, dailyRate: 100 });
  const rental = await api('POST', '/api/rentals', { customerId: customer.id, carId: car.id, startDate: '2026-11-01T10:00', endDate: '2026-11-06T10:00', dailyRate: 140 });

  // Not picked up yet: nothing to take it off
  await api('POST', '/api/maintenance', { carId: car.id, type: 'Mechanical repair', date: '2026-11-03', status: 'completed', cost: 240, rentalId: rental.id }, 400);
  await api('POST', `/api/rentals/${rental.id}/checkout`, { startMileage: 1000, startDate: rental.startDate });
  await api('POST', `/api/rentals/${rental.id}/prepay`, { amount: 300, method: 'Cash', date: '2026-11-01' });

  // Refused: other car, L.L, not completed, no amount
  await api('POST', '/api/maintenance', { carId: other.id, type: 'Mechanical repair', date: '2026-11-03', status: 'completed', cost: 240, rentalId: rental.id }, 400);
  await api('POST', '/api/maintenance', { carId: car.id, type: 'Mechanical repair', date: '2026-11-03', status: 'completed', cost: 240, currency: 'LBP', rentalId: rental.id }, 400);
  await api('POST', '/api/maintenance', { carId: car.id, type: 'Mechanical repair', date: '2026-11-03', status: 'scheduled', cost: 240, rentalId: rental.id }, 400);
  await api('POST', '/api/expenses', { carId: car.id, category: 'Fuel', date: '2026-11-03', amount: 0, rentalId: rental.id }, 400);

  const repair = await api('POST', '/api/maintenance', { carId: car.id, type: 'Mechanical repair', description: 'Water pump', date: '2026-11-03', status: 'completed', cost: 240, rentalId: rental.id });
  assert.equal(repair.paidBy, '');
  const fuel = await api('POST', '/api/expenses', { carId: car.id, category: 'Fuel', date: '2026-11-03', amount: 30, paymentMethod: 'Cash', rentalId: rental.id });
  assert.equal(fuel.paymentMethod, PAID_BY_CUSTOMER);

  let inv = await invoiceOf(rental.id);
  let byCustomer = inv.payments.filter(isPaidByCustomer);
  assert.deepEqual(byCustomer.map((p) => [p.amount, p.method, p.reference]).sort(), [
    [240, PAID_BY_CUSTOMER, 'Maintenance – Mechanical repair: Water pump'],
    [30, PAID_BY_CUSTOMER, 'Fuel'],
  ].sort());
  assert.equal(invoiceTotals(inv).paid, 570);

  // The payments follow the cost: they cannot be removed or given a collector on the invoice
  const repairPayment = byCustomer.find((p) => p.amount === 240);
  await api('DELETE', `/api/invoices/${inv.id}/payments/${repairPayment.id}`, undefined, 400);
  await api('PUT', `/api/invoices/${inv.id}/payments/${repairPayment.id}`, { collectedBy: 'Someone', collectedAt: '2026-11-03T10:00' }, 400);

  // Editing the cost changes the payment
  await api('PUT', `/api/maintenance/${repair.id}`, { cost: 250 });
  inv = await invoiceOf(rental.id);
  assert.equal(inv.payments.find((p) => p.costRef === `maintenance:${repair.id}`).amount, 250);
  assert.equal(invoiceTotals(inv).paid, 580);

  // The return rebuilds the bill and keeps them: 5 days × 140 = 700, paid 300 cash + 280 by customer
  const back = await api('POST', `/api/rentals/${rental.id}/return`, { returnDate: '2026-11-06T10:00', endMileage: 1500 });
  const tt = invoiceTotals(back.invoice);
  assert.equal(tt.total, 700);
  assert.equal(tt.paid, 580);
  assert.equal(tt.balance, 120);

  // Profit counts each cost once; "Receipts" counts only the cash
  const report = carReport(await books(), car.id, '2026-11-01', '2026-11-30', new Date('2026-12-01T00:00'));
  assert.equal(report.revenue, 700);
  assert.equal(report.costs, 280);
  assert.equal(report.profit, 420);
  assert.equal(report.collected, 300);

  // Back to the company: the payment goes away and the expense loses the "Paid by customer" method
  const unpaid = await api('PUT', `/api/expenses/${fuel.id}`, { rentalId: '' });
  assert.equal(unpaid.paymentMethod, '');
  inv = await invoiceOf(rental.id);
  assert.equal(inv.payments.filter(isPaidByCustomer).length, 1);
  assert.equal(invoiceTotals(inv).paid, 550);

  // Deleting the cost removes its payment
  await api('DELETE', `/api/maintenance/${repair.id}`);
  inv = await invoiceOf(rental.id);
  assert.equal(inv.payments.filter(isPaidByCustomer).length, 0);
  assert.equal(invoiceTotals(inv).paid, 300);

  // A car out on rental with no invoice yet gets one
  const second = await api('POST', '/api/rentals', { customerId: customer.id, carId: other.id, startDate: '2026-11-10T10:00', endDate: '2026-11-12T10:00', dailyRate: 100 });
  await api('POST', `/api/rentals/${second.id}/checkout`, { startMileage: 1000, startDate: second.startDate });
  await api('POST', '/api/expenses', { carId: other.id, category: 'Fuel', date: '2026-11-11', amount: 20, rentalId: second.id });
  inv = await invoiceOf(second.id);
  assert.equal(invoiceTotals(inv).paid, 20);
});
