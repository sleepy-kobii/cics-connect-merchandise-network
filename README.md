# CICS Connect – Merchandise + Network

CICS Connect is a full-stack web application for CICS merchandise ordering and campus network administration. Students browse products, manage a cart, place pay-at-pickup orders, and track order status. Authorized staff manage merchandise, inventory, orders, organizations, users, reports, devices, topology, IP addresses, and network incidents.

This repository contains the existing IT 314 final project. It uses plain HTML, CSS, and JavaScript on the client and Node.js with Express on the server.

## 1. Project overview

The application is a same-origin single-page client served by an Express application. The server exposes a JSON API and serves the files in `client/`. Local development uses SQLite. Vercel deployments use PostgreSQL through `DATABASE_URL`, normally pointing to a Supabase connection pooler.

The application does not process online payments. Checkout records a pay-at-pickup order; payment is collected in cash at the selected pickup location.

## 2. Project objectives

- Provide a merchandise catalog for CICS organizations.
- Support authenticated student ordering and order tracking.
- Give staff reliable product, stock, order, and reporting tools.
- Give Superadmins organization, user, and simulated network-management tools.
- Keep local development zero-setup through SQLite while supporting PostgreSQL in production.
- Keep product image credentials server-side through Supabase Storage.

## 3. Main features

Student features:

- Registration, login, logout, session validation, and password change.
- Catalog search, organization/category/availability filters, sorting, and pagination.
- Product detail pages with variant and stock selection.
- Cart quantity validation and stock checks.
- Pay-at-pickup checkout.
- Order history, status tracking, receipt download, notifications, and organization browsing.

Staff features:

- Dashboard KPIs, sales trends, recent orders, and low-stock alerts.
- Product creation, editing, archiving, variant stock management, and product image upload.
- Order filtering, status transitions, cancellation/restocking, and CSV export.
- Organization management for Superadmins: create, search/filter, view details (members, merchandise, record counts), edit code/name/category/description/accent colour/status with unique codes, deactivate, and **permanently delete an empty organization** — deletion is refused with the blocking records listed when members, products or orders exist (deactivate instead); history is never cascaded.
- User creation, profile editing, role/organization assignment, activation, suspension, and password reset for Superadmins.
- Reports for orders, merchandise, and simulated network data.
- Simulated network monitoring, device management, topology, IP registry, and incident workflows.

## 4. User roles and permissions

The server is authoritative; client-side route guards are only a user-experience convenience.

| Role | Permissions |
|---|---|
| `student` | Catalog, cart, checkout, own orders, own notifications, account/password change |
| `admin` without an organization | System-wide merchandise, inventory, orders, and reports |
| `admin` assigned to an organization | Merchandise, inventory, orders, dashboards, and merchandise/order reports for the assigned organization only |
| `super_admin` | All staff features, plus organization management, user management, and network management |

Superadmin accounts cannot be created through ordinary user management, suspended, demoted, or reset through the other-user reset endpoint.

## 5. Technology stack

- Node.js 20 or newer.
- Express 5.
- Native ES modules (`"type": "module"`).
- Plain HTML, CSS, and browser ES modules.
- SQLite through `better-sqlite3` for local development.
- PostgreSQL through `pg` for production.
- bcryptjs for password hashing.
- Supabase Storage for administrator-uploaded product images.
- Playwright for browser tests.
- Vercel serverless deployment through `api/index.js` and `vercel.json`.

## 6. System architecture

```text
Browser
  -> client/index.html and client/js/*
  -> /api/*
  -> api/index.js on Vercel or server/index.js locally
  -> server/app.js
  -> routes -> services -> database adapter
  -> SQLite locally or PostgreSQL/Supabase in production
  -> Supabase Storage for uploaded product images
```

The application has no frontend build step and does not load runtime scripts from a CDN.

## 7. Project directory structure

