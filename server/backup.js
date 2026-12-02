// Backups beyond the daily database snapshot (see db.js save()):
//   - a fresh copy (gorent-latest.sqlite) is taken every round, so the newest data is never far behind,
//   - uploads (ID scans, agency papers) are copied into data/backups/uploads,
//   - only the last 30 daily snapshots are kept,
//   - the snapshots and the uploads are copied off this disk to BACKUP_COPY_DIR (e.g. a Google Drive folder).
// Nothing here ever deletes an upload: a file removed from the app stays in the backup copies.

import fs from 'node:fs';
import path from 'node:path';

export const DAILY = /^gorent-\d{4}-\d{2}-\d{2}\.sqlite$/;
export const LATEST = 'gorent-latest.sqlite';
export const KEEP_DAYS = 30;

/** The daily snapshots in a folder, newest first. */
export function dailyFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => DAILY.test(f)).sort().reverse();
}

/** Delete daily snapshots beyond the newest `keep`. Other backups (named by hand) are left alone. Returns what was removed. */
export function pruneDaily(dir, keep = KEEP_DAYS) {
  const old = dailyFiles(dir).slice(keep);
  for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
  return old;
}

/** Copy a file so a half-written copy never has the final name. */
function copyFile(from, to) {
  fs.copyFileSync(from, `${to}.partial`);
  fs.renameSync(`${to}.partial`, to);
}

/** Copy every file of `src` that `dest` does not have yet (or has with another size). Never deletes. Returns how many were copied. */
export function mirror(src, dest) {
  if (!fs.existsSync(src)) return 0;
  fs.mkdirSync(dest, { recursive: true });
  let copied = 0;
  for (const f of fs.readdirSync(src)) {
    const from = path.join(src, f);
    const stat = fs.statSync(from);
    if (!stat.isFile()) continue;
    const to = path.join(dest, f);
    if (fs.existsSync(to) && fs.statSync(to).size === stat.size) continue;
    copyFile(from, to);
    copied++;
  }
  return copied;
}

/**
 * One backup round. `snapshot(dest)` writes a consistent copy of the live database to `dest`.
 * Returns a status for the settings page; an off-site problem is reported in it, not thrown.
 */
export function runBackups({ dataDir, copyDir, snapshot, now = new Date() }) {
  const backups = path.join(dataDir, 'backups');
  const uploads = path.join(dataDir, 'uploads');
  fs.mkdirSync(backups, { recursive: true });
  const today = path.join(backups, `gorent-${now.toISOString().slice(0, 10)}.sqlite`);
  if (!fs.existsSync(today)) snapshot(today);
  snapshot(path.join(backups, LATEST));
  const status = {
    at: now.toISOString(), latest: dailyFiles(backups)[0] || '',
    uploadsCopied: mirror(uploads, path.join(backups, 'uploads')), pruned: pruneDaily(backups).length,
    copyDir: copyDir || '', copied: false, error: '',
  };
  if (!copyDir) return status;
  try {
    const root = path.parse(path.resolve(copyDir)).root;
    if (!fs.existsSync(root)) throw new Error(`${root} is not available. Is Google Drive running and signed in?`);
    const db = path.join(copyDir, 'database');
    fs.mkdirSync(db, { recursive: true });
    for (const f of dailyFiles(backups)) if (!fs.existsSync(path.join(db, f))) copyFile(path.join(backups, f), path.join(db, f));
    pruneDaily(db);
    copyFile(path.join(backups, LATEST), path.join(db, LATEST));
    mirror(uploads, path.join(copyDir, 'uploads'));
    status.copied = true;
  } catch (error) {
    status.error = error.message;
  }
  return status;
}
