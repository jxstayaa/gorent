import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const pad = (n) => String(n).padStart(2, '0');
const local = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const utc = (d) => d.toISOString().replace('T', ' ').slice(0, 19);
const ago = (minutes) => new Date(Date.now() - minutes * 60e3);
const north = (km) => (33.833011 + km / 111.195).toFixed(6);

/** A stand-in for eyemanager.softrasys.com that follows the manual's lastlogId rules. */
function fakeSoftrasys() {
  const calls = [];
  let log = [];
  const record = (logid, minutesAgo, km, speed, engine = 1) => ({
    logid: String(logid), vehicleid: '1100000474', clientid: '2991', unitdatetimeutc: utc(ago(minutesAgo)),
    latitudedegrees: north(km), longitudedegrees: '35.562122', altitudemeters: '406', headingdegrees: '0',
    speedkmperhour: String(speed), inputstate: String(engine), outputstate: '0', nearestpoint: `Point ${km} km`,
    distancetonearestpoint: '10', eventid: '-1', libelle: '', subeventid: '0', name: 'Driver', licenseplate: 'M133058',
    alias: 'M133058', obdmileagekilometers: '0',
  });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const q = url.searchParams;
    calls.push({ path: url.pathname, lastlogId: q.get('lastlogId'), toprecords: q.get('toprecords') });
    res.setHeader('Content-Type', 'application/json');
    if (q.get('password') !== 'secret') return res.end(JSON.stringify({ status: 'error', requestid: q.get('requestId'), response: [{ number: -2, description: 'invalid username or password' }] }));
    // The Secure endpoint encrypts the payload; the manual does not say how
    if (url.pathname.endsWith('Secure')) return res.end(JSON.stringify({ status: 'ok', requestid: q.get('requestId'), structure: 'LogGetTopGpsInfo', response: 'U2FsdGVkX1+encrypted' }));
    const last = BigInt(q.get('lastlogId') || '0');
    const rows = last === 0n ? log.slice(-1) : log.filter((r) => BigInt(r.logid) > last);
    res.end(JSON.stringify({ status: 'ok', requestid: q.get('requestId'), milliseconds: 5, structure: 'LogGetTopGpsInfo', response: rows }));
  });
  return { server, calls, record, push: (...rows) => { log = [...log, ...rows]; } };
}