```text
api/index.js                 Vercel serverless handler
app.js                       Legacy/root Vercel-compatible handler
client/                      Browser application
  index.html
  js/                        Router, API client, layouts, pages, components, charts
  styles/                    tokens.css and app.css
  assets/products/           Seeded catalog SVG artwork
database/                    Schemas, seed, reset, migration, and admin scripts
  schema.sql                 SQLite schema
  schema.postgres.sql        PostgreSQL schema
  migrations.js              Additive, idempotent column/table migrations (both dialects)
server/                     Express application
  app.js                     Middleware, API mounts, static files, SPA fallback
  index.js                   Local listener and graceful shutdown
  config/                    Environment configuration
  db/                        Database selection, adapters, and SQL dialect support
  middleware/                Authentication, authorization, errors, rate limits
  routes/                    HTTP route validation and response handling
  services/                  Business logic and SQL
  utils/                     Errors, validation, response helpers, asset versioning
tests/                      API, setup, migration, PostgreSQL, and browser tests
docs/                       Reference material and archived project records
vercel.json                 Vercel function, rewrite, included-file, and header config
package.json                Scripts and dependencies
.env.example                Environment-variable template
```

## 8. Frontend architecture

`client/index.html` provides the shell, stylesheets, loading state, and module entry point. `client/js/app.js` starts the bootstrap process. `client/js/bootstrap.js` registers public, student, admin, and Superadmin routes. `client/js/router.js` implements history-based navigation and route guards.

`client/js/api.js` is the single HTTP client. It adds the bearer token, unwraps the `{ success, data, meta }` response envelope, handles 401 responses, uploads raw image bytes with progress reporting, and downloads receipts/CSV files.

Pages are grouped under `client/js/pages/`. Shared layout, escaping, formatting, modal, loading, error, image, and chart helpers live in `layouts.js`, `dom.js`, `components/`, and `charts.js`.

Dynamic text is escaped before insertion into HTML. Product images use lazy loading and fall back to generated SVG artwork when a stored image cannot be loaded.

## 9. Backend architecture

`server/app.js` creates the Express application without binding a port. It configures security headers, JSON parsing, authentication attachment, API routes, static client serving, SPA fallback, asset versioning, and error handling.

Each route module validates input and delegates to a service. Services own business rules and SQL. `server/db/index.js` selects SQLite when `DATABASE_URL` is absent and PostgreSQL when it is present. `server/db/dialect.js` translates the small set of SQLite-style expressions shared by the services.

## 10. API overview

All API responses use either:

```json
{ "success": true, "data": {}, "meta": {} }
```

or:

```json
{ "success": false, "error": { "code": "ERROR", "message": "..." } }
```

Implemented route groups:

- `GET /api/health` – database reachability and runtime health.
- `GET /api/setup/status`, `POST /api/setup/superadmin` – one-time setup.
- `POST /api/auth/login`, `POST /api/auth/register`, `POST /api/auth/logout`, `GET /api/auth/me`, `POST /api/auth/change-password` – authentication. The login portal (student / admin / super_admin) is enforced server-side (403 `ROLE_MISMATCH`); an account created or reset by a superadmin gets a temporary password and `mustChangePassword: true`, which the router routes to `/change-password` until the password is changed.
- `GET /api/organizations`, `GET /api/organizations/:code` – public organization catalog data.
- `GET /api/products`, `GET /api/products/categories`, `GET /api/products/:slug`, `GET /api/products/:slug/related` – catalog data.
- `GET /api/pickup-locations`, `GET /api/home`, `GET /api/notifications`, `PATCH /api/notifications/:id/read` – student data.
- `GET /api/cart`, `POST /api/cart/items`, `PATCH /api/cart/items/:id`, `DELETE /api/cart/items/:id` – cart operations.
- `POST /api/orders`, `GET /api/orders`, `GET /api/orders/summary`, `GET /api/orders/:code`, `GET /api/orders/:code/receipt` – orders.
- `/api/admin/dashboard/*` – scoped dashboard aggregates.
- `/api/admin/products`, `/api/admin/products/:id`, `/api/admin/products/:id/variants`, `/api/admin/variants/:id`, `/api/admin/inventory/low-stock` – merchandise and inventory.
- `/api/admin/orders`, `/api/admin/orders/:id`, `/api/admin/orders/:id/status` – staff order management.
- `/api/admin/organizations`, `/api/admin/organizations/:id` – Superadmin organization management.
- `/api/admin/users` (`sort`, `dir`, `role`, `status`, `organizationId`, `page`), `/api/admin/users/:id`, `/api/admin/users/:id/reset-password` – Superadmin user management; created or reset accounts must change their password at first login.
- `GET /api/admin/activity-logs` – who changed what (merchandise, orders, users, organizations, pickup locations, network registry), paginated and filterable by action.
- `GET/POST/PATCH/DELETE /api/admin/pickup-locations`, `GET /api/pickup-locations/:id/availability?date=` – pickup points, instructions and bookable time slots.
- `GET/POST/DELETE /api/admin/product-images` and `GET /api/admin/product-images/limits` – product image storage.
- `/api/admin/network/*` (VLAN registry, topology links, alerts), `/api/admin/devices/*` (plus CSV export), `/api/admin/incidents/*` (create, edit, detail with timeline, acknowledge/resolve with technician and notes, CSV export), `/api/admin/ip-addresses/*` (reserve, assign, release, move) – Superadmin network management.
- `/api/admin/reports/orders`, `/api/admin/reports/merchandise`, `/api/admin/reports/network`, `/api/admin/reports/export` – reports and CSV export.

