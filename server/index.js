// GoRent back-office API + static file server.
// Configuration comes from environment variables or a .env file – see .env.example.

import { saveEnv } from './env.js';
import { runBackups } from './backup.js';
import { normalizePhone, getCountries } from '../shared/phone.js';
import { validateIdDocument } from '../shared/id-document.js';
import { recognizeId } from './ocr.js';
import { displayDate } from '../shared/dates.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { BackupError, createDb } from './db.js';
import { rentalTotals, invoiceTotals, prepaidPlan, periodPrice, payableBalance, isBlocking, round2, bookingEnd, OPEN_RETURN, rentalSegments, carClash, currentOutMileage } from '../shared/calc.js';
import { validateAgencyFile } from '../shared/files.js';
import { kmAt, rentalAt } from '../shared/tracker.js';
import { staffMember, staffPayments, staffCollections, paymentTotals } from '../shared/staff.js';
import { openInvoices, allocate } from '../shared/accounts.js';
import { bindTracker, startTracker, syncTracker, recordReading, linkVehicle, unlinkVehicle, resetCursor, unmatched } from './tracker.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = +process.env.PORT || 8080;
const DATA_DIR = path.resolve(ROOT, process.env.DATA_DIR || 'data');
const DIST = path.resolve(ROOT, process.env.DIST_DIR || 'dist');
const UPLOADS = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOADS, { recursive: true });
const SESSION_DAYS = 30;

const db = createDb(DATA_DIR);
const D = db.data;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };
const now = () => new Date().toISOString();
const today = () => localDate(new Date());
const localDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const localDateTime = (d) => `${localDate(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const find = (col, id) => D[col].find((x) => x.id === id);
const mustFind = (col, id, label = col) => find(col, id) || fail(404, `${label} not found`);

// ---------------------------------------------------------------- auth

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${crypto.scryptSync(pw, salt, 64).toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const a = Buffer.from(hash, 'hex');
  const b = crypto.scryptSync(String(pw), salt, 64);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const publicUser = ({ passwordHash, ...u }) => u;

if (!D.users.length) {
  const pw = process.env.ADMIN_PASSWORD || 'admin123';
  D.users.push({ id: db.id(), username: 'admin', name: 'Administrator', role: 'admin', active: true, passwordHash: hashPassword(pw), mustChangePassword: true, createdAt: now() });
  db.save();
  console.log(`Created first user  ->  username: admin  password: ${process.env.ADMIN_PASSWORD ? '(from ADMIN_PASSWORD)' : pw}`);
}

// Earlier versions left a rental's invoice on the old customer or car when the rental was edited. Put them back in line.
{
  const label = (col, id) => (col === 'cars' ? find('cars', id)?.plate : find('customers', id)?.name) || id || 'none';
  let fixed = 0;
  for (const r of D.rentals) {
    const inv = r.invoiceId && find('invoices', r.invoiceId);
    if (!inv || inv.status === 'void' || (inv.customerId === r.customerId && inv.carId === r.carId)) continue;
    console.log(`Rental invoice ${inv.number} moved to ${r.number}'s customer and car: ${label('customers', inv.customerId)} / ${label('cars', inv.carId)} -> ${label('customers', r.customerId)} / ${label('cars', r.carId)}`);
    Object.assign(inv, { customerId: r.customerId, carId: r.carId, updatedAt: now() });
    fixed++;
  }
  if (fixed) db.save();
}

const loginAttempts = new Map();
function throttleLogin(ip) {
  const rec = loginAttempts.get(ip) || { count: 0, until: 0 };
  if (rec.until > Date.now()) fail(429, 'Too many attempts, try again in a few minutes');
  return rec;
}

function authenticate(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  if (!token) return null;
  const s = D.sessions.find((x) => x.token === token);
  if (!s || new Date(s.expiresAt) < new Date()) return null;
  const user = find('users', s.userId);
  return user && user.active !== false ? user : null;
}

// ---------------------------------------------------------------- field rules

const SCHEMAS = {
  cars: {
    fields: ['plate', 'make', 'model', 'year', 'color', 'category', 'transmission', 'fuel', 'seats', 'vin', 'mileage', 'dailyRate', 'weeklyRate', 'monthlyRate', 'deposit', 'status', 'purchaseDate', 'purchasePrice', 'insuranceExpiry', 'registrationExpiry', 'nextServiceKm', 'nextServiceDate', 'notes'],
    numbers: ['year', 'seats', 'mileage', 'dailyRate', 'weeklyRate', 'monthlyRate', 'deposit', 'purchasePrice', 'nextServiceKm'],
    required: ['plate', 'make', 'model'],
  },
  customers: {
    fields: ['type', 'name', 'companyName', 'phone', 'phoneCountry', 'idDocument', 'email', 'idNumber', 'nationality', 'dateOfBirth', 'licenseNumber', 'licenseExpiry', 'address', 'blacklisted', 'notes', 'account'],
    numbers: [],
    required: ['name', 'phone'],
  },
  rentals: {
    fields: ['carId', 'customerId', 'startDate', 'endDate', 'openEnded', 'prepaid', 'prepaidCount', 'prepaidUnit', 'prepaidAmount', 'rateMode', 'dailyRate', 'monthlyRate', 'discount', 'deposit', 'extras', 'kmLimitPerDay', 'extraKmRate', 'pickupLocation', 'returnLocation', 'additionalDriver', 'notes'],
    numbers: ['prepaidCount', 'prepaidAmount', 'dailyRate', 'monthlyRate', 'discount', 'deposit', 'kmLimitPerDay', 'extraKmRate'],
    required: ['carId', 'customerId', 'startDate'],
  },
  invoices: {
    fields: ['customerId', 'carId', 'date', 'dueDate', 'items', 'taxRate', 'applyVat', 'discount', 'discountRate', 'notes'],
    numbers: ['taxRate', 'discount', 'discountRate'],
    required: ['customerId', 'date'],
  },
  maintenance: {
    fields: ['carId', 'type', 'description', 'date', 'mileage', 'cost', 'currency', 'vendor', 'status', 'nextServiceKm', 'nextServiceDate', 'notes', 'paidBy'],
    numbers: ['mileage', 'cost', 'nextServiceKm'],
    required: ['carId', 'type', 'date'],
  },
  expenses: {
    fields: ['date', 'category', 'carId', 'amount', 'currency', 'vendor', 'description', 'paymentMethod', 'reference', 'mileage', 'paidBy'],
    numbers: ['amount', 'mileage'],
    required: ['date', 'category', 'amount'],
  },
  fines: {
    fields: ['carId', 'at', 'violation', 'amount', 'currency', 'reference', 'location', 'notes'],
    numbers: ['amount'],
    required: ['carId', 'at', 'amount'],
  },
  damages: {
    fields: ['carId', 'at', 'description', 'amount', 'method', 'paidOn', 'notes', 'outside', 'payerName', 'payerPhone'],
    numbers: ['amount'],
    required: ['carId', 'at', 'description', 'amount', 'paidOn'],
  },
  vendors: {
    fields: ['name', 'contact', 'phone', 'email', 'category', 'address', 'notes'],
    numbers: [],
    required: ['name'],
  },
  payables: {
    fields: ['person', 'phone', 'vendorId', 'reason', 'amount', 'date', 'dueDate', 'notes'],
    numbers: ['amount'],
    required: ['person', 'amount', 'date'],
  },
  users: {
    fields: ['username', 'name', 'role', 'active'],
    numbers: [],
    required: ['username', 'name'],
  },
};

function pick(col, body, existing) {
  const s = SCHEMAS[col];
  const out = {};
  for (const f of s.fields) {
    if (!(f in body)) continue;
    let v = body[f];
    if (s.numbers.includes(f)) v = v === '' || v == null ? null : Number(v);
    if (s.numbers.includes(f) && v != null && !Number.isFinite(v)) fail(400, `${f} must be a number`);
    if (typeof v === 'string') v = v.trim();
    out[f] = v;
  }
  const merged = { ...(existing || {}), ...out };
  for (const f of s.required) if (merged[f] === '' || merged[f] == null) fail(400, `${f} is required`);
  return out;
}

// ---------------------------------------------------------------- business rules

/** Keep each car's status in line with its rentals and open maintenance jobs. */
function syncCar(carId) {
  const car = find('cars', carId);
  if (!car) return;
  if (D.rentals.some((r) => r.carId === carId && r.status === 'active')) car.status = 'rented';
  else if (D.maintenance.some((m) => m.carId === carId && m.status === 'in_progress')) car.status = 'maintenance';
  else if (!car.status || car.status === 'rented' || car.status === 'maintenance') car.status = 'available';
}

function checkRental(r, selfId) {
  const car = mustFind('cars', r.carId, 'Car');
  const customer = mustFind('customers', r.customerId, 'Customer');
  if (customer.blacklisted) fail(400, `${customer.name} is blacklisted`);
  const end = bookingEnd(r);
  if (!r.openEnded && !(new Date(end) > new Date(r.startDate))) fail(400, 'Return date must be after pick-up date');
  if (car.status === 'out_of_service') fail(400, `${car.plate} is out of service`);
  for (const span of rentalSegments(r)) {
    const clash = carClash(D.rentals, span.carId, span.from, span.to || end, selfId);
    if (clash) fail(409, `${find('cars', span.carId)?.plate || car.plate} is already booked in that period (${clash.number})`);
  }
}

function rentalInvoiceItems(r) {
  const car = find('cars', r.carId) || {};
  const t = rentalTotals(r, 0, D.settings.graceHours);
  const end = r.returnDate || r.endDate;
  const span = r.openEnded && !r.returnDate
    ? `${displayDate(r.startDate)} → open return`
    : `${displayDate(r.startDate)} → ${displayDate(end)}`;
  const switched = (r.switches || []).map((s) => {
    const from = find('cars', s.fromCarId) || {};
    const to = find('cars', s.toCarId) || {};
    const label = (c) => `${c.make || ''} ${c.model || ''} (${c.plate || ''})`.replace(/\s+/g, ' ').trim();
    return `${label(from)} to ${label(to)}`;
  });
  const vehicle = `Car rental – ${car.make || ''} ${car.model || ''} (${car.plate || ''}) · ${span}${switched.length ? ` · switched from ${switched.join(', then ')}` : ''}`;
  const items = r.rateMode === 'monthly'
    ? [{ description: `${vehicle} · per month`, qty: t.months, unitPrice: +r.monthlyRate || 0 }]
    : [{ description: vehicle, qty: t.days, unitPrice: +r.dailyRate || 0 }];
  for (const e of r.extras || []) items.push({ description: e.name + (e.perDay ? ' (per day)' : ''), qty: e.perDay ? t.days : 1, unitPrice: +e.price || 0 });
  if (t.kmCharge > 0) items.push({ description: `Extra mileage (${t.extraKm} km over limit)`, qty: t.extraKm, unitPrice: +r.extraKmRate || 0 });
  for (const c of r.extraCharges || []) items.push({ description: c.description || 'Extra charge', qty: 1, unitPrice: +c.amount || 0 });
  return items;
}

