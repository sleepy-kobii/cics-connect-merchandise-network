# CICS Connect

**Merchandise ordering and campus-network management for the College of Information and Computing Sciences.**

A full-stack web application built for **IT 314 — Final Project**. Students browse and order official organization merchandise and track pickup; CICS staff manage products, orders, organizations, users, and the campus network (devices, topology, IP registry, incidents) from a single admin console.

The interface follows the supplied Figma design (`FTTkZUay2VIEuiKXdddEQR`). No UI framework was used — plain HTML, CSS, and ES modules, as required by the course.

---

## 1. Quick start

```bash
cd cics-connect
npm install          # express, better-sqlite3, pg, bcryptjs
npm run seed         # creates data/cics-connect.db with the demo dataset
npm start            # http://localhost:3000
```

There are two seeds, and the difference matters:

| Command | Writes | Use it for |
|---|---|---|
| `npm run seed` | Organisations, the merchandise catalogue, 17 demo accounts, demo orders, network records | Local development and demos |
| `npm run seed:catalog` | Organisations and the merchandise catalogue **only** — no users, orders or network data | A real deployment |

Neither runs automatically on boot, so a deployed instance starts empty until
you seed the catalogue and complete `/setup`.

Open **http://localhost:3000** and sign in with one of the local development
accounts below.

> **These accounts exist only after `npm run seed` in development.** They are
> fixtures the seed script creates, not something the application ships with.
> A production deployment has **zero accounts** — the only way in is `/setup`
> with `SETUP_TOKEN`. The login screen itself contains no demo buttons and no
> prefilled credentials; nothing here is reachable unless you deliberately
> seeded it.

| Role | Email | Password |
|---|---|---|
| Super admin | `ana.delacruz@cics.edu.ph` | `CicsConnect2024!` |
| Admin (system-wide) | `carlos.mendez@cics.edu.ph` | `CicsConnect2024!` |
| Admin (INTESS only) | `marco.alvarez@cics.edu.ph` | `CicsConnect2024!` |
| Student | `jamie.mendoza@cics.edu.ph` | `CicsConnect2024!` |

Change `SEED_PASSWORD` to pick a different development password; the seed prints
the accounts it created when it finishes.

The student account already has an active order (**CC-1024**) so order tracking can be demonstrated immediately. The seed creates **17 users** (1 super admin, 9 admins, 7 students), all sharing the development password above.

### Recovering a password

There is **no email reset** — this deployment has no mail transport, and the
`/forgot-password` page says so rather than pretending to send a link. Recovery
works two ways:

| Situation | What to do |
|---|---|
| You can still sign in | Sign in, open **Account & password**, enter the current password and a new one |
| You are locked out | A super admin opens **Users → Reset password** for that account |

A super admin reset signs the user out everywhere and requires a new password of
at least 8 characters. Super admin accounts cannot be reset through that endpoint,
and plain admins cannot reset anyone — otherwise an admin could take over the
account that oversees them.

### First run

A production deployment starts with **zero users, orders, notifications, devices
and incidents**. The only thing you pre-load is the merchandise catalogue:

```bash
npm run seed:catalog
```

Then create the single super administrator at `/setup`. Four things gate it:

1. `SETUP_TOKEN` must be set on the server. Without it the endpoint refuses
   every request. The token is typed into the form and sent in the request body,
   so it never appears in a URL, browser history or access log.
2. The email must be exactly **`superadmincics@g.batstate-u.edu.ph`**. This is
   fixed in code (`server/config/env.js`) and checked again in the service, so
   calling the API directly cannot install a different identity.
3. A password of at least 12 characters. It is stored as a bcrypt hash (cost 12).
4. No super administrator may already exist. The check and the insert share one
   transaction, so two simultaneous submissions still produce exactly one account.

Setup disables itself the moment it succeeds. Everyone else joins the normal
way: students register themselves, and the super administrator creates admin
accounts. There is deliberately no way to create a second super admin through
the UI or the API. See `DEPLOYMENT.md` §2d for the full walkthrough.

