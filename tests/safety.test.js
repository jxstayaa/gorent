import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { runBackups, pruneDaily, mirror, dailyFiles, LATEST } from '../server/backup.js';

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'gorent-test-'));
const cleanup = async (dir) => {
  const resolved = path.resolve(dir);
  if (path.dirname(resolved) === path.resolve(os.tmpdir()) && path.basename(resolved).startsWith('gorent-test-')) await rm(resolved, { recursive: true, force: true });
};

async function startServer(dir) {
  const port = 19000 + Math.floor(Math.random() * 10000);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    env: { ...process.env, PORT: String(port), DATA_DIR: path.join(dir, 'data'), ENV_FILE: path.join(dir, '.env'), BACKUP_DISABLED: '1', ADMIN_PASSWORD: 'test-password-123', SOFTRASYS_DISABLED: '1' },
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errors = '';
  let out = '';
  child.stderr.on('data', (d) => { errors += d; });
  child.stdout.on('data', (d) => { out += d; });
  const stop = async () => {
    if (child.exitCode != null || child.signalCode != null) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill(); await exited;
  };
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server did not start: ${errors}`)), 10000);
    child.once('error', (e) => { clearTimeout(timer); reject(e); });
    child.stdout.on('data', () => { if (out.includes('back-office running')) { clearTimeout(timer); resolve(); } });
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
  return { api, stop, output: () => out };
}

test('backups keep 30 daily copies, copy the uploads, and copy everything to the off-site folder', async (t) => {
  const dir = await tmp();
  t.after(() => cleanup(dir));
  const data = path.join(dir, 'data');
  const backups = path.join(data, 'backups');
  fs.mkdirSync(path.join(data, 'uploads'), { recursive: true });
  fs.mkdirSync(backups, { recursive: true });
  // 35 old daily snapshots and one named by hand
  for (let i = 1; i <= 35; i++) {
    const day = new Date(Date.UTC(2026, 9, i)).toISOString().slice(0, 10); // 2026-10-01 … 2026-11-04
    fs.writeFileSync(path.join(backups, `gorent-${day}.sqlite`), 'x');
  }
  fs.writeFileSync(path.join(backups, 'before-something.sqlite'), 'keep me');
  fs.writeFileSync(path.join(data, 'uploads', 'id.png'), 'scan');

  const snapshots = [];
  const snapshot = (dest) => { snapshots.push(path.basename(dest)); fs.writeFileSync(dest, `db ${snapshots.length}`); };
  const offsite = path.join(dir, 'drive', 'GoRent backups');
  const now = new Date('2026-12-02T10:00:00Z');
  const s = runBackups({ dataDir: data, copyDir: offsite, snapshot, now });

  assert.deepEqual(snapshots, ['gorent-2026-12-02.sqlite', LATEST]);
  assert.equal(s.copied, true, s.error);
  assert.equal(dailyFiles(backups).length, 30);
  assert.equal(dailyFiles(backups)[0], 'gorent-2026-12-02.sqlite');
  assert.ok(fs.existsSync(path.join(backups, 'before-something.sqlite')), 'a backup named by hand is never pruned');
  assert.equal(fs.readFileSync(path.join(backups, 'uploads', 'id.png'), 'utf8'), 'scan');
  assert.equal(dailyFiles(path.join(offsite, 'database')).length, 30);
  assert.ok(fs.existsSync(path.join(offsite, 'database', LATEST)));
  assert.ok(!fs.existsSync(path.join(offsite, 'database', 'before-something.sqlite')));
  assert.equal(fs.readFileSync(path.join(offsite, 'uploads', 'id.png'), 'utf8'), 'scan');

  // A second round the same day: today's snapshot is kept, only the latest copy is renewed
  runBackups({ dataDir: data, copyDir: offsite, snapshot, now });
  assert.deepEqual(snapshots.slice(2), [LATEST]);
  assert.equal(fs.readFileSync(path.join(offsite, 'database', LATEST), 'utf8'), 'db 3');

  // A file removed from the app stays in the backups
  fs.rmSync(path.join(data, 'uploads', 'id.png'));
  runBackups({ dataDir: data, copyDir: offsite, snapshot, now });
  assert.ok(fs.existsSync(path.join(backups, 'uploads', 'id.png')));
  assert.ok(fs.existsSync(path.join(offsite, 'uploads', 'id.png')));

  // Helpers on their own
  assert.deepEqual(pruneDaily(backups, 28).length, 2);
  assert.equal(mirror(path.join(dir, 'nothing'), path.join(dir, 'x')), 0);
});

test('an off-site folder that is not reachable is reported, and the local backup still happens', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = await tmp();
  t.after(() => cleanup(dir));
  const free = 'QRSTUVWXYZ'.split('').find((l) => !fs.existsSync(`${l}:\\`));
  const s = runBackups({ dataDir: path.join(dir, 'data'), copyDir: `${free}:\\My Drive\\GoRent`, snapshot: (dest) => fs.writeFileSync(dest, 'db') });
  assert.equal(s.copied, false);
  assert.match(s.error, /not available/);
  assert.equal(dailyFiles(path.join(dir, 'data', 'backups')).length, 1);
});

test('the SOFTRASYS login is moved out of the database into .env, and never read back from the file', { timeout: 60000 }, async (t) => {
  const dir = await tmp();
  let server = await startServer(dir);
  t.after(async () => { await server.stop(); await cleanup(dir); });
  await server.stop();

  // An older database: the login sits in the settings table (and is rewritten there many times)
  const file = path.join(dir, 'data', 'gorent.sqlite');
  const secret = 'Pw-only-in-this-test-91x';
  const old = new DatabaseSync(file);
  for (let i = 0; i < 5; i++) {
    old.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('softrasysPassword', ?)").run(JSON.stringify(secret));
    old.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('softrasysUsername', ?)").run(JSON.stringify('gorent-user'));
  }
  old.close();

  server = await startServer(dir);
  assert.match(server.output(), /Moved the SOFTRASYS login/);
  const env = fs.readFileSync(path.join(dir, '.env'), 'utf8');
  assert.match(env, new RegExp(`SOFTRASYS_PASSWORD='${secret}'`));
  assert.match(env, /SOFTRASYS_USERNAME='gorent-user'/);
  const boot = await server.api('GET', '/api/bootstrap');
  assert.equal(boot.settings.softrasysUsername, 'gorent-user');
  assert.equal(boot.settings.softrasysPasswordSet, true);
  assert.equal(boot.settings.softrasysPassword, undefined);

  // Saving a new login from the settings page writes .env, not the database
  await server.api('PUT', '/api/settings', { softrasysUsername: 'new-user', softrasysPassword: 'second-secret-77' });
  await server.api('PUT', '/api/settings', { company: { name: 'GoRent' } }); // another save rewrites the settings rows
  await server.stop();
  assert.match(fs.readFileSync(path.join(dir, '.env'), 'utf8'), /SOFTRASYS_PASSWORD='second-secret-77'/);
  for (const f of [file, `${file}-wal`]) {
    if (!fs.existsSync(f)) continue;
    const bytes = fs.readFileSync(f).toString('latin1');
    assert.ok(!bytes.includes(secret), `${path.basename(f)} still holds the old password`);
    assert.ok(!bytes.includes('second-secret-77'), `${path.basename(f)} holds the new password`);
  }
  const db = new DatabaseSync(file, { readOnly: true });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM settings WHERE key LIKE 'softrasys%word' OR key = 'softrasysUsername'").get().n, 0);
  db.close();
});