/** The balance of a rental with a return date is due that day, not on the day the invoice was written. */
function rentalDueDate(r) {
  if (!r) return null;
  if (r.status === 'completed' && r.returnDate) return r.returnDate.slice(0, 10);
  if (r.openEnded || !r.endDate || String(r.endDate).startsWith('9999')) return null;
  return r.endDate.slice(0, 10);
}

/** Create the rental's invoice, or refresh its lines (keeping payments) if it already has one. */
function upsertRentalInvoice(r) {
  let inv = r.invoiceId && find('invoices', r.invoiceId);
  const agreedDue = rentalDueDate(r);
  if (inv && inv.status !== 'void') {
    // The bill follows the rental: a changed customer or car moves the invoice with it.
    Object.assign(inv, { customerId: r.customerId, carId: r.carId, items: rentalInvoiceItems(r), discount: +r.discount || 0, discountRate: null, updatedAt: now() });
    if (agreedDue) inv.dueDate = agreedDue;
    return inv;
  }
  // A return invoice is dated on the return day, so revenue lands in the right month even if entered late
  const date = r.returnDate ? r.returnDate.slice(0, 10) : today();
  const due = new Date((agreedDue || date) + 'T00:00');
  if (!agreedDue) due.setDate(due.getDate() + (+D.settings.invoiceDueDays || 0));
  inv = {
    id: db.id(), number: db.nextNumber('invoice', D.settings.invoicePrefix), status: 'issued',
    customerId: r.customerId, carId: r.carId, rentalId: r.id, date, dueDate: localDate(due),
    items: rentalInvoiceItems(r), discount: +r.discount || 0, taxRate: +D.settings.taxRate || 0,
    applyVat: D.settings.vatDefault !== false,
    payments: [], notes: '', createdAt: now(),
  };
  D.invoices.push(inv);
  r.invoiceId = inv.id;
  return inv;
}

/**
 * The pre-paid amount is money already received, so it is revenue now.
 * A reservation is invoiced for that amount only. Once the car is out, the invoice
 * is the rental bill or the pre-paid amount, whichever is higher, and the pre-payment is recorded.
 */
function prepaidRecognized(r) {
  const inv = r.invoiceId && find('invoices', r.invoiceId);
  if (!inv || inv.status === 'void') return false;
  const plan = prepaidPlan(r, inv.applyVat === false ? 0 : +inv.taxRate || 0, D.settings.graceHours);
  if (!plan || plan.whole || !(plan.amount > 0.004)) return invoiceTotals(inv).total > 0.004;
  const rate = inv.applyVat === false ? 0 : +inv.taxRate || 0;
  const net = rate ? round2(plan.amount / (1 + rate / 100)) : round2(plan.amount);
  const paid = (inv.payments || []).filter((p) => p.reference === 'Pre-paid').reduce((s, p) => s + (+p.amount || 0), 0);
  return invoiceTotals(inv).taxable + 0.004 >= net && paid + 0.004 >= plan.amount;
}

function billPrepaid(r) {
  if (!r?.prepaid || r.status === 'cancelled') return null;
  const plan = prepaidPlan(r, D.settings.vatDefault === false ? 0 : +D.settings.taxRate || 0, D.settings.graceHours);
  const figured = plan && !plan.whole && plan.amount > 0.004;
  if (!figured && !(r.status === 'completed' || (r.status === 'active' && !r.openEnded))) return null;
  const inv = upsertRentalInvoice(r);
  if (figured && r.status === 'reserved') {
    inv.items = [];
    inv.discount = 0;
    inv.discountRate = null;
  }
  if (figured) {
    const rate = inv.applyVat === false ? 0 : +inv.taxRate || 0;
    const net = rate ? round2(plan.amount / (1 + rate / 100)) : round2(plan.amount);
    const taxable = invoiceTotals(inv).taxable;
    if (taxable + 0.004 < net) inv.items.push({ description: `Pre-paid · ${r.number}`, qty: 1, unitPrice: round2(net - taxable) });
  }
  settlePrepaid(inv, r);
  return inv;
}

/** One "Pre-paid" payment for the amount they actually handed over. Later top-ups keep their own reference. */
function settlePrepaid(inv, r) {
  const plan = prepaidPlan(r, inv.applyVat === false ? 0 : inv.taxRate, D.settings.graceHours);
  if (!plan) return;
  inv.payments ||= [];
  if (!plan.whole) {
    const autos = inv.payments.filter((p) => p.reference === 'Pre-paid');
    const sum = round2(autos.reduce((s, p) => s + (+p.amount || 0), 0));
    if (autos.length === 1 && Math.abs(sum - plan.amount) <= 0.004) return;
    const kept = autos[0];
    inv.payments = inv.payments.filter((p) => p.reference !== 'Pre-paid');
    if (plan.amount > 0.004) {
      inv.payments.push({
        id: kept?.id || db.id(), date: kept?.date || today(), amount: plan.amount,
        method: kept?.method || D.settings.paymentMethods?.[0] || 'Cash',
        reference: 'Pre-paid', receivedBy: kept?.receivedBy || null, createdAt: kept?.createdAt || now(),
        collectedBy: kept?.collectedBy || '', collectedAt: kept?.collectedAt || '', settledId: kept?.settledId || '',
      });
    }
    return;
  }
  if (!(r.status === 'completed' || (r.status === 'active' && !r.openEnded))) return;
  const due = invoiceTotals(inv).balance;
  if (!(due > 0.004)) return;
  inv.payments.push({
    id: db.id(), date: today(), amount: due, method: D.settings.paymentMethods?.[0] || 'Cash',
    reference: 'Pre-paid', receivedBy: null, createdAt: now(),
  });
}

function prepaidPaymentOff(r) {
  const inv = r.invoiceId && find('invoices', r.invoiceId);
  if (!inv || inv.status === 'void') return false;
  const plan = prepaidPlan(r, inv.applyVat === false ? 0 : +inv.taxRate || 0, D.settings.graceHours);
  if (!plan || plan.whole || !(plan.amount > 0.004)) return false;
  const autos = (inv.payments || []).filter((p) => p.reference === 'Pre-paid');
  const sum = autos.reduce((s, p) => s + (+p.amount || 0), 0);
  return autos.length !== 1 || Math.abs(sum - plan.amount) > 0.004;
}

// ---------------------------------------------------------------- odometer history

/** A local "YYYY-MM-DDTHH:mm" (or a date) as a UTC instant. A bare date today means now, otherwise midday. */
function instant(value) {
  if (!value) return now();
  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text === today() ? now() : new Date(`${text}T12:00`).toISOString();
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? now() : d.toISOString();
}

/**
 * Someone read the odometer. The car's mileage and the GPS base follow the reading,
 * and a history row is written with what it was for.
 */
function readOdometer(car, km, { at, source, refType, refId, note, user, force = false }) {
  if (!car || km === '' || km == null || !Number.isFinite(+km)) return;
  recordReading(car, +km, { force });
  db.logKm({ carId: car.id, at: instant(at), km: +km, source, refType, refId, note, createdBy: user?.name || null });
}

const SOURCE_LABEL = {
  checkout: 'pick-up', return: 'return', switch_in: 'switch (returned)', switch_out: 'switch (handed over)',
  maintenance: 'garage', expense: 'fuel / expense', manual: 'reading', gps: 'GPS', obd: 'OBD',
};
const atLabel = (iso) => `${displayDate(localDate(new Date(iso)))} ${localDateTime(new Date(iso)).slice(11)}`;

/** Odometer of a car at a past moment, read off its history. */
function odometerAt(carId, at) {
  const iso = instant(at);
  const rows = db.mileageAround(carId, iso);
  const car = find('cars', carId);
  const track = db.tracking.get(carId);
  // Nothing written after that moment yet: the car's current odometer closes the gap
  if (car?.mileage != null && !rows.some((r) => r.at > iso) && iso <= now()) rows.push({ at: track?.at && track.at > iso ? track.at : now(), km: +car.mileage, source: track ? 'gps' : 'current' });
  const hit = kmAt(rows, iso);
  if (!hit) return { km: null, note: 'No odometer readings for this car yet', address: '' };
  const part = (r) => r && `${atLabel(r.at)} · ${Math.round(r.km).toLocaleString('en-US')} km (${SOURCE_LABEL[r.source] || r.source})`;
  const note = hit.exact ? `Read at ${part(hit.before)}`
    : hit.before && hit.after ? `Estimated between ${part(hit.before)} and ${part(hit.after)}`
      : `Nearest reading ${part(hit.before || hit.after)}`;
  // The GPS position closest to that moment, when one was logged within 30 minutes
  const near = [hit.before, hit.after].filter((r) => r?.address && Math.abs(new Date(r.at) - new Date(iso)) <= 30 * 60e3)
    .sort((a, b) => Math.abs(new Date(a.at) - new Date(iso)) - Math.abs(new Date(b.at) - new Date(iso)))[0];
  return { km: hit.km, note, address: near?.address || '', lat: near?.lat ?? null, lng: near?.lng ?? null };
}

function applyMaintenanceToCar(m, user) {
  const car = find('cars', m.carId);
  db.unlogKm('maintenance', m.id);
  // A scheduled job's odometer is a plan. Once the car is at the garage it is a reading.
  if (car && m.status !== 'scheduled' && m.mileage) {
    readOdometer(car, m.mileage, { at: m.date, source: 'maintenance', refType: 'maintenance', refId: m.id, note: m.description || m.type, user });
  }
  if (!car || m.status !== 'completed') return;
  if (m.nextServiceKm) car.nextServiceKm = m.nextServiceKm;
  if (m.nextServiceDate) car.nextServiceDate = m.nextServiceDate;
}

// ---------------------------------------------------------------- traffic fines

/** Who had the car when the fine was issued, and the odometer at that moment. */
function placeFine(fine) {
  const rental = rentalAt(D.rentals, fine.carId, fine.at, rentalSegments);
  fine.rentalId = rental?.id || null;
  fine.customerId = rental?.customerId || null;
  const odo = odometerAt(fine.carId, fine.at);
  fine.km = odo.km;
  fine.kmNote = odo.note;
  if (!fine.location && odo.address) fine.location = odo.address;
}

const fineLabel = (fine) => `Traffic fine – ${fine.violation || 'violation'} on ${displayDate(fine.at)} ${String(fine.at).slice(11, 16)}${fine.reference ? ` (ref. ${fine.reference})` : ''}`;

function refreshRentalBill(r) {
  if (r.prepaid && r.status !== 'cancelled') billPrepaid(r);
  else if (r.invoiceId) upsertRentalInvoice(r);
  attachDamagePayments(r);
}

/** The rental that had this car at that moment, including the exact return minute. */
function rentalForDamage(carId, at) {
  const hit = rentalAt(D.rentals, carId, at, rentalSegments);
  if (hit) return hit;
  const t = new Date(at).getTime();
  if (Number.isNaN(t)) return null;
  for (const r of D.rentals) {
    if (r.status !== 'active' && r.status !== 'completed') continue;
    for (const s of rentalSegments(r)) {
      if (s.carId !== carId) continue;
      const from = new Date(s.from).getTime();
      const to = r.status === 'active' && s.current ? Infinity : new Date(s.to).getTime();
      if (from <= t && t <= to) return r;
    }
  }
  return null;
}