### Resetting the data

```bash
# Stop the server first — SQLite holds a lock while it is running.
npm run reset        # wipes and re-seeds the database
npm start
```

`npm run reset` only ever touches the local SQLite file. If `DATABASE_URL` is
set it refuses outright, because that points at a shared or production database
and wiping it has to be a separate, deliberate decision (`npm run reset -- --pg`).
The demo seed carries the same kind of guard: it stops when `NODE_ENV=production`
unless you pass `--force`.

---

## 2. Technology choices

| Layer | Choice | Why |
|---|---|---|
| Server | **Node.js + Express 5** | Plain JavaScript end to end; taught in the course. |
| Database | **PostgreSQL** in production, **SQLite** locally | Postgres is the deployment target (Supabase). SQLite remains the zero-setup local development database and the source for a one-way data migration. |
| Auth | Opaque session tokens + **bcrypt** | No external auth service; role checks enforced on the server. |
| Frontend | **Vanilla JS ES modules + hand-written CSS** | No React/Vue/Tailwind per course constraints. |
| Charts | Hand-rolled inline **SVG** | No chart library or CDN dependency. |
| Icons / images | Inline SVG | No binary assets or external requests. |

**One codebase, two engines.** The service layer talks to a small adapter
(`server/db/index.js`) that exposes `all / get / run / tx` and picks a driver
from `DATABASE_URL`:

- **`DATABASE_URL` set** → PostgreSQL (`server/db/postgres.js`). This is how the
  app runs on Vercel against Supabase.
- **`DATABASE_URL` absent** → SQLite at `data/cics-connect.db`
  (`server/db/sqlite.js`). This keeps `git clone && npm install && npm run seed`
  working with no external service, and lets the test suite prove both engines
  behave identically.

`server/db/dialect.js` is the only place that knows SQL syntax differs: it
rewrites `?` placeholders to `$1..$n`, `SUBSTR` → `SUBSTRING … FOR`,
`SUM(x)::numeric` → plain `SUM(x)` on SQLite, and so on. Because every rule is
narrow and explicit, anything unmatched is passed through untouched.

A **MySQL-portable schema is included** (`database/schema.mysql.sql`) for XAMPP
submissions; it is a reference mirror and is not used by the running app.

Runtime dependencies: `express`, `pg`, `better-sqlite3`, `bcryptjs`. No CDN, no
web fonts, no build step.

---

## 3. Project structure

```
cics-connect/
├── server/
│   ├── index.js              # entry point: boots the HTTP listener
│   ├── app.js                # security headers, static files, API mounts, SPA fallback
│   ├── config/env.js         # environment parsing and defaults (one place)
│   ├── db/                   # connection, dialect adapter, SQLite + Postgres drivers
│   ├── middleware/           # auth/RBAC guards, error envelope, rate limiting
│   ├── routes/               # auth, setup, catalog, cart, order, admin (71 endpoints)
│   ├── services/             # business logic + SQL (no SQL in routes)
│   └── utils/                # ApiError, response helpers, validation, asset hashing
├── database/
│   ├── schema.sql            # SQLite schema
│   ├── schema.postgres.sql   # PostgreSQL schema (applied idempotently at boot)
│   ├── catalog.js            # the sample merchandise catalogue (shared by both seeds)
│   ├── seed.js               # demo dataset, or catalogue-only with --catalog-only
│   └── migrate*.js           # schema migration and SQLite → Postgres transfer
├── client/
│   ├── index.html            # single entry point
│   ├── styles/               # tokens.css (design tokens) + app.css
│   ├── assets/products/      # product images served to the browser
│   └── js/
│       ├── bootstrap.js      # route table + guards
│       ├── api.js            # fetch wrapper, token handling, 401 auto-logout
│       ├── router.js         # history-API router
│       ├── layouts.js        # student top-nav and admin sidebar shells
│       ├── dom.js            # escaping, formatting, modals, toasts, states
│       ├── charts.js         # pure-SVG bar/line/donut charts
│       ├── components/       # reusable widgets (e.g. the add-to-cart modal)
│       └── pages/            # one module per screen (+ pages/admin/)
├── tests/
│   ├── api.test.js           # backend contract suite
│   ├── setup.test.js         # first-run setup, on a scratch Postgres database
│   ├── migration.test.js     # schema parity between SQLite and Postgres
│   └── browser/              # Playwright suites (share tests/browser/_support.mjs)
├── docs/                     # reference images used by the browser suites
└── README.md · DEPLOYMENT.md · AGENTS.md
```

