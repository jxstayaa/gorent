import { signal } from '@preact/signals';

export const token = signal(localStorage.getItem('rac_token') || '');

export function setToken(t) {
  token.value = t || '';
  if (t) localStorage.setItem('rac_token', t);
  else localStorage.removeItem('rac_token');
}

async function request(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token.value ? { Authorization: `Bearer ${token.value}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && url !== '/api/login') setToken('');
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

export async function downloadAuth(url, filename) {
  const res = await fetch(url, { headers: token.value ? { Authorization: `Bearer ${token.value}` } : {} });
  if (res.status === 401) setToken('');
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  const blob = await res.blob();
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = filename || 'document';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(href);
}

export const api = {
  get: (url) => request('GET', url),
  post: (url, body = {}) => request('POST', url, body),
  put: (url, body) => request('PUT', url, body),
  del: (url) => request('DELETE', url),
};