const damageLabel = (d) => `Damage – ${d.description || 'car damage'}`;

/** Cash the customer handed over. With VAT the invoice line is the net, so the bill rises by exactly that cash. */
function damageNet(amount, rate) {
  const gross = round2(amount);
  return rate > 0 ? round2(gross / (1 + rate / 100)) : gross;
}

function damageRate(r) {
  const inv = r?.invoiceId && find('invoices', r.invoiceId);
  if (inv && inv.status !== 'void') return inv.applyVat === false ? 0 : +inv.taxRate || 0;
  return D.settings.vatDefault === false ? 0 : +D.settings.taxRate || 0;
}

function ensureDamageCharge(r, d) {
  r.extraCharges ||= [];
  const amount = damageNet(d.amount, damageRate(r));
  let charge = r.extraCharges.find((c) => c.damageId === d.id);
  if (!charge) {
    charge = { id: db.id(), description: damageLabel(d), amount, damageId: d.id };
    r.extraCharges.push(charge);
  } else {
    charge.description = damageLabel(d);
    charge.amount = amount;
  }
}

function ensureDamagePayment(inv, d) {
  inv.payments ||= [];
  let payment = d.paymentId && inv.payments.find((p) => p.id === d.paymentId);
  if (!payment) {
    payment = {
      id: db.id(), date: d.paidOn || today(), amount: round2(d.amount), method: d.method || 'Cash',
      reference: damageLabel(d), receivedBy: d.receivedBy || null, createdAt: now(),
    };
    inv.payments.push(payment);
  } else {
    payment.date = d.paidOn || payment.date;
    payment.amount = round2(d.amount);
    payment.method = d.method || payment.method;
    payment.reference = damageLabel(d);
  }
  d.paymentId = payment.id;
}

/** Record the cash on the rental invoice once that invoice exists. */
function attachDamagePayments(r) {
  if (!r) return;
  const inv = r.invoiceId && find('invoices', r.invoiceId);
  if (!inv || inv.status === 'void') return;
  for (const d of D.damages || []) {
    if (d.rentalId === r.id) ensureDamagePayment(inv, d);
  }
}

/** Take this damage payment off the rental or the outside invoice, without putting it back. */
function pullDamage(d) {
  const r = d.rentalId && find('rentals', d.rentalId);
  const ownInvoice = d.invoiceId && find('invoices', d.invoiceId);
  d.rentalId = null;
  if (ownInvoice && !ownInvoice.rentalId) D.invoices = D.invoices.filter((i) => i.id !== ownInvoice.id);
  d.invoiceId = null;
  if (!r) { d.paymentId = null; return; }
  r.extraCharges = (r.extraCharges || []).filter((c) => c.damageId !== d.id);
  const inv = r.invoiceId && find('invoices', r.invoiceId);
  if (inv && d.paymentId) inv.payments = (inv.payments || []).filter((p) => p.id !== d.paymentId);
  d.paymentId = null;
  refreshRentalBill(r);
}

/** A person who was not renting the car. Reuse them when the phone matches; otherwise keep the name on its own record. */
function outsideCustomer(d, user) {
  const name = String(d.payerName || '').trim();
  if (!name) fail(400, 'Enter the name of the person who paid');
  let phone = '';
  if (String(d.payerPhone || '').trim()) {
    try { phone = normalizePhone(d.payerPhone, D.settings.phoneCountry).phone; }
    catch (e) { fail(400, e.message); }
    d.payerPhone = phone;
    const existing = D.customers.find((c) => c.phone === phone);
    if (existing) return existing;
  }
  const current = d.customerId && find('customers', d.customerId);
  const usedElsewhere = current && (D.rentals.some((r) => r.customerId === current.id) || D.invoices.some((i) => i.customerId === current.id && i.id !== d.invoiceId));
  if (current && !usedElsewhere) {
    current.name = name;
    if (phone) current.phone = phone;
    return current;
  }
  const customer = {
    id: db.id(), type: 'individual', name, companyName: '', phone, phoneCountry: D.settings.phoneCountry,
    email: '', idNumber: '', nationality: '', dateOfBirth: '', licenseNumber: '', licenseExpiry: '', address: '',
    blacklisted: false, notes: '', createdAt: now(), createdBy: user?.name || null,
  };
  D.customers.push(customer);
  return customer;
}

/** Someone from outside paid for the damage. Their own invoice is the bill, already paid. */
function applyOutsideDamage(d, user) {
  if (d.rentalId) pullDamage(d);
  d.outside = true;
  d.rentalId = null;
  const previousId = d.customerId;
  const customer = outsideCustomer(d, user);
  if (previousId && previousId !== customer.id) {
    const previous = find('customers', previousId);
    const unused = previous && !D.rentals.some((r) => r.customerId === previous.id) && !D.invoices.some((i) => i.customerId === previous.id && i.id !== d.invoiceId);
    if (unused) D.customers = D.customers.filter((c) => c.id !== previous.id);
  }
  d.customerId = customer.id;
  const rate = D.settings.vatDefault === false ? 0 : +D.settings.taxRate || 0;
  const net = damageNet(d.amount, rate);
  const description = `${damageLabel(d)} · paid by ${d.payerName}`;
  let inv = d.invoiceId && find('invoices', d.invoiceId);
  if (!inv || inv.status === 'void' || inv.rentalId) {
    inv = {
      id: db.id(), number: db.nextNumber('invoice', D.settings.invoicePrefix), status: 'issued',
      customerId: customer.id, carId: d.carId, rentalId: null, date: d.paidOn, dueDate: d.paidOn,
      items: [{ description, qty: 1, unitPrice: net }], discount: 0, taxRate: rate,
      applyVat: D.settings.vatDefault !== false, payments: [], notes: `Paid by ${d.payerName}`, createdAt: now(),
    };
    D.invoices.push(inv);
    d.invoiceId = inv.id;
    d.paymentId = null;
  } else {
    Object.assign(inv, {
      customerId: customer.id, carId: d.carId, date: d.paidOn, dueDate: d.paidOn, updatedAt: now(),
      items: [{ description, qty: 1, unitPrice: net }], notes: `Paid by ${d.payerName}`,
    });
  }
  ensureDamagePayment(inv, d);
}

/** Put the damage on the customer's bill and record the money they already paid. */
function applyDamage(d, user) {
  if (d.outside) return applyOutsideDamage(d, user);
  if (d.invoiceId) pullDamage(d);
  const rental = rentalForDamage(d.carId, d.at);
  if (!rental) fail(400, 'The car was not out with a customer at that time, so there is nobody to take the money from');
  if (rental.status === 'cancelled') fail(400, `${rental.number} is cancelled`);
  const inv = rental.invoiceId && find('invoices', rental.invoiceId);
  if (inv && inv.status === 'void') fail(400, `The invoice of ${rental.number} is void`);
  if (d.rentalId && d.rentalId !== rental.id) pullDamage(d);
  d.rentalId = rental.id;
  d.customerId = rental.customerId;
  d.payerName = '';
  d.payerPhone = '';
  ensureDamageCharge(rental, d);
  rental.updatedAt = now();
  refreshRentalBill(rental);
}

/** Take a fine off the customer's rental bill. */
function unchargeFine(fine) {
  const r = fine.rentalId && find('rentals', fine.rentalId);
  if (r) {
    r.extraCharges = (r.extraCharges || []).filter((c) => c.fineId !== fine.id);
    refreshRentalBill(r);
  }
  fine.chargedAmount = null;
}

function paidExpense(fine) {
  return fine.expenseId ? find('expenses', fine.expenseId) : null;
}

const SAFE_FILE = /^[\w-]+\.(pdf|jpg|png|webp)$/;
const customerView = (customer) => {
  if (!customer.idDocument) return { ...customer, idDocument: null };
  const { name, type, size } = customer.idDocument;
  return { ...customer, idDocument: { name, type, size } };
};
const documentView = ({ storedName, filePath, ...doc }) => doc;

function removeUpload(storedName) {
  if (storedName && SAFE_FILE.test(storedName)) fs.rmSync(path.join(UPLOADS, storedName), { force: true });
}
function writeUpload(parsed, ext) {
  const storedName = `${db.id()}${ext}`;
  if (!SAFE_FILE.test(storedName)) fail(400, 'Invalid file name');
  fs.writeFileSync(path.join(UPLOADS, storedName), Buffer.from(parsed.data, 'base64'));
  return storedName;
}
function storeCustomerId(incoming, existing) {
  if (incoming == null) {
    removeUpload(existing?.storedName);
    return null;
  }
  if (!incoming.data && existing && incoming.name === existing.name && incoming.type === existing.type) return existing;
  let parsed;
  try { parsed = validateIdDocument(incoming); } catch (e) { fail(400, e.message); }
  const ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'application/pdf': '.pdf' }[parsed.type];
  const storedName = writeUpload(parsed, ext);
  if (existing?.storedName && existing.storedName !== storedName) removeUpload(existing.storedName);
  return { name: parsed.name, type: parsed.type, size: parsed.size, storedName, filePath: `uploads/${storedName}` };
}
function saveAgencyFile(file) {
  let parsed;
  try { parsed = validateAgencyFile(file); } catch (e) { fail(400, e.message); }
  const storedName = writeUpload(parsed, parsed.ext);
  return { fileName: parsed.name, mime: parsed.type, size: parsed.size, storedName, filePath: `uploads/${storedName}` };
}

// ---------------------------------------------------------------- staff who pay for the company

/** "Paid by" is empty (the company) or one of the staff in the settings. An old name already on the record may stay. */
function checkPaidBy(row, existing) {
  if (!('paidBy' in row)) return;
  row.paidBy = String(row.paidBy || '').trim();
  if (row.paidBy && row.paidBy !== existing?.paidBy && !staffMember(D.settings, row.paidBy)) fail(400, `${row.paidBy} is not in the staff list (Settings → Extras & lists)`);
}

/**
 * "Collected by" on a payment: empty (taken at the office) or a staff member, with the local date and time he took
 * the money from the customer. That time is kept apart from when the payment was entered (createdAt).
 */
function collectedFields(body, existing) {
  if (!('collectedBy' in body) && !('collectedAt' in body)) return existing ? {} : { collectedBy: '', collectedAt: '' };
  const holder = { paidBy: 'collectedBy' in body ? body.collectedBy : existing?.collectedBy };
  checkPaidBy(holder, existing ? { paidBy: existing.collectedBy } : null);
  const collectedBy = holder.paidBy;
  if (!collectedBy) return { collectedBy: '', collectedAt: '' };
  const collectedAt = String(('collectedAt' in body ? body.collectedAt : existing?.collectedAt) || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(collectedAt) || Number.isNaN(new Date(collectedAt).getTime())) fail(400, `Enter the date and time ${collectedBy} collected the money`);
  return { collectedBy, collectedAt };
}