The browser suites all import `_support.mjs`, which resolves screenshot and
database paths from the project root. That means a suite behaves the same
whether it is run from the project root, from `tests/browser/`, or from
anywhere else.

---

## 4. Database

- **Money is stored as integer centavos** (`₱350.00` → `35000`) so totals never drift; it is converted to pesos only at the API boundary.
- **Timestamps are ISO-8601 UTC text**, formatted in the browser.
- **Order items snapshot** the product name, variant label, and unit price, so editing a product never rewrites order history.
- Foreign keys are enforced (`PRAGMA foreign_keys = ON` in SQLite; real `FOREIGN KEY` constraints in Postgres — 25 of them).
- **Schema is applied idempotently at boot** from `database/schema.postgres.sql`
  (or `database/schema.sql` on SQLite). Every statement uses `IF NOT EXISTS`, and
  the Postgres path runs inside `pg_advisory_lock` so two cold-starting
  serverless instances cannot race through the DDL.

### Tables

| Group | Tables |
|---|---|
| People | `organizations`, `users`, `sessions` |
| Merchandise | `products`, `product_variants`, `product_images` |
| Ordering | `pickup_locations`, `cart_items`, `orders`, `order_items`, `order_status_history`, `notifications` |
| Network | `vlans`, `devices`, `device_metrics`, `device_maintenance`, `network_links`, `network_incidents`, `ip_addresses` |
| Audit | `activity_logs` |

`network_links` is a self-referencing edge table; `UNIQUE(child_device_id)` enforces "a device has at most one uplink", which is what makes the topology a tree rather than an arbitrary graph.

---

## 5. Architecture notes

**Layering.** Routes parse and validate input and call a service; services own the SQL and the business rules. There is no SQL in a route file. Every service throws `ApiError` with an HTTP status and a stable machine-readable `code`.

**Response envelope.**

```jsonc
// success
{ "success": true, "data": { }, "meta": { "page": 1, "total": 42 } }
// failure
{ "success": false, "error": { "code": "VALIDATION_ERROR", "message": "…", "fields": { "email": "…" } } }
```

**Authentication.** Login returns a 64-hex opaque token stored in the `sessions` table with a 7-day expiry. Only one session per user is kept — signing in again invalidates the previous token. The client sends it as `Authorization: Bearer <token>`. Passwords are bcrypt hashes; the plaintext is never stored or logged.

**Authorisation — three tiers, enforced on the server.** `requireAuth`,
`requireRole` and `requireExactRole` guard every protected route. Client-side
route guards are **cosmetic only**; the server is the authority.

| Role | Rank | Can do |
|---|---|---|
| `student` | 1 | Browse the catalog, cart, checkout, own orders, own notifications |
| `admin` | 2 | Everything a student can, plus merchandise, stock, product images, orders, reports, incidents |
| `super_admin` | 3 | Everything, plus organizations, network/devices/incidents/IPs, and account management |

An admin whose `organization_id` is set is **confined to that organization** —
`assertOrgScope` rejects edits to another organization's products with **403**.
An admin with no organization is system-wide.

A regular admin calling `/api/admin/users` or any network endpoint gets **403**,
and cannot create a super admin even if they reach the user form. All of this is
asserted in `tests/api.test.js` rather than left to the UI.

**Order lifecycle.**

```
processing ──▶ ready_for_pickup ──▶ completed
     │                 │
     └────────┬────────┘
              ▼
          cancelled (restocks inventory)
```

