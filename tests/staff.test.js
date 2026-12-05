import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { staffPayments, staffCollections, paymentTotals } from '../shared/staff.js';

async function startServer(dir) {
  const port = 19000 + Math.floor(Math.random() * 10000);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, ENV_FILE: path.join(dir, '.env'), BACKUP_DISABLED: '1', ADMIN_PASSWORD: 'test-password-123', SOFTRASYS_DISABLED: '1' },
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errors = '';
  child.stderr.on('data', (data) => { errors += data; });
  const stop = async () => {
    if (child.exitCode != null || child.signalCode != null) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill(); await exited;
  };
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
  return { api, stop, port, token };
}

test('expenses, garage bills and agency papers can be marked paid by a staff member from the rental cash', { timeout: 60000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gorent-test-'));
  let server = await startServer(dir);
  t.after(async () => {
    await server.stop(); // the server must let go of the database before the folder goes
    const resolved = path.resolve(dir);
    if (path.dirname(resolved) === path.resolve(os.tmpdir()) && path.basename(resolved).startsWith('gorent-test-')) await rm(resolved, { recursive: true, force: true });
  });
  let { api } = server;

  let boot = await api('GET', '/api/bootstrap');
  assert.deepEqual(boot.employees, [], 'nobody is built in');
  assert.equal(boot.settings.staff, undefined);
  assert.equal(boot.staffPayouts, undefined);

  // An admin adds employees; duplicates (any case) and blanks are refused
  const hasan = await api('POST', '/api/employees', { name: ' Hasan ', phone: '70 000 000', salary: 1000 });
  assert.deepEqual([hasan.name, hasan.phone, hasan.salary], ['Hasan', '70 000 000', undefined]);
  const sami = await api('POST', '/api/employees', { name: 'Sami' });
  await api('POST', '/api/employees', { name: 'hasan' }, 409);
  await api('POST', '/api/employees', { name: '' }, 400);

  const car = await api('POST', '/api/cars', { plate: 'T1', make: 'Kia', model: 'Rio' });
  const fuel = await api('POST', '/api/expenses', { date: '2026-11-03', category: 'Fuel', amount: 50, currency: 'USD', vendor: 'Total', reference: 'R-1', paidBy: 'Hasan' });
  assert.equal(fuel.paidBy, 'Hasan');
  await api('POST', '/api/expenses', { date: '2026-11-03', category: 'Fuel', amount: 50, paidBy: 'Nobody' }, 400);
  const own = await api('POST', '/api/expenses', { date: '2026-11-04', category: 'Fuel', amount: 30 });
  assert.equal(own.paidBy ?? '', '');
  const job = await api('POST', '/api/maintenance', { carId: car.id, type: 'Brakes', date: '2026-11-10', cost: 200, status: 'completed', vendor: 'Garage', paidBy: 'Hasan' });
  assert.equal(job.paidBy, 'Hasan');

  const file = { name: 'license.png', type: 'image/png', data: (await readFile(new URL('./fixtures/sample-id.png', import.meta.url))).toString('base64') };
  await api('POST', '/api/documents', { title: 'Bad', cost: 40, costDate: '2026-11-12', paidBy: 'Nobody', file }, 400);
  const paper = await api('POST', '/api/documents', { title: 'Trade license', category: 'License', cost: 40, currency: 'USD', costDate: '2026-11-12', paidBy: 'Hasan', file });
  assert.equal(paper.paidBy, 'Hasan');
  assert.equal((await api('PUT', `/api/documents/${paper.id}`, { notes: 'renewed' })).paidBy, 'Hasan');
  await api('PUT', `/api/documents/${paper.id}`, { paidBy: 'Nobody' }, 400);

  // A name in use cannot be removed or renamed; an unused one can
  await api('DELETE', `/api/employees/${hasan.id}`, undefined, 400);
  await api('PUT', `/api/employees/${hasan.id}`, { name: 'Hassan' }, 400);
  assert.equal((await api('PUT', `/api/employees/${hasan.id}`, { phone: '71 111 111' })).phone, '71 111 111');
  assert.equal((await api('PUT', `/api/employees/${sami.id}`, { name: 'Samir' })).name, 'Samir');
  await api('DELETE', `/api/employees/${sami.id}`);

  // Switching a record back to the company takes it off his list
  await api('PUT', `/api/expenses/${own.id}`, { paidBy: 'Hasan' });
  await api('PUT', `/api/expenses/${own.id}`, { paidBy: '' });

  // Rental money he collected: on a new invoice payment, on a rental pre-payment, and set later on an existing payment
  const customer = await api('POST', '/api/customers', { name: 'Rami', phone: '71 123 456', phoneCountry: 'LB' });
  const invoice = await api('POST', '/api/invoices', { customerId: customer.id, date: '2026-11-20', items: [{ description: 'Rental', qty: 1, unitPrice: 500 }], applyVat: false });
  await api('POST', `/api/invoices/${invoice.id}/payments`, { amount: 100, collectedBy: 'Hasan' }, 400); // no time
  await api('POST', `/api/invoices/${invoice.id}/payments`, { amount: 100, collectedBy: 'Nobody', collectedAt: '2026-11-20T10:00' }, 400);
  let inv = await api('POST', `/api/invoices/${invoice.id}/payments`, { amount: 100, date: '2026-11-20', collectedBy: 'Hasan', collectedAt: '2026-11-20T10:00' });
  assert.deepEqual(inv.payments.map((p) => [p.collectedBy, p.collectedAt]), [['Hasan', '2026-11-20T10:00']]);
  inv = await api('POST', `/api/invoices/${invoice.id}/payments`, { amount: 50, date: '2026-11-21' });
  const office = inv.payments[1];
  assert.deepEqual([office.collectedBy, office.collectedAt], ['', '']);
  await api('PUT', `/api/invoices/${invoice.id}/payments/${office.id}`, { collectedBy: 'Hasan', collectedAt: 'yesterday' }, 400);
  inv = await api('PUT', `/api/invoices/${invoice.id}/payments/${office.id}`, { collectedBy: 'Hasan', collectedAt: '2026-11-21T16:45' });
  assert.equal(inv.payments[1].amount, 50); // only the collector changed
  assert.equal(inv.payments[1].collectedAt, '2026-11-21T16:45');

  const rental = await api('POST', '/api/rentals', { carId: car.id, customerId: customer.id, startDate: '2026-12-10T10:00', endDate: '2026-12-15T10:00', dailyRate: 40 });
  await api('POST', `/api/rentals/${rental.id}/prepay`, { count: 2, unit: 'days', amount: 80, collectedBy: 'Nobody', collectedAt: '2026-12-01T09:00' }, 400);
  boot = await api('GET', '/api/bootstrap');
  assert.ok(!boot.rentals.find((r) => r.id === rental.id).prepaid, 'a refused pre-payment changes nothing');
  const pre = await api('POST', `/api/rentals/${rental.id}/prepay`, { count: 2, unit: 'days', amount: 80, collectedBy: 'Hasan', collectedAt: '2026-12-01T09:00' });
  assert.equal(pre.invoice.payments.at(-1).collectedBy, 'Hasan');

  // A name with collections cannot be removed either
  await api('DELETE', `/api/employees/${hasan.id}`, undefined, 400);

  // Handovers, repayments and 'from rental cash' are gone: those routes no longer exist, and paidFrom is ignored
  for (const url of ['/api/staffHandovers', '/api/staffRepayments']) {
    const res = await fetch(`http://localhost:${server.port}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${server.token}` }, body: '{}' });
    assert.equal(res.status, 404, url);
  }
  const oil = await api('POST', '/api/maintenance', { carId: car.id, type: 'Oil', date: '2026-12-02', cost: 90, status: 'completed', vendor: 'Garage', paidBy: 'Hasan', paidFrom: 'pocket' });
  assert.equal(oil.paidFrom, undefined);

  // Everything survives a restart, and nothing is turned into money owed
  await server.stop();
  server = await startServer(dir);
  ({ api } = server);
  boot = await api('GET', '/api/bootstrap');
  const { paid } = staffPayments('Hasan', boot);
  assert.deepEqual(paid.map((p) => [p.kind, p.id]), [['expense', fuel.id], ['maintenance', job.id], ['agency', paper.id], ['maintenance', oil.id]]);
  assert.deepEqual(paymentTotals(paid).total, { USD: 380, LBP: 0 });
  assert.equal(boot.expenses.length, 2); // no salary or repayment rows are created
  assert.equal(boot.staffHandovers, undefined);
  assert.equal(boot.staffRepayments, undefined);
  const got = staffCollections('Hasan', boot);
  assert.deepEqual(got.map((c) => [c.collectedAt, c.amount]), [['2026-11-20T10:00', 100], ['2026-11-21T16:45', 50], ['2026-12-01T09:00', 80]]);
  assert.equal(got[2].rentalNumber, rental.number);
  assert.deepEqual(paymentTotals(got).total, { USD: 230, LBP: 0 });

  // Closing his account: the numbers start again from zero, the records stay
  await api('POST', '/api/staff/Nobody/close', {}, 404);
  const closed = await api('POST', '/api/staff/Hasan/close', { note: 'settled' });
  assert.deepEqual([closed.collected, closed.paid, closed.collectedCount, closed.paidCount], [{ USD: 230, LBP: 0 }, { USD: 380, LBP: 0 }, 3, 4]);
  await api('POST', '/api/staff/Hasan/close', {}, 400); // nothing open any more
  boot = await api('GET', '/api/bootstrap');
  const open = (b) => ({ paid: staffPayments('Hasan', b).paid.filter((r) => !r.settledId), collected: staffCollections('Hasan', b).filter((r) => !r.settledId) });
  assert.deepEqual([open(boot).paid.length, open(boot).collected.length], [0, 0]);
  assert.equal(staffPayments('Hasan', boot).paid.length, 4, 'the records are still there');
  assert.equal(boot.expenses.find((e) => e.id === fuel.id).amount, 50);
  assert.equal(boot.staffSettlements.length, 1);
  await api('DELETE', `/api/employees/${hasan.id}`, undefined, 400); // a closing keeps the name in use

  // New costs after the closing are open; the closing survives a restart and can be undone
  const later = await api('POST', '/api/expenses', { date: '2026-12-05', category: 'Fuel', amount: 25, vendor: 'Total', reference: 'R-9', paidBy: 'Hasan' });
  await api('PUT', `/api/expenses/${fuel.id}`, { description: 'edited after closing' });
  await server.stop();
  server = await startServer(dir);
  ({ api } = server);
  boot = await api('GET', '/api/bootstrap');
  assert.deepEqual(open(boot).paid.map((r) => r.id), [later.id]);
  assert.equal(boot.expenses.find((e) => e.id === fuel.id).settledId, closed.id, 'editing a closed record keeps it closed');
  await api('DELETE', `/api/staffSettlements/${closed.id}`);
  boot = await api('GET', '/api/bootstrap');
  assert.deepEqual([open(boot).paid.length, open(boot).collected.length, boot.staffSettlements.length], [5, 3, 0]);
});
