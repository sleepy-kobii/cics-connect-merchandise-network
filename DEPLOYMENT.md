# Deployment Guide — Supabase + Vercel

Exact commands for **Windows PowerShell**. Every step is copy-pasteable.
Nothing here creates resources for you: the Supabase project and the Vercel
project are both created by you, in your own accounts.

---

## 0. What you need first

| Requirement | Check with |
|---|---|
| Node.js 20 or newer | `node --version` |
| Git | `git --version` |
| A Supabase account | <https://supabase.com> |
| A Vercel account | <https://vercel.com> |
| Your project code | `cd C:\path\to\cics-connect` |

If `node --version` prints anything below `v20`, install the current LTS from
<https://nodejs.org> before continuing.

---

## 1. Create the Supabase project

1. Go to <https://supabase.com/dashboard> → **New project**.
2. Fill in:
   - **Name**: `cics-connect`
   - **Database Password**: generate a strong one and **save it in a password
     manager now** — it is shown only once.
   - **Region**: choose the one closest to your users (for the Philippines,
     `Southeast Asia (Singapore)` — `ap-southeast-1`).
3. Wait for provisioning to finish (about two minutes).

### 1a. Copy the connection string

In the Supabase dashboard go to **Project Settings → Database → Connection
pooling** and copy the **Transaction pooler** URI. It looks like:

```
postgresql://postgres.abcdwxyz:YOUR-PASSWORD@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres
```

Three things matter here:

| Part | Value | Why |
|---|---|---|
| Host | `...pooler.supabase.com` | Serverless functions open many short-lived connections; the pooler multiplexes them. |
| Port | **`6543`** | Transaction mode. Port `5432` is the direct connection and will exhaust connections under serverless load. |
| Password | your database password | URL-encode it if it contains `@ : / ? #` — for example `@` becomes `%40`. |

> **Why the pooler and not the direct connection?** Vercel Functions scale
> horizontally and each instance opens its own pool. The transaction pooler
> fronts Postgres with a fixed number of real connections, so scaling out does
> not scale up database connections. Prepared statements are disabled under
> transaction pooling, which this app does not use.

Append `?sslmode=require` to the URL:

```
postgresql://postgres.abcdwxyz:YOUR-PASSWORD@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres?sslmode=require
```

---

## 2. Prepare the database from your machine

Create a `.env` file in the project root (it is git-ignored):

```powershell
cd C:\path\to\cics-connect
Copy-Item .env.example .env
notepad .env
```

In `.env`, set **only** this line for now (paste your own URL):

```ini
DATABASE_URL=postgresql://postgres.abcdwxyz:YOUR-PASSWORD@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres?sslmode=require
```

The app does not read `.env` on its own — Node needs the variables loaded. In
PowerShell, load them for the current session:

```powershell
# Load .env into this PowerShell session
Get-Content .env | Where-Object { $_ -match '^\s*[^#].*=' } | ForEach-Object {
    $name, $value = $_ -split '=', 2
    Set-Item -Path "Env:$($name.Trim())" -Value $value.Trim()
}
```

Confirm it is set (this prints the host only, never the password):

```powershell
$env:DATABASE_URL -replace '^(\w+://)[^@]+@(.+)$', '$1***@$2'
```

### 2a. Install dependencies

```powershell
npm install
```

### 2b. Create the schema

```powershell
npm run db:migrate -- --check   # READ-ONLY: prints what would change, applies nothing
npm run db:migrate                # apply (idempotent; the same DDL a cold start applies)
```

`--check` opens a read-only connection (SQLite `readonly` / PostgreSQL `default_transaction_read_only = on`) and never initialises the application database. Expected output of the apply run: `Done. 21 tables present:` followed by the table list. `incident_events` is created with Row Level Security enabled and anon/authenticated privileges revoked (declared in `schema.postgres.sql`).

### 2c. Verify

```powershell
npm run db:check
```

`db:check` starts the application's database layer first (so it applies any pending additive migration exactly like a cold start would); use `db:migrate -- --check` when you need a plan without touching the database.

Expected: `Connection : ok (postgres, …)`, 21 tables, `Foreign keys: 25`, and
`Super admins: 0` — a brand-new deployment starts with **no users, no products,
no orders and no notifications**. That is correct; the catalogue is installed in
the next step and the first account in 2d/2e.

