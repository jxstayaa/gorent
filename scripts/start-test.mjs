// Run the app on the test copy (../gorent-test) at http://localhost:8081, next to the live one on 8080.
// It has its own .env, never calls SOFTRASYS and makes no off-site copies, so trying things here cannot touch live data.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEST_DIR = path.resolve(ROOT, process.env.TEST_DIR || '../gorent-test');
const data = path.join(TEST_DIR, 'data');

if (!fs.existsSync(path.join(data, 'gorent.sqlite'))) {
  console.error('No test copy yet. Make one first with:  npm run test-copy');
  process.exit(1);
}

Object.assign(process.env, {
  PORT: process.env.TEST_PORT || '8081',
  DATA_DIR: data,
  ENV_FILE: path.join(TEST_DIR, '.env'),
  SOFTRASYS_DISABLED: '1',
  BACKUP_COPY_DIR: '',
  DIST_DIR: path.join(TEST_DIR, 'dist'), // its own build, so building for the test copy never changes the live screens
});
if (!fs.existsSync(path.join(TEST_DIR, 'dist', 'index.html'))) {
  console.error('No test build yet. Make one first with:  npm run build:test');
  process.exit(1);
}
console.log(`TEST COPY · ${data}`);
await import('../server/index.js');
