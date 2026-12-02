// Make (or refresh) the test copy in ../gorent-test from the live data, without touching the live data.
//   npm run test-copy                         copy of the live database and uploads
//   npm run test-copy -- --from <backup.sqlite>  restore that backup into the test copy (to prove a backup works)
// The test copy never gets the SOFTRASYS login and never calls SOFTRASYS (see start-test.mjs).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIVE = path.resolve(ROOT, process.env.DATA_DIR || 'data');
export const TEST_DIR = path.resolve(ROOT, process.env.TEST_DIR || '../gorent-test');
const target = path.join(TEST_DIR, 'data');

const at = process.argv.indexOf('--from');
const from = at > 0 ? path.resolve(process.argv[at + 1] || '') : path.join(LIVE, 'gorent.sqlite');
if (!fs.existsSync(from)) { console.error(`Not found: ${from}`); process.exit(1); }
if (path.resolve(target) === path.resolve(LIVE)) { console.error('The test copy cannot be the live data folder'); process.exit(1); }

const header = fs.readFileSync(from).subarray(0, 16).toString('utf8');
if (!header.startsWith('SQLite format 3')) { console.error(`${from} is not a database backup`); process.exit(1); }

fs.mkdirSync(path.join(target, 'backups'), { recursive: true });
const dest = path.join(target, 'gorent.sqlite');
for (const f of [dest, `${dest}-wal`, `${dest}-shm`]) fs.rmSync(f, { force: true });

// A consistent copy, even while the live server is writing
const source = new DatabaseSync(from, { readOnly: true });
source.exec(`VACUUM INTO '${dest.replaceAll('\\', '/').replaceAll("'", "''")}'`);
source.close();

// No secrets in the test copy: an older database may still hold the SOFTRASYS login
const copy = new DatabaseSync(dest);
copy.exec('PRAGMA secure_delete = ON');
copy.exec("DELETE FROM settings WHERE key IN ('softrasysUsername', 'softrasysPassword')");
copy.exec('VACUUM');
const counts = Object.fromEntries(['cars', 'customers', 'rentals', 'invoices', 'payments', 'expenses', 'maintenance']
  .map((t) => [t, copy.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n]));
const integrity = copy.prepare('PRAGMA integrity_check').get().integrity_check;
copy.close();

// Uploads: from the live folder, or from the backup's uploads copy when restoring a backup
// (local backups keep them in backups/uploads; the off-site copy in <folder>/uploads next to <folder>/database)
const uploads = at > 0
  ? [path.join(path.dirname(from), 'uploads'), path.join(path.dirname(path.dirname(from)), 'uploads')].find((p) => fs.existsSync(p)) || ''
  : path.join(LIVE, 'uploads');
fs.rmSync(path.join(target, 'uploads'), { recursive: true, force: true });
fs.mkdirSync(path.join(target, 'uploads'), { recursive: true });
let files = 0;
if (fs.existsSync(uploads)) {
  for (const f of fs.readdirSync(uploads)) {
    if (!fs.statSync(path.join(uploads, f)).isFile()) continue;
    fs.copyFileSync(path.join(uploads, f), path.join(target, 'uploads', f));
    files++;
  }
}

console.log(`Test copy ready in ${target}`);
console.log(`From: ${from}`);
console.log(`Integrity: ${integrity} · ${JSON.stringify(counts)} · ${files} uploaded files`);
console.log('Start it with:  npm run start:test   (http://localhost:8081)');