const hooks = {
  cars: {
    validate(row, id) {
      if (row.plate && D.cars.some((c) => c.id !== id && c.plate.toLowerCase() === row.plate.toLowerCase())) fail(409, `Plate ${row.plate} already exists`);
      if (row.status && !['available', 'out_of_service', 'rented', 'maintenance'].includes(row.status)) fail(400, 'Invalid status');
    },
    before(row, existing) {
      // rented / maintenance are derived – only available & out_of_service may be set by hand
      if (row.status === 'rented' || row.status === 'maintenance') delete row.status;
      if (existing && row.status === 'out_of_service' && existing.status === 'rented') fail(400, 'Car is currently rented');
    },
    after(row, before, user) {
      // Typing a new odometer on the car is a correction, so it may go down as well as up
      const typed = row.mileage != null && row.mileage !== '' && (!before || +before.mileage !== +row.mileage);
      if (typed) readOdometer(row, row.mileage, { source: 'manual', refType: 'car', refId: row.id, note: before ? 'Corrected on the car' : 'Added to the fleet', user, force: true });
      syncCar(row.id);
    },
    canDelete(row) {
      if (D.rentals.some((r) => r.carId === row.id)) fail(400, 'Car has rental history – mark it out of service instead');
      if ((D.fines || []).some((f) => f.carId === row.id)) fail(400, 'Car has traffic fines – mark it out of service instead');
      if ((D.damages || []).some((d) => d.carId === row.id)) fail(400, 'Car has damage payments – mark it out of service instead');
    },
    afterDelete: (row) => db.forgetCar(row.id),
  },
  customers: {
    before(row, existing) {
      if (!existing || 'phone' in row || 'phoneCountry' in row) {
        try { Object.assign(row, normalizePhone(row.phone ?? existing?.phone, row.phoneCountry || existing?.phoneCountry || D.settings.phoneCountry)); }
        catch (e) { fail(400, e.message); }
      }
      if ('idDocument' in row) row.idDocument = storeCustomerId(row.idDocument, existing?.idDocument);
      if ('account' in row) row.account = row.account === true || row.account === 'true' || row.account === 1;
    },
    afterDelete(row) { removeUpload(row.idDocument?.storedName); },
    canDelete(row) {
      if (D.rentals.some((r) => r.customerId === row.id) || D.invoices.some((i) => i.customerId === row.id)) fail(400, 'Customer has rentals or invoices and cannot be deleted');
    },
  },
  rentals: {
    before(row, existing) {
      if (existing && !isBlocking(existing)) fail(400, 'Only reserved or active rentals can be edited');
      if (existing && existing.status === 'active' && row.carId && row.carId !== existing.carId) fail(400, 'Return the car before switching vehicles');
      if (!('openEnded' in row) && existing) row.openEnded = !!existing.openEnded;
      else row.openEnded = !!row.openEnded;
      if (!('prepaid' in row) && existing) row.prepaid = !!existing.prepaid;
      else row.prepaid = !!row.prepaid;
      if (!row.prepaid) {
        row.prepaidCount = null;
        row.prepaidUnit = null;
        row.prepaidAmount = null;
      } else {
        const amount = 'prepaidAmount' in row ? row.prepaidAmount : existing?.prepaidAmount;
        if (amount != null && amount < 0) fail(400, 'Pre-paid amount cannot be negative');
        row.prepaidAmount = amount ?? null;
        const count = 'prepaidCount' in row ? row.prepaidCount : existing?.prepaidCount;
        if (count != null && !(Number.isInteger(count) && count > 0)) fail(400, 'Pre-paid period must be a whole number of 1 or more');
        const unit = row.prepaidUnit ?? existing?.prepaidUnit;
        if (unit && unit !== 'days' && unit !== 'months') fail(400, 'Pre-paid period must be in days or months');
        row.prepaidCount = count ?? null;
        row.prepaidUnit = count == null ? null : unit || ((row.rateMode || existing?.rateMode) === 'monthly' ? 'months' : 'days');
      }
      if (row.openEnded) {
        row.endDate = OPEN_RETURN;
      } else if (!row.endDate && !existing?.endDate) fail(400, 'Return date is required');
      else if (!row.endDate && existing && !row.openEnded && existing.openEnded) fail(400, 'Return date is required');
      const merged = { ...existing, ...row };
      checkRental(merged, existing?.id);
      if (row.rateMode != null && row.rateMode !== 'daily' && row.rateMode !== 'monthly') fail(400, 'Choose a daily or monthly rate');
      if (!existing) row.rateMode = row.rateMode === 'monthly' ? 'monthly' : 'daily';
      const mode = row.rateMode || existing?.rateMode || 'daily';
      if (mode === 'monthly') {
        if (!existing && row.monthlyRate == null) row.monthlyRate = find('cars', row.carId)?.monthlyRate || 0;
        if ((row.monthlyRate ?? existing?.monthlyRate) == null) fail(400, 'Monthly rate is required');
      }
      if (!existing) {
        Object.assign(row, { number: db.nextNumber('rental', D.settings.rentalPrefix), status: 'reserved', extras: row.extras || [], extraCharges: [] });
        if (row.dailyRate == null) row.dailyRate = find('cars', row.carId).dailyRate || 0;
      }
    },
    after(row) {
      if (row.prepaid && row.status !== 'cancelled') billPrepaid(row);
      else if (row.invoiceId) upsertRentalInvoice(row);
      syncCar(row.carId);
    },
    canDelete(row) {
      if (isBlocking(row) && row.status === 'active') fail(400, 'Car is out – return or cancel it first');
      if (row.invoiceId && find('invoices', row.invoiceId)) fail(400, 'Rental has an invoice – void the invoice and cancel the rental instead');
    },
  },
  invoices: {
    before(row, existing) {
      if (existing?.status === 'void') fail(400, 'Invoice is void');
      if ('applyVat' in row && typeof row.applyVat !== 'boolean') fail(400, 'VAT selection must be true or false');
      if (!existing && row.applyVat == null) row.applyVat = D.settings.vatDefault !== false;
      if (!existing || (row.applyVat === true && existing.applyVat === false)) row.taxRate = +D.settings.taxRate || 0;
      const rate = row.discountRate ?? existing?.discountRate;
      if (rate != null && (rate < 0 || rate > 100)) fail(400, 'Discount percentage must be between 0 and 100');
      if (!existing && row.discountRate == null) row.discountRate = 0;
      if (row.items) row.items = row.items.filter((i) => i.description || +i.unitPrice).map((i) => ({ description: String(i.description || ''), qty: +i.qty || 0, unitPrice: +i.unitPrice || 0 }));
      mustFind('customers', row.customerId || existing.customerId, 'Customer');
      if (!existing) Object.assign(row, { number: db.nextNumber('invoice', D.settings.invoicePrefix), status: 'issued', payments: [], items: row.items || [] });
    },
    canDelete(row) {
      if ((row.payments || []).length) fail(400, 'Invoice has payments – void it instead');
      const r = row.rentalId && find('rentals', row.rentalId);
      if (r) r.invoiceId = null;
    },
  },
  maintenance: {
    before(row, existing) {
      const merged = { ...existing, ...row };
      mustFind('cars', merged.carId, 'Car');
      merged.status ||= 'scheduled';
      row.status = merged.status;
      if (!existing || 'currency' in row) {
        if (row.currency && row.currency !== 'USD' && row.currency !== 'LBP') fail(400, 'Cost currency must be US$ or L.L');
        row.currency = row.currency === 'LBP' ? 'LBP' : 'USD';
      }
      if (!['scheduled', 'in_progress', 'completed'].includes(merged.status)) fail(400, 'Invalid status');
      if (merged.status === 'in_progress' && D.rentals.some((r) => r.carId === merged.carId && r.status === 'active')) fail(400, 'Car is currently rented – return it before starting maintenance');
      checkPaidBy(row, existing);
    },
    after(row, existing, user) {
      applyMaintenanceToCar(row, user);
      syncCar(row.carId);
      if (existing && existing.carId !== row.carId) syncCar(existing.carId);
    },
    afterDelete: (row) => { db.unlogKm('maintenance', row.id); syncCar(row.carId); },
  },
  expenses: {
    before(row, existing) {
      if (!existing || 'currency' in row) {
        if (row.currency && row.currency !== 'USD' && row.currency !== 'LBP') fail(400, 'Cost currency must be US$ or L.L');
        row.currency = row.currency === 'LBP' ? 'LBP' : 'USD';
      }
      if (row.carId === '') row.carId = null;
      if (row.mileage != null && row.mileage < 0) fail(400, 'Odometer cannot be negative');
      checkPaidBy(row, existing);
    },
    after(row, before, user) {
      db.unlogKm('expense', row.id);
      const car = row.carId && find('cars', row.carId);
      if (car && row.mileage != null) readOdometer(car, row.mileage, { at: row.date, source: 'expense', refType: 'expense', refId: row.id, note: [row.category, row.description].filter(Boolean).join(' · '), user });
    },
    afterDelete(row) {
      db.unlogKm('expense', row.id);
      for (const fine of D.fines || []) if (fine.expenseId === row.id) { fine.expenseId = null; fine.paidOn = ''; }
    },
  },
  fines: {
    before(row, existing) {
      const merged = { ...existing, ...row };
      mustFind('cars', merged.carId, 'Car');
      if (Number.isNaN(new Date(merged.at).getTime()) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(merged.at))) fail(400, 'Enter the date and time of the offence');
      if (!(merged.amount >= 0)) fail(400, 'Fine amount cannot be negative');
      if (!existing || 'currency' in row) row.currency = row.currency === 'LBP' ? 'LBP' : 'USD';
      if (existing && existing.chargedAmount != null && (row.carId && row.carId !== existing.carId || row.at && row.at !== existing.at)) {
        fail(400, 'This fine is on the customer’s bill. Remove it from the bill before changing the car or the time.');
      }
      if (existing && existing.expenseId && 'amount' in row && +row.amount !== +existing.amount) fail(400, 'This fine is marked paid. Mark it unpaid before changing the amount.');
    },
    after(row, before) {
      if (!before || before.carId !== row.carId || before.at !== row.at || row.km == null) placeFine(row);
      if (before && row.chargedAmount != null && +before.amount !== +row.amount && row.currency === (before.currency || 'USD')) {
        // Keep the customer's charge in line with the corrected ticket
        const r = row.rentalId && find('rentals', row.rentalId);
        const charge = r && (r.extraCharges || []).find((c) => c.fineId === row.id);
        if (charge && +charge.amount === +row.chargedAmount) { charge.amount = +row.amount; row.chargedAmount = +row.amount; refreshRentalBill(r); }
      }
    },
    afterDelete(row) {
      if (row.chargedAmount != null) unchargeFine(row);
      const exp = paidExpense(row);
      if (exp) { D.expenses = D.expenses.filter((e) => e.id !== exp.id); db.unlogKm('expense', exp.id); }
    },
  },
  damages: {
    before(row, existing) {
      const merged = { ...existing, ...row };
      mustFind('cars', merged.carId, 'Car');
      if (Number.isNaN(new Date(merged.at).getTime()) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(String(merged.at))) fail(400, 'Enter when the damage happened');
      if (!(merged.amount > 0)) fail(400, 'Enter the money the customer paid');
      if (!String(merged.description || '').trim()) fail(400, 'Say what was damaged');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(merged.paidOn || ''))) fail(400, 'Paid on must be a date');
      const outside = 'outside' in row ? !!row.outside : !!existing?.outside;
      row.outside = outside;
      if (outside) {
        const name = String(row.payerName ?? existing?.payerName ?? '').trim();
        if (!name) fail(400, 'Enter the name of the person who paid');
        row.payerName = name;
        row.payerPhone = String(row.payerPhone ?? existing?.payerPhone ?? '').trim();
      } else {
        row.payerName = '';
        row.payerPhone = '';
        const rental = rentalForDamage(merged.carId, merged.at);
        if (!rental) fail(400, 'The car was not out with a customer at that time, so there is nobody to take the money from');
        const inv = rental.invoiceId && find('invoices', rental.invoiceId);
        if (inv && inv.status === 'void') fail(400, `The invoice of ${rental.number} is void`);
      }
      row.method = merged.method || D.settings.paymentMethods?.[0] || 'Cash';
    },
    after(row, before, user) {
      if (!before) row.receivedBy = user.name;
      applyDamage(row, user);
    },
    afterDelete(row) { pullDamage(row); },
  },
  vendors: {
    canDelete(row) {
      if (D.payables.some((p) => p.vendorId === row.id)) fail(400, 'This vendor still has amounts owed. Clear those first.');
    },
  },
  payables: {
    before(row, existing) {
      const amount = row.amount ?? existing?.amount;
      if (!(amount > 0)) fail(400, 'Amount must be positive');
      if (row.vendorId === '') row.vendorId = null;
      if (row.vendorId) mustFind('vendors', row.vendorId, 'Vendor');
      const paid = existing ? payableBalance(existing).paid : 0;
      if (existing && round2(amount) + 0.004 < paid) fail(400, 'Amount is less than what is already paid');
    },
  },
  users: {
    validate(row, id) {
      if (row.username && D.users.some((u) => u.id !== id && u.username.toLowerCase() === row.username.toLowerCase())) fail(409, 'Username already taken');
      if (row.role && !['admin', 'staff'].includes(row.role)) fail(400, 'Invalid role');
    },
    before(row, existing, body, user) {
      if (body.password) {
        if (String(body.password).length < 6) fail(400, 'Password must be at least 6 characters');
        row.passwordHash = hashPassword(body.password);
        row.mustChangePassword = false;
      } else if (!existing) fail(400, 'Password is required');
      if (existing?.id === user.id && (row.active === false || row.role === 'staff')) fail(400, "You can't demote or disable your own account");
      if (!existing) { row.role ||= 'staff'; row.active ??= true; }
    },
    canDelete(row, user) {
      if (row.id === user.id) fail(400, "You can't delete your own account");
      D.sessions = D.sessions.filter((s) => s.userId !== row.id);
    },
  },
};

