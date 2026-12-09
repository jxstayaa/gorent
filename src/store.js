// Global app state. The whole dataset is small enough to load in one call
// and refresh after every change, which keeps every screen consistent.

import { signal, computed } from '@preact/signals';
import { api } from './api.js';
import { setLbpRate } from '../shared/currency.js';

export const data = signal(null);
export const loading = signal(false);
export const toasts = signal([]);

export const me = computed(() => data.value?.me);
export const settings = computed(() => data.value?.settings || {});
export const isAdmin = computed(() => me.value?.role === 'admin');

export const byId = (col, id) => data.value?.[col]?.find((x) => x.id === id);

export async function reload() {
  loading.value = true;
  try {
    const next = await api.get('/api/bootstrap');
    // Set the L.L rate before anything is drawn with the new data.
    setLbpRate(next?.settings?.lbpRate);
    data.value = next;
  } finally {
    loading.value = false;
  }
}

/** Pull the live GPS positions and odometers without reloading everything else. */
export async function refreshTracking() {
  if (!data.value) return;
  const live = await api.get('/api/tracking');
  if (!data.value) return;
  data.value = {
    ...data.value,
    tracking: live.tracking,
    tracker: live.tracker,
    cars: data.value.cars.map((c) => (c.id in live.mileage && live.mileage[c.id] !== c.mileage ? { ...c, mileage: live.mileage[c.id] } : c)),
  };
}

export function toast(message, type = 'ok') {
  const id = Math.random();
  toasts.value = [...toasts.value, { id, message, type }];
  setTimeout(() => (toasts.value = toasts.value.filter((t) => t.id !== id)), type === 'error' ? 6000 : 3000);
}

/** Run an API call, refresh data, show a toast. Returns the result, or undefined on error. */
export async function act(fn, okMessage) {
  try {
    const result = await fn();
    await reload();
    if (okMessage) toast(okMessage);
    return result ?? true;
  } catch (e) {
    toast(e.message, 'error');
  }
}
