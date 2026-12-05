// SOFTRASYS EyeManager feed (HTTP GET WebAPI, see "SOFTRASYS WebAPI v3.0.pdf").
//
// - The first call uses lastlogId=0: the latest position of every vehicle, one row each.
// - Every call after that passes the highest LogId received, and gets the records logged since.
// - The manual asks for at least 60 seconds between calls, and toprecords under 2000 at that rate.
// - Records are put in order by UnitDateTimeUtc. LogId is only a cursor and does not give the order.
//
// The manual says the Secure endpoint encrypts a successful payload but does not give the method,
// so when it answers with something that is not a list of records we fall back to the plain endpoint.

import { advance, calibrate, estimateKm, matchRecords, maxLogId, startTracking } from '../shared/tracker.js';
import { TRACKER_SETTINGS } from './db.js';

const BASE = (process.env.SOFTRASYS_BASE_URL || 'https://eyemanager.softrasys.com/api').replace(/\/+$/, '');
const ENDPOINTS = { secure: `${BASE}/LogGetTopGpsInfoSecure`, plain: `${BASE}/LogGetTopGpsInfo` };
export const MIN_INTERVAL_MS = Math.max(1000, +process.env.SOFTRASYS_MIN_INTERVAL_MS || 120_000); // every 2 minutes (manual minimum is 60 s)
const TOP_RECORDS = 2000;

class FeedError extends Error {}

function rowsOf(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') throw new FeedError('SOFTRASYS returned an unexpected response');
  const status = String(payload.status ?? payload.Status ?? '').toLowerCase();
  const response = payload.response ?? payload.Response ?? [];
  if (status === 'error') {
    const errors = Array.isArray(response) ? response : [response];
    const text = errors.map((item) => item?.description || item?.Description || (item?.number != null ? `error ${item.number}` : '')).filter(Boolean).join('; ');
    throw new FeedError(text || 'SOFTRASYS rejected the request');
  }
  // An encrypted payload: not a list of record objects
  if (typeof response === 'string') return null;
  if (!Array.isArray(response)) return null;
  if (response.some((item) => item != null && typeof item !== 'object')) return null;
  return response.filter(Boolean);
}

/** One call to the feed. Returns the records, and which endpoint answered in plain JSON. */
export async function fetchLog({ username, password, lastLogId = '0', endpoint = '', fetchImpl = fetch }) {
  const query = new URLSearchParams({
    username: String(username),
    password: String(password),
    lastlogId: String(lastLogId || '0'),
    toprecords: String(TOP_RECORDS),
    requestId: String(Date.now()),
  }).toString();
  const order = endpoint === 'plain' ? ['plain'] : ['secure', 'plain'];
  for (const name of order) {
    const last = name === order[order.length - 1];
    let res;
    try {
      // An account without Secure access gets a 302 to an HTML /Account/PermissionError page
      res = await fetchImpl(`${ENDPOINTS[name]}?${query}`, { signal: AbortSignal.timeout(30_000), redirect: 'manual' });
    } catch (error) {
      // Never let the URL (it carries the password) reach a log or the UI
      throw new FeedError(error?.name === 'TimeoutError' ? 'SOFTRASYS did not answer within 30 seconds' : 'Could not reach SOFTRASYS');
    }
    if (res.status >= 300 && res.status < 400) {
      if (!last) continue;
      throw new FeedError('SOFTRASYS refused access to the GPS feed for this account (permission error). Ask SOFTRASYS to enable WebAPI access.');
    }
    if (!res.ok) throw new FeedError(`SOFTRASYS answered HTTP ${res.status}`);
    let payload;
    try { payload = JSON.parse(await res.text()); } catch {
      if (!last) continue;
      throw new FeedError('SOFTRASYS returned something that is not JSON');
    }
    const rows = rowsOf(payload);
    if (rows) return { rows, endpoint: name };
  }
  throw new FeedError('SOFTRASYS returned an encrypted payload and the plain endpoint is not available. The manual does not include the decryption method; ask SOFTRASYS for it or for plain access.');
}

let ctx = null;
let timer = null;
let busy = false;
let lastCall = 0;
/** Feed vehicles that no car is linked to, from the latest calls: vehicleId → last record. */
export const unmatched = new Map();

/**
 * ctx = { db, data, now(), onError? }.
 * Business rules stay in index.js; this module only turns feed records into odometer readings.
 */
export function bindTracker(context) {
  ctx = context;
}

function links() {
  return new Map([...ctx.db.tracking].map(([carId, state]) => [carId, state.vehicleId]));
}

/** Turn a batch of records into tracker states, odometers and history rows. Exported for tests. */
export function applyRecords(records) {
  const { db, data } = ctx;
  const { byCar, unmatched: loose, newLinks } = matchRecords(data.cars, links(), records, new Set(data.settings.softrasysNoAutoLink || []));
  const changed = [];
  for (const [carId, vehicleId] of newLinks) {
    const car = data.cars.find((c) => c.id === carId);
    db.tracking.set(carId, startTracking(carId, vehicleId, car?.mileage ?? null, 'plate'));
    db.touchTracking(carId);
    unmatched.delete(String(vehicleId));
  }
  for (const [vehicleId, rec] of loose) unmatched.set(vehicleId, rec);
  for (const [carId, recs] of byCar) {
    const car = data.cars.find((c) => c.id === carId);
    const state = db.tracking.get(carId);
    if (!car || !state) continue;
    const first = !state.at;
    for (const rec of recs) {
      const row = advance(state, rec);
      if (row) db.logKm({ ...row, refType: 'tracker', refId: state.vehicleId, createdBy: 'SOFTRASYS' });
    }
    if (first && state.km != null && state.lastLogKm == null) {
      state.lastLogAt = state.at;
      state.lastLogKm = state.km;
      db.logKm({ carId, at: state.at, km: state.km, source: state.obdKm != null ? 'obd' : 'gps', refType: 'tracker', refId: state.vehicleId, note: 'Tracking started', lat: state.lat, lng: state.lng, address: state.address, createdBy: 'SOFTRASYS' });
    }
    db.touchTracking(carId);
    if (state.km != null && state.km !== +car.mileage) {
      car.mileage = state.km;
      changed.push(carId);
    }
  }
  return { matched: byCar.size, cars: [...new Set([...changed, ...byCar.keys()])] };
}