const ADMIN_ONLY = new Set(['users']);

// ---------------------------------------------------------------- routes

const routes = [];
const route = (method, pattern, handler, opts = {}) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
  routes.push({ method, re, keys, handler, ...opts });
};

route('POST', '/api/login', ({ body, req }) => {
  const ip = req.socket.remoteAddress;
  const rec = throttleLogin(ip);
  const user = D.users.find((u) => u.username.toLowerCase() === String(body.username || '').toLowerCase());
  if (!user || user.active === false || !verifyPassword(body.password, user.passwordHash)) {
    rec.count++;
    if (rec.count >= 8) { rec.until = Date.now() + 5 * 60e3; rec.count = 0; }
    loginAttempts.set(ip, rec);
    fail(401, 'Wrong username or password');
  }
  loginAttempts.delete(ip);
  const token = crypto.randomBytes(32).toString('hex');
  D.sessions = D.sessions.filter((s) => new Date(s.expiresAt) > new Date());
  D.sessions.push({ token, userId: user.id, expiresAt: new Date(Date.now() + SESSION_DAYS * 864e5).toISOString() });
  user.lastLoginAt = now();
  db.save();
  return { token, user: publicUser(user) };
}, { public: true });

route('POST', '/api/logout', ({ req }) => {
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  D.sessions = D.sessions.filter((s) => s.token !== token);
  db.save();
  return { ok: true };
});

route('POST', '/api/me/password', ({ body, user }) => {
  if (!verifyPassword(body.current, user.passwordHash)) fail(400, 'Current password is wrong');
  if (String(body.password || '').length < 6) fail(400, 'New password must be at least 6 characters');
  user.passwordHash = hashPassword(body.password);
  user.mustChangePassword = false;
  db.save();
  return { ok: true };
});

/** The SOFTRASYS login lives in the .env file on this PC, never in the database (so never in a backup). */
const softrasysLogin = () => ({ username: process.env.SOFTRASYS_USERNAME || '', password: process.env.SOFTRASYS_PASSWORD || '' });

/** Settings as the UI sees them: the SOFTRASYS password never leaves the server. */
function settingsView() {
  const { softrasysPassword, softrasysUsername, softrasysCursor, softrasysNoAutoLink, ...rest } = D.settings;
  const login = softrasysLogin();
  return { ...rest, softrasysUsername: login.username, softrasysPasswordSet: !!login.password };
}

/** Live GPS state of every tracked car, without the bookkeeping fields. */
function trackingView() {
  const out = {};
  for (const [carId, s] of db.tracking) {
    out[carId] = {
      vehicleId: s.vehicleId, linkedBy: s.linkedBy, at: s.at, lat: s.lat, lng: s.lng, speed: s.speed, heading: s.heading,
      address: s.address, engineOn: !!s.engineOn, driver: s.driver || '', km: s.km, obd: s.obdKm != null,
      gpsKmSinceReading: s.obdKm != null ? null : round2(s.gpsKm || 0), lastReadingKm: s.baseKm, lastReadingAt: s.baseAt,
    };
  }
  return out;
}

function trackerStatus(user) {
  const s = D.settings;
  return {
    enabled: !!s.softrasysEnabled, lastSync: s.softrasysLastSync, lastError: s.softrasysLastError, linked: db.tracking.size,
    ...(user?.role === 'admin' ? {
      unmatched: [...unmatched.values()].map((r) => ({ vehicleId: r.vehicleId, plate: r.plate, alias: r.alias, driver: r.driver, at: r.at, address: r.address })),
    } : {}),
  };
}

/** Everything the UI needs in one round-trip. */
route('GET', '/api/bootstrap', ({ user }) => ({
  me: publicUser(user),
  settings: settingsView(),
  cars: D.cars, customers: D.customers.map(customerView), rentals: D.rentals, invoices: D.invoices,
  maintenance: D.maintenance, expenses: D.expenses, vendors: D.vendors, payables: D.payables, staffSettlements: D.staffSettlements,
  documents: D.documents.map(documentView), fines: D.fines, damages: D.damages,
  tracking: trackingView(), tracker: trackerStatus(user),
  users: D.users.map(publicUser),
}));

/** Staff who pay for the company out of the rental cash they hold. Only names. */
function checkStaffList(list) {
  if (!Array.isArray(list)) fail(400, 'Staff must be a list');
  const out = list.map((p) => ({ name: String(p?.name || '').trim() }));
  const names = new Set();
  for (const p of out) {
    if (!p.name) fail(400, 'Each staff member needs a name');
    if (names.has(p.name.toLowerCase())) fail(400, `${p.name} is listed twice`);
    names.add(p.name.toLowerCase());
  }
  // Records point at the name, so a name in use cannot disappear (or be renamed)
  for (const old of D.settings.staff || []) {
    if (out.some((p) => p.name === old.name)) continue;
    const used = D.expenses.some((e) => e.paidBy === old.name) || D.maintenance.some((m) => m.paidBy === old.name) || D.documents.some((d) => d.paidBy === old.name)
      || D.invoices.some((i) => (i.payments || []).some((p) => p.collectedBy === old.name)) || D.staffSettlements.some((st) => st.person === old.name);
    if (used) fail(400, `${old.name} has expenses or payments recorded, so the name cannot be removed or changed`);
  }
  return out;
}

route('PUT', '/api/settings', ({ body }) => {
  if ('taxRate' in body && (!Number.isFinite(+body.taxRate) || +body.taxRate < 0 || +body.taxRate > 100)) fail(400, 'VAT rate must be between 0 and 100');
  if ('vatDefault' in body && typeof body.vatDefault !== 'boolean') fail(400, 'Default VAT selection must be true or false');
  if ('phoneCountry' in body && !getCountries().includes(body.phoneCountry)) fail(400, 'Select a valid default phone country');
  if ('softrasysEnabled' in body && typeof body.softrasysEnabled !== 'boolean') fail(400, 'Tracking on/off must be true or false');
  const allowed = ['company', 'currency', 'taxRate', 'vatDefault', 'phoneCountry', 'graceHours', 'invoicePrefix', 'rentalPrefix', 'invoiceDueDays', 'invoiceFooter', 'contractTerms', 'carCategories', 'maintenanceTypes', 'expenseCategories', 'extrasCatalog', 'paymentMethods', 'fineTypes', 'softrasysEnabled', 'staff'];
  if ('staff' in body) body.staff = checkStaffList(body.staff);
  for (const k of allowed) if (k in body) D.settings[k] = body[k];
  for (const k of ['taxRate', 'graceHours', 'invoiceDueDays']) D.settings[k] = +D.settings[k] || 0;
  // An empty password field keeps the saved one. The login is written to .env, not the database.
  // New credentials start again from the live snapshot.
  const login = softrasysLogin();
  const username = 'softrasysUsername' in body ? String(body.softrasysUsername || '').trim() : login.username;
  const password = body.softrasysPassword ? String(body.softrasysPassword) : login.password;
  if (username !== login.username || password !== login.password) {
    try { saveEnv({ SOFTRASYS_USERNAME: username, SOFTRASYS_PASSWORD: password }); } catch (e) { fail(400, e.message); }
    D.settings.softrasysLastError = '';
    resetCursor();
  }
  db.save();
  return settingsView();
}, { admin: true });

// --- mileage

/** Odometer history of a car: every reading and GPS sample, newest first. */
route('GET', '/api/cars/:id/mileage', ({ params, query }) => {
  mustFind('cars', params.id, 'Car');
  const from = query.get('from') ? instant(query.get('from')) : undefined;
  const toText = query.get('to') || '';
  const to = toText ? instant(toText.length === 10 ? `${toText}T23:59` : toText) : undefined;
  return { rows: db.mileageRows(params.id, { from, to, limit: query.get('limit') || 500 }) };
});

/** Odometer and position of a car at a past moment (used for fines). */
route('GET', '/api/cars/:id/km-at', ({ params, query }) => {
  mustFind('cars', params.id, 'Car');
  const at = query.get('at');
  if (!at || Number.isNaN(new Date(at).getTime())) fail(400, 'Give a date and time');
  const rental = rentalAt(D.rentals, params.id, at, rentalSegments);
  return { ...odometerAt(params.id, at), rentalId: rental?.id || null, customerId: rental?.customerId || null };
});

