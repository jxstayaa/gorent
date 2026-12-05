import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { customerAccount } from '../shared/accounts.js';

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
  return { api, stop };
}

test('an account customer pays on account and the money lands on his rentals, oldest first', { timeout: 60000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gorent-test-'));
  let server = await startServer(dir);
  t.after(async () => {
    await server.stop();
    const resolved = path.resolve(dir);
    if (path.dirname(resolved) === path.resolve(os.tmpdir()) && path.basename(resolved).startsWith('gorent-test-')) await rm(resolved, { recursive: true, force: true });
  });
  let { api } = server;

  await api('POST', '/api/employees', { name: 'Hasan' });
  const elie = await api('POST', '/api/customers', { name: 'Elie', phone: '71 123 456', phoneCountry: 'LB', account: true });
  assert.equal(elie.account, true);
  const other = await api('POST', '/api/customers', { name: 'Walk-in', phone: '71 654 321', phoneCountry: 'LB' });
  assert.equal(!!other.account, false);
  const bill = (customerId, date, amount) => api('POST', '/api/invoices', { customerId, date, applyVat: false, items: [{ description: 'Rental', qty: 1, unitPrice: amount }] });
  const i2 = await bill(elie.id, '2026-11-10', 500);
  const i1 = await bill(elie.id, '2026-11-01', 300);
  const i3 = await bill(elie.id, '2026-11-20', 400);
  await bill(other.id, '2026-11-05', 999);

  await api('POST', `/api/customers/${elie.id}/account-payment`, { amount: 0 }, 400);
  await api('POST', `/api/customers/${elie.id}/account-payment`, { amount: 1201 }, 400); // he owes 1200
  await api('POST', `/api/customers/${elie.id}/account-payment`, { amount: 100, collectedBy: 'Hasan' }, 400); // no time
  await api('POST', `/api/customers/${other.id}/account-payment`, { amount: 2000 }, 400);

  const paid = await api('POST', `/api/customers/${elie.id}/account-payment`, { amount: 650, date: '2026-12-01', method: 'Cash', collectedBy: 'Hasan', collectedAt: '2026-12-01T10:30' });
  assert.deepEqual(paid.parts.map((p) => [p.invoiceId, p.amount]), [[i1.id, 300], [i2.id, 350]]);

  let boot = await api('GET', '/api/bootstrap');
  const pieces = boot.invoices.flatMap((i) => (i.payments || []).map((p) => ({ ...p, invoiceId: i.id })));
  assert.equal(pieces.length, 2);
  assert.ok(pieces.every((p) => p.accountPaymentId === paid.accountPaymentId && p.reference === 'On account' && p.collectedBy === 'Hasan'));
  let acc = customerAccount(elie.id, boot);
  assert.deepEqual([acc.billed, acc.paid, acc.owed], [1200, 650, 550]);
  assert.deepEqual(acc.payments.map((p) => [p.amount, p.parts.length]), [[650, 2]]);
  assert.equal(boot.invoices.find((i) => i.id === i3.id).payments.length, 0);

  // Still there after a restart, the flag too; then take the whole payment back in one go
  await server.stop();
  server = await startServer(dir);
  ({ api } = server);
  boot = await api('GET', '/api/bootstrap');
  assert.equal(boot.customers.find((c) => c.id === elie.id).account, true);
  assert.equal(customerAccount(elie.id, boot).owed, 550);
  await api('DELETE', `/api/customers/${elie.id}/account-payment/nope`, undefined, 404);
  await api('DELETE', `/api/customers/${elie.id}/account-payment/${paid.accountPaymentId}`);
  boot = await api('GET', '/api/bootstrap');
  acc = customerAccount(elie.id, boot);
  assert.deepEqual([acc.paid, acc.owed], [0, 1200]);

  // Paying the lot
  await api('POST', `/api/customers/${elie.id}/account-payment`, { amount: 1200 });
  boot = await api('GET', '/api/bootstrap');
  assert.equal(customerAccount(elie.id, boot).owed, 0);
  await api('POST', `/api/customers/${elie.id}/account-payment`, { amount: 10 }, 400); // owes nothing now

  // Unticking the flag keeps everything
  await api('PUT', `/api/customers/${elie.id}`, { account: false });
  boot = await api('GET', '/api/bootstrap');
  assert.equal(boot.customers.find((c) => c.id === elie.id).account, false);
  assert.equal(customerAccount(elie.id, boot).paid, 1200);
});
