import test from 'node:test';
import assert from 'node:assert/strict';
import { advance, calibrate, estimateKm, haversineKm, kmAt, matchRecords, maxLogId, plateKey, readGpsRecord, rentalAt, startTracking } from './tracker.js';
import { rentalSegments } from './calc.js';

// Field names and formats as in the SOFTRASYS manual's sample response
const sample = {
  logid: '2588413924', vehicleid: '1100000474', clientid: '2991', unitdatetimeutc: '2019-04-24 07:04:41',
  latitudedegrees: '33.833011', longitudedegrees: '35.562122', speedkmperhour: '0', inputstate: '1',
  nearestpoint: 'Baabda (Notre Dame De Jamhour).', licenseplate: 'M133058', alias: 'M133058', name: '1100000474',
  obdmileagekilometers: '0',
};
const at = (minutes) => new Date(Date.UTC(2019, 3, 24, 7, 0) + minutes * 60e3).toISOString().replace('T', ' ').slice(0, 19);
/** A point `km` north of the sample position. */
const north = (km) => (33.833011 + km / 111.195).toFixed(6);

test('a manual-format record is read with UTC time, engine state and no fake zero odometer', () => {
  const rec = readGpsRecord(sample);
  assert.equal(rec.at, '2019-04-24T07:04:41.000Z');
  assert.equal(rec.engineOn, true);
  assert.equal(rec.obdKm, null, 'obdmileagekilometers 0 means no OBD');
  assert.equal(rec.vehicleId, '1100000474');
  assert.equal(readGpsRecord({ ...sample, unitdatetimeutc: '' }), null);
  assert.equal(plateKey('m-133 058'), 'M133058');
  assert.equal(maxLogId('2588413924', '978557341'), '2588413924');
  assert.equal(maxLogId('99999999999999999999', '99999999999999999998'), '99999999999999999999');
});

test('GPS distance is added to the last reading, and parked drift and jumps are ignored', () => {
  const s = startTracking('car1', '1100000474', 10000);
  advance(s, readGpsRecord({ ...sample, unitdatetimeutc: at(0) }));
  // 6 km in 6 minutes = 60 km/h
  advance(s, readGpsRecord({ ...sample, unitdatetimeutc: at(6), latitudedegrees: north(6), speedkmperhour: '60' }));
  assert.ok(Math.abs(s.km - 10006) < 0.05, `expected about 10006, got ${s.km}`);
  // 10 m of drift while parked
  advance(s, readGpsRecord({ ...sample, unitdatetimeutc: at(30), latitudedegrees: north(6.01), speedkmperhour: '0' }));
  assert.ok(Math.abs(s.km - 10006) < 0.05);
  // 300 km in one minute is a bad fix, not driving
  advance(s, readGpsRecord({ ...sample, unitdatetimeutc: at(31), latitudedegrees: north(306), speedkmperhour: '80' }));
  assert.ok(Math.abs(s.km - 10006) < 0.05);
  // A record older than the last one is skipped
  assert.equal(advance(s, readGpsRecord({ ...sample, unitdatetimeutc: at(1) })), null);
  assert.ok(haversineKm({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }) > 111);
});

test('a dashboard reading re-bases the GPS count and never goes below the previous reading', () => {
  const s = startTracking('car1', 'v', 5000);
  advance(s, readGpsRecord({ ...sample, unitdatetimeutc: at(0) }));
  advance(s, readGpsRecord({ ...sample, unitdatetimeutc: at(10), latitudedegrees: north(10), speedkmperhour: '60' }));
  assert.ok(s.km > 5009);
  // The real odometer says 5008: GPS ran a little long. The reading wins.
  assert.equal(calibrate(s, 5008), 5008);
  assert.equal(s.km, 5008);
  assert.equal(s.gpsKm, 0);
  // A typo below the last reading does not roll the car back, unless it is a correction
  assert.equal(calibrate(s, 4000), 5008);
  assert.equal(calibrate(s, 4000, { force: true }), 4000);
});