The definitive method-level route definitions are in `server/routes/`.

## 11. Database architecture

The runtime schema contains these tables:

`organizations`, `users`, `sessions`, `products`, `product_variants`, `product_images`, `pickup_locations`, `cart_items`, `orders`, `order_items`, `order_status_history`, `notifications`, `vlans`, `devices`, `device_metrics`, `device_maintenance`, `network_links`, `network_incidents`, `ip_addresses`, and `activity_logs`.

Important relationships:

- Users may reference an organization through `users.organization_id`.
- Products belong to organizations; variants belong to products.
- Cart lines belong to users and variants.
- Orders snapshot organization, pickup, contact, totals, and order items.
- Order history and notifications preserve status changes and user-visible updates.
- Network devices reference VLANs; metrics, maintenance, incidents, and topology links reference devices.
- Product image URLs are stored on `products.image_url`. The `product_images` table also exists for catalog image rows and is used by catalog reads.

Money is stored as integer centavos. Timestamps are stored in a consistent UTC text shape at the API boundary.

## 12. Authentication and security

- Passwords are hashed with bcryptjs and are never returned by API responses.
- Sessions use random opaque bearer tokens stored server-side with expiry.
- Only one active session is retained per user.
- Login and setup endpoints have in-memory rate limiting.
- Server-side role checks protect every admin route.
- Organization-scoped admins are restricted by organization ID on merchandise, inventory, orders, dashboard, and merchandise/order report access.
- SQL values are parameterized; dynamic sort/filter structures use controlled values.
- Request bodies are validated and unknown fields are discarded.
- Security headers include CSP, frame, referrer, permissions, content-type, and production HSTS headers.
- Product uploads validate size, declared type, and file magic bytes.
- `SUPABASE_SERVICE_ROLE_KEY` is read only by server code and must never be exposed to the browser.

## 13. Supabase integration

Production PostgreSQL is configured through `DATABASE_URL`. The recommended value is a Supabase transaction-pooler connection string with TLS enabled.

Product image upload uses `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_STORAGE_BUCKET`. The default bucket name is `product-images`. The bucket must be public if the application is expected to render returned public URLs anonymously.

The application does not use Supabase client credentials in frontend JavaScript.

## 14. Product image storage

Administrators upload raw JPEG, PNG, or WebP bytes through `POST /api/admin/product-images`. The server limits files to 4.5 MB (the Vercel request-body ceiling; `GET /api/admin/product-images/limits` publishes `{ maxBytes, formats, configured }` so the form validates with the same number and disables itself when storage is unconfigured), checks magic bytes, uploads under a UUID object name, and returns a public storage URL.