### 2c-1. Install the merchandise catalogue (the only data a new database gets)

```powershell
# Preview: plans the inserts, then rolls back — writes nothing
npm run seed:catalog -- --dry-run

# Apply. Under NODE_ENV=production the explicit confirmation flag is required.
$env:NODE_ENV = "production"
npm run seed:catalog -- --confirm-production
```

`seed:catalog` (`database/seed-catalog.js`) installs **only** the sample
merchandise: the 4 student organisations (INTESS, ACCESS, JPCS, SC), their 12
products with descriptions, prices and the bundled images (`client/assets/products/*.svg`,
served by the app itself — no Storage upload needed), and every product's
size/colour option rows with initial stock. It creates **no accounts, orders,
carts, sessions, notifications, activity logs, incidents, devices or pickup
locations** — those belong to the demo dataset (`npm run seed`, local only).

It is additive and idempotent: an organisation is inserted only when its `code`
does not exist, a product only when its `slug` does not exist, and **existing
rows are never modified** — so your later price edits, stock counts, archived
products and renamed organisations survive every re-run, and a re-run creates no
duplicates. Variants and images are written only for products the run itself
created, so option rows you add, rename, re-stock or delete are never touched or
re-created. Nothing runs on boot, so a redeploy can never reset data.

Expected output: `Organisations created : 4`, `Products created : 12`,
`Variants created : 32`, `Images created : 12`, and the `Before`/`After` lines
showing `0 users, 0 orders` on both sides. Visitors can browse the catalogue
immediately; ordering needs an account (2e) and a pickup location (5d).

### 2d. Set the one-time setup token

The first super administrator is created through the app itself, not by a
script, and its address is controlled by `SETUP_EMAIL` (default:
`superadmin@cics.edu.ph`). The value is enforced in the setup service, so it
cannot be changed through the form or by calling the API directly.

Creating the account also requires a secret token, so a public deployment cannot
be claimed by whoever loads `/setup` first.

Generate a long random value and keep it out of source control:

```powershell
$env:SETUP_TOKEN = -join ((48..57) + (97..122) | Get-Random -Count 48 | ForEach-Object { [char]$_ })
```

Notes that matter:

- The token is sent in the **request body**, never in a URL, so it does not land
  in access logs or browser history.
- It is compared in constant time and never displayed back, logged, or returned
  by any endpoint.
- Creating the first super admin is **atomic**: the insert carries a
  `WHERE NOT EXISTS (SELECT 1 FROM users WHERE role = 'super_admin')` guard
  inside a transaction, so eight simultaneous requests still produce exactly one
  account (verified: 1×201, 7×409).
- The endpoint is rate limited to 10 attempts per 15 minutes per IP.
- Once one super admin exists, `/api/setup/superadmin` returns **409** forever.
  There is no way to create a second one through setup, and no public route that
  creates a super admin at all.
- Any email other than the fixed address is rejected with **400**, before the
  account is created. The form shows the address read-only, so an operator sees
  what is expected instead of discovering it from an error.

### 2e. Create the first super administrator

With `SETUP_TOKEN` in the environment, start the app and open `/setup`:

```powershell
$env:NODE_ENV = "production"
npm start
```

Open <http://localhost:3000/setup>. The email field is pre-filled with
the configured `SETUP_EMAIL` value and cannot be edited. Enter your name, a
password of 12+ characters, and the `SETUP_TOKEN` value. On success you are
signed in and sent straight to the admin console.

The password is stored as a bcrypt hash with cost factor 12 — never plaintext.

**CLI alternative** (if you would rather not use the browser). This path does
not use `SETUP_TOKEN`; it requires the credentials to be present in the
environment instead. It enforces the same fixed address:

```powershell
$env:ADMIN_EMAIL      = "<configured-setup-email>"
$env:ADMIN_PASSWORD   = "a-long-passphrase-of-12-plus-characters"
$env:ADMIN_FIRST_NAME = "Ana"        # optional
$env:ADMIN_LAST_NAME  = "Dela Cruz"  # optional
npm run create-admin
```

Expected: a successful creation message for the configured setup email. A different
address is refused, and so is a second run once a super admin exists — the
script can never overwrite a live account. Clear the two variables from your
session afterwards:

```powershell
Remove-Item Env:ADMIN_PASSWORD
```

