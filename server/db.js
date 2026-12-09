// SQLite query layer. The API mutates one in-memory graph, then save() writes
// normalized rows. Nothing in the business data is stored as a JSON document.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { round2 } from '../shared/calc.js';
import { monthFirstToDayFirst } from '../shared/dates.js';

const MIGRATION = fs.readFileSync(new URL('./migrations/001_init.sql', import.meta.url), 'utf8');

export class BackupError extends Error {}

export const DEFAULT_SETTINGS = {
  company: { name: 'GoRent', address: '', phone: '', email: '', taxNumber: '', website: '' },
  currency: 'USD',
  taxRate: 0,
  vatDefault: true,
  phoneCountry: 'LB',
  graceHours: 1,
  invoicePrefix: 'INV-',
  rentalPrefix: 'RA-',
  invoiceDueDays: 0,
  invoiceFooter: 'Thank you for choosing GoRent – car rental services.',
  contractTerms:
    'The renter agrees to return the vehicle in the same condition, with the same fuel level, by the agreed date and time. ' +
    'The renter is responsible for traffic fines, tolls and damages incurred during the rental period.',
  carCategories: ['Economy', 'Compact', 'Sedan', 'SUV', 'Luxury', 'Van', 'Pickup'],
  maintenanceTypes: ['Oil change', 'Tires', 'Brakes', 'Battery', 'General service', 'Inspection', 'Body repair', 'Mechanical repair', 'Cleaning', 'Other'],
  expenseCategories: ['Fuel', 'Insurance', 'Registration', 'Cleaning', 'Parking', 'Salaries', 'Rent', 'Utilities', 'Marketing', 'Car Lease', 'Other'],
  extrasCatalog: [
    { name: 'GPS', price: 5, perDay: true },
    { name: 'Child seat', price: 4, perDay: true },
    { name: 'Additional driver', price: 6, perDay: true },
    { name: 'Full insurance', price: 12, perDay: true },
    { name: 'Delivery', price: 20, perDay: false },
  ],
  paymentMethods: ['Cash', 'Card', 'Bank transfer', 'Cheque'],
  softrasysEnabled: false,
  // L.L per 1 US$, used to merge L.L costs into dollar totals
  lbpRate: 89500,
  // The SOFTRASYS login is not a setting: it lives in the .env file (see server/env.js).
  softrasysLastSync: '',
  softrasysLastError: '',
  softrasysMatched: 0,
  softrasysCursor: '',
  softrasysEndpoint: '',
  softrasysNoAutoLink: [],
};

/** Settings the tracker writes on its own, without a full save. */
export const TRACKER_SETTINGS = ['softrasysLastSync', 'softrasysLastError', 'softrasysMatched', 'softrasysCursor', 'softrasysEndpoint'];

// Rewritten on every save. GPS state (car_tracking) and odometer history (mileage_log) are not in
// this list: they grow all day, so they are written row by row instead.
const TABLES = [
  'damages', 'payable_payments', 'payables', 'payments', 'invoice_items', 'invoices',
  'rental_switches', 'rental_charges', 'rental_extras', 'rentals', 'maintenance', 'expenses', 'staff_settlements', 'employees',
  'documents', 'customers', 'vendors', 'cars', 'sessions', 'users', 'settings', 'counters',
];

const num = (v) => (v == null || v === '' || !Number.isFinite(+v) ? null : round2(v));
const int = (v) => (v == null || v === '' || !Number.isFinite(+v) ? null : Math.trunc(+v));
const str = (v) => (v == null ? '' : String(v));
const nil = (v) => (v == null || v === '' ? null : String(v));
const bit = (v) => (v ? 1 : 0);
const idOf = (row) => {
  if (!row.id) row.id = crypto.randomUUID();
  return row.id;
};
const quotePath = (file) => path.resolve(file).replaceAll('\\', '/').replaceAll("'", "''");

function openDatabase(file) {
  const database = new DatabaseSync(file);
  database.exec('PRAGMA foreign_keys = ON');
  // Deleted rows are overwritten, so erased data (such as an old password) cannot be read back from the file
  database.exec('PRAGMA secure_delete = ON');
  database.exec('PRAGMA journal_mode = WAL');
  database.exec('PRAGMA busy_timeout = 5000');
  return database;
}

