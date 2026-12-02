import { useState } from 'preact/hooks';
import { data, byId, settings } from '../store.js';
import { PageHeader, Card, Select, go } from '../components/ui.jsx';
import { addDays, localDate, localDateTime, sortBy, isOverdue } from '../util.js';
import { rentalSegments } from '../../shared/calc.js';
import { RentalForm } from './Rentals.jsx';

/** Fleet availability timeline: one row per car, one column per day. */
export function Planner() {
  const [start, setStart] = useState(() => { const d = new Date(); d.setHours(0, 0, 0, 0); return addDays(d, -1); });
  const [span, setSpan] = useState(14);
  const [cat, setCat] = useState('');
  const [preset, setPreset] = useState(null);
  const d = data.value;
  const end = addDays(start, span);
  const total = end - start;
  const days = Array.from({ length: span }, (_, i) => addDays(start, i));
  const todayKey = localDate(new Date());
  const cars = sortBy(d.cars.filter((c) => !cat || c.category === cat), (c) => c.plate);

  const pos = (a, b) => {
    const s = Math.max(new Date(a) - start, 0);
    const e = Math.min(new Date(b) - start, total);
    return e <= s ? null : { left: `${(s / total) * 100}%`, width: `${((e - s) / total) * 100}%` };
  };

  const bars = (car) => {
    const out = [];
    for (const r of d.rentals) {
      if (r.status === 'cancelled') continue;
      for (const seg of rentalSegments(r)) {
        if (seg.carId !== car.id) continue;
        const until = seg.to || (r.status === 'completed' ? r.returnDate : r.openEnded ? end : isOverdue(r) ? new Date() : r.endDate);
        const p = pos(seg.from, until);
        if (!p) continue;
        const cust = byId('customers', r.customerId);
        const state = seg.current && isOverdue(r) ? 'overdue' : seg.current ? r.status : 'completed';
        out.push(
          <button class={`bar ${state}`} style={p} title={`${r.number} · ${cust?.name || ''}`} onClick={(e) => { e.stopPropagation(); go(`/rentals/${r.id}`); }}>
            {cust?.name || r.number}
          </button>,
        );
      }
    }
    for (const m of d.maintenance) {
      if (m.carId !== car.id || m.status === 'completed') continue;
      const p = pos(m.date + 'T00:00', addDays(new Date(m.date + 'T00:00'), 1));
      if (p) out.push(<span class="bar maint" style={p} title={`${m.type} (${m.status.replace('_', ' ')})`}>{m.type}</span>);
    }
    return out;
  };

  const clickCell = (car, day) => {
    if (car.status === 'out_of_service') return;
    const s = new Date(day); s.setHours(9);
    setPreset({ carId: car.id, startDate: localDateTime(s), endDate: localDateTime(addDays(s, 1)) });
  };

  return (
    <>
      <PageHeader title="Planner" sub="Click an empty day to book a car, click a booking to open it.">
        <button class="btn" onClick={() => setStart(addDays(start, -7))}>‹ Week</button>
        <button class="btn" onClick={() => { const t = new Date(); t.setHours(0, 0, 0, 0); setStart(addDays(t, -1)); }}>Today</button>
        <button class="btn" onClick={() => setStart(addDays(start, 7))}>Week ›</button>
        <Select options={[{ value: 7, label: '7 days' }, { value: 14, label: '14 days' }, { value: 30, label: '30 days' }]} value={span} onChange={(e) => setSpan(+e.currentTarget.value)} />
        <Select options={settings.value.carCategories || []} placeholder="All categories" value={cat} onChange={(e) => setCat(e.currentTarget.value)} />
      </PageHeader>
      <div class="legend">
        <span class="bar reserved">Reserved</span><span class="bar active">Out</span><span class="bar overdue">Overdue</span><span class="bar completed">Completed</span><span class="bar maint">Maintenance</span>
      </div>
      <Card flush>
        <div class="planner" style={{ '--days': span }}>
          <div class="pl-row pl-head">
            <div class="pl-car">Car</div>
            <div class="pl-days">{days.map((x) => (
              <div class={`pl-day ${localDate(x) === todayKey ? 'today' : ''} ${[0, 6].includes(x.getDay()) ? 'weekend' : ''}`}>
                <span>{x.toLocaleDateString(undefined, { weekday: 'short' })}</span><strong>{x.getDate()}</strong>
              </div>
            ))}</div>
          </div>
          {cars.map((c) => (
            <div class={`pl-row ${c.status === 'out_of_service' ? 'oos' : ''}`}>
              <a class="pl-car" href={`#/cars/${c.id}`}><strong class="plate">{c.plate}</strong><span class="muted sm">{c.make} {c.model}</span></a>
              <div class="pl-days">
                {days.map((x) => <div class={`pl-day ${localDate(x) === todayKey ? 'today' : ''} ${[0, 6].includes(x.getDay()) ? 'weekend' : ''}`} onClick={() => clickCell(c, x)} />)}
                {bars(c)}
              </div>
            </div>
          ))}
          {!cars.length && <div class="empty">No cars.</div>}
        </div>
      </Card>
      {preset && <RentalForm preset={preset} onClose={() => setPreset(null)} />}
    </>
  );
}
