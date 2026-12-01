# Tests

Four layers. Everything runs against a **live server**; the browser suites read
`BASE_URL` (default `http://localhost:3000`), so they can be pointed at any port.

| File | What it does | Runtime | Result |
|---|---|---|---|
| `api.test.js` | 129 backend checks over HTTP (auth, RBAC, catalog incl. case-insensitive search, cart, orders, admin, error handling) | ~2 s | 129 passed |
| `regression.test.js` | 188 checks for every corrected audit finding: role separation, mixed-organization checkout, pickup scheduling, variants, network registry (VLANs, links, IPs), incidents and exports (incl. 403 for non-super-admins), temporary passwords and sorting, activity log and upload limits | ~3 s | 188 passed |
| `organizations.test.js` | 55 checks: organization create/read/update/delete — duplicate and invalid codes, details with dependencies, unique-code updates that keep relationships, delete refused (409) for organizations with users/products/orders with history untouched, deactivate alternative, empty organization deleted, 404/400/401/403, activity log | ~2 s | 55 passed |
| `management.test.js` | 17 management checks for organization codes/status, administrator assignment, scoped access, and image errors | ~1 s | 17 passed |
| `storage.test.js` | 3 Supabase Storage upload/delete contract checks against a local object-API stub | ~1 s | 3 passed |
| `setup.test.js` | 52 checks for first-run setup against a scratch PostgreSQL database it creates and drops | ~3 s | 52 passed |
| `catalog-seed.test.js` | 73 checks per dialect for catalogue-only production initialisation: `seed:catalog` adds organisations/products/variants/images and **no** accounts, orders, carts, sessions, notifications, logs, incidents, devices or locations; public browse without login; `/setup` token flow (403/403/201/409, bcrypt hash); superadmin creates global + org-scoped admins; student registers, orders, stock 7→5 and over-stock 409; re-run after admin edits overwrites nothing; re-run creates no duplicates; `initDatabase()`/server boot never seed; production/`--force`/`--fresh`/`--dry-run` guards | ~10 s | 73 passed (SQLite); 73 passed (PostgreSQL with `--pg`) |
| `migration.test.js` | 22 dialect, constraint, and transaction checks against the configured server | ~2 s | 22 passed |
| `postgres.test.js` | 19 race checks (concurrent checkouts, stock) against a scratch PostgreSQL database | ~2 s | 19 passed (needs PostgreSQL) |
| `migrate-check.test.js` | `db:migrate -- --check` is read-only and reports a correct plan: fixtures that are `main`'s schema verbatim, fingerprints before/after, driver-level write rejection, apply still works | ~6 s | 43 passed (24 SQLite; 19 PostgreSQL when a local server is reachable) |
| `rls.test.js` | Row Level Security on `incident_events`: anon/authenticated cannot read/insert/update/delete, privileges revoked, application path still works; service-role (BYPASSRLS) review + static key-usage review | ~5 s | 28 passed (needs a local PostgreSQL; skips otherwise) |
| `startup-guard.test.js` | `DB_AUTO_MIGRATE=false`: start-up never issues DDL, refuses with `SCHEMA_BEHIND` (handler 503, boot failure), fingerprints unchanged, default still migrates, RLS gap detected | ~8 s | 24 passed (15 SQLite always; 9 PostgreSQL when a local server is reachable) |
| `security.test.js` | HTTP posture on its own disposable servers: CORS allow-list (never credentialed), CSP and security headers, 256 KB JSON limit, JSON 404 envelope, real asset 404s, 401 on admin/upload routes, login rate limit | ~5 s | 22 passed |
| `staging/storage-staging.mjs` | The real Storage service against a **staging** project/bucket only (refuses production-looking targets); policy + magic-byte checks run locally | ~1 s local | 11 local checks passed; network checks **NOT PERFORMED** (exit 2 without staging credentials) |
| `browser/` | Playwright suites — every screen, real user journeys, and per-feature regressions | 1–3 min | see below |

## Running

```bash
# Terminal 1
npm start

# Terminal 2
npm test                 # backend API
npm run test:regression  # every corrected audit finding (reseed first)
npm run test:migrate-check  # db:migrate -- --check is read-only (SQLite always, PostgreSQL if local)
npm run test:rls            # incident_events Row Level Security (local PostgreSQL only)
npm run test:management  # management and organization regressions
npm run test:organizations  # organization CRUD + guarded delete
npm run test:startup-guard  # DB_AUTO_MIGRATE=false verify-only start-up
npm run test:security       # CORS / CSP / headers / limits / rate limit (own servers)
npm run test:storage:staging  # real Storage path vs a STAGING project (needs STAGING_* env; never production)
npm run test:storage     # Storage contract without a real Supabase project
npm run test:setup       # needs PostgreSQL
npm run test:catalog-seed            # production initialisation story (SQLite; add --pg for PostgreSQL: npm run test:catalog-seed -- --pg)
npm run test:migration   # needs a running server
npm run test:browser     # needs playwright + chromium
```