/** A reading off the dashboard, at any time (e.g. a yard check). It re-bases the GPS count. */
route('POST', '/api/cars/:id/odometer', ({ params, body, user }) => {
  const car = mustFind('cars', params.id, 'Car');
  const km = Number(body.km);
  if (body.km === '' || body.km == null || !Number.isFinite(km) || km < 0) fail(400, 'Enter the odometer in km');
  const at = body.at || localDateTime(new Date());
  if (Number.isNaN(new Date(at).getTime())) fail(400, 'Reading time is invalid');
  if (new Date(at) > new Date(Date.now() + 5 * 60e3)) fail(400, 'Reading time is in the future');
  readOdometer(car, km, { at, source: 'manual', refType: 'car', refId: car.id, note: String(body.note || '').trim() || 'Odometer reading', user, force: !!body.correct });
  car.updatedAt = now();
  db.save();
  return { car, tracking: trackingView()[car.id] || null };
});

// --- GPS tracking (SOFTRASYS)

route('GET', '/api/tracking', ({ user }) => ({
  tracking: trackingView(), tracker: trackerStatus(user),
  mileage: Object.fromEntries(D.cars.map((c) => [c.id, c.mileage])),
}));

route('POST', '/api/tracking/sync', async ({ user }) => {
  let result;
  try { result = await syncTracker({ manual: true }); }
  catch (e) { fail(e.status || 502, e.message); }
  return { ...result, tracking: trackingView(), tracker: trackerStatus(user) };
}, { admin: true });

route('PUT', '/api/tracking/link', ({ body, user }) => {
  const car = mustFind('cars', body.carId, 'Car');
  const vehicleId = String(body.vehicleId || '').trim();
  if (!/^\d+$/.test(vehicleId)) fail(400, 'Enter the SOFTRASYS vehicle id (digits only)');
  const state = linkVehicle(car, vehicleId);
  if (state.km != null && state.km !== +car.mileage) car.mileage = state.km;
  db.save();
  return { tracking: trackingView(), tracker: trackerStatus(user) };
}, { admin: true });

route('DELETE', '/api/tracking/link/:carId', ({ params, user }) => {
  unlinkVehicle(mustFind('cars', params.carId, 'Car'));
  db.save();
  return { tracking: trackingView(), tracker: trackerStatus(user) };
}, { admin: true });

// --- traffic fines

/** Put the fine on the bill of the rental that had the car. */
route('POST', '/api/fines/:id/charge', ({ params, body }) => {
  const fine = mustFind('fines', params.id, 'Fine');
  if (fine.chargedAmount != null) fail(400, 'This fine is already on the customer’s bill');
  placeFine(fine);
  const r = fine.rentalId && find('rentals', fine.rentalId);
  if (!r) fail(400, 'The car was not out on a rental at that time, so there is no customer to charge');
  const inv = r.invoiceId && find('invoices', r.invoiceId);
  if (inv && inv.status === 'void') fail(400, `The invoice of ${r.number} is void`);
  const sameCurrency = (fine.currency || 'USD') === (D.settings.currency || 'USD');
  const amount = body.amount === '' || body.amount == null ? (sameCurrency ? +fine.amount : NaN) : round2(body.amount);
  if (!Number.isFinite(amount) || amount < 0) fail(400, `Enter the amount to charge in ${D.settings.currency || 'USD'}`);
  r.extraCharges = [...(r.extraCharges || []), { id: db.id(), description: fineLabel(fine), amount, fineId: fine.id }];
  r.updatedAt = now();
  fine.chargedAmount = amount;
  fine.updatedAt = now();
  // A returned rental already has its final bill, so it is updated now. A rental still out picks the charge up on return.
  if (r.status === 'completed' && !r.invoiceId) upsertRentalInvoice(r);
  refreshRentalBill(r);
  db.save();
  return { fine, rental: r, invoice: r.invoiceId ? find('invoices', r.invoiceId) : null };
});

route('POST', '/api/fines/:id/uncharge', ({ params }) => {
  const fine = mustFind('fines', params.id, 'Fine');
  if (fine.chargedAmount == null) fail(400, 'This fine is not on a customer’s bill');
  unchargeFine(fine);
  fine.updatedAt = now();
  db.save();
  return fine;
});

/** The company paid the authority. That payment is a car expense. */
route('POST', '/api/fines/:id/pay', ({ params, body, user }) => {
  const fine = mustFind('fines', params.id, 'Fine');
  if (paidExpense(fine)) fail(400, 'This fine is already marked paid');
  const date = body.date || today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail(400, 'Paid on must be a date');
  const expense = {
    id: db.id(), date, category: 'Traffic fines', carId: fine.carId, amount: +fine.amount || 0, currency: fine.currency || 'USD',
    vendor: '', description: fineLabel(fine), paymentMethod: body.method || D.settings.paymentMethods?.[0] || 'Cash',
    reference: fine.reference || '', mileage: null, createdAt: now(), createdBy: user.name,
  };
  D.expenses.push(expense);
  Object.assign(fine, { expenseId: expense.id, paidOn: date, updatedAt: now() });
  db.save();
  return fine;
});

route('POST', '/api/fines/:id/unpay', ({ params }) => {
  const fine = mustFind('fines', params.id, 'Fine');
  const exp = paidExpense(fine);
  if (exp) D.expenses = D.expenses.filter((e) => e.id !== exp.id);
  Object.assign(fine, { expenseId: null, paidOn: '', updatedAt: now() });
  db.save();
  return fine;
});

// ID images remain on this server. Bootstrap carries metadata only.
route('GET', '/api/customers/:id/id-document', ({ params }) => {
  const customer = mustFind('customers', params.id, 'Customer');
  const doc = customer.idDocument;
  if (!doc?.storedName || !SAFE_FILE.test(doc.storedName)) fail(404, 'No ID document attached');
  const filePath = path.join(UPLOADS, doc.storedName);
  if (!fs.existsSync(filePath)) fail(404, 'No ID document attached');
  return { name: doc.name, type: doc.type, size: doc.size, data: fs.readFileSync(filePath).toString('base64') };
});

let extractingId = false;
route('POST', '/api/id/extract', async ({ body }) => {
  if (extractingId) fail(429, 'Another ID is being read. Please try again shortly.');
  let document;
  try { document = validateIdDocument(body.document); } catch (e) { fail(400, e.message); }
  if (document.type === 'application/pdf') fail(400, 'Upload an image of the ID page for extraction');
  extractingId = true;
  try { return await recognizeId(document); }
  catch { fail(422, 'Unable to read the ID image. Try a clear, upright JPG or PNG. You can still save the attachment and enter the details manually.'); }
  finally { extractingId = false; }
}, { limit: 9e6 });

// --- rental workflow

route('POST', '/api/rentals/:id/checkout', ({ params, body, user }) => {
  const r = mustFind('rentals', params.id, 'Rental');
  if (r.status !== 'reserved') fail(400, 'Only reserved rentals can be checked out');
  const car = mustFind('cars', r.carId, 'Car');
  if (car.status === 'rented') fail(400, `${car.plate} is still out on another rental`);
  if (car.status === 'maintenance') fail(400, `${car.plate} is in maintenance`);
  if (car.status === 'out_of_service') fail(400, `${car.plate} is out of service`);
  const startMileage = body.startMileage === '' || body.startMileage == null ? car.mileage || 0 : +body.startMileage;
  Object.assign(r, {
    status: 'active', startMileage, fuelOut: body.fuelOut || '', conditionOut: body.conditionOut || '',
    checkedOutAt: now(), checkedOutBy: user.name,
  });
  if (body.startDate) r.startDate = body.startDate;
  readOdometer(car, startMileage, { at: r.startDate, source: 'checkout', refType: 'rental', refId: r.id, note: `${r.number} · ${find('customers', r.customerId)?.name || ''}`.trim(), user });
  if (r.prepaid) billPrepaid(r);
  syncCar(car.id);
  db.save();
  return r;
});

route('POST', '/api/rentals/:id/return', ({ params, body, user }) => {
  const r = mustFind('rentals', params.id, 'Rental');
  if (r.status !== 'active') fail(400, 'Only active rentals can be returned');
  if (!body.returnDate) fail(400, 'Return date is required');
  if (new Date(body.returnDate) < new Date(r.startDate)) fail(400, 'Return date is before pick-up');
  const endMileage = +body.endMileage;
  const outMileage = +currentOutMileage(r) || 0;
  if (!Number.isFinite(endMileage) || endMileage < outMileage) fail(400, `End mileage must be at least ${outMileage}`);
  Object.assign(r, {
    status: 'completed', returnDate: body.returnDate, endMileage, fuelIn: body.fuelIn || '',
    conditionIn: body.conditionIn || '', damageNotes: body.damageNotes || '',
    // Traffic fines already put on this rental stay on it
    extraCharges: [
      ...(r.extraCharges || []).filter((c) => c.fineId || c.damageId),
      ...(body.extraCharges || []).filter((c) => +c.amount && !c.fineId && !c.damageId).map((c) => ({ description: String(c.description || 'Extra charge'), amount: +c.amount })),
    ],
    depositRefunded: !!body.depositRefunded, returnedAt: now(), returnedBy: user.name,
  });
  const car = find('cars', r.carId);
  readOdometer(car, endMileage, { at: r.returnDate, source: 'return', refType: 'rental', refId: r.id, note: `${r.number} · ${find('customers', r.customerId)?.name || ''}`.trim(), user });
  const invoice = r.prepaid ? billPrepaid(r) : upsertRentalInvoice(r);
  attachDamagePayments(r);
  syncCar(r.carId);
  db.save();
  return { rental: r, invoice };
});

/** The return was recorded by mistake. The rental continues and the car is out again. */
route('POST', '/api/rentals/:id/reopen', ({ params }) => {
  const r = mustFind('rentals', params.id, 'Rental');
  if (r.status !== 'completed') fail(400, 'Only a completed rental can be put back out');
  const car = mustFind('cars', r.carId, 'Car');
  if (car.status === 'out_of_service') fail(400, `${car.plate} is out of service`);
  if (car.status === 'maintenance' || D.maintenance.some((m) => m.carId === car.id && m.status === 'in_progress')) fail(400, `${car.plate} is in maintenance`);
  const preview = { ...r, status: 'active', returnDate: null };
  const span = rentalSegments(preview).find((s) => s.current);
  const clash = carClash(D.rentals, car.id, span?.from || r.startDate, bookingEnd(preview), r.id);
  if (clash) fail(409, `${car.plate} is already booked (${clash.number})`);
  // A tracked car keeps its GPS odometer; otherwise the reading typed at the mistaken return is taken back
  if (!db.tracking.has(car.id) && car.mileage === r.endMileage) {
    const back = +currentOutMileage(r);
    if (Number.isFinite(back) && back < +car.mileage) car.mileage = back;
  }
  db.unlogKm('rental', r.id, ['return']);
  Object.assign(r, {
    status: 'active', returnDate: null, endMileage: null, fuelIn: '', conditionIn: '', damageNotes: '',
    depositRefunded: false, returnedAt: null, returnedBy: null, updatedAt: now(),
  });
  if (r.prepaid) billPrepaid(r);
  else if (r.invoiceId) upsertRentalInvoice(r);
  syncCar(car.id);
  db.save();
  return r;
});