function migrate(database) {
  const ready = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
  if (!ready) {
    database.exec('BEGIN');
    try {
      database.exec(MIGRATION);
      database.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run('001_init', new Date().toISOString());
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }
  ensureCurrency(database, 'maintenance');
  ensureCurrency(database, 'expenses');
  ensureRentalFlags(database);
  ensureRentalSwitches(database);
  ensureDocumentCost(database);
  ensureMileage(database);
  ensureDamages(database);
  ensureStaff(database);
  ensureEmployees(database);
  dropFines(database);
  ensureAccounts(database);
  ensureCustomerPaidCosts(database);
  ensureCarInitialCost(database);
  convertInvoiceDatesToDayFirst(database);
}

// A car's purchase price plus the fees ticked as "initial cost" are capital, kept out of the monthly profit.
// A sold car keeps its sale date and price so its lifetime result can be shown.
function ensureCarInitialCost(database) {
  const cars = database.prepare('PRAGMA table_info(cars)').all();
  if (cars.length && !cars.some((c) => c.name === 'sale_date')) database.exec('ALTER TABLE cars ADD COLUMN sale_date TEXT');
  if (cars.length && !cars.some((c) => c.name === 'sale_price')) database.exec('ALTER TABLE cars ADD COLUMN sale_price REAL');
  const expenses = database.prepare('PRAGMA table_info(expenses)').all();
  if (expenses.length && !expenses.some((c) => c.name === 'initial_cost')) database.exec('ALTER TABLE expenses ADD COLUMN initial_cost INTEGER NOT NULL DEFAULT 0');
  // "Car purchase / lease" becomes "Car Lease": a car that is bought goes into its initial cost instead.
  const cats = database.prepare("SELECT value FROM settings WHERE key = 'expenseCategories'").get();
  if (cats) {
    try {
      const list = JSON.parse(cats.value);
      if (Array.isArray(list) && list.includes('Car purchase / lease')) {
        database.prepare("UPDATE settings SET value = ? WHERE key = 'expenseCategories'").run(JSON.stringify(list.map((c) => (c === 'Car purchase / lease' ? 'Car Lease' : c))));
      }
    } catch { /* leave an unreadable list alone */ }
  }
  if (expenses.length) database.prepare("UPDATE expenses SET category = 'Car Lease' WHERE category = 'Car purchase / lease'").run();
}

// A repair or fuel the customer paid himself, taken off his rental: the cost points at the rental (rental_id) and
// the matching payment on the rental's invoice points back at the cost (cost_ref).
function ensureCustomerPaidCosts(database) {
  for (const table of ['maintenance', 'expenses']) {
    const columns = database.prepare(`PRAGMA table_info(${table})`).all();
    if (columns.length && !columns.some((c) => c.name === 'rental_id')) database.exec(`ALTER TABLE ${table} ADD COLUMN rental_id TEXT`);
  }
  const payments = database.prepare('PRAGMA table_info(payments)').all();
  if (payments.length && !payments.some((c) => c.name === 'cost_ref')) database.exec('ALTER TABLE payments ADD COLUMN cost_ref TEXT');
}

// Loyal customers who rent all the time and pay "on account" every now and then. A payment on account is split
// over their unpaid invoices (oldest first); the pieces share account_payment_id so they read as one payment.
function ensureAccounts(database) {
  const customers = database.prepare('PRAGMA table_info(customers)').all();
  if (customers.length && !customers.some((c) => c.name === 'account')) database.exec('ALTER TABLE customers ADD COLUMN account INTEGER NOT NULL DEFAULT 0');
  const payments = database.prepare('PRAGMA table_info(payments)').all();
  if (payments.length && !payments.some((c) => c.name === 'account_payment_id')) database.exec('ALTER TABLE payments ADD COLUMN account_payment_id TEXT');
}

function ensureStaff(database) {
  for (const table of ['expenses', 'maintenance', 'documents']) {
    const columns = database.prepare(`PRAGMA table_info(${table})`).all();
    if (columns.length && !columns.some((c) => c.name === 'paid_by')) database.exec(`ALTER TABLE ${table} ADD COLUMN paid_by TEXT`);
  }
  // Rental money a staff member took from the customer, and when (local date and time, YYYY-MM-DDTHH:mm)
  const paymentColumns = database.prepare('PRAGMA table_info(payments)').all();
  if (paymentColumns.length && !paymentColumns.some((c) => c.name === 'collected_by')) database.exec('ALTER TABLE payments ADD COLUMN collected_by TEXT');
  if (paymentColumns.length && !paymentColumns.some((c) => c.name === 'collected_at')) database.exec('ALTER TABLE payments ADD COLUMN collected_at TEXT');
  // Closing a staff member's account: his collected and paid numbers start again from zero.
  // Each record that was open at the closing points at it (settled_id); the records themselves stay.
  for (const table of ['expenses', 'maintenance', 'documents', 'payments']) {
    const columns = database.prepare(`PRAGMA table_info(${table})`).all();
    if (columns.length && !columns.some((c) => c.name === 'settled_id')) database.exec(`ALTER TABLE ${table} ADD COLUMN settled_id TEXT`);
  }
  database.exec(`CREATE TABLE IF NOT EXISTS staff_settlements (
    id TEXT PRIMARY KEY,
    person TEXT NOT NULL,
    closed_at TEXT NOT NULL,
    collected_usd REAL NOT NULL DEFAULT 0,
    collected_lbp REAL NOT NULL DEFAULT 0,
    paid_usd REAL NOT NULL DEFAULT 0,
    paid_lbp REAL NOT NULL DEFAULT 0,
    collected_count INTEGER NOT NULL DEFAULT 0,
    paid_count INTEGER NOT NULL DEFAULT 0,
    note TEXT,
    created_by TEXT
  )`);
  // Handovers to the office and repayments to staff were tried and dropped (staff pay from their own pocket). Remove the empty tables.
  for (const table of ['staff_handovers', 'staff_repayments']) {
    const exists = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    if (exists && !database.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get()) database.exec(`DROP TABLE ${table}`);
  }
  // Payouts to staff were tried and dropped (staff pay from the rental cash; nothing is owed to them). Remove the empty table.
  const payouts = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'staff_payouts'").get();
  if (payouts && !database.prepare('SELECT 1 FROM staff_payouts LIMIT 1').get()) database.exec('DROP TABLE staff_payouts');
}

// Employees (people like Hasan who collect from customers and pay from their own pocket) have their own table.
// They used to be a list of names in the settings. Records point at the employee by name.
function ensureEmployees(database) {
  const exists = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'employees'").get();
  if (exists) return;
  database.exec(`CREATE TABLE employees (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    phone TEXT,
    notes TEXT,
    created_at TEXT,
    created_by TEXT,
    updated_at TEXT
  )`);
  // Move the old list across, plus any name already used on a record, so nothing loses its employee.
  const names = new Map();
  const add = (name) => { const n = String(name || '').trim(); if (n && !names.has(n.toLowerCase())) names.set(n.toLowerCase(), n); };
  const hasTable = (t) => database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const row = hasTable('settings') && database.prepare("SELECT value FROM settings WHERE key = 'staff'").get();
  if (row) { try { for (const p of JSON.parse(row.value) || []) add(p?.name); } catch { /* unreadable list: names on records still come across */ } }
  for (const [table, column] of [['expenses', 'paid_by'], ['maintenance', 'paid_by'], ['documents', 'paid_by'], ['payments', 'collected_by'], ['staff_settlements', 'person']]) {
    if (!hasTable(table)) continue;
    for (const r of database.prepare(`SELECT DISTINCT ${column} AS name FROM ${table} WHERE ${column} IS NOT NULL AND ${column} <> ''`).all()) add(r.name);
  }
  const insert = database.prepare('INSERT INTO employees (id, name, created_at, created_by) VALUES (?, ?, ?, ?)');
  const at = new Date().toISOString();
  for (const name of names.values()) insert.run(crypto.randomUUID(), name, at, 'system');
  if (row) database.exec("DELETE FROM settings WHERE key = 'staff'");
}

// Traffic fines were removed. The table goes only when it is empty, so no real record is ever thrown away.
function dropFines(database) {
  const hasTable = (t) => database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  if (hasTable('fines') && !database.prepare('SELECT 1 FROM fines LIMIT 1').get()) database.exec('DROP TABLE fines');
  const charges = hasTable('rental_charges') && database.prepare('PRAGMA table_info(rental_charges)').all();
  if (charges && charges.some((c) => c.name === 'fine_id') && !database.prepare('SELECT 1 FROM rental_charges WHERE fine_id IS NOT NULL LIMIT 1').get()) {
    database.exec('ALTER TABLE rental_charges DROP COLUMN fine_id');
  }
  if (hasTable('settings')) {
    database.exec("DELETE FROM settings WHERE key = 'fineTypes'");
    const cats = database.prepare("SELECT value FROM settings WHERE key = 'expenseCategories'").get();
    const used = hasTable('expenses') && database.prepare("SELECT 1 FROM expenses WHERE category = 'Traffic fines' LIMIT 1").get();
    if (cats && !used) {
      try {
        const list = JSON.parse(cats.value);
        if (Array.isArray(list) && list.includes('Traffic fines')) {
          database.prepare("UPDATE settings SET value = ? WHERE key = 'expenseCategories'").run(JSON.stringify(list.filter((c) => c !== 'Traffic fines')));
        }
      } catch { /* leave an unreadable list alone */ }
    }
  }
}

function ensureMileage(database) {
  // No foreign keys to cars here: save() deletes and re-inserts the cars table, and a cascade would wipe these rows.
  database.exec(`CREATE TABLE IF NOT EXISTS car_tracking (
    car_id TEXT PRIMARY KEY,
    vehicle_id TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL,
    updated_at TEXT
  )`);
  database.exec(`CREATE TABLE IF NOT EXISTS mileage_log (
    id TEXT PRIMARY KEY,
    car_id TEXT NOT NULL,
    at TEXT NOT NULL,
    km REAL NOT NULL,
    source TEXT NOT NULL,
    ref_type TEXT,
    ref_id TEXT,
    note TEXT,
    lat REAL,
    lng REAL,
    address TEXT,
    created_by TEXT,
    created_at TEXT
  )`);
  database.exec('CREATE INDEX IF NOT EXISTS idx_mileage_car ON mileage_log(car_id, at)');
  database.exec('CREATE INDEX IF NOT EXISTS idx_mileage_ref ON mileage_log(ref_type, ref_id)');
  const expenseColumns = database.prepare('PRAGMA table_info(expenses)').all();
  if (expenseColumns.length && !expenseColumns.some((c) => c.name === 'mileage')) database.exec('ALTER TABLE expenses ADD COLUMN mileage REAL');
}

function ensureDamages(database) {
  database.exec(`CREATE TABLE IF NOT EXISTS damages (
    id TEXT PRIMARY KEY,
    car_id TEXT NOT NULL REFERENCES cars(id),
    at TEXT NOT NULL,
    description TEXT,
    amount REAL,
    method TEXT,
    paid_on TEXT,
    notes TEXT,
    rental_id TEXT,
    customer_id TEXT,
    payment_id TEXT,
    received_by TEXT,
    outside INTEGER NOT NULL DEFAULT 0 CHECK (outside IN (0, 1)),
    payer_name TEXT,
    payer_phone TEXT,
    invoice_id TEXT,
    created_at TEXT,
    created_by TEXT,
    updated_at TEXT
  )`);
  const damageColumns = database.prepare('PRAGMA table_info(damages)').all();
  if (damageColumns.length && !damageColumns.some((c) => c.name === 'outside')) database.exec('ALTER TABLE damages ADD COLUMN outside INTEGER NOT NULL DEFAULT 0');
  if (damageColumns.length && !damageColumns.some((c) => c.name === 'payer_name')) database.exec('ALTER TABLE damages ADD COLUMN payer_name TEXT');
  if (damageColumns.length && !damageColumns.some((c) => c.name === 'payer_phone')) database.exec('ALTER TABLE damages ADD COLUMN payer_phone TEXT');
  if (damageColumns.length && !damageColumns.some((c) => c.name === 'invoice_id')) database.exec('ALTER TABLE damages ADD COLUMN invoice_id TEXT');
  if (damageColumns.length && !damageColumns.some((c) => c.name === 'collected_by')) database.exec('ALTER TABLE damages ADD COLUMN collected_by TEXT');
  if (damageColumns.length && !damageColumns.some((c) => c.name === 'collected_at')) database.exec('ALTER TABLE damages ADD COLUMN collected_at TEXT');
  const chargeColumns = database.prepare('PRAGMA table_info(rental_charges)').all();
  if (chargeColumns.length && !chargeColumns.some((c) => c.name === 'damage_id')) database.exec('ALTER TABLE rental_charges ADD COLUMN damage_id TEXT');
}

function ensureDocumentCost(database) {
  const columns = database.prepare('PRAGMA table_info(documents)').all();
  if (!columns.length) return;
  if (!columns.some((column) => column.name === 'cost')) database.exec('ALTER TABLE documents ADD COLUMN cost REAL');
  if (!columns.some((column) => column.name === 'currency')) database.exec("ALTER TABLE documents ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD'");
  if (!columns.some((column) => column.name === 'cost_date')) database.exec('ALTER TABLE documents ADD COLUMN cost_date TEXT');
}

// Invoice lines carry their dates as text. Until this migration they were written month/date/year;
// the app is now day/month/year. Runs once, recorded in schema_migrations.
function convertInvoiceDatesToDayFirst(database) {
  const name = '002_invoice_dates_day_first';
  if (!database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'invoice_items'").get()) return;
  if (database.prepare('SELECT name FROM schema_migrations WHERE name = ?').get(name)) return;
  database.exec('BEGIN');
  try {
    const update = database.prepare('UPDATE invoice_items SET description = ? WHERE id = ?');
    for (const row of database.prepare('SELECT id, description FROM invoice_items').all()) {
      const next = monthFirstToDayFirst(row.description);
      if (next !== row.description) update.run(next, row.id);
    }
    database.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(name, new Date().toISOString());
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

function ensureRentalSwitches(database) {
  database.exec(`CREATE TABLE IF NOT EXISTS rental_switches (
    id TEXT PRIMARY KEY,
    rental_id TEXT NOT NULL REFERENCES rentals(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    from_car_id TEXT NOT NULL,
    to_car_id TEXT NOT NULL,
    at TEXT NOT NULL,
    from_mileage REAL,
    to_mileage REAL,
    switched_by TEXT
  )`);
}

function ensureRentalFlags(database) {
  const columns = database.prepare('PRAGMA table_info(rentals)').all();
  if (!columns.length) return;
  if (!columns.some((column) => column.name === 'open_ended')) database.exec('ALTER TABLE rentals ADD COLUMN open_ended INTEGER NOT NULL DEFAULT 0');
  if (!columns.some((column) => column.name === 'prepaid')) database.exec('ALTER TABLE rentals ADD COLUMN prepaid INTEGER NOT NULL DEFAULT 0');
  if (!columns.some((column) => column.name === 'prepaid_count')) database.exec('ALTER TABLE rentals ADD COLUMN prepaid_count INTEGER');
  if (!columns.some((column) => column.name === 'prepaid_unit')) database.exec('ALTER TABLE rentals ADD COLUMN prepaid_unit TEXT');
  if (!columns.some((column) => column.name === 'prepaid_amount')) database.exec('ALTER TABLE rentals ADD COLUMN prepaid_amount REAL');
}

function ensureCurrency(database, table) {
  const columns = database.prepare(`PRAGMA table_info(${table})`).all();
  if (columns.length && !columns.some((column) => column.name === 'currency')) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD'`);
  }
}

function settingsFrom(database) {
  const settings = structuredClone(DEFAULT_SETTINGS);
  for (const row of database.prepare('SELECT key, value FROM settings').all()) {
    settings[row.key] = JSON.parse(row.value);
  }
  settings.company = { ...DEFAULT_SETTINGS.company, ...(settings.company || {}) };
  return settings;
}

function countersFrom(database) {
  const counters = {};
  for (const row of database.prepare('SELECT key, value FROM counters').all()) counters[row.key] = row.value;
  return counters;
}

function groupBy(rows, key) {
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row[key])) map.set(row[key], []);
    map.get(row[key]).push(row);
  }
  return map;
}

