// Loads KEY=VALUE pairs from the project's .env file (if present) into process.env.
// Real environment variables always win, so Docker / systemd settings override the file.
// ENV_FILE points at another file (tests use a throwaway one, so they never touch the real .env).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ENV_FILE = path.resolve(ROOT, process.env.ENV_FILE || '.env');

const LINE = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/;

if (fs.existsSync(ENV_FILE)) {
  for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
    const m = line.match(LINE);
    if (!m || m[1] in process.env) continue;
    process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

const quote = (v) => {
  const s = String(v ?? '');
  if (/[\r\n]/.test(s)) throw new Error('A setting cannot span lines');
  return s.includes("'") ? `"${s}"` : `'${s}'`;
};

/**
 * Write values into the .env file (replacing a key that is already there, adding it otherwise) and into
 * process.env. Used for secrets such as the SOFTRASYS login, which must not be stored in the database.
 */
export function saveEnv(values) {
  const lines = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/) : [];
  for (const [key, value] of Object.entries(values)) {
    const text = `${key}=${quote(value)}`;
    const at = lines.findIndex((l) => l.match(LINE)?.[1] === key);
    if (at >= 0) lines[at] = text;
    else {
      while (lines.length && lines.at(-1) === '') lines.pop();
      lines.push(text);
    }
    process.env[key] = String(value ?? '');
  }
  const tmp = `${ENV_FILE}.tmp`;
  fs.writeFileSync(tmp, `${lines.join('\n').replace(/\n+$/, '')}\n`, { mode: 0o600 });
  fs.renameSync(tmp, ENV_FILE);
}
