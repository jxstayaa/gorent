/**
 * SOFTRASYS EyeManager GPS records and odometer bookkeeping, shared by the server and the UI.
 *
 * Every tracked car keeps a small state:
 * - baseKm: the last odometer a person read off the dashboard (pick-up, return, garage, fuel stop…)
 * - gpsKm: distance the GPS points have covered since that reading
 * - obdKm / obdOffset: the car's own odometer when its OBD reports one, and how far it is from the dashboard
 * - km: the best current odometer. OBD + offset when available, otherwise baseKm + gpsKm.
 */

export function plateKey(plate) {
  return String(plate || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function field(raw, name) {
  if (raw[name] != null && raw[name] !== '') return raw[name];
  const found = Object.keys(raw).find((key) => key.toLowerCase() === name);
  return found != null && raw[found] != null ? raw[found] : '';
}

function numberField(raw, name) {
  const text = field(raw, name);
  if (text === '' || text == null) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

/** UTC timestamp from the unit ("2019-04-24 07:04:41"), as ISO with a Z. */
export function gpsTime(value) {
  const text = String(value || '').trim().replace(' ', 'T');
  if (!text) return '';
  const iso = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(text) ? text : `${text}Z`;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

export function readGpsRecord(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const at = gpsTime(field(raw, 'unitdatetimeutc'));
  if (!at) return null;
  const lat = numberField(raw, 'latitudedegrees');
  const lng = numberField(raw, 'longitudedegrees');
  const mileage = numberField(raw, 'obdmileagekilometers');
  return {
    logId: String(field(raw, 'logid')),
    vehicleId: String(field(raw, 'vehicleid')),
    at,
    lat: lat != null && lng != null && !(lat === 0 && lng === 0) ? lat : null,
    lng: lat != null && lng != null && !(lat === 0 && lng === 0) ? lng : null,
    speed: numberField(raw, 'speedkmperhour'),
    heading: numberField(raw, 'headingdegrees'),
    address: String(field(raw, 'nearestpoint') || '').trim(),
    plate: String(field(raw, 'licenseplate') || ''),
    alias: String(field(raw, 'alias') || ''),
    driver: String(field(raw, 'name') || '').trim(),
    // 0 means the car has no OBD odometer, not that it reads zero
    obdKm: mileage != null && mileage > 0 ? mileage : null,
    engineOn: (Number(field(raw, 'inputstate')) & 1) === 1,
  };
}

/** Larger of two SOFTRASYS log ids. They can be past 2^53, so compare them as integers. */
export function maxLogId(a, b) {
  const clean = (v) => (/^\d+$/.test(String(v ?? '')) ? String(v) : '0');
  const x = clean(a), y = clean(b);
  return BigInt(x) >= BigInt(y) ? x : y;
}

const R = 6371.0088;
const rad = (d) => (d * Math.PI) / 180;
export function haversineKm(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

const round2 = (n) => Math.round((+n || 0) * 100) / 100;
/** A point this fast from the previous one is a GPS jump, not driving. */
export const MAX_KMH = 220;
/** Parked cars drift a few metres; ignore that. */
const DRIFT_KM = 0.03;
/** While a car is moving, write a history row at most this often. */
export const LOG_EVERY_MS = 15 * 60e3;

/** Odometer the state currently stands at. */
export function estimateKm(state) {
  if (!state) return null;
  if (state.obdKm != null) return round2(state.obdKm + (+state.obdOffset || 0));
  if (state.baseKm == null) return null;
  return round2(+state.baseKm + (+state.gpsKm || 0));
}

/** New state for a car that just got linked to a tracker. */
export function startTracking(carId, vehicleId, km, linkedBy = 'plate') {
  return {
    carId, vehicleId: String(vehicleId), linkedBy,
    baseKm: km == null || km === '' ? null : +km, baseAt: new Date().toISOString(), gpsKm: 0,
    obdKm: null, obdOffset: null, km: km == null || km === '' ? null : +km,
    at: '', lat: null, lng: null, speed: null, heading: null, address: '', engineOn: false, driver: '',
    logId: '', lastLogAt: '', lastLogKm: null,
  };
}

/**
 * Move a car's state forward with one GPS record (records must come in time order).
 * Returns a history row to store, or null. The state is changed in place.
 */
export function advance(state, rec) {
  if (!rec || !rec.at) return null;
  if (state.at && rec.at <= state.at) return null; // duplicate or late record
  const prev = state.lat != null && state.lng != null ? { lat: state.lat, lng: state.lng, at: state.at } : null;
  if (prev && rec.lat != null && rec.lng != null) {
    const d = haversineKm(prev, rec);
    const hours = (new Date(rec.at) - new Date(prev.at)) / 36e5;
    const parked = (rec.speed || 0) < 3 && d < DRIFT_KM;
    if (hours > 0 && !parked && d / hours <= MAX_KMH) state.gpsKm = round2((+state.gpsKm || 0) + d);
  }
  if (rec.obdKm != null) {
    state.obdKm = rec.obdKm;
    // First OBD figure we see: line it up with the odometer on file
    if (state.obdOffset == null) state.obdOffset = state.baseKm != null && state.baseKm > rec.obdKm ? round2(state.baseKm - rec.obdKm) : 0;
  }
  const wasOn = state.engineOn;
  Object.assign(state, {
    at: rec.at, speed: rec.speed, heading: rec.heading, engineOn: rec.engineOn, logId: rec.logId,
    ...(rec.lat != null ? { lat: rec.lat, lng: rec.lng } : {}),
    ...(rec.address ? { address: rec.address } : {}),
    ...(rec.driver ? { driver: rec.driver } : {}),
  });
  const est = estimateKm(state);
  // The odometer never runs backwards between two readings
  if (est != null) state.km = state.km == null ? est : Math.max(+state.km, est);

  const sinceLog = state.lastLogAt ? new Date(rec.at) - new Date(state.lastLogAt) : Infinity;
  const moved = state.lastLogKm == null ? true : Math.abs((state.km ?? 0) - state.lastLogKm) >= 0.1;
  const stopped = wasOn && !rec.engineOn;
  if (state.km == null || !moved || !(stopped || sinceLog >= LOG_EVERY_MS)) return null;
  state.lastLogAt = rec.at;
  state.lastLogKm = state.km;
  return {
    carId: state.carId, at: rec.at, km: state.km, source: state.obdKm != null ? 'obd' : 'gps',
    lat: state.lat, lng: state.lng, address: state.address,
    note: stopped ? 'Engine off' : rec.speed ? `${Math.round(rec.speed)} km/h` : '',
  };
}

/**
 * Someone read the dashboard. That reading becomes the base and the GPS distance restarts from it.
 * A reading is never allowed below the previous reading unless `force` (a manual correction).
 */
export function calibrate(state, km, { force = false } = {}) {
  const reading = force || state.baseKm == null ? +km : Math.max(+km, +state.baseKm);
  state.baseKm = reading;
  state.baseAt = new Date().toISOString();
  state.gpsKm = 0;
  if (state.obdKm != null) state.obdOffset = round2(reading - state.obdKm);
  state.km = reading;
  state.lastLogKm = reading;
  return reading;
}

/**
 * Link feed records to cars: first by a vehicle id already linked, then by plate or alias
 * (unless staff unlinked that vehicle by hand, in `noAutoLink`).
 * Returns { byCar: Map(carId → records in time order), unmatched: Map(vehicleId → last record) }.
 */
export function matchRecords(cars, links, records, noAutoLink = new Set()) {
  const byPlate = new Map();
  for (const car of cars) {
    const key = plateKey(car.plate);
    if (key && !byPlate.has(key)) byPlate.set(key, car.id);
  }
  const linked = new Map([...links].map(([carId, vehicleId]) => [String(vehicleId), carId]));
  const taken = new Set(links.keys());
  const byCar = new Map();
  const unmatched = new Map();
  const newLinks = new Map();
  const readings = records.map(readGpsRecord).filter(Boolean)
    .sort((a, b) => a.at.localeCompare(b.at) || (BigInt(maxLogId(a.logId, 0)) < BigInt(maxLogId(b.logId, 0)) ? -1 : 1));
  for (const rec of readings) {
    let carId = rec.vehicleId && linked.get(rec.vehicleId);
    if (!carId) {
      const guess = byPlate.get(plateKey(rec.plate)) || byPlate.get(plateKey(rec.alias));
      if (guess && !taken.has(guess) && rec.vehicleId && !noAutoLink.has(rec.vehicleId)) {
        carId = guess;
        linked.set(rec.vehicleId, guess);
        taken.add(guess);
        newLinks.set(guess, rec.vehicleId);
      }
    }
    if (!carId) {
      if (rec.vehicleId) unmatched.set(rec.vehicleId, rec);
      continue;
    }
    if (!byCar.has(carId)) byCar.set(carId, []);
    byCar.get(carId).push(rec);
  }
  return { byCar, unmatched, newLinks };
}

/**
 * Odometer at a moment, from the car's history rows (any order).
 * Between two rows it is read off the line joining them; before the first or after the last it is that row.
 */
export function kmAt(rows, at) {
  const t = new Date(at).getTime();
  if (Number.isNaN(t)) return null;
  const list = (rows || []).filter((r) => r && r.km != null && r.at).map((r) => ({ ...r, t: new Date(r.at).getTime() }))
    .filter((r) => !Number.isNaN(r.t)).sort((a, b) => a.t - b.t);
  if (!list.length) return null;
  let before = null, after = null;
  for (const r of list) {
    if (r.t <= t) before = r;
    else { after = r; break; }
  }
  if (before && before.t === t) return { km: round2(before.km), exact: true, before, after };
  if (before && after) {
    const share = (t - before.t) / (after.t - before.t);
    const km = +before.km + Math.max(0, +after.km - +before.km) * share;
    return { km: round2(km), exact: false, before, after };
  }
  const only = before || after;
  return { km: round2(only.km), exact: false, before, after };
}

/** The rental (and its car segment) that had this car at that moment. */
export function rentalAt(rentals, carId, at, segmentsOf) {
  const t = new Date(at).getTime();
  if (Number.isNaN(t)) return null;
  for (const r of rentals || []) {
    if (r.status !== 'active' && r.status !== 'completed') continue;
    for (const s of segmentsOf(r)) {
      if (s.carId !== carId) continue;
      const from = new Date(s.from).getTime();
      const to = r.status === 'active' && s.current ? Infinity : new Date(s.to).getTime();
      if (from <= t && t < to) return r;
    }
  }
  return null;
}

/** Freshness of a tracker fix for the UI. */
export function liveState(track, nowMs = Date.now()) {
  if (!track?.at) return { label: 'No signal yet', tone: 'muted', moving: false, stale: true };
  const age = nowMs - new Date(track.at).getTime();
  const stale = age > 30 * 60e3;
  const moving = !stale && (track.speed || 0) >= 5;
  if (stale) return { label: 'Offline', tone: 'muted', moving: false, stale, age };
  if (moving) return { label: `Moving · ${Math.round(track.speed)} km/h`, tone: 'green', moving, stale, age };
  return { label: track.engineOn ? 'Engine on · parked' : 'Parked', tone: track.engineOn ? 'amber' : 'blue', moving, stale, age };
}