function load(database) {
  const extras = groupBy(database.prepare('SELECT * FROM rental_extras ORDER BY position').all(), 'rental_id');
  const charges = groupBy(database.prepare('SELECT * FROM rental_charges ORDER BY position').all(), 'rental_id');
  const switches = groupBy(database.prepare('SELECT * FROM rental_switches ORDER BY position').all(), 'rental_id');
  const items = groupBy(database.prepare('SELECT * FROM invoice_items ORDER BY position').all(), 'invoice_id');
  const invoicePayments = groupBy(database.prepare('SELECT * FROM payments ORDER BY created_at').all(), 'invoice_id');
  const payablePayments = groupBy(database.prepare('SELECT * FROM payable_payments ORDER BY created_at').all(), 'payable_id');

  return {
    users: database.prepare('SELECT * FROM users').all().map((row) => ({
      id: row.id, username: row.username, name: row.name, role: row.role, active: !!row.active,
      passwordHash: row.password_hash, mustChangePassword: !!row.must_change_password,
      createdAt: row.created_at, lastLoginAt: row.last_login_at,
    })),
    sessions: database.prepare('SELECT * FROM sessions').all().map((row) => ({
      token: row.token, userId: row.user_id, expiresAt: row.expires_at,
    })),
    cars: database.prepare('SELECT * FROM cars').all().map((row) => ({
      id: row.id, plate: row.plate, make: row.make, model: row.model, year: row.year, color: str(row.color),
      category: str(row.category), transmission: str(row.transmission), fuel: str(row.fuel), seats: row.seats,
      vin: str(row.vin), mileage: row.mileage, dailyRate: row.daily_rate, weeklyRate: row.weekly_rate,
      monthlyRate: row.monthly_rate, deposit: row.deposit, status: row.status, purchaseDate: str(row.purchase_date),
      purchasePrice: row.purchase_price, saleDate: str(row.sale_date), salePrice: row.sale_price ?? null, insuranceExpiry: str(row.insurance_expiry), registrationExpiry: str(row.registration_expiry),
      nextServiceKm: row.next_service_km, nextServiceDate: str(row.next_service_date), notes: str(row.notes),
      createdAt: row.created_at, createdBy: row.created_by, updatedAt: row.updated_at,
    })),
    customers: database.prepare('SELECT * FROM customers').all().map((row) => ({
      id: row.id, type: row.type || 'individual', name: row.name, companyName: str(row.company_name),
      phone: row.phone, phoneCountry: row.phone_country, email: str(row.email), idNumber: str(row.id_number),
      nationality: str(row.nationality), dateOfBirth: str(row.date_of_birth), licenseNumber: str(row.license_number),
      licenseExpiry: str(row.license_expiry), address: str(row.address), blacklisted: !!row.blacklisted,
      notes: str(row.notes), account: !!row.account,
      idDocument: row.id_file_path ? {
        name: row.id_file_name, type: row.id_file_type, size: row.id_file_size,
        storedName: path.basename(row.id_file_path), filePath: row.id_file_path,
      } : null,
      createdAt: row.created_at, createdBy: row.created_by, updatedAt: row.updated_at,
    })),
    vendors: database.prepare('SELECT * FROM vendors').all().map((row) => ({
      id: row.id, name: row.name, contact: str(row.contact), phone: str(row.phone), email: str(row.email),
      category: str(row.category), address: str(row.address), notes: str(row.notes),
      createdAt: row.created_at, createdBy: row.created_by, updatedAt: row.updated_at,
    })),
    rentals: database.prepare('SELECT * FROM rentals').all().map((row) => ({
      id: row.id, number: row.number, carId: row.car_id, customerId: row.customer_id, status: row.status,
      startDate: row.start_date, endDate: row.end_date, openEnded: !!row.open_ended, prepaid: !!row.prepaid, prepaidCount: row.prepaid_count ?? null, prepaidUnit: row.prepaid_unit || null, prepaidAmount: row.prepaid_amount ?? null, rateMode: row.rate_mode, dailyRate: row.daily_rate,
      monthlyRate: row.monthly_rate, discount: row.discount, deposit: row.deposit, kmLimitPerDay: row.km_limit_per_day,
      extraKmRate: row.extra_km_rate, pickupLocation: str(row.pickup_location), returnLocation: str(row.return_location),
      additionalDriver: str(row.additional_driver), notes: str(row.notes), invoiceId: row.invoice_id,
      startMileage: row.start_mileage, endMileage: row.end_mileage, fuelOut: str(row.fuel_out), fuelIn: str(row.fuel_in),
      conditionOut: str(row.condition_out), conditionIn: str(row.condition_in), damageNotes: str(row.damage_notes),
      depositRefunded: !!row.deposit_refunded, returnDate: row.return_date, checkedOutAt: row.checked_out_at,
      checkedOutBy: row.checked_out_by, returnedAt: row.returned_at, returnedBy: row.returned_by,
      cancelReason: str(row.cancel_reason), cancelledAt: row.cancelled_at, createdAt: row.created_at,
      createdBy: row.created_by, updatedAt: row.updated_at,
      extras: (extras.get(row.id) || []).map((extra) => ({ id: extra.id, name: str(extra.name), price: extra.price, perDay: !!extra.per_day })),
      extraCharges: (charges.get(row.id) || []).map((charge) => ({
        id: charge.id, description: str(charge.description), amount: charge.amount,
        ...(charge.damage_id ? { damageId: charge.damage_id } : {}),
      })),
      switches: (switches.get(row.id) || []).map((s) => ({
        id: s.id, fromCarId: s.from_car_id, toCarId: s.to_car_id, at: s.at,
        fromMileage: s.from_mileage, toMileage: s.to_mileage, by: s.switched_by,
      })),
    })),
    invoices: database.prepare('SELECT * FROM invoices').all().map((row) => ({
      id: row.id, number: row.number, status: row.status, customerId: row.customer_id, carId: row.car_id,
      rentalId: row.rental_id, date: row.date, dueDate: str(row.due_date), discount: row.discount,
      discountRate: row.discount_rate, taxRate: row.tax_rate, applyVat: !!row.apply_vat, notes: str(row.notes),
      voidReason: str(row.void_reason), createdAt: row.created_at, updatedAt: row.updated_at,
      items: (items.get(row.id) || []).map((item) => ({ id: item.id, description: str(item.description), qty: item.qty, unitPrice: item.unit_price })),
      payments: (invoicePayments.get(row.id) || []).map((payment) => ({
        id: payment.id, date: payment.date, amount: payment.amount, method: str(payment.method),
        reference: str(payment.reference), receivedBy: payment.received_by, createdAt: payment.created_at,
        collectedBy: str(payment.collected_by), collectedAt: str(payment.collected_at), settledId: payment.settled_id || '', accountPaymentId: payment.account_payment_id || '', costRef: payment.cost_ref || '',
      })),
    })),
    maintenance: database.prepare('SELECT * FROM maintenance').all().map((row) => ({
      id: row.id, carId: row.car_id, type: row.type, description: str(row.description), date: row.date,
      mileage: row.mileage, cost: row.cost, currency: row.currency === 'LBP' ? 'LBP' : 'USD', vendor: str(row.vendor), status: row.status,
      nextServiceKm: row.next_service_km, nextServiceDate: str(row.next_service_date), notes: str(row.notes), paidBy: str(row.paid_by), settledId: row.settled_id || '', rentalId: row.rental_id || '',
      createdAt: row.created_at, createdBy: row.created_by, updatedAt: row.updated_at,
    })),
    expenses: database.prepare('SELECT * FROM expenses').all().map((row) => ({
      id: row.id, date: row.date, category: row.category, carId: row.car_id, amount: row.amount,
      currency: row.currency === 'LBP' ? 'LBP' : 'USD', vendor: str(row.vendor), description: str(row.description), paymentMethod: str(row.payment_method),
      reference: str(row.reference), mileage: row.mileage ?? null, paidBy: str(row.paid_by), settledId: row.settled_id || '', rentalId: row.rental_id || '', initialCost: !!row.initial_cost, createdAt: row.created_at, createdBy: row.created_by,
    })),
    damages: database.prepare('SELECT * FROM damages').all().map((row) => ({
      id: row.id, carId: row.car_id, at: row.at, description: str(row.description), amount: row.amount,
      method: str(row.method), paidOn: str(row.paid_on), notes: str(row.notes), rentalId: row.rental_id || null,
      customerId: row.customer_id || null, paymentId: row.payment_id || null, receivedBy: row.received_by || null,
      outside: !!row.outside, payerName: str(row.payer_name), payerPhone: str(row.payer_phone), invoiceId: row.invoice_id || null,
      collectedBy: str(row.collected_by), collectedAt: str(row.collected_at),
      createdAt: row.created_at, createdBy: row.created_by, updatedAt: row.updated_at,
    })),
    payables: database.prepare('SELECT * FROM payables').all().map((row) => ({
      id: row.id, person: row.person, phone: str(row.phone), vendorId: row.vendor_id, reason: str(row.reason),
      amount: row.amount, date: row.date, dueDate: str(row.due_date), notes: str(row.notes),
      createdAt: row.created_at, createdBy: row.created_by, updatedAt: row.updated_at,
      payments: (payablePayments.get(row.id) || []).map((payment) => ({
        id: payment.id, date: payment.date, amount: payment.amount, method: str(payment.method),
        note: str(payment.note), paidBy: payment.paid_by, createdAt: payment.created_at,
      })),
    })),
    documents: database.prepare('SELECT * FROM documents').all().map((row) => ({
      id: row.id, title: row.title, category: str(row.category), notes: str(row.notes), expiresOn: str(row.expires_on),
      fileName: row.file_name, mime: row.mime, size: row.size, filePath: row.file_path,
      storedName: row.file_path ? path.basename(row.file_path) : '',
      cost: row.cost ?? null, currency: row.currency === 'LBP' ? 'LBP' : 'USD', costDate: str(row.cost_date), paidBy: str(row.paid_by), settledId: row.settled_id || '',
      createdAt: row.created_at, createdBy: row.created_by, updatedAt: row.updated_at,
    })),
    employees: database.prepare('SELECT * FROM employees ORDER BY name COLLATE NOCASE').all().map((row) => ({
      id: row.id, name: row.name, phone: str(row.phone), notes: str(row.notes), createdAt: row.created_at, createdBy: row.created_by, updatedAt: row.updated_at,
    })),
    staffSettlements: database.prepare('SELECT * FROM staff_settlements ORDER BY closed_at').all().map((row) => ({
      id: row.id, person: row.person, closedAt: row.closed_at,
      collected: { USD: row.collected_usd || 0, LBP: row.collected_lbp || 0 }, paid: { USD: row.paid_usd || 0, LBP: row.paid_lbp || 0 },
      collectedCount: row.collected_count || 0, paidCount: row.paid_count || 0, note: str(row.note), createdBy: row.created_by || '',
    })),
    settings: settingsFrom(database),
    counters: countersFrom(database),
  };
}