### 2f. Confirm login works against the real database

```powershell
$env:NODE_ENV = "production"
npm start
```

Open <http://localhost:3000>, sign in with the admin account you just created,
and confirm the dashboard loads. Press `Ctrl+C`.

Remove the production flag from your session before local development:

```powershell
Remove-Item Env:NODE_ENV
```

---

## 3. Migrating existing SQLite data (only if you have data to keep)

Skip this whole section if you are starting fresh — step 2 already produced an
empty, ready database.

### 3a. Dry run first

```powershell
$env:SQLITE_PATH = "data\cics-connect.db"
npm run db:migrate:sqlite-to-pg -- --dry-run
```

This prints the row count for every table and **writes nothing**. Read the
numbers; they should match what you expect.

### 3b. Real migration

```powershell
npm run db:migrate:sqlite-to-pg
```

What it does:

- Refuses to touch a target that already contains data unless you pass `--force`.
- Copies rows parent-table first so every foreign key is satisfied.
- Preserves primary keys, so `CC-1024`, `USR-0007` and similar stay valid.
- Realigns identity sequences afterwards — without this, the first new order
  would collide with a copied id.
- Re-counts every table on both sides and reports drift. Expect `All tables
  match.`

If any table reports `DRIFT`, **stop** and do not deploy; the migration is not
clean and rolling forward would lose rows.

### 3c. Verify after migrating

```powershell
npm run db:check
```

Row counts must match the dry-run output, and `Super admins` must be at least 1
(the seeded demo accounts include one). If you migrated demo data into
production, **change every demo password or delete those accounts** — see
section 6.

---

### 3z. About `DB_PATH`

`DB_PATH` selects the SQLite file and is **ignored whenever `DATABASE_URL` is
set**, so a deployed instance never reads it. It matters in two local cases:
which file `npm run seed --fresh` deletes, and where `db:migrate:sqlite-to-pg`
looks for the source database. Point it at a scratch path to test a seed
without touching your development data.

---

## 4. Deploy to Vercel

