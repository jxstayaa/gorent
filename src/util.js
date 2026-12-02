import { settings } from './store.js';

const pad = (n) => String(n).padStart(2, '0');

export const todayStr = () => localDate(new Date());
export const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const localDateTime = (d) => `${localDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
export const nowLocal = () => localDateTime(new Date());
export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

export function moneyAmount(n, currency) {
  if (currency === 'LBP') return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(Math.round(+n || 0))} L.L`;
  return money(n, { currency: currency || settings.value.currency || 'USD' });
}

/** A US$ cost this large is almost always L.L typed with the wrong currency; ask before saving. Returns true to go on. */
export function looksLikeLbp(amount, currency) {
  if (currency === 'LBP' || !(+amount >= 10000)) return true;
  return confirm(`${new Intl.NumberFormat().format(+amount)} is set to US$. Is this amount really in dollars?\n\nPress Cancel and switch the currency to L.L if it is in Lebanese pounds.`);
}

export function money(n, opts = {}) {
  const currency = settings.value.currency || 'USD';
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2, ...opts }).format(+n || 0);
  } catch {
    return `${(+n || 0).toFixed(2)} ${currency}`;
  }
}
export const num = (n) => new Intl.NumberFormat().format(+n || 0);

export function fmtDate(s) {
  if (!s) return '—';
  const d = new Date(s.length === 10 ? s + 'T00:00' : s);
  return isNaN(d) ? s : `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}
export function fmtDateTime(s) {
  if (!s) return '—';
  const d = new Date(s);
  return isNaN(d) ? s : `${fmtDate(s)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Days from today until a YYYY-MM-DD date (negative = past). */
export function daysUntil(s) {
  if (!s) return null;
  const a = new Date(todayStr() + 'T00:00');
  const b = new Date(s.slice(0, 10) + 'T00:00');
  return Math.round((b - a) / 864e5);
}

export const carLabel = (c) => (c ? `${c.make} ${c.model} · ${c.plate}` : '—');

export function matches(obj, q, keys) {
  if (!q) return true;
  q = q.toLowerCase();
  return keys.some((k) => String(typeof k === 'function' ? k(obj) : obj[k] ?? '').toLowerCase().includes(q));
}

export function sortBy(arr, fn, dir = 1) {
  return [...arr].sort((a, b) => {
    const x = fn(a), y = fn(b);
    return (x > y ? 1 : x < y ? -1 : 0) * dir;
  });
}

export function inRange(dateStr, from, to) {
  if (!dateStr) return false;
  const d = dateStr.slice(0, 10);
  return (!from || d >= from) && (!to || d <= to);
}

export function downloadFile(name, content, type = 'application/json') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function toCsv(rows) {
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(esc).join(',')).join('\n');
}

/** Rental is out and past its planned return time. An open return has no due time. */
export const isOverdue = (r) => r.status === 'active' && !r.openEnded && new Date(r.endDate) < new Date();
