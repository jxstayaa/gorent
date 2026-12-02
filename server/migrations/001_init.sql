-- One migration for the GoRent back office. Business rows live in these tables.
-- Uploaded bytes stay on disk; these rows store metadata and a relative file path.

CREATE TABLE schema_migrations (
  name TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL COLLATE NOCASE UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'staff')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  password_hash TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1)),
  created_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);

CREATE TABLE cars (
  id TEXT PRIMARY KEY,
  plate TEXT NOT NULL COLLATE NOCASE UNIQUE,
  make TEXT NOT NULL,
  model TEXT NOT NULL,
  year INTEGER,
  color TEXT,
  category TEXT,
  transmission TEXT,
  fuel TEXT,
  seats INTEGER,
  vin TEXT,
  mileage REAL,
  daily_rate REAL,
  weekly_rate REAL,
  monthly_rate REAL,
  deposit REAL,
  status TEXT NOT NULL CHECK (status IN ('available', 'rented', 'maintenance', 'out_of_service')),
  purchase_date TEXT,
  purchase_price REAL,
  insurance_expiry TEXT,
  registration_expiry TEXT,
  next_service_km REAL,
  next_service_date TEXT,
  notes TEXT,
  created_at TEXT,
  created_by TEXT,
  updated_at TEXT
);

CREATE TABLE customers (
  id TEXT PRIMARY KEY,
  type TEXT,
  name TEXT NOT NULL,
  company_name TEXT,
  phone TEXT NOT NULL,
  phone_country TEXT,
  email TEXT,
  id_number TEXT,
  nationality TEXT,
  date_of_birth TEXT,
  license_number TEXT,
  license_expiry TEXT,
  address TEXT,
  blacklisted INTEGER NOT NULL DEFAULT 0 CHECK (blacklisted IN (0, 1)),
  notes TEXT,
  id_file_name TEXT,
  id_file_type TEXT,
  id_file_size INTEGER,
  id_file_path TEXT,
  created_at TEXT,
  created_by TEXT,
  updated_at TEXT
);

CREATE TABLE vendors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  contact TEXT,
  phone TEXT,
  email TEXT,
  category TEXT,
  address TEXT,
  notes TEXT,
  created_at TEXT,
  created_by TEXT,
  updated_at TEXT
);