/** One poll. `manual` reports problems to the caller instead of only recording them. */
export async function syncTracker({ manual = false } = {}) {
  const { db, data } = ctx;
  const settings = data.settings;
  const login = ctx.login();
  if (!settings.softrasysEnabled || !login.username || !login.password) {
    if (manual) {
      const error = new Error('Enter the SOFTRASYS username and password, turn the feed on, and save');
      error.status = 400;
      throw error;
    }
    return { skipped: true };
  }
  const wait = lastCall + MIN_INTERVAL_MS - Date.now();
  if (wait > 0) {
    if (manual) {
      const error = new Error(`GPS is checked once every 2 minutes. Try again in ${Math.ceil(wait / 1000)} s.`);
      error.status = 429;
      throw error;
    }
    return { skipped: true };
  }
  if (busy) return { skipped: true };
  busy = true;
  lastCall = Date.now();
  try {
    const cursor = settings.softrasysCursor || '0';
    const { rows, endpoint } = await fetchLog({
      username: login.username, password: login.password,
      lastLogId: cursor, endpoint: settings.softrasysEndpoint,
    });
    const applied = applyRecords(rows);
    let next = cursor;
    for (const row of rows) next = maxLogId(next, row.logid ?? row.LogId ?? row.logId);
    Object.assign(settings, {
      softrasysCursor: next === '0' ? '' : next,
      softrasysEndpoint: endpoint,
      softrasysLastSync: new Date().toISOString(),
      softrasysLastError: applied.matched || db.tracking.size ? '' : 'Connected. No car plate matched a vehicle on the feed yet. Link them under Settings → GPS tracking.',
      softrasysMatched: db.tracking.size,
    });
    db.saveTracker(applied.cars, TRACKER_SETTINGS);
    return { records: rows.length, matched: applied.matched, more: rows.length >= TOP_RECORDS };
  } catch (error) {
    db.discard();
    settings.softrasysLastSync = new Date().toISOString();
    settings.softrasysLastError = error instanceof FeedError ? error.message : 'SOFTRASYS request failed';
    if (!(error instanceof FeedError)) console.error('SOFTRASYS:', error);
    try { db.saveTracker([], TRACKER_SETTINGS); } catch (saveError) { console.error('SOFTRASYS status not saved:', saveError.message); }
    if (manual) {
      const out = new Error(settings.softrasysLastError);
      out.status = 502;
      throw out;
    }
    return { error: settings.softrasysLastError };
  } finally {
    busy = false;
  }
}

/** Forget the cursor so the next call starts again from the current snapshot (e.g. new credentials). */
export function resetCursor() {
  ctx.data.settings.softrasysCursor = '';
  ctx.data.settings.softrasysEndpoint = '';
  unmatched.clear();
}

export function startTracker() {
  const loop = async () => {
    try { await syncTracker(); } catch (error) { console.error('SOFTRASYS:', error.message); }
    timer = setTimeout(loop, MIN_INTERVAL_MS);
    timer.unref?.();
  };
  timer = setTimeout(loop, 5_000);
  timer.unref?.();
  return () => clearTimeout(timer);
}

/**
 * Someone read the odometer (pick-up, return, garage…). Re-base the tracker on that number
 * so GPS distance is counted from it. Returns the odometer the car now stands at.
 * A reading taken before the GPS's latest position is history: the GPS has counted the
 * distance since, so re-basing on it would throw that distance away (e.g. a return entered late).
 */
export function recordReading(car, km, { force = false, at = null } = {}) {
  const { db } = ctx;
  const state = db.tracking.get(car.id);
  const value = +km;
  if (!Number.isFinite(value)) return car.mileage;
  if (!state) {
    if (force || value > (+car.mileage || 0)) car.mileage = value;
    return car.mileage;
  }
  if (!force && at && state.at && new Date(at) < new Date(state.at)) return car.mileage;
  car.mileage = calibrate(state, value, { force });
  db.touchTracking(car.id);
  return car.mileage;
}

export function linkVehicle(car, vehicleId) {
  const { db, data } = ctx;
  const id = String(vehicleId || '').trim();
  data.settings.softrasysNoAutoLink = (data.settings.softrasysNoAutoLink || []).filter((v) => v !== id);
  for (const [carId, state] of db.tracking) {
    if (String(state.vehicleId) === id && carId !== car.id) { db.tracking.delete(carId); db.touchTracking(carId); }
  }
  const existing = db.tracking.get(car.id);
  if (existing && String(existing.vehicleId) === id) return existing;
  const state = startTracking(car.id, id, car.mileage ?? null, 'manual');
  const seen = unmatched.get(id);
  if (seen) {
    advance(state, seen);
    unmatched.delete(id);
  }
  db.tracking.set(car.id, state);
  db.touchTracking(car.id);
  return state;
}

export function unlinkVehicle(car) {
  const { db, data } = ctx;
  const state = db.tracking.get(car.id);
  if (!state) return;
  const id = String(state.vehicleId);
  data.settings.softrasysNoAutoLink = [...new Set([...(data.settings.softrasysNoAutoLink || []), id])];
  db.tracking.delete(car.id);
  db.touchTracking(car.id);
}

export { estimateKm };
