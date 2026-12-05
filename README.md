<p align="center"><img src="public/logo.png" alt="GoRent – car rental services" width="320"></p>

# GoRent — Back Office

Internal back-office for the GoRent car rental company. It covers the fleet, rentals, maintenance, invoices, expenses and profit.
There's no public website or customer portal; it's for staff only.

- **UI:** Preact + Vite, hash routing, no UI framework
- **Server:** one Node.js process serves the API and the built UI. Phone validation uses libphonenumber-js (Lebanon by default). ID text recognition uses Tesseract with English and Arabic.
- **Storage:** SQLite (`data/gorent.sqlite`) with foreign keys. Uploaded ID scans and agency papers live in `data/uploads/`. The database stores the file path and metadata only.

---

## Contents

1. [Features](#features)
2. [Requirements](#requirements)
3. [Environment setup](#environment-setup)
4. [Running locally](#running-locally)
5. [Production deployment](#production-deployment)
6. [Updating a running server](#updating-a-running-server)
7. [Backups & restore](#backups--restore)
8. [Project structure](#project-structure)
9. [Troubleshooting](#troubleshooting)

---

## Features

| Area | What it does |
|---|---|
| **Dashboard** | Greeting, today's pick-ups and returns, overdue cars, the next 7 days, fleet count and utilization, this month's revenue, costs and profit, what customers owe, and what the company owes |
| **Rentals** | Reserved, out now, overdue, completed, cancelled, and all. Create, edit, check out, return, cancel, and print the agreement. Daily billing, or monthly (30 days = 1 month). Money paid upfront is a dollar payment recorded by hand ("Add pre-payment"), never turned into days. Each rental shows Total (days × rate; an open return counts the days so far), Paid and Balance (never below $0) |
| **Planner** | Fleet timeline for 7, 14, or 30 days. Click an empty day to book. Click a booking to open it |
| **Fleet** | Plate, rates (daily / weekly / monthly), deposit, documents, service dates, profit and utilization. Rented and maintenance are derived from rentals and open jobs |
| **Customers** | Person or company, phone with country code, ID upload, license, blacklist, rental history, balance due |
| **Maintenance** | Scheduled, in the garage, or completed. A car in the garage cannot be rented. Completing a job updates mileage and the next service |
| **GPS & mileage** | SOFTRASYS EyeManager feed, polled every 2 minutes. Each car shows its live position, speed and odometer. Every reading is kept in the car's **Mileage** tab: pick-up, return, car switches, garage visits, fuel stops, dashboard readings and GPS samples (every 15 min while driving and at engine off). Alerts flag a car moving with no rental |
| **Damage** | A customer (or someone from outside) pays for damage. The money is recorded on the rental's invoice at once, even while the car is still out, with who collected it |
| **Invoices** | From a rental or entered by hand. Line items, VAT, percent or fixed discount, partial payments, void, print, CSV. Revenue is the invoice date, excluding tax |
| **Expenses** | Date, category, optional car, cost in US$ or L.L, saved vendor, payment method. CSV. Repairs stay in Maintenance |
| **Vendors** | Garage, parts, tires, and the other trades |
| **Employees** | Admins add employees (name, phone). Each one's page shows what they collected from customers and paid from their own pocket, week by week and month by month, with **Close account** to settle and start again from zero |
| **Reports** | Profit and loss for any period, monthly revenue versus costs, profit per car, cost breakdown, top customers, and per employee the accounts closed in the period (collected and paid from pocket) |
| **Agency** | Office papers (license, insurance, registration, contract, tax, lease, other). Flags documents that are expired or expire within 30 days |
| **Settings** | Admin only. Company, VAT, prefixes, lists, users, and backup / restore of the SQLite database |

**Roles:** `admin` can do everything. `staff` handles daily operations but can't open settings, manage users or delete records.

---

## Requirements

| Tool | Version | Needed for |
|---|---|---|
| Node.js | **22 or newer** | building the UI and running the server (SQLite is built in) |
| npm | comes with Node | installing dev dependencies |
| Docker + Docker Compose | any recent version | *optional*: containerised deployment |

Check what you have:

```bash
node -v
npm -v
docker compose version   # only if you use Docker
```

---

## Environment setup

### 1. Clone and install

```bash
git clone https://github.com/ahmadtech2/gorent.git
cd gorent
npm install
```

`npm install` installs the UI build and the phone / OCR libraries. SQLite comes with Node and is not an extra package.

### 2. Create your `.env`

```bash
cp .env.example .env
```

Then edit `.env`:

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8080` | Port the server listens on. |
| `DATA_DIR` | `./data` | Folder for `gorent.sqlite`, `uploads/`, and `backups/`. Relative paths are resolved from the project root. **In production it must be on persistent storage.** |
| `ADMIN_PASSWORD` | `admin123` | Password of the first `admin` user. It's **only used once**, when the database is first created. The admin must change it at first sign-in. |

Generate a strong admin password:

```bash
openssl rand -base64 18
```

How settings are loaded:
- The server reads `.env` from the project root when it starts.
- Real environment variables (from Docker, systemd, your shell…) **take priority** over `.env`.
- `.env` is git-ignored. Never commit it.

### 3. Build the UI

```bash
npm run build      # outputs to dist/
```

---

## Running locally

**Production-like** (one process serving the API and UI):

```bash
npm run build
npm start          # http://localhost:8080
```

**Development** (hot reload). The UI runs on `:5173` and forwards `/api` requests to the server on `:8080`:

```bash
npm run dev        # open http://localhost:5173
```

**Demo data** (optional). This only works on an empty database. Run it while the server is running:

```bash
npm run seed
```

Sign in with username `admin` and the password from `ADMIN_PASSWORD`. You'll be asked to choose a new password right away.

After that, go to **Settings → General** and enter the company address, phone, tax number, **currency** and **VAT rate**. Do this before you issue any invoices.

### npm scripts

| Script | What it does |
|---|---|
| `npm run dev` | API (auto-restarts on changes) + Vite dev server |
| `npm run build` | Builds the UI into `dist/` |
| `npm start` | Starts the production server |
| `npm run seed` | On an empty database, while the server is running: demo cars, customers, rentals (including one monthly rental), invoices, maintenance, expenses, two vendors, and owed amounts |

---

### GPS tracking (SOFTRASYS)

Set it up in **Settings → GPS tracking**: username, password, and turn the feed on. The password stays on the server and is never sent to the browser.

- The first call fetches the live snapshot (`lastlogId=0`). After that each call passes the highest LogId received, as the SOFTRASYS manual asks, every 2 minutes with up to 2000 records (the manual allows once a minute).
- Cars are linked to feed vehicles by plate (punctuation ignored). Link the rest by hand in the same tab.
- The odometer comes from the car's OBD when it reports one, lined up with the dashboard. Otherwise it is the GPS distance added to the last odometer staff typed in. Each typed reading (pick-up, return, garage, fuel, **Record odometer**) resets that base, so GPS drift never builds up.
- The manual says the *Secure* endpoint encrypts its payload but does not give the method. The server tries it first and falls back to the plain `LogGetTopGpsInfo` endpoint.
- `SOFTRASYS_BASE_URL`, `SOFTRASYS_MIN_INTERVAL_MS` and `SOFTRASYS_DISABLED=1` exist for tests; leave them unset in production.

## Production deployment

The server needs **a persistent disk**, because it keeps its data in a file. Static-only hosts (Netlify, Vercel static, GitHub Pages) won't work.

### Option A — Docker Compose (recommended)

```bash
git clone https://github.com/ahmadtech2/gorent.git /opt/gorent
cd /opt/gorent
cp .env.example .env
nano .env                               # set ADMIN_PASSWORD (PORT/DATA_DIR are fixed by compose)
docker compose up -d --build
docker compose ps                       # should show "healthy"
```

What `docker-compose.yml` sets up:
- The container listens on **`127.0.0.1:8080`** only, so a reverse proxy must sit in front of it (see below).
- Data is stored in **`./data`** on the host, mounted at `/data` in the container.
- It restarts automatically, has a health check, a 512 MB memory cap (room for ID photo OCR) and rotated logs.

### Option B — Plain Node with systemd

```bash
cd /opt/gorent && npm ci && npm run build
```

`/etc/systemd/system/gorent.service`:

```ini
[Unit]
Description=GoRent back office
After=network.target

[Service]
WorkingDirectory=/opt/gorent
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning server/index.js
Restart=always
Environment=NODE_ENV=production
# PORT / DATA_DIR / ADMIN_PASSWORD are read from /opt/gorent/.env

[Install]
WantedBy=multi-user.target
```

```bash
systemctl daemon-reload && systemctl enable --now gorent
```

### Reverse proxy + HTTPS

**Caddy** (gets HTTPS certificates automatically) — add to `/etc/caddy/Caddyfile`:

```caddy
gorent.work {
	encode gzip
	header {
		Strict-Transport-Security "max-age=31536000"
		X-Frame-Options "DENY"
		X-Content-Type-Options "nosniff"
		Referrer-Policy "same-origin"
		-Server
	}
	reverse_proxy 127.0.0.1:8080
}

www.gorent.work {
	redir https://gorent.work{uri} permanent
}
```

```bash
caddy validate --adapter caddyfile --config /etc/caddy/Caddyfile && systemctl reload caddy
```

**Nginx** (use certbot for HTTPS):

```nginx
server {
    server_name gorent.work;
    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        client_max_body_size 50m;   # needed for restoring backups
    }
}
```

### DNS

Create `A` records for `@` and `www` that point to the server's IP address. Only ports 80 and 443 need to be open to the public.

---

## Updating a running server

```bash
cd /opt/gorent
git pull
docker compose up -d --build        # or: npm ci && npm run build && systemctl restart gorent
```

The data in `./data` stays as it is. The restart takes a couple of seconds.

---

## Backups & restore

| What | Where |
|---|---|
| Live database | `DATA_DIR/gorent.sqlite` |
| Uploaded files | `DATA_DIR/uploads/` (ID scans and agency documents). The database stores the path only |
| Automatic daily copy | `DATA_DIR/backups/gorent-YYYY-MM-DD.sqlite` (the first change of each day) |
| Manual download | **Settings → Backup → Download backup** (admin only). This is a SQLite file |
| Restore | **Settings → Backup → Restore from file…**. This **replaces the database** and keeps the current admin signed in. Copy `uploads/` as well if you move machines |

The daily copies are on the same disk as the database, so also copy them somewhere else regularly. For example:

```bash
# crontab -e   → every night at 02:30, copy backups to another server
30 2 * * * rsync -a /opt/gorent/data/backups/ backup@other-host:/backups/gorent/
```

---

## Project structure

```
server/
  index.js     API routes, business rules, auth, static file server
  db.js        SQLite query layer (load and save normalized rows)
  migrations/  001_init.sql — all tables, foreign keys
  env.js       .env loader (real environment variables win)
  seed.js      demo data loader (uses the real API)
shared/
  calc.js      pricing and invoice maths, used by both server and UI
src/
  app.jsx      layout, sidebar (Desk, Fleet, Money, Office), hash routing
  pages/       Dashboard, Rentals, Planner, Cars, Customers, Maintenance, Invoices, Expenses, Vendors, Reports, Agency, Settings
  components/  UI building blocks (modals, forms, tables, badges)
  store.js     global state (Preact signals)
  api.js       fetch wrapper with auth token
public/        logo, favicon
Dockerfile, docker-compose.yml, .env.example
```

---

## Troubleshooting

| Problem | Fix |
|---|---|
| `UI not built yet` page | Run `npm run build`, or use `npm run dev` while developing. |
| Forgot the admin password | If another admin can still sign in, reset it under **Settings → Users**. Otherwise restore a SQLite backup, or stop the server and move `gorent.sqlite` aside to start over (that drops the company data). |
| `EADDRINUSE` on start | Another process is using `PORT`. Change `PORT` in `.env`. |
| Changes to `ADMIN_PASSWORD` don't apply | That's expected. The value is only used when the database is first created. Change passwords under **Settings → Users** instead. |
| "Too many attempts" at sign-in | Wait 5 minutes. The sign-in throttle resets on its own. |
| Container not healthy | Run `docker compose logs -f gorent`. |

### Customer IDs, phone validation, VAT and car reports

- Dates are entered and shown as **MM/DD/YYYY**. Rental pick-up and return use that date with a separate time field. Return summaries show driven kilometres and metres.
- Customers have an international phone country selector. The client and API validate the national number's length and format and save it in international format. Set the default country in **Settings → General** (Lebanon initially).
- Attach a JPG, PNG, WebP or PDF ID document of up to 5 MB. The server checks the file signature, stores the bytes in `data/uploads/`, and keeps only the metadata and path in SQLite. Ordinary bootstrap responses omit the file bytes. Agency papers accept the same types up to 8 MB.
- **Extract customer details** reads ID images locally on the server with English and Arabic OCR. Review the proposed name, ID number, nationality, birth date and address, then apply them and save. Labelled fields and standard passport MRZ lines are supported; results depend on image quality and layout. PDF attachments can be saved and downloaded; use an image of the ID page for extraction. No OCR API key or external document upload is required.
- Set the VAT rate and whether new invoices include VAT in **Settings → General**. Each invoice has an **Apply VAT** checkbox. VAT applies after the percentage discount. Existing invoices retain their stored rate and tax treatment when settings change.
- In **Reports**, select a car or click **Detailed report**. The date range scopes net revenue, VAT, receipts, balances, direct costs, profit, rental history and mileage. Invoices/costs use document dates, receipts use payment dates, and balances include all recorded payments to date. Mileage includes completed rentals returned in the period. Utilization uses actual rental time within the elapsed selected period, excluding future days. General overhead is shown separately from each car's direct profit. Each detail section has its own CSV export.

Run `npm test` for calculation, validation, reporting, API and local OCR tests, and `npm run build` for the production UI. API tests start a temporary server with an isolated database and remove it afterward.

## Test copy and backups

- `npm run test-copy` copies the live data to `../gorent-test` (no SOFTRASYS login in it).
  `npm run test-copy -- --from <backup.sqlite>` restores a backup there instead, to prove it works.
- `npm run build:test` then `npm run start:test` runs the test copy on http://localhost:8081, next to the
  live app on 8080. It has its own build and `.env`, never calls SOFTRASYS and makes no off-site copies.
- Every 6 hours the server backs up the database and the uploads to `data/backups/` (last 30 days kept).
  Set `BACKUP_COPY_DIR` in `.env` (e.g. a Google Drive folder) to copy them off this PC as well.
  Settings → Backup shows the last backup and whether the off-site copy worked.
- The SOFTRASYS login is kept in `.env` (`SOFTRASYS_USERNAME`, `SOFTRASYS_PASSWORD`), never in the database.