CREATE TABLE rentals (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  car_id TEXT NOT NULL REFERENCES cars(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  status TEXT NOT NULL CHECK (status IN ('reserved', 'active', 'completed', 'cancelled')),
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  open_ended INTEGER NOT NULL DEFAULT 0,
  prepaid INTEGER NOT NULL DEFAULT 0,
  prepaid_count INTEGER,
  prepaid_unit TEXT,
  prepaid_amount REAL,
  rate_mode TEXT NOT NULL CHECK (rate_mode IN ('daily', 'monthly')),
  daily_rate REAL,
  monthly_rate REAL,
  discount REAL,
  deposit REAL,
  km_limit_per_day REAL,
  extra_km_rate REAL,
  pickup_location TEXT,
  return_location TEXT,
  additional_driver TEXT,
  notes TEXT,
  invoice_id TEXT,
  start_mileage REAL,
  end_mileage REAL,
  fuel_out TEXT,
  fuel_in TEXT,
  condition_out TEXT,
  condition_in TEXT,
  damage_notes TEXT,
  deposit_refunded INTEGER NOT NULL DEFAULT 0 CHECK (deposit_refunded IN (0, 1)),
  return_date TEXT,
  checked_out_at TEXT,
  checked_out_by TEXT,
  returned_at TEXT,
  returned_by TEXT,
  cancel_reason TEXT,
  cancelled_at TEXT,
  created_at TEXT,
  created_by TEXT,
  updated_at TEXT
);

CREATE TABLE rental_extras (
  id TEXT PRIMARY KEY,
  rental_id TEXT NOT NULL REFERENCES rentals(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  name TEXT,
  price REAL,
  per_day INTEGER NOT NULL DEFAULT 0 CHECK (per_day IN (0, 1))
);

CREATE TABLE rental_charges (
  id TEXT PRIMARY KEY,
  rental_id TEXT NOT NULL REFERENCES rentals(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  description TEXT,
  amount REAL,
  fine_id TEXT,
  damage_id TEXT
);

CREATE TABLE damages (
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
);

CREATE TABLE rental_switches (
  id TEXT PRIMARY KEY,
  rental_id TEXT NOT NULL REFERENCES rentals(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  from_car_id TEXT NOT NULL,
  to_car_id TEXT NOT NULL,
  at TEXT NOT NULL,
  from_mileage REAL,
  to_mileage REAL,
  switched_by TEXT
);

CREATE TABLE invoices (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('issued', 'void')),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  car_id TEXT REFERENCES cars(id),
  rental_id TEXT REFERENCES rentals(id),
  date TEXT,
  due_date TEXT,
  discount REAL,
  discount_rate REAL,
  tax_rate REAL,
  apply_vat INTEGER NOT NULL DEFAULT 1 CHECK (apply_vat IN (0, 1)),
  notes TEXT,
  void_reason TEXT,
  created_at TEXT,
  updated_at TEXT
);

CREATE TABLE invoice_items (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  description TEXT,
  qty REAL,
  unit_price REAL
);

CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  date TEXT,
  amount REAL,
  method TEXT,
  reference TEXT,
  received_by TEXT,
  created_at TEXT
);

CREATE TABLE maintenance (
  id TEXT PRIMARY KEY,
  car_id TEXT NOT NULL REFERENCES cars(id),
  type TEXT NOT NULL,
  description TEXT,
  date TEXT NOT NULL,
  mileage REAL,
  cost REAL,
  currency TEXT NOT NULL DEFAULT 'USD',
  vendor TEXT,
  status TEXT NOT NULL CHECK (status IN ('scheduled', 'in_progress', 'completed')),
  next_service_km REAL,
  next_service_date TEXT,
  notes TEXT,
  created_at TEXT,
  created_by TEXT,
  updated_at TEXT
);

CREATE TABLE expenses (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  category TEXT NOT NULL,
  car_id TEXT REFERENCES cars(id),
  amount REAL,
  currency TEXT NOT NULL DEFAULT 'USD',
  vendor TEXT,
  description TEXT,
  payment_method TEXT,
  reference TEXT,
  created_at TEXT,
  created_by TEXT
);

CREATE TABLE payables (
  id TEXT PRIMARY KEY,
  person TEXT NOT NULL,
  phone TEXT,
  vendor_id TEXT REFERENCES vendors(id),
  reason TEXT,
  amount REAL NOT NULL,
  date TEXT NOT NULL,
  due_date TEXT,
  notes TEXT,
  created_at TEXT,
  created_by TEXT,
  updated_at TEXT
);

CREATE TABLE payable_payments (
  id TEXT PRIMARY KEY,
  payable_id TEXT NOT NULL REFERENCES payables(id) ON DELETE CASCADE,
  date TEXT,
  amount REAL,
  method TEXT,
  note TEXT,
  paid_by TEXT,
  created_at TEXT
);

CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT,
  notes TEXT,
  expires_on TEXT,
  file_name TEXT,
  mime TEXT,
  size INTEGER,
  file_path TEXT,
  cost REAL,
  currency TEXT NOT NULL DEFAULT 'USD',
  cost_date TEXT,
  created_at TEXT,
  created_by TEXT,
  updated_at TEXT
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE counters (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);

CREATE INDEX idx_rentals_car ON rentals(car_id, status);
CREATE INDEX idx_rentals_customer ON rentals(customer_id);
CREATE INDEX idx_invoices_customer ON invoices(customer_id);
CREATE INDEX idx_invoices_date ON invoices(date);
CREATE INDEX idx_maintenance_car ON maintenance(car_id, status);
CREATE INDEX idx_expenses_car ON expenses(car_id);
CREATE INDEX idx_payables_vendor ON payables(vendor_id);
CREATE INDEX idx_sessions_user ON sessions(user_id);
