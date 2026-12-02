import { useEffect, useState } from 'preact/hooks';
import { api } from '../api.js';
import { data, byId, act } from '../store.js';
import { liveState } from '../../shared/tracker.js';
import { Empty, FormModal, Field, useForm, Link } from './ui.jsx';
import { DateTimeInput } from './DateTimeInput.jsx';
import { num, fmtDateTime, nowLocal, downloadFile, toCsv, todayStr } from '../util.js';

export const trackOf = (carId) => data.value?.tracking?.[carId] || null;

export const mapUrl = (lat, lng) => `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;

export function ago(iso) {
  if (!iso) return '';
  const s = Math.max(0, Math.round((Date.now() - new Date(iso)) / 1000));
  if (s < 90) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** A car moving with no rental and no garage job behind it. */
export function unrentedMove(car) {
  const t = trackOf(car.id);
  return !!t && liveState(t).moving && (car.status === 'available' || car.status === 'out_of_service');
}

/** Dot + state + last seen, for tables and the car page. */
export function LiveStatus({ carId, full }) {
  const t = trackOf(carId);
  if (!t) return <span class="muted sm">No tracker</span>;
  const s = liveState(t);
  return (
    <span class="live">
      <span class={`dot ${s.tone}`} />
      <span>{s.label}</span>
      {t.at && <span class="muted sm"> · {ago(t.at)}</span>}
      {full && t.lat != null && <> · <a href={mapUrl(t.lat, t.lng)} target="_blank" rel="noopener noreferrer">{t.address || 'Map'}</a></>}
    </span>
  );
}

/** What the tracker says, as a line under an odometer field. */
export function trackerHint(carId) {
  const t = trackOf(carId);
  if (!t?.km) return null;
  return `Tracker: ${num(Math.round(t.km))} km${t.at ? ` · ${ago(t.at)}` : ''}${t.obd ? ' (OBD)' : ''}`;
}

export function OdometerForm({ car, onClose }) {
  const f = useForm({ km: '', at: nowLocal(), note: '', correct: false });
  const save = async () => {
    if (await act(() => api.post(`/api/cars/${car.id}/odometer`, f.v), 'Odometer recorded')) onClose();
  };
  const t = trackOf(car.id);
  return (
    <FormModal title={`Odometer reading · ${car.plate}`} onClose={onClose} onSubmit={save} submitLabel="Record reading">
      <p class="muted">Read the number off the dashboard. {t ? 'GPS distance is counted again from this reading, so the live mileage stays accurate.' : ''}</p>
      <div class="grid g2">
        <Field label="Odometer (km) *" hint={`On file: ${num(car.mileage)} km`}><input type="number" step="any" min="0" required autofocus {...f.bind('km')} /></Field>
        <Field label="Read at"><DateTimeInput required {...f.bind('at')} /></Field>
        <Field label="Note" span="2"><input placeholder="Yard check, after wash…" {...f.bind('note')} /></Field>
      </div>
      <label class="check"><input type="checkbox" {...f.bind('correct', 'checkbox')} /> This corrects a wrong number (the odometer may go down)</label>
    </FormModal>
  );
}

const SOURCES = {
  checkout: 'Pick-up', return: 'Return', switch_in: 'Switch · car back', switch_out: 'Switch · car out',
  maintenance: 'Garage', expense: 'Fuel / expense', manual: 'Reading', gps: 'GPS', obd: 'GPS · OBD', fine: 'Traffic fine',
};

function refLink(row) {
  if (row.refType === 'rental') { const r = byId('rentals', row.refId); return r ? <Link href={`/rentals/${r.id}`}>{r.number}</Link> : null; }
  if (row.refType === 'fine') return <Link href="/fines">{row.reference || 'Fine'}</Link>;
  return null;
}

/** Every odometer reading, GPS sample and fine of a car, newest first. */
export function MileageHistory({ car }) {
  const [rows, setRows] = useState(null);
  const [gps, setGps] = useState(true);
  const [error, setError] = useState('');
  const load = () => api.get(`/api/cars/${car.id}/mileage?limit=1000`).then((res) => setRows(res.rows)).catch((e) => setError(e.message));
  useEffect(() => { load(); }, [car.id, car.mileage]);
  if (error) return <Empty>{error}</Empty>;
  if (!rows) return <Empty>Loading…</Empty>;
  const fines = (data.value.fines || []).filter((x) => x.carId === car.id).map((x) => ({
    id: `fine-${x.id}`, at: new Date(x.at).toISOString(), km: x.km, source: 'fine', refType: 'fine', reference: x.reference,
    note: [x.violation, x.kmNote ? 'estimated' : ''].filter(Boolean).join(' · '), address: x.location,
  }));
  const all = [...rows, ...fines].filter((r) => gps || (r.source !== 'gps' && r.source !== 'obd')).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  // Distance since the row below (the earlier one)
  const withDelta = all.map((r, i) => {
    const prev = all.slice(i + 1).find((p) => p.km != null && p.source !== 'fine');
    return { ...r, delta: r.km != null && prev && r.source !== 'fine' ? r.km - prev.km : null };
  });
  const since = (days) => {
    const cut = new Date(Date.now() - days * 864e5).toISOString();
    const base = rows.find((r) => r.at <= cut) || rows.at(-1);
    return base && car.mileage != null ? Math.max(0, car.mileage - base.km) : null;
  };
  const exportCsv = () => downloadFile(`mileage-${car.plate}-${todayStr()}.csv`, toCsv([
    ['Time', 'Odometer km', 'Change km', 'Event', 'Detail', 'Location', 'Latitude', 'Longitude', 'By'],
    ...withDelta.map((r) => [fmtDateTime(r.at), r.km, r.delta == null ? '' : Math.round(r.delta * 100) / 100, SOURCES[r.source] || r.source, r.note, r.address, r.lat, r.lng, r.createdBy]),
  ]), 'text/csv');
  const d7 = since(7), d30 = since(30);
  return (
    <>
      <div class="toolbar pad">
        <span class="muted sm">Driven: last 7 days <strong>{d7 == null ? '—' : `${num(Math.round(d7))} km`}</strong> · last 30 days <strong>{d30 == null ? '—' : `${num(Math.round(d30))} km`}</strong></span>
        <span class="grow" />
        <label class="check sm"><input type="checkbox" checked={gps} onChange={(e) => setGps(e.currentTarget.checked)} /> GPS samples</label>
        <button class="btn sm" onClick={exportCsv}>Export CSV</button>
      </div>
      {withDelta.length ? <div class="table-wrap"><table>
        <thead><tr><th>Time</th><th class="r">Odometer</th><th class="r">Change</th><th>Event</th><th>Detail</th><th>Location</th></tr></thead>
        <tbody>{withDelta.map((r) => (
          <tr class={r.source === 'gps' || r.source === 'obd' ? 'quiet' : ''}>
            <td class="nowrap">{fmtDateTime(r.at)}</td>
            <td class="r nowrap">{r.km == null ? '—' : `${r.source === 'fine' ? '≈ ' : ''}${num(Math.round(r.km * 10) / 10)} km`}</td>
            <td class="r nowrap">{r.delta == null ? '' : `${r.delta >= 0 ? '+' : ''}${num(Math.round(r.delta * 10) / 10)}`}</td>
            <td><span class={`src ${r.source}`}>{SOURCES[r.source] || r.source}</span> {refLink(r)}</td>
            <td>{r.note || ''}{r.createdBy && r.createdBy !== 'SOFTRASYS' && <span class="muted sm"> · {r.createdBy}</span>}</td>
            <td>{r.lat != null ? <a href={mapUrl(r.lat, r.lng)} target="_blank" rel="noopener noreferrer">{r.address || 'Map'}</a> : r.address || ''}</td>
          </tr>
        ))}</tbody>
      </table></div> : <Empty>No odometer readings yet. They are recorded at pick-up, return, car switches, garage visits, fuel stops and from the GPS tracker.</Empty>}
    </>
  );
}