/** Hand the customer a different car. The rental continues; the car they had is returned. */
route('POST', '/api/rentals/:id/switch', ({ params, body, user }) => {
  const r = mustFind('rentals', params.id, 'Rental');
  if (r.status !== 'active') fail(400, 'Only a car that is out can be switched');
  const to = mustFind('cars', body.carId, 'Car');
  if (to.id === r.carId) fail(400, 'Pick a different car');
  if (to.status === 'rented') fail(400, `${to.plate} is still out on another rental`);
  if (to.status === 'maintenance') fail(400, `${to.plate} is in maintenance`);
  if (to.status === 'out_of_service') fail(400, `${to.plate} is out of service`);
  const at = body.at || localDateTime(new Date());
  if (Number.isNaN(new Date(at).getTime())) fail(400, 'Switch date is invalid');
  if (new Date(at) < new Date(r.startDate)) fail(400, 'Switch is before pick-up');
  const previous = (r.switches || []).at(-1);
  if (previous && new Date(at) < new Date(previous.at)) fail(400, 'Switch is before the previous switch');
  if (!r.openEnded && r.endDate && new Date(at) > new Date(r.endDate)) fail(400, 'Switch is after the return date');
  const fromCar = mustFind('cars', r.carId, 'Car');
  const outMileage = +currentOutMileage(r) || 0;
  const fromMileage = +body.fromMileage;
  if (!Number.isFinite(fromMileage) || fromMileage < outMileage) fail(400, `Odometer of ${fromCar.plate} must be at least ${outMileage}`);
  const toMileage = body.toMileage === '' || body.toMileage == null ? +(to.mileage || 0) : +body.toMileage;
  if (!Number.isFinite(toMileage) || toMileage < 0) fail(400, 'Odometer of the new car is invalid');
  const clash = carClash(D.rentals, to.id, at, bookingEnd(r), r.id);
  if (clash) fail(409, `${to.plate} is already booked in that period (${clash.number})`);
  r.switches = [...(r.switches || []), {
    id: db.id(), fromCarId: fromCar.id, toCarId: to.id, at, fromMileage, toMileage, by: user.name,
  }];
  r.carId = to.id;
  r.updatedAt = now();
  const who = find('customers', r.customerId)?.name || '';
  readOdometer(fromCar, fromMileage, { at, source: 'switch_in', refType: 'rental', refId: r.id, note: `${r.number} · switched to ${to.plate}`, user });
  readOdometer(to, toMileage, { at, source: 'switch_out', refType: 'rental', refId: r.id, note: `${r.number} · ${who}`.trim(), user });
  if (r.invoiceId) {
    if (r.prepaid) billPrepaid(r);
    else upsertRentalInvoice(r);
    const inv = find('invoices', r.invoiceId);
    if (inv && inv.status !== 'void') inv.carId = to.id;
  }
  syncCar(fromCar.id);
  syncCar(to.id);
  db.save();
  return r;
});

route('POST', '/api/rentals/:id/cancel', ({ params, body }) => {
  const r = mustFind('rentals', params.id, 'Rental');
  if (!isBlocking(r)) fail(400, 'Rental is already closed');
  r.status = 'cancelled';
  r.cancelReason = body.reason || '';
  r.cancelledAt = now();
  const inv = r.invoiceId && find('invoices', r.invoiceId);
  if (inv && !(inv.payments || []).length) inv.status = 'void';
  syncCar(r.carId);
  db.save();
  return r;
});

/** Customer pays in advance for more days or months. The money goes on the rental's invoice. */
route('POST', '/api/rentals/:id/prepay', ({ params, body, user }) => {
  const r = mustFind('rentals', params.id, 'Rental');
  if (!isBlocking(r)) fail(400, 'Only reserved or active rentals can take a pre-payment');
  const collected = collectedFields(body); // checked before anything changes
  const count = Number(body.count);
  if (!Number.isInteger(count) || count < 1) fail(400, 'Enter how many days or months were paid');
  const unit = body.unit === 'months' ? 'months' : body.unit === 'days' ? 'days' : fail(400, 'Choose days or months');
  const inv = upsertRentalInvoice(r);
  const amount = body.amount === '' || body.amount == null
    ? periodPrice(r, inv.applyVat === false ? 0 : inv.taxRate, count, unit)
    : round2(body.amount);
  if (!(amount > 0)) fail(400, 'Amount must be positive');
  const plan = prepaidPlan(r);
  const first = !plan || plan.whole;
  if (first) Object.assign(r, { prepaid: true, prepaidCount: count, prepaidUnit: unit, prepaidAmount: amount, updatedAt: now() });
  const label = `${count} ${unit === 'months' ? 'month' : 'day'}${count === 1 ? '' : 's'}`;
  inv.payments ||= [];
  inv.payments.push({
    id: db.id(), date: body.date || today(), amount, method: body.method || D.settings.paymentMethods?.[0] || 'Cash',
    reference: first ? 'Pre-paid' : `Pre-payment · ${label}`, receivedBy: user.name, createdAt: now(), ...collected,
  });
  db.save();
  return { rental: r, invoice: inv };
});

route('POST', '/api/rentals/:id/invoice', ({ params }) => {
  const r = mustFind('rentals', params.id, 'Rental');
  if (r.status === 'cancelled') fail(400, 'Rental is cancelled');
  const inv = upsertRentalInvoice(r);
  db.save();
  return inv;
});

// --- invoices

route('POST', '/api/invoices/:id/payments', ({ params, body, user }) => {
  const inv = mustFind('invoices', params.id, 'Invoice');
  if (inv.status === 'void') fail(400, 'Invoice is void');
  const amount = round2(body.amount);
  if (!(amount > 0)) fail(400, 'Amount must be positive');
  const collected = collectedFields(body);
  inv.payments ||= [];
  inv.payments.push({ id: db.id(), date: body.date || today(), amount, method: body.method || 'Cash', reference: body.reference || '', receivedBy: user.name, createdAt: now(), ...collected });
  db.save();
  return inv;
});

// --- account customers

/**
 * A loyal customer pays "on account": the money is split over his unpaid invoices, oldest first, and recorded
 * as ordinary payments on those invoices (so it stays under the rentals). The pieces share an accountPaymentId.
 */
route('POST', '/api/customers/:id/account-payment', ({ params, body, user }) => {
  const customer = mustFind('customers', params.id, 'Customer');
  const amount = round2(body.amount);
  if (!(amount > 0)) fail(400, 'Enter the amount he paid');
  const date = body.date || today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail(400, 'Paid on must be a date');
  const collected = collectedFields(body);
  const open = openInvoices(customer.id, D.invoices);
  const owed = round2(open.reduce((s, x) => s + x.due, 0));
  if (!(owed > 0)) fail(400, `${customer.name} owes nothing right now`);
  if (amount - owed > 0.004) fail(400, `${customer.name} owes ${owed} in total. Record at most that much.`);
  const { parts } = allocate(amount, open);
  const accountPaymentId = db.id();
  const method = body.method || D.settings.paymentMethods?.[0] || 'Cash';
  const reference = String(body.reference || '').trim() || 'On account';
  for (const part of parts) {
    const inv = find('invoices', part.invoiceId);
    inv.payments ||= [];
    inv.payments.push({ id: db.id(), date, amount: part.amount, method, reference, receivedBy: user.name, createdAt: now(), accountPaymentId, ...collected });
  }
  db.save();
  return { accountPaymentId, parts };
});

/** Take back a whole payment on account: every piece of it, on every invoice. */
route('DELETE', '/api/customers/:id/account-payment/:pid', ({ params }) => {
  const customer = mustFind('customers', params.id, 'Customer');
  let removed = 0;
  for (const inv of D.invoices) {
    if (inv.customerId !== customer.id) continue;
    const before = (inv.payments || []).length;
    inv.payments = (inv.payments || []).filter((p) => p.accountPaymentId !== params.pid);
    removed += before - inv.payments.length;
  }
  if (!removed) fail(404, 'Payment not found');
  db.save();
  return { ok: true, removed };
}, { admin: true });

// --- closing a staff member's account

/**
 * "We closed the account with him": what he collected and paid so far is settled, and his numbers start again
 * from zero. Every open record is tagged with this closing; the records stay on the cars, invoices and reports.
 */
route('POST', '/api/staff/:name/close', ({ params, body, user }) => {
  const name = params.name;
  if (!staffMember(D.settings, name)) fail(404, `${name} is not in the staff list`);
  const paid = staffPayments(name, D).paid.filter((r) => !r.settledId);
  const collected = staffCollections(name, D).filter((r) => !r.settledId);
  if (!paid.length && !collected.length) fail(400, `Nothing open for ${name}: nothing to close`);
  const st = {
    id: db.id(), person: name, closedAt: now(),
    collected: paymentTotals(collected).total, paid: paymentTotals(paid).total,
    collectedCount: collected.length, paidCount: paid.length, note: String(body.note || '').trim(), createdBy: user.name,
  };
  const table = { expense: 'expenses', maintenance: 'maintenance', agency: 'documents' };
  for (const r of paid) find(table[r.kind], r.id).settledId = st.id;
  for (const r of collected) find('invoices', r.invoiceId).payments.find((p) => p.id === r.id).settledId = st.id;
  D.staffSettlements.push(st);
  db.save();
  return st;
});

/** Undo a closing: its records are open again. */
route('DELETE', '/api/staffSettlements/:id', ({ params }) => {
  const st = mustFind('staffSettlements', params.id, 'Closing');
  for (const col of ['expenses', 'maintenance', 'documents']) for (const r of D[col]) if (r.settledId === st.id) r.settledId = '';
  for (const inv of D.invoices) for (const p of inv.payments || []) if (p.settledId === st.id) p.settledId = '';
  D.staffSettlements = D.staffSettlements.filter((x) => x.id !== st.id);
  db.save();
  return { ok: true };
}, { admin: true });

/** Set or clear who collected a payment from the customer, and when. Nothing else about the payment changes. */
route('PUT', '/api/invoices/:id/payments/:pid', ({ params, body }) => {
  const inv = mustFind('invoices', params.id, 'Invoice');
  const payment = (inv.payments || []).find((p) => p.id === params.pid) || fail(404, 'Payment not found');
  Object.assign(payment, collectedFields(body, payment));
  db.save();
  return inv;
});

route('DELETE', '/api/invoices/:id/payments/:pid', ({ params }) => {
  const inv = mustFind('invoices', params.id, 'Invoice');
  inv.payments = (inv.payments || []).filter((p) => p.id !== params.pid);
  db.save();
  return inv;
}, { admin: true });

route('POST', '/api/payables/:id/payments', ({ params, body, user }) => {
  const row = mustFind('payables', params.id, 'Amount owed');
  const amount = round2(body.amount);
  if (!(amount > 0)) fail(400, 'Amount must be positive');
  const due = payableBalance(row).balance;
  if (amount - due > 0.004) fail(400, `Payment is more than the remaining ${due}`);
  row.payments ||= [];
  row.payments.push({ id: db.id(), date: body.date || today(), amount, method: body.method || 'Cash', note: String(body.note || ''), paidBy: user.name, createdAt: now() });
  db.save();
  return row;
});