A single browser suite:

```bash
BASE_URL=http://localhost:4100 node tests/browser/cart-lines-test.mjs
```

## The browser suites

All of them live in `browser/` and import `browser/_support.mjs`, which resolves
the project root, the screenshot directory and the database path from the
support file's own location. That is deliberate: these suites used to sit in the
project root and hardcode paths like `'shots/foo.png'`, so moving them broke
them silently. Now they behave the same from any working directory.

| Suite | What it proves |
|---|---|
| `ui.test.mjs` | All screens render for student and admin (including VLANs and Activity log); fails on console error, failed request, error alert, or mobile overflow |
| `interaction.test.mjs` | 36 journeys: search → cart → checkout → tracking, admin workflows, RBAC denials |
| `selection-workflow.mjs` | The full add-to-cart workflow: modal opens, nothing added until Confirm, size and colour selection, one-size products, quantity limits, live subtotal, out-of-stock options, merge vs separate lines, checkout preservation, and backend rejection of invalid input (54 checks) |
| `role-switch-test.mjs` | The login role selector: geometry, keyboard support, exactly three roles |
| `cart-lines-test.mjs` | Same product + size merges; a different size stays a separate line |
| `qa-test.mjs` | The add-to-cart modal: image, price, description, real sizes, stepper, subtotal, Cancel/Confirm |
| `password-reset.mjs` | The two real recovery paths (self-service change, superadmin reset) and the guest page's honest "no email reset" state; also proves a reset revokes sessions and that admins cannot reset anyone |
| `organizations.test.mjs` | Super Admin organization management: search/status/category filters, details dialog, the delete dialog in both states (blocked → deactivation offered, no permanent delete; empty → exactly one explicit "Delete <CODE> permanently"), create dialog, activity log entry, 390 px viewport (28 checks) |
| `notif-*.mjs` | Notification badge, empty state, mark-all-read |
| remaining suites | Focused regressions: role gates, topology (audit, pan/mobile), responsive layout, empty states, image upload (`qa-upload.mjs` reports its upload checks as **BLOCKED**, not failed, when image storage is unconfigured) |

The login page separates portals, so a suite that signs in as staff through the
UI must select the Superadmin or Admin tab first; the server answers a mismatch
with 403 `ROLE_MISMATCH`. `notif-*.mjs` and `orphan-test.mjs` read the database
path from `DB_PATH` (default `/tmp/audit-test.db`).

### Order matters: these suites are stateful

Several suites write to the configured SQLite database — they add to the cart, place
orders and reset passwords. Running them twice without reseeding produces
failures that look like regressions but are leftover state (a cart that already
holds the hoodie makes the "cut quantity from 1" assertion impossible).

Run `npm run seed -- --fresh` before a full pass, or start each suite from a clean
seed. That is also why `selection-workflow` and `password-reset` restore what they
touch where they can.

### PostgreSQL

`tests/postgres.test.js` runs against a real PostgreSQL server and covers what
SQLite cannot: two concurrent checkouts computing the same order code, and
transaction rollback on a refused checkout. It is skipped when no PostgreSQL
`DATABASE_URL` is set.

```bash
DATABASE_URL=postgresql://user@host:5432/scratch?sslmode=disable npm run test:postgres
```

Point it at a scratch database. It restocks variants and deletes cart rows.

Two suites need extra setup:

- `qa-upload.mjs` needs a working storage endpoint. It does **not** need a real
  Supabase project: set `SUPABASE_URL` to any server implementing the object
  API and `SUPABASE_SERVICE_ROLE_KEY` to the key it expects. With the variables
  unset it still runs, but upload itself correctly answers 503 and the two
  upload assertions fail — that is the app behaving as designed, so point it at
  a stub rather than reading those failures as a regression.
- The `notif-*` suites need the development accounts, which `npm run seed`
  creates. Set `DB_PATH` to the same disposable database used by the server
  when running them.

## Playwright

A **dev-only** dependency, declared in `devDependencies`. It is not needed to run
the application:

```bash
npm install
npx playwright install chromium
```

## Important

- `api.test.js` and `interaction.test.mjs` **mutate data**. Run `npm run reset`
  with the server stopped afterwards to restore the demo dataset.
- `ui.test.mjs` writes screenshots to `tests/screenshots/` for visual review.
- The interaction suite whitelists a 422 and a 403 — deliberate negative-path
  assertions (validation and RBAC), not defects.
- The UI suite fails if a page renders an error alert or an exception message as
  its content, so a silently broken page cannot pass.
- Seeding through `DB_PATH` is safe: `--fresh` deletes the database the app is
  actually configured to use, not a hardcoded path.
