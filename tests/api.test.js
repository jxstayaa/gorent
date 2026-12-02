import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { invoiceTotals, prepaidPlan } from '../shared/calc.js';

test('customer documents, phones, rental returns and VAT work through the API', { timeout: 120000 }, async (t) => {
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
  await api('PUT', '/api/settings', { taxRate: 11, vatDefault: true, phoneCountry: 'LB' });
  await api('PUT', '/api/settings', { taxRate: -1 }, 400);
  await api('PUT', '/api/settings', { phoneCountry: 'invalid' }, 400);
  await api('POST', '/api/customers', { name: 'Bad phone', phone: '71', phoneCountry: 'LB' }, 400);
  const document = { name: 'sample-id.png', type: 'image/png', data: (await readFile(new URL('./fixtures/sample-id.png', import.meta.url))).toString('base64') };
  const customer = await api('POST', '/api/customers', { name: 'Example Person', phone: '71 123 456', phoneCountry: 'LB', idDocument: document });
  assert.equal(customer.phone, '+96171123456');
  assert.equal(customer.idDocument.name, 'sample-id.png');
  assert.equal(customer.idDocument.data, undefined);
  await api('GET', `/api/customers/${customer.id}/id-document`, undefined);
  const bootstrap = await api('GET', '/api/bootstrap');
  assert.equal(bootstrap.customers[0].idDocument.data, undefined);
  await api('PUT', `/api/customers/${customer.id}`, { notes: 'Keep existing attachment', idDocument: customer.idDocument });
  assert.equal((await api('GET', `/api/customers/${customer.id}/id-document`)).data, document.data);
  await api('PUT', `/api/customers/${customer.id}`, { idDocument: { ...document, data: 'aGVsbG8=' } }, 400);

  await t.test('local OCR reads the sample ID and returns review candidates', async () => {
    const extracted = await api('POST', '/api/id/extract', { document });
    assert.equal(extracted.fields.name, 'Example Person', extracted.text);
    assert.equal(extracted.fields.idNumber, 'TEST123456', extracted.text);
    assert.equal(extracted.fields.dateOfBirth, '1990-03-02', extracted.text);
  });

  const car = await api('POST', '/api/cars', { plate: 'TEST-001', make: 'Test', model: 'Car', mileage: 1000.25, dailyRate: 100 });
  const rental = await api('POST', '/api/rentals', { customerId: customer.id, carId: car.id, startDate: '2026-11-01T10:00', endDate: '2026-11-02T10:00', dailyRate: 100 });
  await api('POST', `/api/rentals/${rental.id}/checkout`, { startMileage: 1000.25, startDate: rental.startDate });
  const returned = await api('POST', `/api/rentals/${rental.id}/return`, { returnDate: '2026-11-02T10:00', endMileage: 1100.75 });
  assert.equal(returned.invoice.applyVat, true);
  assert.equal(invoiceTotals(returned.invoice).total, 111);
  assert.equal((await api('GET', '/api/bootstrap')).cars[0].mileage, 1100.75);
  const inv = await api('POST', '/api/invoices', { customerId: customer.id, date: '2026-11-02', items: [{ description: 'Rental', qty: 1, unitPrice: 200 }], discountRate: 10, applyVat: false });
  assert.equal(invoiceTotals(inv).total, 180);
  const enabled = await api('PUT', `/api/invoices/${inv.id}`, { applyVat: true });
  assert.equal(enabled.taxRate, 11); assert.equal(invoiceTotals(enabled).total, 199.8);
  await api('PUT', '/api/settings', { taxRate: 15, vatDefault: false });
  const kept = await api('PUT', `/api/invoices/${inv.id}`, { notes: 'Keep original VAT snapshot' });
  assert.equal(kept.taxRate, 11);
  const noVat = await api('POST', '/api/invoices', { customerId: customer.id, date: '2026-11-02', items: [{ description: 'Rental', qty: 1, unitPrice: 100 }] });
  assert.equal(noVat.applyVat, false); assert.equal(invoiceTotals(noVat).total, 100);
  await api('PUT', `/api/customers/${customer.id}`, { idDocument: null });
  await api('GET', `/api/customers/${customer.id}/id-document`, undefined, 404);

  const monthCar = await api('POST', '/api/cars', { plate: 'TEST-MO', make: 'Test', model: 'Month', dailyRate: 40, monthlyRate: 900 });
  const monthRental = await api('POST', '/api/rentals', { customerId: customer.id, carId: monthCar.id, startDate: '2026-11-01T10:00', endDate: '2026-11-11T10:00', rateMode: 'monthly', monthlyRate: 900 });
  await api('POST', `/api/rentals/${monthRental.id}/checkout`, { startMileage: 10, startDate: monthRental.startDate });
  const monthBack = await api('POST', `/api/rentals/${monthRental.id}/return`, { returnDate: '2026-11-11T10:00', endMileage: 20 });
  assert.equal(monthBack.invoice.items[0].qty, 1);
  assert.equal(monthBack.invoice.items[0].unitPrice, 900);
  assert.match(monthBack.invoice.items[0].description, /per month/);
  assert.equal(monthBack.invoice.applyVat, false);
  assert.equal(invoiceTotals(monthBack.invoice).total, 900);

  // Pre-paid 3 months for $1,800, open return: next payment is one month ($600); a later pre-payment moves it
  const longCar = await api('POST', '/api/cars', { plate: 'TEST-PRE', make: 'Test', model: 'Prepaid', dailyRate: 25, monthlyRate: 600 });
  const longRental = await api('POST', '/api/rentals', { customerId: customer.id, carId: longCar.id, startDate: '2026-11-01T10:00', openEnded: true, rateMode: 'monthly', monthlyRate: 600, prepaid: true, prepaidCount: 3, prepaidUnit: 'months', prepaidAmount: 1800 });
  assert.equal(longRental.rateMode, 'monthly');
  // Changing the customer on a rental moves its invoice to the new customer.
  const otherCustomer = await api('POST', '/api/customers', { name: 'Second Customer', phone: '+961 3 123 457' });
  await api('PUT', `/api/rentals/${longRental.id}`, { customerId: otherCustomer.id });
  assert.equal((await api('GET', '/api/bootstrap')).invoices.find((i) => i.rentalId === longRental.id).customerId, otherCustomer.id);
  await api('PUT', `/api/rentals/${longRental.id}`, { customerId: customer.id });
  const prepaidInvoice = (await api('GET', '/api/bootstrap')).invoices.find((i) => i.rentalId === longRental.id);
  assert.equal(prepaidInvoice.customerId, customer.id);
  assert.equal(invoiceTotals(prepaidInvoice).total, 1800);
  assert.equal(invoiceTotals(prepaidInvoice).balance, 0);
  await api('POST', `/api/rentals/${longRental.id}/checkout`, { startMileage: 5, startDate: longRental.startDate });
  const planOf = (b) => {
    const r = b.rentals.find((x) => x.id === longRental.id);
    const i = b.invoices.find((x) => x.id === r.invoiceId);
    const recorded = (i?.payments || []).filter((p) => p.reference === 'Pre-paid').reduce((s, p) => s + p.amount, 0);
    return prepaidPlan(r, 0, 1, i ? invoiceTotals(i).paid : 0, recorded);
  };
  let plan = planOf(await api('GET', '/api/bootstrap'));
  assert.equal(plan.paidThrough, '2027-01-30T10:00');
  assert.equal(plan.nextAmount, 600);
  await api('POST', `/api/rentals/${longRental.id}/prepay`, { count: 0, unit: 'months' }, 400);
  const prepay = await api('POST', `/api/rentals/${longRental.id}/prepay`, { count: 2, unit: 'months', date: '2026-11-20' });
  assert.equal(prepay.invoice.payments.at(-1).amount, 1200);
  assert.equal(prepay.invoice.payments.at(-1).reference, 'Pre-payment · 2 months');
  plan = planOf(await api('GET', '/api/bootstrap'));
  assert.equal(plan.paidThrough, '2027-03-31T10:00');
  assert.equal(plan.nextAmount, 600);
  const longBack = await api('POST', `/api/rentals/${longRental.id}/return`, { returnDate: '2027-03-31T10:00', endMileage: 50 });
  assert.equal(invoiceTotals(longBack.invoice).total, 3000);
  assert.equal(invoiceTotals(longBack.invoice).balance, 0);

  const fromCar = await api('POST', '/api/cars', { plate: 'SW-FROM', make: 'From', model: 'Car', mileage: 100, dailyRate: 10 });
  const toCar = await api('POST', '/api/cars', { plate: 'SW-TO', make: 'To', model: 'Car', mileage: 500, dailyRate: 10 });
  const swap = await api('POST', '/api/rentals', { customerId: customer.id, carId: fromCar.id, startDate: '2026-11-01T10:00', endDate: '2026-11-05T10:00', dailyRate: 10 });
  await api('POST', `/api/rentals/${swap.id}/checkout`, { startMileage: 100, startDate: swap.startDate });
  await api('POST', `/api/rentals/${swap.id}/switch`, { carId: fromCar.id, at: '2026-11-03T10:00', fromMileage: 180 }, 400);
  const switched = await api('POST', `/api/rentals/${swap.id}/switch`, { carId: toCar.id, at: '2026-11-03T10:00', fromMileage: 180, toMileage: 500 });
  assert.equal(switched.carId, toCar.id);
  assert.equal(switched.status, 'active');
  assert.equal(switched.switches[0].fromCarId, fromCar.id);
  assert.equal(switched.switches[0].toCarId, toCar.id);
  const fleet = await api('GET', '/api/bootstrap');
  assert.equal(fleet.cars.find((c) => c.id === fromCar.id).status, 'available');
  assert.equal(fleet.cars.find((c) => c.id === fromCar.id).mileage, 180);
  assert.equal(fleet.cars.find((c) => c.id === toCar.id).status, 'rented');
  await api('POST', `/api/rentals/${swap.id}/return`, { returnDate: '2026-11-05T10:00', endMileage: 40 }, 400);
  const swapBack = await api('POST', `/api/rentals/${swap.id}/return`, { returnDate: '2026-11-05T10:00', endMileage: 540 });
  assert.equal(swapBack.rental.carId, toCar.id);
  assert.match(swapBack.invoice.items[0].description, /switched from From Car \(SW-FROM\) to To Car \(SW-TO\)/);

  const backCar = await api('POST', '/api/cars', { plate: 'RE-OPEN', make: 'Re', model: 'Open', mileage: 10, dailyRate: 10 });
  const backRental = await api('POST', '/api/rentals', { customerId: customer.id, carId: backCar.id, startDate: '2026-11-01T10:00', endDate: '2026-11-05T10:00', dailyRate: 10 });
  await api('POST', `/api/rentals/${backRental.id}/checkout`, { startMileage: 10, startDate: backRental.startDate });
  await api('POST', `/api/rentals/${backRental.id}/return`, { returnDate: '2026-11-03T10:00', endMileage: 25 });
  const reopened = await api('POST', `/api/rentals/${backRental.id}/reopen`);
  assert.equal(reopened.status, 'active');
  assert.equal(reopened.returnDate, null);
  assert.equal(reopened.endMileage, null);
  const reopenedFleet = await api('GET', '/api/bootstrap');
  assert.equal(reopenedFleet.cars.find((c) => c.id === backCar.id).status, 'rented');
  await api('POST', `/api/rentals/${backRental.id}/reopen`, {}, 400);

  await api('POST', '/api/damages', { carId: backCar.id, at: '2026-10-01T10:00', description: 'Scratch', amount: 40, paidOn: '2026-10-01' }, 400);
  const damage = await api('POST', '/api/damages', { carId: backCar.id, at: '2026-11-02T12:00', description: 'Dented door', amount: 80, paidOn: '2026-11-02', method: 'Cash' });
  assert.equal(damage.rentalId, backRental.id);
  assert.equal(damage.customerId, customer.id);
  const books = await api('GET', '/api/bootstrap');
  const damagedRental = books.rentals.find((r) => r.id === backRental.id);
  assert.equal(damagedRental.extraCharges.find((c) => c.damageId === damage.id).amount, 80);
  const damagedInvoice = books.invoices.find((i) => i.id === damagedRental.invoiceId);
  assert.equal(damagedInvoice.items.find((i) => i.description === 'Damage – Dented door').unitPrice, 80);
  const damagePayment = damagedInvoice.payments.find((p) => p.id === damage.paymentId);
  assert.equal(damagePayment.amount, 80);
  assert.equal(damagePayment.reference, 'Damage – Dented door');
  assert.equal(invoiceTotals(damagedInvoice).balance, invoiceTotals(damagedInvoice).total - 80);
  await api('DELETE', `/api/damages/${damage.id}`);
  const cleared = await api('GET', '/api/bootstrap');
  const clearedRental = cleared.rentals.find((r) => r.id === backRental.id);
  assert.equal(clearedRental.extraCharges.some((c) => c.damageId === damage.id), false);
  const clearedInvoice = cleared.invoices.find((i) => i.id === clearedRental.invoiceId);
  assert.equal(clearedInvoice.payments.some((p) => p.id === damage.paymentId), false);
  assert.equal(cleared.damages.length, 0);

  const outside = await api('POST', '/api/damages', { carId: backCar.id, at: '2026-10-01T10:00', description: 'Broken mirror', amount: 45, paidOn: '2026-10-02', method: 'Cash', outside: true, payerName: 'Street Person' });
  assert.equal(outside.outside, true);
  assert.equal(outside.rentalId, null);
  assert.equal(outside.payerName, 'Street Person');
  const outsideBook = await api('GET', '/api/bootstrap');
  const outsideInvoice = outsideBook.invoices.find((i) => i.id === outside.invoiceId);
  assert.equal(outsideInvoice.rentalId, null);
  assert.equal(outsideInvoice.items[0].unitPrice, 45);
  assert.equal(invoiceTotals(outsideInvoice).balance, 0);
  assert.equal(outsideBook.customers.find((c) => c.id === outside.customerId).name, 'Street Person');
  await api('POST', '/api/damages', { carId: backCar.id, at: '2026-10-01T11:00', description: 'Scratch', amount: 10, paidOn: '2026-10-01', outside: true }, 400);
  await api('DELETE', `/api/damages/${outside.id}`);
  const outsideGone = await api('GET', '/api/bootstrap');
  assert.equal(outsideGone.invoices.some((i) => i.id === outside.invoiceId), false);
  assert.equal(outsideGone.damages.length, 0);

  const vendor = await api('POST', '/api/vendors', { name: 'Parts Shop', category: 'Parts', phone: '555' });
  const owed = await api('POST', '/api/payables', { person: 'Sam', vendorId: vendor.id, reason: 'Parts', amount: 100, date: '2026-11-01' });
  const partPaid = await api('POST', `/api/payables/${owed.id}/payments`, { amount: 40, date: '2026-11-02', method: 'Cash' });
  assert.equal(partPaid.payments.length, 1);
  await api('POST', `/api/payables/${owed.id}/payments`, { amount: 70 }, 400);
  const doc = await api('POST', '/api/documents', { title: 'Trade license', category: 'License', expiresOn: '2026-12-01', cost: 40, currency: 'USD', costDate: '2026-11-02', file: document });
  assert.equal(doc.fileName, 'sample-id.png');
  assert.equal(doc.cost, 40);
  assert.equal(doc.costDate, '2026-11-02');
  assert.equal(doc.title, 'Trade license');
  assert.equal((await api('GET', '/api/bootstrap')).documents[0].storedName, undefined);
  const fileRes = await fetch(`http://localhost:${port}/api/documents/${doc.id}/file`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(fileRes.status, 200);
  assert.equal(fileRes.headers.get('content-type'), 'image/png');
  const bytes = Buffer.from(await fileRes.arrayBuffer());
  assert.deepEqual(bytes, Buffer.from(document.data, 'base64'));
  await api('DELETE', `/api/vendors/${vendor.id}`, undefined, 400);
  const names = await readdir(dir);
  assert.ok(names.includes('gorent.sqlite'));
  assert.equal(names.includes('db.json'), false);
  assert.equal(errors, '');
});