route('DELETE', '/api/payables/:id/payments/:pid', ({ params }) => {
  const row = mustFind('payables', params.id, 'Amount owed');
  row.payments = (row.payments || []).filter((p) => p.id !== params.pid);
  db.save();
  return row;
}, { admin: true });

function agencyPrice(body, existing) {
  const hasCost = 'cost' in body || !existing;
  if (!hasCost) return {};
  const raw = body.cost;
  if (raw === '' || raw == null) return { cost: null, currency: 'USD', costDate: '' };
  const cost = round2(raw);
  if (!Number.isFinite(cost) || cost < 0) fail(400, 'Price paid cannot be negative');
  const currency = (body.currency ?? existing?.currency) === 'LBP' ? 'LBP' : 'USD';
  const costDate = body.costDate || existing?.costDate || today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(costDate)) fail(400, 'Paid on must be a date');
  return { cost, currency, costDate };
}

route('POST', '/api/documents', ({ body, user }) => {
  const payer = { paidBy: body.paidBy || '' };
  checkPaidBy(payer, null); // before the file is written, so a refusal leaves nothing behind
  const price = agencyPrice(body);
  const saved = saveAgencyFile(body.file);
  const title = String(body.title || saved.fileName).trim();
  if (!title) fail(400, 'Title is required');
  const rec = {
    id: db.id(), title, category: String(body.category || 'Other').trim() || 'Other',
    notes: String(body.notes || '').trim(), expiresOn: body.expiresOn || '',
    ...price, ...saved, paidBy: payer.paidBy, createdAt: now(), createdBy: user.name,
  };
  D.documents.push(rec);
  db.save();
  return documentView(rec);
}, { limit: 12e6 });

route('PUT', '/api/documents/:id', ({ params, body }) => {
  const doc = mustFind('documents', params.id, 'Document');
  if ('title' in body) {
    doc.title = String(body.title || '').trim();
    if (!doc.title) fail(400, 'Title is required');
  }
  if ('category' in body) doc.category = String(body.category || 'Other').trim() || 'Other';
  if ('notes' in body) doc.notes = String(body.notes || '').trim();
  if ('expiresOn' in body) doc.expiresOn = body.expiresOn || '';
  if ('cost' in body || 'currency' in body || 'costDate' in body) Object.assign(doc, agencyPrice({ ...doc, ...body }, doc));
  if ('paidBy' in body) {
    const payer = { paidBy: body.paidBy };
    checkPaidBy(payer, doc);
    doc.paidBy = payer.paidBy;
  }
  doc.updatedAt = now();
  db.save();
  return documentView(doc);
});

route('DELETE', '/api/documents/:id', ({ params }) => {
  const doc = mustFind('documents', params.id, 'Document');
  D.documents = D.documents.filter((d) => d.id !== doc.id);
  db.save();
  removeUpload(doc.storedName);
  return { ok: true };
}, { admin: true });

route('GET', '/api/documents/:id/file', ({ params }) => {
  const doc = mustFind('documents', params.id, 'Document');
  if (!doc.storedName || !/^[\w-]+\.(pdf|jpg|png|webp)$/.test(doc.storedName)) fail(404, 'File missing');
  const filePath = path.join(UPLOADS, doc.storedName);
  if (!fs.existsSync(filePath)) fail(404, 'File missing on disk');
  return { fileDownload: true, filePath, fileName: doc.fileName || 'document', mime: doc.mime || 'application/octet-stream' };
});

route('POST', '/api/invoices/:id/void', ({ params, body }) => {
  const inv = mustFind('invoices', params.id, 'Invoice');
  if (invoiceTotals(inv).paid > 0) fail(400, 'Refund / remove payments before voiding');
  inv.status = 'void';
  inv.voidReason = body.reason || '';
  db.save();
  return inv;
}, { admin: true });

// --- backup

// Every 6 hours (and a minute after start): today's snapshot, a fresh latest copy, the uploads,
// and a copy of all of it to BACKUP_COPY_DIR (the Google Drive folder) when one is set in .env.
let backupStatus = null;
function backupRound() {
  try {
    backupStatus = runBackups({ dataDir: DATA_DIR, copyDir: process.env.BACKUP_COPY_DIR || '', snapshot: (dest) => db.snapshot(dest) });
    if (backupStatus.error) console.error('Off-site backup failed:', backupStatus.error);
  } catch (error) {
    backupStatus = { at: new Date().toISOString(), copied: false, copyDir: process.env.BACKUP_COPY_DIR || '', error: error.message };
    console.error('Backup failed:', error.message);
  }
  return backupStatus;
}
if (process.env.BACKUP_DISABLED !== '1') {
  setTimeout(backupRound, 60e3).unref();
  setInterval(backupRound, 6 * 3600e3).unref();
}

route('GET', '/api/backup/status', () => backupStatus || { at: '', copyDir: process.env.BACKUP_COPY_DIR || '', copied: false, error: '' }, { admin: true });
route('POST', '/api/backup/run', () => backupRound(), { admin: true });

route('GET', '/api/backup', () => {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `gorent-backup-${stamp}.sqlite`;
  const filePath = path.join(DATA_DIR, 'backups', fileName);
  db.snapshot(filePath);
  return { fileDownload: true, filePath, fileName, mime: 'application/vnd.sqlite3' };
}, { admin: true });

route('POST', '/api/restore', ({ body, req, user }) => {
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  const session = D.sessions.find((s) => s.token === token);
  try {
    db.restoreFile(body, {
      token, userId: user.id, username: user.username, role: user.role,
      expiresAt: session?.expiresAt || new Date(Date.now() + SESSION_DAYS * 864e5).toISOString(),
    });
  } catch (error) {
    if (error instanceof BackupError) fail(400, error.message);
    throw error;
  }
  return { ok: true };
}, { admin: true, raw: true, limit: 80e6 });

// --- generic CRUD for the remaining collections

for (const col of Object.keys(SCHEMAS)) {
  const h = hooks[col] || {};
  const admin = ADMIN_ONLY.has(col);

  route('POST', `/api/${col}`, ({ body, user }) => {
    const row = pick(col, body);
    h.validate?.(row, null);
    h.before?.(row, null, body, user);
    const rec = { id: db.id(), ...row, createdAt: now(), createdBy: user.name };
    D[col].push(rec);
    h.after?.(rec, null, user);
    db.save();
    return col === 'users' ? publicUser(rec) : col === 'customers' ? customerView(rec) : rec;
  }, { admin, limit: col === 'customers' ? 9e6 : 2e6 });

  route('PUT', `/api/${col}/:id`, ({ params, body, user }) => {
    const existing = mustFind(col, params.id);
    const row = pick(col, body, existing);
    h.validate?.(row, existing.id);
    const before = { ...existing };
    h.before?.(row, existing, body, user);
    Object.assign(existing, row, { updatedAt: now() });
    h.after?.(existing, before, user);
    db.save();
    return col === 'users' ? publicUser(existing) : col === 'customers' ? customerView(existing) : existing;
  }, { admin, limit: col === 'customers' ? 9e6 : 2e6 });

  route('DELETE', `/api/${col}/:id`, ({ params, user }) => {
    const existing = mustFind(col, params.id);
    h.canDelete?.(existing, user);
    D[col] = D[col].filter((x) => x.id !== existing.id);
    h.afterDelete?.(existing, user);
    db.save();
    return { ok: true };
  }, { admin: true });
}

// ---------------------------------------------------------------- http plumbing

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2' };

function readBody(req, limit, raw = false) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'Request too large')); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => {
      const buf = Buffer.concat(chunks);
      if (raw) return resolve(buf);
      if (!buf.length) return resolve({});
      try { resolve(JSON.parse(buf.toString('utf8'))); } catch { reject(new HttpError(400, 'Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function send(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(body);
}

function serveStatic(req, res, pathname) {
  let file = path.join(DIST, path.normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
  if (!fs.existsSync(file)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('UI not built yet. Run "npm run build" (or use "npm run dev" during development).');
  }
  const ext = path.extname(file);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (!pathname.startsWith('/api/')) return serveStatic(req, res, pathname);
  try {
    const match = routes.find((r) => r.method === req.method && r.re.test(pathname));
    if (!match) fail(404, 'Not found');
    const params = Object.fromEntries(match.keys.map((k, i) => [k, decodeURIComponent(pathname.match(match.re)[i + 1])]));
    const user = match.public ? null : authenticate(req);
    if (!match.public && !user) fail(401, 'Please sign in');
    if (match.admin && user.role !== 'admin') fail(403, 'Admins only');
    const body = ['POST', 'PUT'].includes(req.method) ? await readBody(req, match.limit || 2e6, match.raw) : {};
    const query = new URL(req.url, 'http://x').searchParams;
    const result = await match.handler({ req, params, body, user, query });
    if (result?.fileDownload) {
      const safe = path.resolve(result.filePath);
      const allowed = [path.resolve(UPLOADS), path.resolve(DATA_DIR, 'backups')];
      const inside = allowed.some((root) => safe === root || safe.startsWith(root + path.sep));
      if (!inside) fail(400, 'Invalid file');
      const rawName = String(result.fileName || 'document').replace(/[\r\n"]/g, '').trim() || 'document';
      const asciiName = rawName.replace(/[^\x20-\x7E]/g, '_') || 'document';
      res.writeHead(200, {
        'Content-Type': result.mime || 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(rawName)}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      fs.createReadStream(safe).pipe(res);
      return;
    }
    send(res, 200, result);
  } catch (e) {
    db.discard();
    if (!(e instanceof HttpError)) console.error(e);
    send(res, e.status || 500, { error: e instanceof HttpError ? e.message : 'Server error' });
  }
});

let prepaidAdded = false;
for (const rental of D.rentals) {
  if (!rental.prepaid || rental.status === 'cancelled' || (prepaidRecognized(rental) && !prepaidPaymentOff(rental))) continue;
  billPrepaid(rental);
  prepaidAdded = true;
}
let dueMoved = false;
for (const rental of D.rentals) {
  const dueOn = rentalDueDate(rental);
  const inv = dueOn && rental.invoiceId && find('invoices', rental.invoiceId);
  if (!inv || inv.status === 'void' || inv.dueDate === dueOn) continue;
  inv.dueDate = dueOn;
  dueMoved = true;
}
if (prepaidAdded || dueMoved) db.save();

// Older databases kept the SOFTRASYS login in the settings table: move it to .env and erase it from the database.
if (D.settings.softrasysUsername || D.settings.softrasysPassword) {
  if (!process.env.SOFTRASYS_PASSWORD && D.settings.softrasysPassword) {
    saveEnv({ SOFTRASYS_USERNAME: D.settings.softrasysUsername || '', SOFTRASYS_PASSWORD: D.settings.softrasysPassword });
    console.log('Moved the SOFTRASYS login from the database to .env');
  }
  delete D.settings.softrasysUsername;
  delete D.settings.softrasysPassword;
  db.save();
  db.compact();
}

bindTracker({ db, data: D, login: softrasysLogin });
if (process.env.SOFTRASYS_DISABLED !== '1') startTracker();

server.listen(PORT, () => console.log(`GoRent back-office running on http://localhost:${PORT}  (data: ${DATA_DIR})`));