function persist(database, data, extra) {
  const run = (sql, ...params) => database.prepare(sql).run(...params);
  database.exec('BEGIN');
  database.exec('PRAGMA defer_foreign_keys = ON');
  try {
    for (const table of TABLES) database.prepare(`DELETE FROM ${table}`).run();

    for (const user of data.users) {
      run(`INSERT INTO users (id, username, name, role, active, password_hash, must_change_password, created_at, last_login_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        user.id, user.username, user.name, user.role, bit(user.active !== false), user.passwordHash,
        bit(user.mustChangePassword), user.createdAt, user.lastLoginAt || null);
    }
    for (const session of data.sessions) {
      run('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)', session.token, session.userId, session.expiresAt);
    }
    for (const car of data.cars) {
      run(`INSERT INTO cars (id, plate, make, model, year, color, category, transmission, fuel, seats, vin, mileage,
            daily_rate, weekly_rate, monthly_rate, deposit, status, purchase_date, purchase_price, insurance_expiry,
            registration_expiry, next_service_km, next_service_date, notes, created_at, created_by, updated_at, sale_date, sale_price)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        car.id, car.plate, car.make, car.model, int(car.year), nil(car.color), nil(car.category), nil(car.transmission),
        nil(car.fuel), int(car.seats), nil(car.vin), num(car.mileage), num(car.dailyRate), num(car.weeklyRate),
        num(car.monthlyRate), num(car.deposit), car.status || 'available', nil(car.purchaseDate), num(car.purchasePrice),
        nil(car.insuranceExpiry), nil(car.registrationExpiry), num(car.nextServiceKm), nil(car.nextServiceDate),
        nil(car.notes), car.createdAt || null, car.createdBy || null, car.updatedAt || null, nil(car.saleDate), num(car.salePrice));
    }
    for (const customer of data.customers) {
      const doc = customer.idDocument;
      run(`INSERT INTO customers (id, type, name, company_name, phone, phone_country, email, id_number, nationality,
            date_of_birth, license_number, license_expiry, address, blacklisted, notes, id_file_name, id_file_type,
            id_file_size, id_file_path, created_at, created_by, updated_at, account)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        customer.id, customer.type || 'individual', customer.name, nil(customer.companyName), customer.phone,
        nil(customer.phoneCountry), nil(customer.email), nil(customer.idNumber), nil(customer.nationality),
        nil(customer.dateOfBirth), nil(customer.licenseNumber), nil(customer.licenseExpiry), nil(customer.address),
        bit(customer.blacklisted), nil(customer.notes), doc ? nil(doc.name) : null, doc ? nil(doc.type) : null,
        doc?.size ?? null, doc?.filePath || (doc?.storedName ? `uploads/${doc.storedName}` : null),
        customer.createdAt || null, customer.createdBy || null, customer.updatedAt || null, bit(customer.account));
    }
    for (const vendor of data.vendors) {
      run(`INSERT INTO vendors (id, name, contact, phone, email, category, address, notes, created_at, created_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        vendor.id, vendor.name, nil(vendor.contact), nil(vendor.phone), nil(vendor.email), nil(vendor.category),
        nil(vendor.address), nil(vendor.notes), vendor.createdAt || null, vendor.createdBy || null, vendor.updatedAt || null);
    }
    for (const rental of data.rentals) {
      run(`INSERT INTO rentals (id, number, car_id, customer_id, status, start_date, end_date, rate_mode, daily_rate,
            monthly_rate, discount, deposit, km_limit_per_day, extra_km_rate, pickup_location, return_location,
            additional_driver, notes, invoice_id, start_mileage, end_mileage, fuel_out, fuel_in, condition_out,
            condition_in, damage_notes, deposit_refunded, return_date, checked_out_at, checked_out_by, returned_at,
            returned_by, cancel_reason, cancelled_at, created_at, created_by, updated_at, open_ended, prepaid, prepaid_count, prepaid_unit, prepaid_amount)
           VALUES (${Array(42).fill('?').join(', ')})`,
        rental.id, rental.number, rental.carId, rental.customerId, rental.status, rental.startDate, rental.endDate,
        rental.rateMode === 'monthly' ? 'monthly' : 'daily', num(rental.dailyRate), num(rental.monthlyRate),
        num(rental.discount), num(rental.deposit), num(rental.kmLimitPerDay), num(rental.extraKmRate),
        nil(rental.pickupLocation), nil(rental.returnLocation), nil(rental.additionalDriver), nil(rental.notes),
        nil(rental.invoiceId), num(rental.startMileage), num(rental.endMileage), nil(rental.fuelOut), nil(rental.fuelIn),
        nil(rental.conditionOut), nil(rental.conditionIn), nil(rental.damageNotes), bit(rental.depositRefunded),
        rental.returnDate || null, rental.checkedOutAt || null, rental.checkedOutBy || null, rental.returnedAt || null,
        rental.returnedBy || null, nil(rental.cancelReason), rental.cancelledAt || null, rental.createdAt || null,
        rental.createdBy || null, rental.updatedAt || null, bit(rental.openEnded), bit(rental.prepaid),
        int(rental.prepaidCount), rental.prepaidUnit === 'months' || rental.prepaidUnit === 'days' ? rental.prepaidUnit : null,
        num(rental.prepaidAmount));
      (rental.extras || []).forEach((extra, position) => {
        run('INSERT INTO rental_extras (id, rental_id, position, name, price, per_day) VALUES (?, ?, ?, ?, ?, ?)',
          idOf(extra), rental.id, position, nil(extra.name), num(extra.price), bit(extra.perDay));
      });
      (rental.extraCharges || []).forEach((charge, position) => {
        run('INSERT INTO rental_charges (id, rental_id, position, description, amount, damage_id) VALUES (?, ?, ?, ?, ?, ?)',
          idOf(charge), rental.id, position, nil(charge.description), num(charge.amount), nil(charge.damageId));
      });
      (rental.switches || []).forEach((s, position) => {
        run('INSERT INTO rental_switches (id, rental_id, position, from_car_id, to_car_id, at, from_mileage, to_mileage, switched_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          idOf(s), rental.id, position, s.fromCarId, s.toCarId, s.at, num(s.fromMileage), num(s.toMileage), s.by || null);
      });
    }
    for (const invoice of data.invoices) {
      run(`INSERT INTO invoices (id, number, status, customer_id, car_id, rental_id, date, due_date, discount,
            discount_rate, tax_rate, apply_vat, notes, void_reason, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        invoice.id, invoice.number, invoice.status === 'void' ? 'void' : 'issued', invoice.customerId, nil(invoice.carId),
        nil(invoice.rentalId), invoice.date, nil(invoice.dueDate), num(invoice.discount),
        invoice.discountRate == null ? null : num(invoice.discountRate), num(invoice.taxRate), bit(invoice.applyVat !== false),
        nil(invoice.notes), nil(invoice.voidReason), invoice.createdAt || null, invoice.updatedAt || null);
      (invoice.items || []).forEach((item, position) => {
        run('INSERT INTO invoice_items (id, invoice_id, position, description, qty, unit_price) VALUES (?, ?, ?, ?, ?, ?)',
          idOf(item), invoice.id, position, nil(item.description), num(item.qty), num(item.unitPrice));
      });
      (invoice.payments || []).forEach((payment) => {
        run('INSERT INTO payments (id, invoice_id, date, amount, method, reference, received_by, created_at, collected_by, collected_at, settled_id, account_payment_id, cost_ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          idOf(payment), invoice.id, payment.date, num(payment.amount), nil(payment.method), nil(payment.reference),
          payment.receivedBy || null, payment.createdAt || null, nil(payment.collectedBy), nil(payment.collectedAt), nil(payment.settledId), nil(payment.accountPaymentId), nil(payment.costRef));
      });
    }
    for (const job of data.maintenance) {
      run(`INSERT INTO maintenance (id, car_id, type, description, date, mileage, cost, currency, vendor, status, next_service_km,
            next_service_date, notes, created_at, created_by, updated_at, paid_by, settled_id, rental_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        job.id, job.carId, job.type, nil(job.description), job.date, num(job.mileage), num(job.cost), job.currency === 'LBP' ? 'LBP' : 'USD', nil(job.vendor),
        job.status || 'scheduled', num(job.nextServiceKm), nil(job.nextServiceDate), nil(job.notes),
        job.createdAt || null, job.createdBy || null, job.updatedAt || null, nil(job.paidBy), nil(job.settledId), nil(job.rentalId));
    }
    for (const expense of data.expenses) {
      run(`INSERT INTO expenses (id, date, category, car_id, amount, currency, vendor, description, payment_method, reference, mileage, created_at, created_by, paid_by, settled_id, rental_id, initial_cost)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        expense.id, expense.date, expense.category, nil(expense.carId), num(expense.amount), expense.currency === 'LBP' ? 'LBP' : 'USD', nil(expense.vendor),
        nil(expense.description), nil(expense.paymentMethod), nil(expense.reference), num(expense.mileage), expense.createdAt || null, expense.createdBy || null,
        nil(expense.paidBy), nil(expense.settledId), nil(expense.rentalId), bit(expense.initialCost));
    }
    for (const damage of data.damages || []) {
      run(`INSERT INTO damages (id, car_id, at, description, amount, method, paid_on, notes, rental_id, customer_id, payment_id, received_by, outside, payer_name, payer_phone, invoice_id, created_at, created_by, updated_at, collected_by, collected_at)
           VALUES (${Array(21).fill('?').join(', ')})`,
        damage.id, damage.carId, damage.at, nil(damage.description), num(damage.amount), nil(damage.method), nil(damage.paidOn),
        nil(damage.notes), nil(damage.rentalId), nil(damage.customerId), nil(damage.paymentId), damage.receivedBy || null,
        bit(damage.outside), nil(damage.payerName), nil(damage.payerPhone), nil(damage.invoiceId),
        damage.createdAt || null, damage.createdBy || null, damage.updatedAt || null, nil(damage.collectedBy), nil(damage.collectedAt));
    }
    for (const payable of data.payables) {
      run(`INSERT INTO payables (id, person, phone, vendor_id, reason, amount, date, due_date, notes, created_at, created_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        payable.id, payable.person, nil(payable.phone), nil(payable.vendorId), nil(payable.reason), num(payable.amount),
        payable.date, nil(payable.dueDate), nil(payable.notes), payable.createdAt || null, payable.createdBy || null, payable.updatedAt || null);
      (payable.payments || []).forEach((payment) => {
        run('INSERT INTO payable_payments (id, payable_id, date, amount, method, note, paid_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          idOf(payment), payable.id, payment.date, num(payment.amount), nil(payment.method), nil(payment.note),
          payment.paidBy || null, payment.createdAt || null);
      });
    }
    for (const doc of data.documents) {
      const filePath = doc.filePath || (doc.storedName ? `uploads/${doc.storedName}` : null);
      run(`INSERT INTO documents (id, title, category, notes, expires_on, file_name, mime, size, file_path, cost, currency, cost_date, created_at, created_by, updated_at, paid_by, settled_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        doc.id, doc.title, nil(doc.category), nil(doc.notes), nil(doc.expiresOn), doc.fileName || null, doc.mime || null,
        doc.size ?? null, filePath, num(doc.cost), doc.currency === 'LBP' ? 'LBP' : 'USD', nil(doc.costDate),
        doc.createdAt || null, doc.createdBy || null, doc.updatedAt || null, nil(doc.paidBy), nil(doc.settledId));
    }
    for (const e of data.employees || []) {
      run('INSERT INTO employees (id, name, phone, notes, created_at, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        idOf(e), e.name, nil(e.phone), nil(e.notes), e.createdAt || null, e.createdBy || null, e.updatedAt || null);
    }
    for (const st of data.staffSettlements || []) {
      run(`INSERT INTO staff_settlements (id, person, closed_at, collected_usd, collected_lbp, paid_usd, paid_lbp, collected_count, paid_count, note, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        st.id, st.person, st.closedAt, num(st.collected?.USD) || 0, num(st.collected?.LBP) || 0, num(st.paid?.USD) || 0, num(st.paid?.LBP) || 0,
        int(st.collectedCount) || 0, int(st.paidCount) || 0, nil(st.note), st.createdBy || null);
    }
    const insertSetting = database.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
    for (const [key, value] of Object.entries(data.settings || {})) insertSetting.run(key, JSON.stringify(value));
    const insertCounter = database.prepare('INSERT INTO counters (key, value) VALUES (?, ?)');
    for (const [key, value] of Object.entries(data.counters || {})) insertCounter.run(key, value);
    extra?.();

    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

function snapshot(database, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.partial`;
  fs.rmSync(tmp, { force: true });
  database.exec(`VACUUM INTO '${quotePath(tmp)}'`);
  fs.renameSync(tmp, dest);
}

function assertBackup(file) {
  const header = fs.readFileSync(file).subarray(0, 16).toString('utf8');
  if (!header.startsWith('SQLite format 3')) throw new BackupError('Not a valid backup file');
  const probe = new DatabaseSync(file, { readOnly: true });
  try {
    probe.exec('PRAGMA foreign_keys = ON');
    const tables = probe.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);
    for (const name of ['users', 'cars', 'customers', 'rentals', 'invoices', 'vendors', 'payables', 'documents']) {
      if (!tables.includes(name)) throw new BackupError('Not a valid backup file');
    }
    const admin = probe.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();
    if (!admin) throw new BackupError('Not a valid backup file');
  } finally {
    probe.close();
  }
}

export function createDb(dir) {
  fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'uploads'), { recursive: true });
  const file = path.join(dir, 'gorent.sqlite');
  let database = openDatabase(file);
  migrate(database);
  const data = load(database);
  /** carId → tracker state (see shared/tracker.js). */
  const tracking = new Map();
  /** Odometer history writes and deletes waiting for the next save. */
  let pending = [];
  const dirtyTracks = new Set();

  function loadTracking() {
    tracking.clear();
    for (const row of database.prepare('SELECT car_id, state FROM car_tracking').all()) {
      try { tracking.set(row.car_id, JSON.parse(row.state)); } catch { /* skip a damaged row */ }
    }
  }
  loadTracking();

  function reload() {
    const fresh = load(database);
    for (const key of Object.keys(data)) delete data[key];
    Object.assign(data, fresh);
    loadTracking();
    pending = [];
    dirtyTracks.clear();
  }

  const insertKm = (row) => database.prepare(`INSERT INTO mileage_log (id, car_id, at, km, source, ref_type, ref_id, note, lat, lng, address, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    row.id || crypto.randomUUID(), row.carId, row.at, round2(row.km), row.source, nil(row.refType), nil(row.refId), nil(row.note),
    row.lat ?? null, row.lng ?? null, nil(row.address), nil(row.createdBy), row.createdAt || new Date().toISOString());

  /** Write queued history rows, changed tracker states and the given settings keys. Runs inside a transaction. */
  function flush(settingKeys = []) {
    for (const op of pending) {
      if (op.insert) insertKm(op.insert);
      else if (op.removeRef) {
        const { refType, refId, sources } = op.removeRef;
        if (sources?.length) database.prepare(`DELETE FROM mileage_log WHERE ref_type = ? AND ref_id = ? AND source IN (${sources.map(() => '?').join(', ')})`).run(refType, refId, ...sources);
        else database.prepare('DELETE FROM mileage_log WHERE ref_type = ? AND ref_id = ?').run(refType, refId);
      } else if (op.removeCar) {
        database.prepare('DELETE FROM mileage_log WHERE car_id = ?').run(op.removeCar);
        database.prepare('DELETE FROM car_tracking WHERE car_id = ?').run(op.removeCar);
      }
    }
    pending = [];
    for (const carId of dirtyTracks) {
      const state = tracking.get(carId);
      if (!state) database.prepare('DELETE FROM car_tracking WHERE car_id = ?').run(carId);
      else {
        database.prepare('DELETE FROM car_tracking WHERE vehicle_id = ? AND car_id <> ?').run(String(state.vehicleId), carId);
        database.prepare(`INSERT INTO car_tracking (car_id, vehicle_id, state, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(car_id) DO UPDATE SET vehicle_id = excluded.vehicle_id, state = excluded.state, updated_at = excluded.updated_at`)
          .run(carId, String(state.vehicleId), JSON.stringify(state), new Date().toISOString());
      }
    }
    dirtyTracks.clear();
    const setting = database.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    for (const key of settingKeys) setting.run(key, JSON.stringify(data.settings[key] ?? null));
  }

  return {
    data,
    file,
    tracking,
    id: () => crypto.randomUUID(),
    nextNumber(key, prefix) {
      data.counters[key] = (data.counters[key] || 0) + 1;
      return `${prefix}${String(data.counters[key]).padStart(6, '0')}`;
    },
    /** Queue an odometer history row. It is written by the next save(). */
    logKm(row) { pending.push({ insert: { ...row, id: row.id || crypto.randomUUID() } }); },
    /** Queue removal of the history rows written for a record (e.g. a return that was undone). */
    unlogKm(refType, refId, sources) { pending.push({ removeRef: { refType, refId, sources } }); },
    forgetCar(carId) { tracking.delete(carId); dirtyTracks.delete(carId); pending.push({ removeCar: carId }); },
    touchTracking(carId) { dirtyTracks.add(carId); },
    /** Drop queued history work after a request failed half way. */
    discard() { pending = []; },
    /** Tracker poll: write its rows, the cars' odometers and its status without rewriting every table. */
    saveTracker(carIds = [], settingKeys = []) {
      database.exec('BEGIN');
      try {
        const update = database.prepare('UPDATE cars SET mileage = ? WHERE id = ?');
        for (const carId of carIds) {
          const car = data.cars.find((c) => c.id === carId);
          if (car) update.run(num(car.mileage), carId);
        }
        flush(settingKeys);
        database.exec('COMMIT');
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
    mileageRows(carId, { from, to, limit = 500 } = {}) {
      const where = ['car_id = ?'];
      const params = [carId];
      if (from) { where.push('at >= ?'); params.push(from); }
      if (to) { where.push('at <= ?'); params.push(to); }
      return database.prepare(`SELECT * FROM mileage_log WHERE ${where.join(' AND ')} ORDER BY at DESC, created_at DESC LIMIT ?`)
        .all(...params, Math.max(1, Math.min(5000, +limit || 500)))
        .map((row) => ({
          id: row.id, carId: row.car_id, at: row.at, km: row.km, source: row.source, refType: row.ref_type, refId: row.ref_id,
          note: str(row.note), lat: row.lat, lng: row.lng, address: str(row.address), createdBy: row.created_by, createdAt: row.created_at,
        }));
    },
    /** The history rows on either side of a moment, for reading the odometer at that time. */
    mileageAround(carId, at) {
      const map = (row) => row && { at: row.at, km: row.km, source: row.source, refType: row.ref_type, refId: row.ref_id, address: str(row.address), lat: row.lat, lng: row.lng };
      const before = database.prepare('SELECT * FROM mileage_log WHERE car_id = ? AND at <= ? ORDER BY at DESC LIMIT 1').get(carId, at);
      const after = database.prepare('SELECT * FROM mileage_log WHERE car_id = ? AND at > ? ORDER BY at ASC LIMIT 1').get(carId, at);
      return [map(before), map(after)].filter(Boolean);
    },
    save() {
      persist(database, data, () => flush());
      const daily = path.join(dir, 'backups', `gorent-${new Date().toISOString().slice(0, 10)}.sqlite`);
      if (!fs.existsSync(daily)) {
        try { snapshot(database, daily); } catch (error) { console.error('Daily backup failed:', error.message); }
      }
    },
    snapshot(dest) { snapshot(database, dest); },
    /** Rewrite the file from scratch and empty the write-ahead log, so nothing deleted can be read back from disk. */
    compact() {
      database.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      database.exec('VACUUM');
      database.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    },
    restoreFile(bytes, session) {
      if (!Buffer.isBuffer(bytes) || bytes.length < 16) throw new BackupError('Not a valid backup file');
      const incoming = path.join(dir, 'backups', `restore-${crypto.randomUUID()}.sqlite`);
      fs.writeFileSync(incoming, bytes);
      const backup = `${file}.bak`;
      let closed = false;
      let replaced = false;
      try {
        assertBackup(incoming);
        database.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        database.close();
        closed = true;
        fs.rmSync(backup, { force: true });
        if (fs.existsSync(file)) fs.renameSync(file, backup);
        fs.rmSync(`${file}-wal`, { force: true });
        fs.rmSync(`${file}-shm`, { force: true });
        fs.copyFileSync(incoming, file);
        replaced = true;
        database = openDatabase(file);
        closed = false;
        // An older backup may predate later tables and columns
        migrate(database);
        if (session?.token) {
          const user = database.prepare('SELECT id FROM users WHERE id = ?').get(session.userId)
            || database.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').get(session.username)
            || (session.role === 'admin' ? database.prepare("SELECT id FROM users WHERE role = 'admin' AND active = 1 LIMIT 1").get() : null);
          if (user) database.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(session.token, user.id, session.expiresAt);
        }
        reload();
        fs.rmSync(backup, { force: true });
      } catch (error) {
        if (closed) {
          if (!replaced && fs.existsSync(backup) && !fs.existsSync(file)) fs.renameSync(backup, file);
          try { database = openDatabase(file); reload(); } catch { /* report the original error */ }
        }
        if (error instanceof BackupError) throw error;
        throw new BackupError(error.message || 'Not a valid backup file');
      } finally {
        fs.rmSync(incoming, { force: true });
      }
    },
  };
}