Vercel detects Express automatically: `app.js` at the project root is the
default export of an Express handler, which is the pattern the official guide
describes. The included `vercel.json` is **optional** — it sets a 10 s function timeout
(within the Hobby plan's limit, so the file never blocks a deploy) and gives
`/assets/*` a one-hour cache. Routing works with or without it: delete the file
and the deployment still succeeds.

### 4a. Push the code to Git

```powershell
git init
git add .
git commit -m "Prepare for deployment"
git branch -M main
git remote add origin https://github.com/YOUR-USERNAME/cics-connect.git
git push -u origin main
```

Before pushing, confirm no secrets are staged:

```powershell
git status --short
```

`.env`, `data/` and `node_modules/` must not appear. `.gitignore` already
excludes them.

### 4b. Import into Vercel

1. Go to <https://vercel.com/new>.
2. **Import Git Repository** → select `cics-connect`.
3. **Framework Preset**: leave it on the detected value (Express).
4. **Build Command / Output Directory**: leave **empty**. This app has no build
   step; Vercel's Express detection handles it.
5. **Root Directory**: `./` (leave default).

Do **not** click Deploy yet — set the environment variables first, or the first
deployment will fail startup validation (by design).

### 4c. Environment variables

In **Project Settings → Environment Variables**, add:

| Name | Value | Environments |
|---|---|---|
| `DATABASE_URL` | your Supabase pooler URI from step 1a, including `?sslmode=require` | Production, Preview, Development |
| `NODE_ENV` | `production` | Production |
| `SETUP_TOKEN` | the one-time token from step 2d. **Remove it once your super admin exists.** | Production |
| `SUPABASE_URL` | `https://<project-ref>.supabase.co` | All |
| `SUPABASE_SERVICE_ROLE_KEY` | the service-role key from **Project Settings → API** | All |
| `SUPABASE_STORAGE_BUCKET` | `product-images` | All |
| `PG_POOL_MAX` | `3` | All |
| `SESSION_TTL_HOURS` | `168` | All |
| `DB_AUTO_MIGRATE` | *(optional)* `false` once you want migrations to be explicit operator steps — see §4e | All |
| `CORS_ORIGINS` | *(optional, usually empty)* comma-separated origins allowed to call the API cross-origin; empty = same-origin only | All |

Notes:

- `PG_POOL_MAX=3` is deliberate. Each serverless instance keeps its own small
  pool; the Supabase pooler does the multiplexing. Raising it multiplies
  connections across instances.
- `SUPABASE_SERVICE_ROLE_KEY` bypasses row-level security. It is read **only on
  the server** and is never sent to the browser. Mark it **Sensitive**.
- Leave the three `SUPABASE_*` values unset and the app still runs: uploads
  report `configured: false` and the admin product form disables the uploader
  with an explanatory note instead of failing.
- `SETUP_TOKEN` is only consulted while no super admin exists. Deleting it after
  setup is good hygiene — the endpoint refuses anyway once an account exists.
- `DISABLE_RATE_LIMIT=1` exists for automated test runs only. Never set it in a
  deployed environment.
- **The CSP follows `SUPABASE_URL` automatically.** The server adds that origin
  to `img-src` at startup, which is what allows uploaded images to render. If
  you change projects, the images from the old project stop displaying.
- Do **not** set `SEED_PASSWORD`, `ADMIN_PASSWORD` or `SQLITE_PATH` in Vercel.
  They are development-only and the server never reads them outside the
  seeding/provisioning scripts.
- Do **not** set `VERCEL=1` yourself; Vercel injects it.
- Mark `DATABASE_URL` as **Sensitive** so it cannot be read back in the UI.
- `DB_AUTO_MIGRATE=false` makes every instance refuse to serve (503 `SCHEMA_BEHIND`) while the
  database is behind the build. Set it **after** the migration for a release has been applied, not
  before, and run `npm run db:migrate` first for every later release.
- The real Supabase Storage upload path can be verified without touching production:
  `docs/STORAGE-STAGING-PROCEDURE.md` (`npm run test:storage:staging` against a separate project and bucket).

### 4c-1. Create the storage bucket first

Uploads fail with a 502 until the bucket exists:

1. Supabase dashboard → **Storage** → **New bucket**.
2. Name it `product-images` (or match `SUPABASE_STORAGE_BUCKET`).
3. Toggle **Public bucket** on. The app stores public URLs and renders them
   with a plain `<img>`; a private bucket returns 400 for every image.
4. Leave the default policy alone. All writes go through the service-role key
   from the server, never from the browser.

Verification, once deployed, as a signed-in admin:

```powershell
curl.exe -s https://your-app.vercel.app/api/admin/product-images/limits -H "Authorization: Bearer <token>"
```

Must report `"configured":true` and `"formats":["jpg","png","webp"]`.

### 4d. Deploy

```powershell
npm i -g vercel
vercel login
vercel link          # links this folder to the project you just created
vercel env pull .env.vercel   # optional: pulls the vars down for local checks
vercel --prod
```

Or click **Deploy** in the dashboard. The first deployment is the production
deployment.

---

### 4e. How the schema is managed at runtime — read before any schema change

The application owns its schema and applies it **on every cold start**: `initDatabase()` →
`ensureSchema('postgres')` executes `database/schema.postgres.sql` (everything is `IF NOT EXISTS`)
and then the additive column migrations (`ADD COLUMN IF NOT EXISTS`, listed in
`server/db/migrations.js`), both under `pg_advisory_lock(918273645)` so concurrent instances
cannot race through DDL. Every entry point that calls `initDatabase()` can therefore change the
database:

| Path | When it runs | Applies schema? |
|---|---|---|
| `api/index.js` (Vercel handler) | first request handled by each new lambda instance | **Yes** — this is how a deployment migrates |
| `server/index.js` (local) | process start | Yes (SQLite) |
| `database/migrate.js` (apply) | operator runs `npm run db:migrate` | Yes (same statements, same lock) |
| `database/check.js`, `database/seed.js`, `database/create-admin.js`, `database/seed-catalog.js` | operator runs them | Yes (they start the database layer) |
| `database/seed-catalog.js` — what it **writes** | operator runs `npm run seed:catalog` (never on boot, never by Vercel) | catalogue rows only: organisations/products/variants/images that are missing; no accounts, no transactions, never an UPDATE or DELETE |
| `database/migrate.js --check` | operator runs `npm run db:migrate -- --check` | **No — read-only connection** |
| any of the above with `DB_AUTO_MIGRATE=false` | — | **No — start-up verifies read-only and refuses to serve (`SCHEMA_BEHIND`) until `npm run db:migrate` has run** |

**When a Vercel deployment modifies Supabase:** not at build time. The first request served by an
instance of the *new* build runs the DDL above. Instances of the previous build never issue the new
statements. Because every statement is additive and idempotent, the old and new builds coexist
safely during the rollout and the previous build keeps working with the new columns present.

**Controlled process for a production schema change** (full checklist: `PRODUCTION-MIGRATION-PLAN.md`):
1. approve the exact DDL (`npm run db:migrate -- --check` against the production `DATABASE_URL`
   prints it without writing);
2. take a Supabase backup (**Database → Backups**, or `pg_dump` as in §9);
3. optionally pre-apply with `npm run db:migrate` during a low-traffic window so the deployment
   itself does not run DDL;
4. deploy; 5. re-run `--check` (expect `0 table(s) missing, 0 column(s) pending, RLS: enabled`)
   and `/api/health`; 6. create/fix application data by hand (pickup locations, placeholder
   records); 7. live smoke pass. Rollback is §9.

**Row Level Security.** Enable RLS on every public table in the Supabase dashboard; the schema file
declares it for `incident_events` (no policies → default deny for `anon`/`authenticated`, plus an
explicit guarded `REVOKE ALL`). The application connects as the table owner, which RLS does not
restrict, so enabling RLS never affects the application. `tests/rls.test.js` proves both layers on a
local PostgreSQL scratch database.

## 5. Post-deployment verification

Replace `YOUR-APP` with your deployment host.

### 5a. Health check — must be JSON, never HTML

```powershell
Invoke-RestMethod https://YOUR-APP.vercel.app/api/health | ConvertTo-Json -Depth 5
```

Expect `success: True`, `status: ok`, `database.driver: postgres`,
`database.reachable: True`. A `503` means the database is unreachable — check
`DATABASE_URL` (port 6543, password URL-encoded) and that the Supabase project
is not paused.

### 5b. The API must never return frontend HTML

```powershell
$r = Invoke-WebRequest https://YOUR-APP.vercel.app/api/does-not-exist -SkipHttpErrorCheck
$r.StatusCode
$r.Headers['Content-Type']
$r.Content
```

Expect `404`, `application/json`, and
`{"success":false,"error":{"code":"NOT_FOUND",...}}`. If you see `<!DOCTYPE html>`,
the SPA catch-all is swallowing API routes — that is a deployment failure.

### 5c. Static frontend and SPA routing

```powershell
(Invoke-WebRequest https://YOUR-APP.vercel.app/).StatusCode
(Invoke-WebRequest https://YOUR-APP.vercel.app/admin/network/topology).StatusCode
```

Both must be `200`. The second proves a deep link reaches `index.html` rather
than a 404.

### 5d. Real authenticated flow

```powershell
# 1. Log in
$login = Invoke-RestMethod -Method Post -Uri https://YOUR-APP.vercel.app/api/auth/login `
  -ContentType 'application/json' `
  -Body (@{ identifier = 'you@yourdomain.edu.ph'; password = 'YOUR-PASSWORD' } | ConvertTo-Json)

$token = $login.data.token
$headers = @{ Authorization = "Bearer $token" }

# 2. Session is valid
Invoke-RestMethod https://YOUR-APP.vercel.app/api/auth/me -Headers $headers | ConvertTo-Json -Depth 4

# 3. Admin surface reflects the real database
Invoke-RestMethod https://YOUR-APP.vercel.app/api/admin/dashboard/summary -Headers $headers | ConvertTo-Json -Depth 4

# 4. Catalog is public
Invoke-RestMethod 'https://YOUR-APP.vercel.app/api/products?limit=3' | ConvertTo-Json -Depth 4
```

Expect `totalOrders: 0`, `totalSales: 0`, `products: 0` on a fresh production
database, and a non-zero `organizations` only after you create one.

### 5d-1. Verify the three-tier roles

Sign in as each role and confirm the boundary is enforced **by the server**, not
just hidden in the UI. From a terminal:

```powershell
# student token
curl.exe -s -o NUL -w "%{http_code}`n" https://your-app.vercel.app/api/admin/network/summary -H "Authorization: Bearer <student-token>"
# -> 403

# regular admin token: merchandise and orders work, network and users do not
curl.exe -s -o NUL -w "%{http_code}`n" https://your-app.vercel.app/api/admin/products -H "Authorization: Bearer <admin-token>"
# -> 200
curl.exe -s -o NUL -w "%{http_code}`n" https://your-app.vercel.app/api/admin/users -H "Authorization: Bearer <admin-token>"
# -> 403

# super admin token: everything
curl.exe -s -o NUL -w "%{http_code}`n" https://your-app.vercel.app/api/admin/users -H "Authorization: Bearer <super-token>"
# -> 200
```

The three roles are `student` < `admin` < `super_admin`. Network, devices,
incidents, IP addresses, organizations and account management are super-admin
only. An admin tied to an organization can only edit that organization's
products.

### 5d-2. Verify uploaded images render

The deployment must serve product photos from Supabase Storage. Check:

1. Admin → Merchandise → **Edit** a product → the image field uploads without a
   progress error and shows a preview.
2. Save, then open the product in the storefront. The photo appears.
3. View source / inspect: the `<img src>` points at
   `https://<project-ref>.supabase.co/storage/v1/object/public/product-images/…`.

If the upload succeeds but the image is blank, the bucket is not public, or
`SUPABASE_URL` in Vercel does not match the project the images were uploaded to
(the CSP allows only that one origin).

### 5e. Security headers

```powershell
$h = (Invoke-WebRequest https://YOUR-APP.vercel.app/).Headers
$h['Content-Security-Policy']
$h['Strict-Transport-Security']
$h['X-Content-Type-Options']
```

All three must be present. With `CORS_ORIGINS` empty (the default) no `Access-Control-Allow-Origin`
header is sent — the API is same-origin only; if you ever list an origin, only that origin receives
the header and credentials are never enabled.

### 5f. Confirm the database is actually being written

In the browser, create an organization or a product as the admin, then:

```powershell
npm run db:check
```

The relevant table's row count must increase. This is the proof that writes
persist — a filesystem-backed deployment would silently lose them.

---

## 6. Removing demo credentials from a migrated database

**Skip this section entirely unless you used the SQLite migration path in
section 3.** A deployment built from step 2 has no demo accounts at all — the
schema is created empty, `seed:catalog` adds merchandise only (never accounts or
orders), and the only account is the one you made in step 2e.

This section exists for one situation: you migrated an old development SQLite
database, which brings its seeded accounts with it. The development seed creates
local-only accounts using the process's `SEED_PASSWORD` value. Either delete
them or reset every password before giving anyone the URL.

List them first:

```powershell
npm run db:check
```

Then, from the Supabase dashboard **SQL Editor**, review before deleting
(this returns rows rather than deleting them):

```sql
SELECT id, user_code, email, role FROM users WHERE role <> 'super_admin' ORDER BY id;
```

When you are certain, delete the demo accounts and their dependent rows:

```sql
BEGIN;
DELETE FROM sessions        WHERE user_id IN (SELECT id FROM users WHERE role <> 'super_admin');
DELETE FROM cart_items      WHERE user_id IN (SELECT id FROM users WHERE role <> 'super_admin');
DELETE FROM notifications   WHERE user_id IN (SELECT id FROM users WHERE role <> 'super_admin');
DELETE FROM order_items     WHERE order_id IN (SELECT id FROM orders WHERE user_id IN (SELECT id FROM users WHERE role <> 'super_admin'));
DELETE FROM order_status_history WHERE order_id IN (SELECT id FROM orders WHERE user_id IN (SELECT id FROM users WHERE role <> 'super_admin'));
DELETE FROM orders          WHERE user_id IN (SELECT id FROM users WHERE role <> 'super_admin');
DELETE FROM users           WHERE role <> 'super_admin';
COMMIT;
```

The original decision was an empty production schema with one admin — if you
never ran the SQLite migration, there is nothing to remove.

---

## 7. Local development afterwards

Local development is unchanged and still needs no external services:

```powershell
npm run reset     # wipes and reseeds data\cics-connect.db
npm start         # http://localhost:3000  (SQLite)
```

To run locally against the production-shaped database instead, set
`DATABASE_URL` in the session (see step 2) and start normally — the driver is
chosen from that variable.

### Running the tests

Start the server in one terminal, then in another:

```powershell
npm test                    # 117 API checks
npm run test:migration      # 22 migration/dialect checks
npm run test:setup          # 52 checks: brand-new instance + first-run setup
npm run test:browser        # Playwright smoke + interaction (see tests/README.md)
```

`npm run test:setup` is the one that proves requirement #1: it creates its own
scratch PostgreSQL database, migrates it, asserts every table starts empty,
refuses a missing/wrong token, a weak password and any email other than
the configured setup email, creates exactly one super admin, then
asserts the account can log in and reach super-admin endpoints. It drops the
scratch database on the way out. It needs a reachable PostgreSQL:

```powershell
$env:PGPASSWORD = "postgres"
node tests/setup.test.js
```

To run the same suites against a deployment:

```powershell
$env:BASE_URL = "https://YOUR-APP.vercel.app"
npm test
npm run test:migration
Remove-Item Env:BASE_URL
```

Note that `npm test` mutates data (it registers a user, places and advances an
order, creates a product). Point it at a non-production database.

Both `npm test` and `npm run test:migration` are **idempotent**: they clear the
test account's cart and deactivate the organization they create, so running them
repeatedly leaves the same 4 active organizations and the same catalogue.

---

## 8. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `/api/health` returns 503 | Database unreachable | Check `DATABASE_URL` port is `6543`, password is URL-encoded, Supabase project is not paused |
| Deploy fails: `DATABASE_URL is required when NODE_ENV=production` | Variable missing in Vercel | Add it under Project Settings → Environment Variables, then redeploy |
| Deploy fails: `DATABASE_URL must be set on Vercel` | Running on Vercel with no database | Same as above — SQLite cannot persist on Vercel |
| `password authentication failed` | Wrong password, or special characters not encoded | Re-copy the URI from Supabase; encode `@` as `%40`, `#` as `%23` |
| `too many connections` | Using the direct connection (5432) instead of the pooler | Use the Transaction pooler URI on port 6543 |
| Everything 500s after deploy | Schema never applied | Run `npm run db:migrate` locally against the production `DATABASE_URL` |
| Login works but every list is empty | No data (expected on a fresh schema) | Create an organization and products through the admin UI |
| API returns `<!DOCTYPE html>` | SPA catch-all shadowing `/api` | Confirm `app.js` at the project root is the entry point and `server/app.js` registers `/api` before the static handler |

---

## 9. Rolling back

The application code is on Vercel; rolling back is a redeploy of a previous
deployment from the Vercel dashboard (**Deployments → ⋯ → Promote to
Production**).

The database is not automatically versioned. Before any future schema change,
take a Supabase backup (**Database → Backups**) or run:

```powershell
pg_dump "$env:DATABASE_URL" --no-owner --no-privileges -f "backup-$(Get-Date -Format yyyyMMdd-HHmm).sql"
```

Restore with `psql "$env:DATABASE_URL" -f backup-YYYYMMDD-HHMM.sql`.

Schema additions are additive, so redeploying the previous build is a complete application
rollback. Only if the database must be returned to its previous shape as well (this discards data
written by the newer build — pickup schedule, incident timeline, must-change flags):

```sql
ALTER TABLE users              DROP COLUMN IF EXISTS must_change_password;
ALTER TABLE product_variants   DROP COLUMN IF EXISTS option_type;
ALTER TABLE product_variants   DROP COLUMN IF EXISTS option_value;
ALTER TABLE pickup_locations   DROP COLUMN IF EXISTS instructions;
ALTER TABLE pickup_locations   DROP COLUMN IF EXISTS time_slots;
ALTER TABLE pickup_locations   DROP COLUMN IF EXISTS lead_days;
ALTER TABLE pickup_locations   DROP COLUMN IF EXISTS max_advance_days;
ALTER TABLE pickup_locations   DROP COLUMN IF EXISTS slot_capacity;
ALTER TABLE orders             DROP COLUMN IF EXISTS pickup_date;
ALTER TABLE orders             DROP COLUMN IF EXISTS pickup_time_slot;
ALTER TABLE network_incidents  DROP COLUMN IF EXISTS resolution_notes;
ALTER TABLE network_links      DROP COLUMN IF EXISTS source;
DROP TABLE IF EXISTS incident_events;
```

`npm run db:migrate -- --check` (read-only) prints the exact statements and their rollback for
whatever is pending on the target.