test('GPS mileage, rentals, garage, fuel and fines share one odometer history', { timeout: 120000 }, async (t) => {
  const feed = fakeSoftrasys();
  await new Promise((resolve) => feed.server.listen(0, resolve));
  const feedPort = feed.server.address().port;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gorent-test-'));
  const port = 19000 + Math.floor(Math.random() * 10000);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    env: {
      ...process.env, PORT: String(port), DATA_DIR: dir, ENV_FILE: path.join(dir, '.env'), BACKUP_DISABLED: '1', ADMIN_PASSWORD: 'test-password-123',
      SOFTRASYS_BASE_URL: `http://127.0.0.1:${feedPort}/api`, SOFTRASYS_MIN_INTERVAL_MS: '1000', SOFTRASYS_DISABLED: '1',
    },
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errors = '';
  child.stderr.on('data', (data) => { errors += data; });
  t.after(async () => {
    if (child.exitCode == null) {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill(); await exited;
    }
    feed.server.close();
    const resolved = path.resolve(dir);
    if (path.dirname(resolved) === path.resolve(os.tmpdir()) && path.basename(resolved).startsWith('gorent-test-')) await rm(resolved, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server did not start: ${errors}`)), 10000);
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
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const history = async (carId) => (await api('GET', `/api/cars/${carId}/mileage`)).rows;
  token = (await api('POST', '/api/login', { username: 'admin', password: 'test-password-123' })).token;

  const car = await api('POST', '/api/cars', { plate: 'M 133058', make: 'Kia', model: 'Picanto', mileage: 10000, dailyRate: 30 });
  const customer = await api('POST', '/api/customers', { name: 'Fine Driver', phone: '71 123 456', phoneCountry: 'LB' });

  // Wrong password: the feed's error text is shown, nothing is linked
  await api('PUT', '/api/settings', { softrasysEnabled: true, softrasysUsername: 'gorent', softrasysPassword: 'wrong' });
  const bad = await api('POST', '/api/tracking/sync', undefined, 502);
  assert.match(bad.error, /invalid username or password/);
  await wait(1100);

  const saved = await api('PUT', '/api/settings', { softrasysPassword: 'secret' });
  assert.equal(saved.softrasysPassword, undefined, 'the password is never sent back');
  assert.equal(saved.softrasysPasswordSet, true);

  // First call: lastlogId=0 snapshot. The plate links the car; Secure is encrypted so the plain endpoint is used.
  feed.push(feed.record(100, 130, 0, 0, 0));
  const first = await api('POST', '/api/tracking/sync');
  assert.equal(first.matched, 1);
  assert.equal(feed.calls.at(-2).lastlogId, '0');
  assert.match(feed.calls.at(-2).path, /Secure$/);
  assert.match(feed.calls.at(-1).path, /LogGetTopGpsInfo$/);
  assert.equal(feed.calls.at(-1).toprecords, '2000');
  assert.equal(first.tracking[car.id].vehicleId, '1100000474');
  await api('POST', '/api/tracking/sync', undefined, 429); // one call a minute

  // Rental goes out two hours ago at 10,000 km
  const rental = await api('POST', '/api/rentals', { carId: car.id, customerId: customer.id, startDate: local(ago(120)), endDate: local(new Date(Date.now() + 864e5)) });
  await api('POST', `/api/rentals/${rental.id}/checkout`, { startMileage: 10000, startDate: local(ago(120)) });

  // The customer drives 60 km north over an hour
  const drive = [];
  for (let i = 1; i <= 60; i++) drive.push(feed.record(100 + i, 115 - i, i, 60));
  drive.push(feed.record(161, 54, 60.01, 0, 0));
  feed.push(...drive);
  await wait(1100);
  const second = await api('POST', '/api/tracking/sync');
  assert.equal(second.records, 61);
  assert.equal(feed.calls.at(-1).lastlogId, '100', 'the next call passes the highest LogId received');
  const boot = await api('GET', '/api/bootstrap');
  const liveKm = boot.cars.find((c) => c.id === car.id).mileage;
  assert.ok(liveKm > 10058 && liveKm < 10062, `GPS odometer about 10,060 km, got ${liveKm}`);
  assert.equal(boot.settings.softrasysPassword, undefined);

  const rows = await history(car.id);
  assert.ok(rows.some((r) => r.source === 'checkout' && r.km === 10000));
  assert.ok(rows.filter((r) => r.source === 'gps').length >= 4, 'GPS samples every 15 minutes and at engine off');
  assert.ok(rows.some((r) => r.note === 'Engine off'));

  // A speeding ticket half way through the drive: the rental and the odometer are found
  const fine = await api('POST', '/api/fines', { carId: car.id, at: local(ago(85)), violation: 'Speeding', amount: 50, currency: 'USD', reference: 'T-1' });
  assert.equal(fine.rentalId, rental.id);
  assert.equal(fine.customerId, customer.id);
  assert.ok(fine.km > 10025 && fine.km < 10035, `odometer at the fine about 10,030 km, got ${fine.km}`);
  assert.match(fine.location, /^Point \d+ km$/, 'the GPS position near that time is used as the location');
  const preview = await api('GET', `/api/cars/${car.id}/km-at?at=${encodeURIComponent(local(ago(85)))}`);
  assert.equal(preview.rentalId, rental.id);
  await api('POST', `/api/fines/${fine.id}/charge`, {});
  await api('POST', `/api/fines/${fine.id}/charge`, {}, 400);
  await api('PUT', `/api/fines/${fine.id}`, { at: local(ago(80)) }, 400);

  // A fine with no rental behind it cannot go on a customer bill
  const own = await api('POST', '/api/fines', { carId: car.id, at: local(ago(60 * 24 * 5)), violation: 'Parking', amount: 20 });
  assert.equal(own.rentalId, null);
  await api('POST', `/api/fines/${own.id}/charge`, {}, 400);

  // Return: the real odometer reads 10,058. It wins over the GPS estimate, and the fine is on the bill.
  const back = await api('POST', `/api/rentals/${rental.id}/return`, { returnDate: local(new Date()), endMileage: 10058, extraCharges: [{ description: 'Cleaning', amount: 10 }] });
  assert.ok(back.invoice.items.some((i) => /Traffic fine – Speeding/.test(i.description) && i.unitPrice === 50));
  assert.ok(back.invoice.items.some((i) => i.description === 'Cleaning'));
  let state = await api('GET', '/api/tracking');
  assert.equal(state.mileage[car.id], 10058);
  assert.equal(state.tracking[car.id].lastReadingKm, 10058);
  assert.equal(state.tracking[car.id].gpsKmSinceReading, 0);
  assert.ok((await history(car.id)).some((r) => r.source === 'return' && r.km === 10058 && r.refId === rental.id));

  // Undoing the charge takes the line off the invoice again
  await api('POST', `/api/fines/${fine.id}/uncharge`);
  let inv = (await api('GET', '/api/bootstrap')).invoices.find((i) => i.id === back.invoice.id);
  assert.ok(!inv.items.some((i) => /Traffic fine/.test(i.description)));
  await api('POST', `/api/fines/${fine.id}/charge`, { amount: 55 });
  inv = (await api('GET', '/api/bootstrap')).invoices.find((i) => i.id === back.invoice.id);
  assert.ok(inv.items.some((i) => /Traffic fine/.test(i.description) && i.unitPrice === 55));

  // Paying the authority is a car expense
  await api('POST', `/api/fines/${fine.id}/pay`, { date: local(new Date()).slice(0, 10) });
  let data = await api('GET', '/api/bootstrap');
  const paid = data.fines.find((f) => f.id === fine.id);
  const expense = data.expenses.find((e) => e.id === paid.expenseId);
  assert.equal(expense.category, 'Traffic fines');
  assert.equal(expense.carId, car.id);
  await api('POST', `/api/fines/${fine.id}/unpay`);
  data = await api('GET', '/api/bootstrap');
  assert.ok(!data.expenses.some((e) => e.id === expense.id));

  // Undo the return: its history row goes, the rental is out again
  await api('POST', `/api/rentals/${rental.id}/reopen`);
  assert.ok(!(await history(car.id)).some((r) => r.source === 'return'));
  await api('POST', `/api/rentals/${rental.id}/return`, { returnDate: local(new Date()), endMileage: 10058 });
  inv = (await api('GET', '/api/bootstrap')).invoices.find((i) => i.id === back.invoice.id);
  assert.ok(inv.items.some((i) => /Traffic fine/.test(i.description)), 'a charged fine survives a second return');

  // Garage visit and a fuel stop record the odometer; scheduled jobs do not
  const job = await api('POST', '/api/maintenance', { carId: car.id, type: 'Oil change', date: local(new Date()).slice(0, 10), mileage: 10070, status: 'scheduled' });
  assert.ok(!(await history(car.id)).some((r) => r.source === 'maintenance'));
  await api('PUT', `/api/maintenance/${job.id}`, { status: 'completed', nextServiceKm: 20070 });
  assert.ok((await history(car.id)).some((r) => r.source === 'maintenance' && r.km === 10070));
  const fuel = await api('POST', '/api/expenses', { date: local(new Date()).slice(0, 10), category: 'Fuel', carId: car.id, amount: 40, mileage: 10075 });
  assert.ok((await history(car.id)).some((r) => r.source === 'expense' && r.km === 10075));
  state = await api('GET', '/api/tracking');
  assert.equal(state.mileage[car.id], 10075);
  await api('DELETE', `/api/expenses/${fuel.id}`);
  assert.ok(!(await history(car.id)).some((r) => r.source === 'expense'));

  // A dashboard check below the last reading is kept in history but does not roll the car back...
  await api('POST', `/api/cars/${car.id}/odometer`, { km: 9000 });
  assert.equal((await api('GET', '/api/tracking')).mileage[car.id], 10075);
  // ...unless it is marked as a correction
  await api('POST', `/api/cars/${car.id}/odometer`, { km: 10072, correct: true, note: 'Typo on the oil change' });
  assert.equal((await api('GET', '/api/tracking')).mileage[car.id], 10072);

  // Editing a car without touching the odometer does not write a reading
  const before = (await history(car.id)).length;
  await api('PUT', `/api/cars/${car.id}`, { color: 'Red' });
  assert.equal((await history(car.id)).length, before);

  // Unlinking stops the plate from linking it again on the next call
  await api('DELETE', `/api/tracking/link/${car.id}`);
  feed.push(feed.record(162, 1, 61, 30));
  await wait(1100);
  const after = await api('POST', '/api/tracking/sync');
  assert.equal(after.records, 1);
  assert.equal(after.tracking[car.id], undefined);
  assert.ok(after.tracker.unmatched.some((v) => v.vehicleId === '1100000474'), 'the vehicle is listed for linking by hand');
  await api('PUT', '/api/tracking/link', { carId: car.id, vehicleId: '1100000474' });
  assert.equal((await api('GET', '/api/tracking')).tracking[car.id].linkedBy, 'manual');
  assert.equal(errors.trim(), '');
});