The merchandise form supports preview, progress, replacement, removal, and cleanup of pending or replaced storage objects. If Supabase Storage is not configured, valid uploads return a clear 503 response; invalid images are rejected before storage configuration is checked.

## 15. Installation requirements

- Node.js 20 or newer.
- npm.
- Git for source control.
- SQLite is included through `better-sqlite3` for local development.
- PostgreSQL is required for production or PostgreSQL integration tests.
- A Supabase project and public `product-images` bucket are required for real product-photo uploads.
- Chromium must be installed for Playwright browser tests.

## 16. Local development setup

```powershell
cd C:\path\to\cics-connect
npm install
Copy-Item .env.example .env
npm run seed
npm start
```

Open `http://localhost:3000`. When `DATABASE_URL` is empty, the application uses `DB_PATH`, whose default is `data/cics-connect.db`.

The seed creates local-only demo data. It uses `SEED_PASSWORD` when that variable is supplied to the process. Do not seed demo data into production.

For development with a custom environment, set variables in PowerShell before running database scripts. `npm start` and `npm run dev` load `.env` through `dotenv`; the standalone database scripts read the current process environment directly.

## 17. Environment variables

Variable names are defined in `.env.example` and read by `server/config/env.js`.

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string. Required on Vercel/production. |
| `NODE_ENV` | Runtime mode; `production` enables production validation and HSTS. |
| `SETUP_TOKEN` | One-time token required by `/setup`. |
| `SETUP_EMAIL` | Allowed email for the initial Superadmin; defaults to the code-configured address. |
| `SUPABASE_URL` | Supabase project URL. |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only Storage key. |
| `SUPABASE_STORAGE_BUCKET` | Storage bucket; defaults to `product-images`. |
| `PORT` | Local HTTP port; defaults to `3000`. |
| `HOST` | Local bind address; defaults to `0.0.0.0`. |
| `PG_POOL_MAX` | PostgreSQL pool size; defaults to `3`. |
| `DB_AUTO_MIGRATE` | `true` (default): every cold start applies the idempotent schema + additive column migrations. `false`: start-up only verifies the schema read-only and refuses to serve (`SCHEMA_BEHIND`) until `npm run db:migrate` has been run. |
| `CORS_ORIGINS` | Comma-separated browser origins allowed to call the API cross-origin; empty = same-origin only. Never credentialed (Bearer tokens). |
| `SESSION_TTL_HOURS` | Session lifetime; defaults to 168 hours. |
| `SEED_PASSWORD` | Local seed password override. Never use for production. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_FIRST_NAME`, `ADMIN_LAST_NAME` | Inputs for the one-off `create-admin` script. |
| `SQLITE_PATH` | SQLite source path for the SQLite-to-PostgreSQL migration script. |
| `DB_PATH` | Local SQLite database path. |

Never commit `.env` or place secret values in documentation, screenshots, client code, or API responses.

## 18. Database setup

Local SQLite is created automatically by `npm run seed`, `npm run reset`, or `npm run db:migrate` when `DATABASE_URL` is unset.

For PostgreSQL:

```powershell
$env:DATABASE_URL = "<postgresql-connection-string>"
$env:NODE_ENV = "production"
npm run db:migrate
npm run db:check
```

Set `DB_AUTO_MIGRATE=false` to stop cold starts from applying anything: start-up then verifies the schema read-only and answers 503 `SCHEMA_BEHIND` until an operator runs `npm run db:migrate` (the explicit-migration mode described in `PRODUCTION-MIGRATION-PLAN.md`).

**Catalogue vs. demo data.** Two seeders exist and they are different programmes:

| Command | Programme | Writes | Use |
|---|---|---|---|
| `npm run seed:catalog` | `database/seed-catalog.js` | organisations + products + variants + bundled image refs — **nothing else** | a brand-new production database, once, after the first migration |
| `npm run seed` / `npm run reset` | `database/seed.js` | empties every table, then the full demo dataset (17 fake accounts, orders, network inventory) | local development only — refuses to run under `NODE_ENV=production` |

`seed:catalog` is additive and idempotent: it inserts an organisation only when its `code` is missing and a product only when its `slug` is missing, never updates an existing row (prices, descriptions, images, status and stock are left alone), writes variants/images only for products it created in that run, and creates no accounts, orders, carts, sessions, notifications, activity logs, incidents, devices or pickup locations. Under `NODE_ENV=production` it refuses to run unless `--confirm-production` is given; `--dry-run` plans and rolls back; the demo seed's `--force`/`--fresh` are rejected. It never runs on boot, so redeploys cannot reset stock or resurrect archived products. See `PRODUCTION-MIGRATION-PLAN.md` §4.1 for the operator procedure and `tests/catalog-seed.test.js` for the guarantees.

`db:migrate` applies the idempotent PostgreSQL schema — the same DDL every server cold start applies by default (`initDatabase()` → `ensureSchema`). `db:migrate -- --check` is **read-only**: it opens a read-only connection (SQLite `readonly` handle / PostgreSQL `default_transaction_read_only`), never initialises the application database, and prints the missing tables, pending columns, exact DDL, rollback statements and the Row Level Security state of `incident_events`. `db:check` is **not** read-only — it starts the database layer (thereby applying any pending additive migration, like a cold start) and then reports connectivity, tables, foreign keys and the Superadmin count. `db:migrate:sqlite-to-pg` is a guarded one-way data migration and should only target a disposable or explicitly approved PostgreSQL database.

## 19. Superadmin setup

The production database is intended to begin without accounts. Set `SETUP_TOKEN`, start the application, and open `/setup`.

**Production initialisation order:** `db:migrate` (schema) → `seed:catalog` (merchandise, §18) → deploy → `/setup` (first Super admin) → the Super admin creates the real Admins and organisation-scoped Admins (**Users** page) and the real pickup locations; students register themselves on the sign-in page. No demo account is needed or created at any point.

The setup flow:

1. Requires the configured `SETUP_EMAIL`.
2. Requires a password of at least 12 characters.
3. Compares the setup token without returning it.
4. Inserts exactly one `super_admin` inside a transaction.
5. Signs the new account in and disables setup once a Superadmin exists.

The CLI alternative is `npm run create-admin` with `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_FIRST_NAME`, and `ADMIN_LAST_NAME` set in the environment. Use placeholders in shell history and a password manager for real values.

## 20. Running the application

```powershell
npm start
```

Development watch mode:

```powershell
npm run dev
```

Useful local database commands:

```powershell
npm run db:check
npm run db:migrate
npm run reset
```

Stop the local server before resetting or reseeding SQLite because the server keeps the database file open.

## 21. Testing

The project uses Node scripts rather than a test framework.

```powershell
npm test                  # API and business-flow contract tests
npm run test:management   # organizations, status, admin assignment, scoping, image errors
npm run test:storage      # Supabase Storage contract using a local stub
npm run test:migration    # dialect and transaction checks
npm run test:setup        # scratch PostgreSQL setup flow
npm run test:postgres     # PostgreSQL concurrency/integration checks
npm run test:browser      # configured Playwright browser suites (incl. organization CRUD + guarded delete)
npm run test:regression   # every corrected audit finding
npm run test:organizations # organization CRUD + deletion safeguards (55 checks)
npm run test:migrate-check  # db:migrate -- --check is read-only (SQLite always, PostgreSQL if local)
npm run test:startup-guard # DB_AUTO_MIGRATE=false verify-only start-up (SQLite always, PostgreSQL if local)
npm run test:security     # CORS/CSP/headers/body limits/401/login rate limit (own servers)
npm run test:rls          # incident_events Row Level Security + service-role review (local PostgreSQL)
npm run test:storage:staging  # real Storage path against a STAGING project only (NOT PERFORMED without credentials)
npm audit                 # dependency advisories
```

API and browser suites mutate their configured test database. Use a disposable `DB_PATH` and a local test server. Do not point them at production.

Browser tests require a running server, Chromium, and any suite-specific storage/test prerequisites. The browser support code should be configured to use the same disposable database as the server before running stateful suites.

## 22. Production deployment using Vercel

The current deployment configuration is `vercel.json`:

- `api/index.js` is the configured function entry point.
- The function has a 30-second maximum duration.
- `client/**` and `database/schema.postgres.sql` are included in the serverless bundle.
- All requests are rewritten to `/api`, where Express serves the API, static client, and SPA fallback.
- Public product assets receive edge cache headers from the Vercel configuration.

Deployment outline:

1. Create a Supabase PostgreSQL database and Storage bucket.
2. Preview the schema plan with `npm run db:migrate -- --check` (read-only), take a Supabase backup, then run `npm run db:migrate` against the approved PostgreSQL target — or let the deployment's first request apply it (see `PRODUCTION-MIGRATION-PLAN.md`).
3. Initialise the catalogue on the empty database: `npm run seed:catalog -- --dry-run` to preview, then `NODE_ENV=production npm run seed:catalog -- --confirm-production` (additive; never overwrites; no accounts or orders — see §18 and `PRODUCTION-MIGRATION-PLAN.md` §4.1). Re-running on later deployments is harmless but unnecessary.
4. Configure Vercel environment variables without committing them.
5. Deploy through the normal Vercel project workflow.
6. Create the first Super admin at `/setup` with `SETUP_TOKEN` (one-shot), then verify `/api/health`, the public catalog without logging in, static assets, login, role permissions, and Storage uploads.
7. Confirm Row Level Security is enabled on every public table in the Supabase dashboard (`incident_events` has RLS and the anon/authenticated privilege revokes declared in `schema.postgres.sql`).

No production deployment is performed by this repository’s scripts.

## 23. Troubleshooting

| Symptom | Check |
|---|---|
| Server refuses to start on Vercel | Confirm `DATABASE_URL` is PostgreSQL and present in the Vercel environment. |
| SQLite lock or disk I/O error | Stop the server before running `seed` or `reset`. |
| Upload returns 503 | Configure `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. |
| Uploaded image returns 400/404 in the browser | Confirm the bucket name and that the bucket is public. |
| Student receives an admin response | Check the bearer token and server-side middleware; never rely only on the client router. |
| Organization admin sees no products | Confirm the user’s `organization_id` and that products belong to that organization. |
| Browser tests cannot launch | Install the Playwright Chromium binary and use a disposable test database. |
| Vercel function times out | Inspect Vercel logs and Supabase connectivity; database initialization occurs before the Express handler runs. |

## 24. Security considerations

- Never expose `DATABASE_URL`, `SETUP_TOKEN`, `SUPABASE_SERVICE_ROLE_KEY`, or admin passwords.
- Use a transaction-pooler PostgreSQL URL for serverless deployments where appropriate.
- Keep the Storage bucket public only for the intended public product-image objects; keep the service-role key private.
- Do not run `npm run reset -- --pg` against a production database.
- Do not use demo seed data or demo passwords in production.
- Review organization-scoped authorization whenever adding a new admin endpoint.
- Keep password reset and account-status changes Superadmin-only.
- Review Vercel and Supabase logs for connection failures without copying secrets into issue reports.
- Cross-origin API access is off unless the origin is listed in `CORS_ORIGINS`; it is never credentialed.
- `incident_events` is created with Row Level Security enabled (no policies = default deny for `anon`/`authenticated`) and the anon/authenticated privileges revoked; the service-role key bypasses RLS by design and is used only by the Storage service on the server.
- Organization deletion is blocked by the server whenever members, products or orders exist; the foreign keys remain the final guard.

## 25. Future improvements

- Add SQL-level pagination to the public catalog query instead of slicing all matching rows in memory.
- Lazy-load page modules so the login page does not download the complete student/admin module graph.
- Reduce N+1 queries in home, order-history, and device-detail payloads.
- Add a real shared rate-limit store for horizontally scaled deployments.
- Add a formal migration-version table instead of relying only on idempotent schema bootstrap.
- Add a storage reconciliation job for objects no longer referenced by products.
- Add cross-browser, Lighthouse, accessibility, and load-performance testing.
- Separate static asset delivery from database-dependent serverless initialization where the deployment platform permits it.