Cancelling from either of the first two states returns reserved stock to the variant and writes a `restocking` entry to `order_status_history`.

**Incident lifecycle.** `open → acknowledged → resolved`. Acknowledging assigns the incident to the acting staff member and stamps `acknowledged_at`.

**Network data is simulated.** Devices, metrics, uptime, and incident history are generated sample rows. Device metrics are seeded as **hourly samples over the last 7 days** (~2,500 rows), so the traffic and utilization charts aggregate into distinct hourly buckets rather than collapsing onto one label. The UI labels this explicitly (*"Network telemetry — Simulated sample data"* on the Settings screen). Nothing polls real hardware, and dashboards never claim live measurements.

**Dashboard numbers are computed.** Every KPI and chart is an aggregate SQL query (`SUM`, `COUNT`, `GROUP BY`) over the current database; none are hardcoded. Changing the sales-range selector re-queries `sales-over-time?range=`.

---

## 6. Implemented features

### Student

- **Login / register / password recovery** with inline field validation and a segmented Superadmin/Admin/Student role control (icons, sliding blue thumb, arrow-key navigation, focus ring). The control changes wording only — the server still decides what an account may do, so picking a tab cannot grant access.
- **Home** — greeting, active-order card, organizations, featured merchandise.
- **Catalog** — search, filter by organization / category / availability, four sort orders, pagination, URL-synced state (shareable links).
- **Add to Cart picker** — a modal with the product image, name, price, only the sizes that are actually in stock, live stock count, a quantity stepper capped at what is on hand, and a running subtotal. Products without sizes work the same way with the size picker omitted. Two different sizes of one product become two separate cart lines; re-adding the same size merges the quantity.
- **Product detail** — variant (size/colour) selection, stock-aware quantity stepper, related products.
- **Cart** — add/update/remove, live totals, per-line stock limits, empty and error states.
- **Checkout** — two-stage flow, pickup-location selection, server-side validation of contact details.
- **Orders** — history with status tabs; **tracking** page with a timeline, pickup information, and receipt download.
- **Notifications** — panel with a fixed height and its own scroll area, unread dots and count, mark-one and mark-all read (persisted to the database), and a friendly empty state.
- **Organizations** — directory of the four CICS organizations and their products.
- **Account** — change password (requires the current password).

### Admin / staff

- **Dashboard** — revenue, order, product, and organization KPIs; sales-over-time chart with range selector; orders by organization; recent orders; low-stock alerts.
- **Merchandise** — product list with search and status filter, create/edit/archive, variant and stock management, and **product image upload**: choose or drag a JPG/PNG/WebP up to 5 MB, see a live progress bar and preview, replace or remove it. Files go to Supabase Storage and only the public URL is stored in the database.
- **Inventory** — stock table with low-stock highlighting and restock action.
- **Orders** — filterable, searchable, paginated table; detail modal; status advance and cancel with confirmation; CSV export.
- **Organizations** — list, create, edit.
- **Users** — list, search, role assignment, suspend/activate, add user.
- **Reports** — three report tabs (orders, merchandise, network) built from live aggregates, CSV export, and print/PDF via the browser.
- **Settings** — account summary, system information, session sign-out.
- **Network monitoring** — device health, throughput, alerts, device-type breakdown.
- **Devices** — list with filters, detail page with telemetry, maintenance history, status change.
- **IP addresses** — registry of ~252 addresses with utilization bar, VLAN/status filters, search, pagination, reservation.
- **Topology** — hierarchy drawn from the uplink table with status colouring, connectors computed from the real node geometry (so lines always meet their boxes), drag-to-pan, scroll/pinch zoom and fit-to-screen. Devices with no uplink appear in a separate "Unlinked devices" panel instead of being placed incorrectly.
- **Incidents** — list with severity/status filters and KPIs, report-new-incident modal, acknowledge and resolve workflow.

### Cross-cutting