test('an OBD odometer is used with the offset to the dashboard', () => {
  const s = startTracking('car1', 'v', 120000);
  advance(s, readGpsRecord({ ...sample, unitdatetimeutc: at(0), obdmileagekilometers: '119500' }));
  // First OBD figure is lined up with the odometer on file
  assert.equal(s.km, 120000);
  advance(s, readGpsRecord({ ...sample, unitdatetimeutc: at(20), obdmileagekilometers: '119530', latitudedegrees: north(30), speedkmperhour: '90' }));
  assert.equal(s.km, 120030);
  calibrate(s, 120040);
  assert.equal(s.obdOffset, 510);
  advance(s, readGpsRecord({ ...sample, unitdatetimeutc: at(40), obdmileagekilometers: '119540' }));
  assert.equal(estimateKm(s), 120050);
});

test('history rows are written every 15 minutes while driving and when the engine stops', () => {
  const s = startTracking('car1', 'v', 0);
  const rows = [];
  let lat = 0;
  for (let m = 0; m <= 40; m += 1) {
    lat += 1;
    const row = advance(s, readGpsRecord({ ...sample, unitdatetimeutc: at(m), latitudedegrees: north(lat), speedkmperhour: '60' }));
    if (row) rows.push(row);
  }
  const off = advance(s, readGpsRecord({ ...sample, unitdatetimeutc: at(41), latitudedegrees: north(lat + 0.5), speedkmperhour: '0', inputstate: '0' }));
  assert.ok(off, 'engine off writes a row');
  assert.equal(off.note, 'Engine off');
  assert.deepEqual(rows.map((r) => r.at.slice(11, 16)), ['07:00', '07:15', '07:30']);
  assert.equal(off.source, 'gps');
});

test('feed vehicles are matched by linked id first, then by plate, never by an unlinked id', () => {
  const cars = [{ id: 'a', plate: 'M 133058' }, { id: 'b', plate: 'B123' }];
  const recs = [sample, { ...sample, vehicleid: '9', licenseplate: 'B-123', alias: '', logid: '1' }, { ...sample, vehicleid: '7', licenseplate: 'ZZZ', alias: 'ZZZ', logid: '2' }];
  const first = matchRecords(cars, new Map(), recs);
  assert.deepEqual([...first.newLinks].sort(), [['a', '1100000474'], ['b', '9']]);
  assert.deepEqual([...first.unmatched.keys()], ['7']);
  const again = matchRecords(cars, new Map([['b', '7']]), recs, new Set(['9']));
  assert.equal(again.byCar.get('b').length, 1);
  assert.equal(again.byCar.get('b')[0].vehicleId, '7');
  assert.ok(again.unmatched.has('9'), 'an unlinked vehicle is not linked again by plate');
});

test('the odometer at a moment is read between two history rows', () => {
  const rows = [
    { at: '2026-03-01T10:00:00.000Z', km: 1000, source: 'checkout' },
    { at: '2026-03-01T20:00:00.000Z', km: 1100, source: 'return' },
  ];
  assert.equal(kmAt(rows, '2026-03-01T15:00:00.000Z').km, 1050);
  assert.equal(kmAt(rows, '2026-03-01T10:00:00.000Z').exact, true);
  assert.equal(kmAt(rows, '2026-03-02T00:00:00.000Z').km, 1100);
  assert.equal(kmAt([], '2026-03-02T00:00:00.000Z'), null);
});

test('the rental that had the car is found, including across a car switch', () => {
  const rentals = [
    { id: 'r1', status: 'completed', carId: 'b', startDate: '2026-03-01T10:00', returnDate: '2026-03-05T10:00', endDate: '2026-03-05T10:00', switches: [{ fromCarId: 'a', toCarId: 'b', at: '2026-03-03T10:00' }] },
    { id: 'r2', status: 'active', carId: 'a', startDate: '2026-03-06T10:00', endDate: '2026-03-07T10:00' },
    { id: 'r3', status: 'cancelled', carId: 'a', startDate: '2026-03-01T00:00', endDate: '2026-03-30T00:00' },
  ];
  assert.equal(rentalAt(rentals, 'a', '2026-03-02T12:00', rentalSegments)?.id, 'r1');
  assert.equal(rentalAt(rentals, 'b', '2026-03-04T12:00', rentalSegments)?.id, 'r1');
  assert.equal(rentalAt(rentals, 'a', '2026-03-04T12:00', rentalSegments), null);
  assert.equal(rentalAt(rentals, 'a', '2026-03-20T12:00', rentalSegments)?.id, 'r2', 'an active rental runs past its planned return');
});