- Responsive at desktop, tablet, and mobile (sidebar becomes a drawer; tables scroll inside their cards).
- Keyboard-accessible modals (Escape to close, focus on open), visible focus rings.
- Empty, loading (skeleton/spinner), and error states on every data view.
- Security headers and a Content-Security-Policy (`script-src 'self'` — no inline script anywhere).
- All user-supplied text is escaped before insertion into the DOM.

---

## 7. Not implemented / out of scope

These are deliberate scope decisions for a three-person course project, not unfinished work:

- **Email** — no SMTP. "Forgot password" shows instructions to contact CICS staff instead of sending mail. Order updates appear in-app only.
- **Online payment** — checkout is *pay at pickup, cash only*, matching the design. No payment gateway.
- **Real network telemetry** — no SNMP/polling. All network figures are labelled simulated data.
- **File/image upload** — product artwork is generated deterministically as inline SVG from the product name. There is no upload endpoint.
- **Multi-factor auth, OAuth, refresh tokens** — single opaque session token with 7-day expiry.
- **Database migrations** — schema is created idempotently at boot; there is no migration runner.
- **Multi-tenancy** — one CICS deployment; no per-campus configuration.

---

## 8. Testing

All testing was performed against a running server. Commands assume the server
is already started, and every browser suite reads `BASE_URL` (default
`http://localhost:3000`), so none of them can accidentally test the wrong port.

### Backend API — `npm test`

**117 checks, 0 failures.** Covers:

- Auth: login success/failure, unknown-user non-enumeration, session validation, logout invalidation, password change, registration validation.
- RBAC: student token vs admin endpoints (403), admin-only mutations.
- Catalog: listing, search, filters, sort, pagination, categories, related products, 404s.
- Cart: add/update/remove, quantity clamping, the 10-unit-per-line limit, stock checks.
- Orders: placement, stock decrement, lifecycle transitions, illegal transitions rejected, cancel restocking, receipt, ownership isolation (one student cannot read another's order).
- Admin: dashboard aggregates, product CRUD, order status, organizations, users, IP reservation, incident workflow, CSV export.
- HTTP: malformed JSON → 400, unknown API route → 404 JSON.

> This suite **mutates data**. Run `npm run reset` afterwards to restore the demo dataset.

### First-run setup — `npm run test:setup`

**52 checks, 0 failures.** Runs against a throwaway PostgreSQL database, which it
creates and drops. Proves that setup is refused without `SETUP_TOKEN`, refused
for any email other than `superadmincics@g.batstate-u.edu.ph`, refused for a
weak password, accepted exactly once, and impossible afterwards — and that the
resulting account can log in and is stored as a bcrypt hash at cost 12.

### Schema parity — `npm run test:migration`

**22 checks, 0 failures.** Applies both schemas and compares tables, columns,
indexes and constraints so the SQLite and PostgreSQL definitions cannot drift.

### Browser — `npm run test:browser`

Playwright, headless Chromium. Lives in `tests/browser/`; every suite imports
`_support.mjs`, which resolves the project root, screenshot directory and
database path from the file's own location rather than the working directory.

| Suite | What it proves |
|---|---|
| `ui.test.mjs` | Every screen renders for both roles with no console error, no failed request and no horizontal overflow at 390 px |
| `interaction.test.mjs` | 36 real user journeys: login → filter → product → cart → checkout → receipt, plus admin workflows and RBAC denials |
| `role-switch-test.mjs` | The three-role login selector: geometry, keyboard support, and that only the three intended roles are offered |
| `selection-workflow.mjs` | The whole add-to-cart flow: modal, options, quantity, subtotal, merging, checkout, and backend rejection of invalid input (54 checks) |
| `cart-lines-test.mjs` | Same product + same size merges into one cart line; a different size stays separate |
| `qa-test.mjs` | 17 checks against the add-to-cart modal: image, price, description, real sizes, quantity stepper, subtotal, Cancel/Confirm |
| `notif-*.mjs` | Notification badge, empty state and mark-all-read |
| plus role, topology, responsive, empty-state and upload suites | Focused regressions for individual features |

Two suites need extra setup: `qa-upload.mjs` needs a storage endpoint
(`SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` — a stub implementing Supabase's
object API is enough, no real project required), and the notification suites
need the development accounts that `npm run seed` creates, plus a server
pointed at `data/cics-connect.db` because they seed it directly.

### Manual verification

Every screen was reviewed as a screenshot at 1440×900 and 390×844. Chart and
topology rendering, empty states, and modal behaviour were confirmed visually.

### What is *not* covered

- No automated cross-browser matrix (Chromium only).
- No load/performance testing.
- No accessibility audit beyond semantic HTML, focus handling, and keyboard dismissal.
- Mobile was verified by viewport resize, not on physical devices.

---

## 9. Known bugs and limitations

- **One session per user.** Signing in on a second browser invalidates the first. This is intentional (simpler session table) but surprising during a demo — use different accounts on different devices.
- **Login is throttled**: 8 failed attempts per 15 minutes per IP, then `429` with `Retry-After`. Only failures count, so a shared campus NAT does not lock everyone out. The counter is per serverless instance, so it is a speed bump rather than a wall.
- **SQLite locks the file.** Running `npm run seed` while the server is up throws `disk I/O error`. Stop the server first.
- **IP rows sort by VLAN then numerically.** This is a display fix; the underlying column is `TEXT`, so any raw SQL should sort numerically.
- **Topology depth is capped at 6 levels** in the renderer to prevent runaway recursion on malformed data. The seeded tree is 4 levels.
- **CSV export is not streamed.** Reports are small enough that they are generated in memory; this would need revisiting on a larger dataset.
- **No optimistic concurrency.** Two admins editing the same product simultaneously will overwrite each other; last write wins.
- **Activity log is written but not surfaced.** The `activity_logs` table is populated for admin actions but there is no UI to browse it.

---

## 10. Demo script (5–7 minutes)

**Prepare:** stop the server, `npm run reset`, `npm start`. Sign in as the student.

**Student (2 min)**
1. Home — point out the active order CC-1024 and the featured merchandise.
2. Catalog — search "hoodie", then clear; filter by organization; change sort to price.
3. Open a product, pick a size, add to cart.
4. Cart — change quantity, note the totals update; continue to details; place the order.
5. Tracking page — walk the timeline; download the receipt.

**Admin (3 min)** — sign out, sign in as `carlos.mendez@cics.edu.ph`.

6. Dashboard — the new order is already in the KPI counts; change the sales range and watch the chart re-query.
7. Orders — search for the order just placed, open it, advance it to *Ready for pickup*. (Switch back to the student account to show the timeline moved.)
8. Merchandise — create a product, then find it in the catalog.
9. Reports — switch tabs; export CSV.
10. Network — **Monitoring** → **Topology** (note the offline devices are red) → **Incidents** → acknowledge one and show the sidebar badge decrement.
11. IP addresses — search, then reserve an address.

**Security (1 min)**
12. Sign in as the student and navigate to `/admin/users` — bounced to the home page. In DevTools, `fetch('/api/admin/users')` returns 403.

---

## 11. Screens

| Route | Screen |
|---|---|
| `/login`, `/register`, `/forgot-password` | Authentication (the recovery page states that email resets are unavailable) |
| `/` | Student home |
| `/catalog` | Merchandise catalog |
| `/product/:slug` | Product detail |
| `/cart` | Cart → checkout |
| `/orders`, `/orders/:code` | Orders and tracking |
| `/organizations` | Organization directory |
| `/account` | Account & password |
| `/admin` | Dashboard |
| `/admin/merchandise`, `/admin/inventory` | Merchandise and stock |
| `/admin/orders` | Order management |
| `/admin/organizations` | Organizations |
| `/admin/users` | Users and roles |
| `/admin/reports` | Reports & analytics |
| `/admin/network/monitoring` | Network monitoring |
| `/admin/network/devices`, `/admin/network/devices/:id` | Devices and detail |
| `/admin/network/ip-addresses` | IP registry |
| `/admin/network/topology` | Topology |
| `/admin/network/incidents` | Incidents |
| `/admin/settings` | Settings |

---

## 12. Security notes

- Passwords: bcrypt (cost 10 for self-registered students, cost 12 for the first super admin created through `/setup` or `npm run create-admin`). Never logged, never returned by the API — every response goes through `publicUser()`.
- First-run setup: creating the initial super admin requires `SETUP_TOKEN` in the request **body** (never a URL), compared in constant time, rate limited, and guarded by a `WHERE NOT EXISTS` insert inside a transaction so concurrent attempts produce exactly one account. Verified: 8 simultaneous requests → 1×201 and 7×409.
- Sessions: 64 hex characters of `crypto.randomBytes`, one active session per user, server-side expiry (`SESSION_TTL_HOURS`, default 7 days), revoked on logout. Expired rows are pruned opportunistically on login, since serverless hosts cannot run timers.
- RBAC: enforced in server middleware on every protected route; the client guard is UX only. An `admin` cannot promote anyone to `super_admin` (the role enum excludes it), and a `super_admin` cannot be suspended or edited.
- SQL: parameterised statements only. The 26 places where SQL is assembled from template literals interpolate *structure only* (column lists, `WHERE` fragments built from constant strings, `?,?,?` placeholder runs). Every user-supplied value is a bound parameter. `sort` is a whitelist lookup, never concatenated.
- Session tokens are compared with a database lookup by primary key; tokens are never embedded in URLs or logs.
- Startup validation (`server/config/env.js`) refuses to boot a production deployment without `DATABASE_URL`, with a non-Postgres URL, or on Vercel with no database at all.
- Error responses never include stack traces or driver messages; those are logged server-side only.
- Response headers: `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, a strict `Content-Security-Policy`, and HSTS in production.
- The production database is provisioned **empty**. No demo accounts and no shared default password exist in production; the only account is the one the operator creates through `/setup`.
- Uploaded images: the browser sends raw bytes to the server, which sniffs the magic bytes instead of trusting the declared content type (a `.php` named `.jpg` is rejected), enforces a 5 MB ceiling, and writes to Supabase Storage under a UUID key. The service-role key is read only on the server.
- Login throttling: 8 failures per 15 minutes per IP with `Retry-After`. Setup has its own limiter.

### Verified during this migration

| Check | Result |
|---|---|
| SQL injection (`q`, `sort`, admin filters) | Parameterised; three payloads returned empty results and left the table intact |
| Privilege escalation (admin → super_admin) | Rejected by the role enum (422) |
| Suspending a super admin | Rejected (403) |
| Student calling any admin API | Rejected (403) |
| Regular admin calling network or user management | Rejected (403) |
| Organization-scoped admin editing another organization's product | Rejected (403) |
| Regular admin creating a super admin | Rejected (403) |
| Password hash in any response | None found |
| Stored XSS in a product name | Payload rendered as inert text; `window.__XSS` never set, no `<img>` injected, no dialog |
| Session invalidation on re-login | Old token 401, new token 200 |
| Missing / malformed / wrong-scheme token | 401 in all three cases |
| Login brute force | 8 × 401 then 429 with `Retry-After: 898` |
| Secrets in the client bundle | None (`service_role`, `SETUP_TOKEN` absent from every served file) |
| Upload authorization | student 403, anonymous 401, student delete 403 |
- XSS: all dynamic text passes through an `esc()` helper before entering the DOM. CSP is `script-src 'self'` with no inline script.
- Input: validated server-side (types, lengths, ranges, enums, IPv4 octets), returning field-level errors.
- Secrets: none are committed. Configuration is read from the environment with safe defaults. `SUPABASE_SERVICE_ROLE_KEY` and `SETUP_TOKEN` exist only as environment variables; the client bundle never receives either (verified by grepping every served file).

---

## 13. Credits

Course: **IT 314**. Interface based on the provided Figma file. Sample data, organization names, and network figures are fictional and for demonstration only.
#   c i c s - c o n n e c t - m e r c h a n d i s e - n e t w o r k  
 