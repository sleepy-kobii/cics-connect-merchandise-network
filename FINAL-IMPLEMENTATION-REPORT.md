# CICS Connect — Final Implementation Report

**Date:** 1 December 2026 · **Branch:** `feature/final-production-fixes` · **Base:** `main` @ `4e5d62f` · **Head:** see `git log` (9 implementation commits + docs + 1 follow-up commit + 5 finalization commits)

This report closes the audit (`CICS-Connect-AUDIT-REPORT.md`, 16 phases, blockers B1–B7). Every
approved finding was implemented on the development branch, covered by regression tests, and
verified locally against **SQLite** and **PostgreSQL 17** with all 24 Playwright suites. Nothing
was merged to `main` and nothing was deployed: the production deployment and the production
database were **not touched** by this work.

---

## 1. Constraints honoured

| Constraint | Status |
|---|---|
| Work only on the dev branch; never merge/deploy without approval | ✅ 9 commits on `feature/final-production-fixes`; `main` untouched |
| No rebuild — preserve architecture, design language, DB relationships, auth, business logic | ✅ Additive changes only; no page or service replaced |
| Production DB (Supabase) is real production — no resets, seeds, test rows, migrations | ✅ Read-only during the audit; zero writes during implementation |
| Keep one-session-per-account | ✅ Unchanged (each login still revokes the previous session) |
| SQLite + PostgreSQL compatibility; no new roles; no new dependencies | ✅ Both dialects tested; roles still `student / admin / super_admin`; `package-lock.json` unchanged |
| Reversible, idempotent migrations | ✅ 12 additive columns + 1 new table, all `IF NOT EXISTS` / guarded |
| No secrets in code, logs, reports or the deliverable | ✅ `.env` excluded from the ZIP; no keys in any file |
| Never mark untested features as verified | ✅ Local verification and live verification are separated in §5–§6 |

---

## 2. Audit findings → what was implemented

### 2.1 Blockers

| # | Finding | Resolution | Commit |
|---|---|---|---|
| **B1** 🔴 | Production has **0 pickup locations** → checkout impossible (`orders.pickup_location_id` NOT NULL) | Pickup-location administration for authorised admins (create/edit/archive, instructions, lead days, booking window, time slots, per-slot capacity) plus **scheduled pickup** (date + time slot chosen at checkout, availability endpoint, capacity enforced, shown on order tracking and admin orders). Zero locations were invented for production — an admin must create them through the new UI (see §5.2). | `b8f1118` |
| **B2** 🔴 | Cross-role login allowed by design; role tabs were presentation-only | Backend-enforced portal separation: `login()` takes `expectedRole`, mismatch → **403 `ROLE_MISMATCH`**; every login call site and test sends it; the guest change-password page cannot be used to bypass it. | `accc2bf` |
| **B3** 🟠 | Device edit erased the VLAN (`vlan_id = NULL` when `vlanId` omitted) | `updateDevice` keeps the VLAN unless `vlanId` is sent; explicit `null` detaches; unknown VLAN → 422 and the value is left intact; the device and IP forms take their VLAN choices from the new registry instead of hardcoded 10/20/30/40. | `69931a1` |
| **B4** 🟠 | `activity_logs` existed but was never written | `services/activity.service.js` writes an entry for every state-changing admin route (merchandise, variants, orders, users, organizations, pickup locations, devices, VLANs, links, IPs, incidents, exports); readable at `GET /api/admin/activity-logs` (paginated, action filter) and in the new **Activity log** page (super admin). | `69931a1` |
| **B5** 🟠 | Production data are manual test rows (orgs `GPT`, `TEWUP NI GONZA`, `123`; product `"1"`) | Not changed by code — production records must not be rewritten by a script. The exact manual corrections are listed in §5.2. | — |
| **B6** 🟡 | Mixed-organization carts rejected at checkout (409) | Mixed-org checkout = **one order per organization inside a single transaction**, each order keeps its organization's admin permissions, stock is decremented consistently and the cart is cleared once. Regression tests cover both the single-org and the mixed-org path, including the PG race suite. | `919e0b8` |
| **B7** 🟡 | DB latency ~214 ms: Vercel `iad1` ↔ Supabase `ap-southeast-2` | **Not changed** — the region/project settings may only be changed with approval. Remains the top deployment recommendation (§7). | — |

### 2.2 Phase findings (approved decisions)

| Area | Implemented |
|---|---|
| **Schema (decision 3)** | Additive, idempotent, reversible migrations: `users.must_change_password`, `product_variants.option_type / option_value`, `pickup_locations.instructions / time_slots / lead_days / max_advance_days / slot_capacity`, `orders.pickup_date / pickup_time_slot`, `network_incidents.resolution_notes`, `network_links.source`; new table `incident_events`. `npm run db:migrate -- --check` reports the plan (missing tables, pending columns, exact DDL, RLS status, rollback) over a **read-only connection** — it never initialises the application database (made genuinely read-only in the follow-up commit, §4.5). `incident_events` is created with **Row Level Security enabled and anon/authenticated privileges revoked** (declared in `schema.postgres.sql`). |
| **Labels (decision 4)** | UI shows **Available / Not Available / Pending / Ready for Pickup / Collected**; stored values unchanged; `helpers.js` (server) and `client/js/labels.js` mirror each other. |
| **Network (decision 5)** | VLAN preservation (B3); audit logs (B4); organisation filter on the dashboard fixed; CSV exports for devices and incidents export their own rows (were: the summary report); VLAN registry CRUD (409 on duplicate/in-use delete, 422 on out-of-range); topology links CRUD with one-uplink-per-device, self-link and loop detection, "Manage connections" editor, clickable nodes; incidents: timeline, technician assignment, resolution notes, detail endpoint, edit while open, alert-sourced creation; monitoring derives metric warnings from stored samples, shows latency, labels packet loss as *not measured*, filters alerts, raises an incident from an alert (always confirmed); IP addresses: reserve / assign / release / move / MAC / note with one address per device; diagnostics labelled *simulated*. |
| **Uploads (decision 8)** | Limit aligned with the Vercel body limit → **4.5 MB** in server validation, client validation and error copy; `GET /api/admin/product-images/limits` publishes `{ maxBytes, formats, configured }`; the field disables itself with the reason when storage is unconfigured. |
| **Recommended merchandise (decision 6)** | Checkout/home sections **JPCS / INTESS / ACCESS / CICS SC** are built dynamically from the organisation table (no hardcoded org list), each with *View all* (catalog deep link with org filter), variant selection and *Add to cart*. |
| **Navigation (decision 12)** | Sidebar footer links fixed: Storefront → `/catalog`, My Orders → `/orders`, Account → `/account`; Admin Console ↔ Storefront ↔ My Orders reachable from both shells. |
| **Users (decision 13)** | Organisation dropdown from the DB; password show/hide; temporary-password generator; **must-change-password** on create/reset with a forced `/change-password` page (router guard, only reachable page until changed); sortable headers (whitelisted `sort`/`dir`), *Created* column, Super admin filter, inactive organisations labelled. |
| **Organisations** | Code pattern + hint, uppercase/alphanumeric sanitising, category dropdown, multi-line description, status help text, accent colour presets + custom picker + HEX field with live badge preview. |
| **Variants (decision 13)** | Each variant is one option of one option type (`size / color / material / custom`) with dynamic admin rows (add / remove; removal refused when referenced by an order or when it is the last one); duplicates → 422. |
| **UI** | Product gallery shows only real images (no fake thumbnails), thumbnails swap the main image; cart alerts no longer stack; `wireLayoutEvents` leak fixed; public cards keep `stockStatus`. |
| **Dead code (decision 11)** | Removed only after confirming unused: `database/schema.mysql.sql` (unreferenced; the project supports SQLite + PostgreSQL) and six unused imports. Root `app.js` and `client/js/app.js` are referenced (Vercel/HTML entry points) and were kept. |

---

## 3. Changes by layer

### 3.1 Database
* 12 additive columns and 1 new table (`incident_events`) — see §2.2. All statements are `IF NOT EXISTS` or guarded by an information-schema check; both dialects verified (`tests/migration.test.js` 22/22, `tests/setup.test.js` 52/52).
* `must_change_password` is `BOOLEAN` on PostgreSQL and `INTEGER` on SQLite; writes use the `TRUE/FALSE` literals that both engines accept (a PG-only 42804 found by the PostgreSQL run was fixed in `f5a4c73`).
* No table was dropped, renamed or duplicated; `schema.sql` / `schema.postgres.sql` updated to match for fresh installs.
* `schema.postgres.sql` declares **Row Level Security for `incident_events`**: `ENABLE ROW LEVEL SECURITY` (no policies → default deny for every non-owner role; not `FORCE`d, so the owner-role application keeps working) plus a guarded `REVOKE ALL … FROM anon, authenticated` (Supabase grants those roles privileges on new public tables by default; the guard keeps plain PostgreSQL working). The other 20 tables have RLS enabled in the Supabase dashboard only — see §6.
* `npm run db:migrate -- --check` is **read-only** (follow-up commit): it opens its own connection — SQLite `readonly` file handle / PostgreSQL session with `default_transaction_read_only = on` — and never calls `initDatabase()`. It reports missing tables with their `CREATE TABLE` text, pending columns with the exact `ALTER TABLE` for the dialect, rollback statements, and the RLS/privilege state of `incident_events`.

### 3.2 Backend (`server/`, `api/`)
* `services/activity.service.js` (new) — audit trail writer/reader.
* `services/network.service.js` — `updateDevice` VLAN preservation, VLANs, links, incidents (timeline, status transitions, notes, assignee), alerts, `devicesCsv()` / `incidentsCsv()`.
* `services/admin.service.js` — `USER_SORTS` whitelist, `createdAt` / `mustChangePassword` in `listUsers`, flag set on create/reset, pickup-location admin + availability.
* `services/auth.service.js` — `mustChangePassword` in `publicUser`, cleared by `POST /auth/change-password`.
* `services/orders.service.js` — mixed-organisation checkout (one order per org, single transaction), scheduled pickup.
* `services/storage.service.js` — 4.5 MB limit, `describeLimits()`.
* `routes/admin.routes.js` — devices/incidents/links/VLANs/IP-addresses CRUD, `GET /activity-logs`, `GET /product-images/limits`, users `sort`/`dir`, pickup-locations admin; `logActivity` hooks.
* `routes/auth.routes.js` — `expectedRole` → 403 `ROLE_MISMATCH`.
* `db/sqlite.js` / `db/postgres.js` — `openSqliteReadonly()` / `openPostgresReadonly()` (follow-up commit): read-only inspection connections that bypass the shared pool/instance and apply nothing; the driver/server rejects any write.
* `database/migrate.js` — `--check` rewritten to use those connections (follow-up commit). Before that it called `initDatabase()`, which applies the schema and the column migrations exactly like a cold start, so a "check" against production would have migrated it.

### 3.3 Frontend (`client/`)
* New pages: `pages/change-password.js`, `pages/admin/vlans.js`, `pages/admin/activity.js`; new component `components/network-options.js` (VLAN/device selects from the registry); `components/product-card.js` (shared card + recommended-section rendering).
* Edited: `layouts.js` (nav entries, footer links), `router.js` (must-change-password guard), `bootstrap.js` (routes), `auth.js` (portal → `expectedRole`, redirect), `admin/{users,organizations,merchandise,devices,deviceDetail,ipAddresses,incidents,topology,monitoring,orders}.js`, `pages/{home,product,catalog,cart,orders}.js`, `styles/app.css`.

### 3.4 Security
* Portal/role mismatch rejected server-side (B2) — a direct API call cannot bypass the UI tabs.
* `GET /product-images/limits` requires the admin role (a duplicate unauthenticated registration introduced mid-branch was removed in `5040c8e`).
* Super-admin-only routes (`superOnly`) for VLANs, links, users, organisations, activity log; students receive 403 on all exports (regression-tested).
* Temporary passwords are generated client-side (12+ chars, mixed classes), shown once, never logged; the activity log records *that* a password was set/reset, never the value.
* Upload policy: magic-byte check, 4.5 MB cap, UUID object names, `x-upsert: false`.
* Database-layer defence for the incident timeline (follow-up commit): Row Level Security on `incident_events` (default deny) **and** explicit revocation of anon/authenticated privileges, proven by `tests/rls.test.js` on PostgreSQL 17: as `anon`/`authenticated` with Supabase-like grants, SELECT returns 0 rows, INSERT fails with 42501, UPDATE/DELETE affect 0 rows; after the schema's REVOKE even SELECT is denied; the application's service layer (owner role) still writes and reads the timeline. All `/api/admin/incidents*` routes are `superOnly` (students and org admins → 403, regression-tested).

---

## 4. Test results

All results below are from the **final commit** (`f5a4c73`), run locally in the sandbox on 1 December 2026. "Fresh seed" means `node database/seed.js --fresh` immediately before the run.

### 4.1 API / integration suites — SQLite (fresh seed, server `:3100`)

| Suite | Result | Verdict |
|---|---|---|
| `tests/api.test.js` | 125 passed, 0 failed | **PASS** |
| `tests/regression.test.js` (sections 1–8, every corrected finding) | 188 passed, 0 failed (183 + 5 incident-endpoint 403 checks added in the follow-up commit) | **PASS** |
| `tests/management.test.js` | 17 passed, 0 failed | **PASS** |
| `tests/migration.test.js` | 22 passed, 0 failed | **PASS** |
| `tests/storage.test.js` (object-API stub) | 3 passed, 0 failed | **PASS** |
| `tests/migrate-check.test.js` — SQLite part (follow-up commit) | 24 passed, 0 failed | **PASS** |

### 4.2 API / integration suites — PostgreSQL 17 (scratch DB `cics_test`, server `:3102`)

| Suite | Result | Verdict |
|---|---|---|
| `tests/postgres.test.js` (concurrent checkout / stock races) | 19 passed, 0 failed | **PASS** |
| `tests/regression.test.js` | 188 passed, 0 failed | **PASS** |
| `tests/management.test.js` | 17 passed, 0 failed | **PASS** |
| `tests/api.test.js` | 125 passed, 0 failed | **PASS** |
| `tests/migration.test.js` | 22 passed, 0 failed | **PASS** |
| `tests/setup.test.js` (first-run setup) | 52 passed, 0 failed | **PASS** |
| `tests/rls.test.js` — Row Level Security on `incident_events` (follow-up commit) | 21 passed, 0 failed | **PASS** |
| `tests/migrate-check.test.js` — PostgreSQL part (own scratch DB, follow-up commit) | 19 passed, 0 failed | **PASS** |

### 4.3 Browser suites — Playwright + Chromium, all 24 on the final commit (SQLite, fresh seed; re-seed before `selection-workflow`)

| Suite | Result | Verdict |
|---|---|---|
| `admin-tier.mjs` | 12 / 0 | **PASS** |
| `anim-check.mjs` | 7 / 0 | **PASS** |
| `cart-lines-test.mjs` | 14 / 0 | **PASS** |
| `empty-ui.mjs` | skipped by design — needs a DB with no super admin (its one runnable check passed) | **NOT APPLICABLE** |
| `interaction.test.mjs` (36 journeys: student → cart → checkout → tracking, admin workflows, RBAC) | 36 / 36 | **PASS** |
| `notif-audit.mjs` / `notif-empty.mjs` / `notif-markall.mjs` | 9 / 4 / 7, 0 failed | **PASS** |
| `orphan-test.mjs` | 4 / 0 | **PASS** |
| `password-reset.mjs` | 19 / 0 | **PASS** |
| `qa-fallback.mjs` | 3 / 0 | **PASS** |
| `qa-image.mjs` | 2 / 0 | **PASS** |
| `qa-nosize.mjs` | 14 / 0 | **PASS** |
| `qa-test.mjs` | 17 / 0 | **PASS** |
| `qa-upload.mjs` | 5 passed, 0 failed, **6 BLOCKED** | **BLOCKED** (positive upload path needs configured object storage; the sandbox has none and production storage must not receive test uploads — see §6) |
| `ref-compare.mjs` | exit 0 (token/reference comparison) | **PASS** |
| `role-bypass-test.mjs` | 21 / 0 | **PASS** |
| `role-responsive.mjs` | 174 / 0 | **PASS** |
| `role-switch-test.mjs` | 33 / 0 | **PASS** |
| `selection-workflow.mjs` | 54 / 0 | **PASS** |
| `topo-audit.mjs` / `topo-pan-mobile.mjs` | 9 / 5, 0 failed | **PASS** |
| `ui.test.mjs` (8 student + 16 admin pages incl. VLANs and Activity log; console errors, failed requests, error alerts, mobile overflow) | 0 problems | **PASS** |
| `ux-sweep.mjs` | 10 / 0 | **PASS** |

**Totals after the follow-up commit:** API/integration — SQLite 379/379 (350 + 5 new 403 checks + 24 `migrate-check` SQLite checks); PostgreSQL 463/463 (418 + 5 + 19 `migrate-check` PostgreSQL checks + 21 `rls` checks); `storage` 3/3 is dialect-independent. Browser — 459 checks passed, 0 failed, 6 blocked (one suite), 1 suite not applicable. **Superseded by §4.6** (finalization pass: SQLite 475/475, PostgreSQL 538/538, browser 487/0/6).

### 4.4 What the browser run caught (and was fixed)
Three defects surfaced only in the browser suites and were fixed before this report:
1. **Acknowledge/Resolve dialog never opened** — `listUsers` now returns a paginated shape, so the technician list threw (`adminList.map is not a function`). The dialog now opens immediately and fills the list when it arrives (`5040c8e`).
2. **Duplicate `/product-images/limits` route** without the admin role check (`5040c8e`).
3. **PostgreSQL 42804** on user creation/reset (boolean column, integer literal) (`f5a4c73`).

Three suites were stale relative to approved behaviour and were updated (not the app): staff logins must select the Superadmin portal (403 `ROLE_MISMATCH` is the intended result of not doing so); product creation fills one option row (variant model); `qa-upload` reads the storage capability and reports **BLOCKED** instead of failing.

### 4.5 Follow-up commit after independent review (two findings, both fixed and re-verified)

1. **`db:migrate -- --check` was not read-only.** It called `initDatabase()` — which applies the schema and the 12 additive columns on every start — and only then printed "0 pending". Against production that "check" would have migrated the database. Fixed: `--check` now opens a dedicated read-only connection (SQLite `readonly`, PostgreSQL `default_transaction_read_only = on`), never initialises the application database, and reports missing tables, pending columns, exact DDL, rollback and the RLS state. **Proof** (`tests/migrate-check.test.js`, 43 checks, run against fixtures that are `main`'s schema verbatim): full database fingerprints (tables, columns, indexes, RLS flags, grants, row counts, SQLite `schema_version`) are identical before and after the check on **both** dialects; the read-only connection rejects `CREATE TABLE`, `INSERT` and `ALTER TABLE` at the driver/server level; a missing file is reported, never created; apply mode still migrates, after which the check reports nothing pending.
2. **`incident_events` would have been created without Row Level Security.** Production's other tables have RLS enabled in the Supabase dashboard; the schema file did not declare it, so the new table (incident notes, actor ids) would have been readable through Supabase's data API with the public anon key. Fixed in `schema.postgres.sql`: `ENABLE ROW LEVEL SECURITY`, no policies (default deny — the application authenticates with its own `sessions` table, authorises in Express middleware, and connects as the owner), **plus** an explicit guarded `REVOKE ALL … FROM anon, authenticated` because RLS alone is not relied upon. **Proof** (`tests/rls.test.js`, 21 checks, PostgreSQL 17 scratch DB): with Supabase-like grants, `anon` and `authenticated` can neither read (0 rows), insert (42501), update nor delete (0 rows); after the schema's REVOKE they hold no privileges and even `SELECT` is denied; the application's service layer (`updateIncidentStatus`, `getIncident`, `createIncident`) still writes and reads the timeline. HTTP-level: all `/api/admin/incidents*` routes are `superOnly`; 5 new regression checks confirm students and org admins receive 403 (188/188 on both dialects).

**Re-run after the follow-up commit (actual results):** SQLite — api 125, regression 188, management 17, migration 22, storage 3, migrate-check (SQLite part) 24. PostgreSQL — regression 188, api 125, management 17, migration 22, postgres 19, setup 52, rls 21, migrate-check (PG part) 19. Browser on the PostgreSQL-backed server — `ui.test` clean (24 pages, no console errors / failed requests / error alerts), `interaction.test` 36/36 including acknowledge + report incident, which write to `incident_events` over HTTP.

---

## 5. Production readiness

### 5.1 Verified locally ✅ / verified live ❌
* ✅ Everything in §4 — **local sandbox only** (SQLite file DB, local PostgreSQL 17, headless Chromium).
* ❌ **No live verification of this build.** Production still runs `main` @ `4e5d62f` (Vercel `cics-connect`, READY; Supabase 20 tables, RLS on; bucket `product-images` public). The new build has never been deployed; `PRODUCTION-VERIFICATION.md` describes the *old* build and carries an addendum saying so.
* ❌ The upload positive path (real Supabase Storage) was **not** exercised against the new code — only the contract stub (`storage.test.js` 3/3) and the unconfigured path (`qa-fallback.mjs`, `qa-upload.mjs`).

### 5.2 Manual corrections required in production (by an administrator, after deployment — no script may do these)
| Item | Current production state | Action |
|---|---|---|
| Pickup locations | **0 rows** → checkout impossible (B1) | Super admin opens **Pickup locations** → *Add* for each real pickup point (name, address, instructions, lead days, booking window, time slots, capacity). Until at least one active location exists, checkout will keep failing with the existing clear error. |
| Organisations `GPT`, `TEWUP NI GONZA`, `123` | Placeholder records | Edit each in **Organizations**: real name, code (upper-cased automatically), category, description, accent colour — or set *Inactive* if not real. Do not delete if orders/products reference them. |
| Product `"1"` | Placeholder product | Edit or archive in **Merchandise**; ensure every product has at least one option row (size/colour/material/custom) with stock. |
| Temporary passwords | — | After the first deploy, use *Reset password* for any account whose password was shared informally; the user will be forced to change it at next login. |

### 4.6 Finalization pass (5 commits after `2652450`) — feature completion, security, dialect fix

| Commit | Change | Tests |
|---|---|---|
| `ca7101d` | **Organization management completed:** details endpoint; **permanent delete of an empty organization** inside a transaction with row lock, dependency re-count (users, products incl. archived, orders, plus variants/images/cart lines/order items for information), foreign keys as the final guard; organizations with records → 409 naming each blocker and offering deactivation; activity log records code, name and administrator; Super Admin page gains search, status/category filters, a details dialog (members, merchandise, counts) and a delete dialog with both states (blocked → "Deactivate instead"; empty → "Delete <CODE> permanently"); a 409 race switches to the blocked view. No schema change. | `tests/organizations.test.js` 55/55 (SQLite + PG); `tests/browser/organizations.test.mjs` 28/28 |
| `45457ab` | **`DB_AUTO_MIGRATE=false` start-up guard:** opt-in verify-only boot (never issues DDL), `SCHEMA_BEHIND` 503 from the Vercel handler, boot failure locally; default behaviour unchanged. | `tests/startup-guard.test.js` 24/24 |
| `a31f32a` | **Case-insensitive search on PostgreSQL** (`ILIKE`, shim maps to `LIKE`): the storefront search for "lace" missed "Official ID Lace" on the production dialect; found by the Playwright `selection-workflow` suite against the PG-backed server. 21 predicates. | 4 new `api.test.js` checks → 129/129 (SQLite + PG); `selection-workflow` 54/54 on PG |
| `42d28b3` | **CORS wired** (`CORS_ORIGINS` allow-list, never credentialed; empty = same-origin as before); chart values escaped. | `tests/security.test.js` 22/22 |
| `193c919` | **RLS service-role review** (BYPASSRLS role documented + static review of key usage); **Storage staging procedure + script** (`docs/STORAGE-STAGING-PROCEDURE.md`, `tests/staging/storage-staging.mjs`) — network part **NOT PERFORMED**; npm scripts. | `tests/rls.test.js` 28/28; staging local checks 11/11 |

**Actual results of the full re-run after the finalization pass** (fresh seeds; servers `:3100` SQLite `/tmp/audit-test.db`, `:3102` PostgreSQL 17 `cics_test`):

| Suite | SQLite | PostgreSQL 17 |
|---|---|---|
| api | 129 | 129 |
| regression | 188 | 188 |
| organizations | 55 | 55 |
| management | 17 | 17 |
| migration | 22 | 22 |
| storage | 3 | — |
| postgres (races) / setup | — | 19 / 52 |
| migrate-check (SQLite part / PG part) | 24 | 19 |
| startup-guard (SQLite part / PG part) | 15 | 9 |
| security (own servers) | 22 | — |
| rls | — | 28 |
| **Total** | **475 / 0 failed** | **538 / 0 failed** |

Browser — all 25 Playwright suites (Chromium): **487 PASS / 0 FAIL / 6 BLOCKED / 1 skipped / 1 informational**, `ui.test` clean on 24 pages. The 6 BLOCKED are `qa-upload` (storage not configured — see the staging procedure); `empty-ui` is skipped because the seeded database has a super admin; `ref-compare` is informational. The four notification/orphan suites read the SQLite file and therefore ran against the SQLite server (`DB_PATH` set).

**Not performed:** anything against production; the Storage staging network checks (no staging project/credentials); `empty-ui` against a super-admin-less database.

### 4.7 Catalogue-only production initialisation (commit after `496da0b`) — "catalogue live on day one, no demo accounts, no demo transactions"

**Requirement.** After deployment the production site must show the existing merchandise catalogue and organisations immediately, with **no demo accounts and no demo transactions**; the first Super admin must come from the existing secure `/setup` flow; real Admins are created by that Super admin; students register themselves. The sample merchandise stays — it is the intended initial catalogue — but the demo dataset must never reach production.

**What inspection found (before any change).**

* `npm run seed:catalog` existed as `database/seed.js --catalog-only`: the catalogue branch lived in the same file as the demo dataset, a few lines above the `TRUNCATE … RESTART IDENTITY CASCADE` / `DELETE FROM …` block that wipes the database for the demo data, gated only by a flag. It also needed `--force` under `NODE_ENV=production` — the same flag that lets the demo seed wipe a database.
* It was all-or-nothing: with any product already present it printed `Catalog already present … Nothing to do` and inserted nothing. Production holds one placeholder product (`"1"`), so on the real database it would have installed **no catalogue at all**.
* Its inserts were unconditional (`INSERT INTO organizations …` without a key check), so a database with a colliding `code`/`slug` would have failed inside the transaction.
* No build/`postinstall`/boot hook seeds anything: `vercel.json` has no build command and `package.json` has no install hooks; `initDatabase()` only migrates/verifies the schema. So a Vercel deployment creates no accounts and no transactions by construction — confirmed, not assumed.
* `server/config/env.js` already fails fast: `NODE_ENV=production` without a `postgres://` `DATABASE_URL` throws (`Invalid environment configuration`), and the same applies on Vercel. **There is no SQLite fallback in production.**

**What was implemented.**

| File | Change |
|---|---|
| `database/seed-catalog.js` **(new)** | Standalone, additive catalogue programme. Same data module as the demo seed (`database/catalog.js` — one source of truth for the 4 organisations and 12 products), different write strategy: organisations inserted only when `code` is missing, products only when `slug` is missing, variants (natural key `sku`, UNIQUE) and the bundled image reference only for products **this run created**. Never `UPDATE`/`DELETE`. Guards: `NODE_ENV=production` requires `--confirm-production`; rejects the demo seed's `--force`/`--fresh`/`--catalog-only`; refuses production/Vercel without `DATABASE_URL`; `--dry-run` runs the plan and rolls back (throws inside `tx()` — both adapters roll back). Prints before/after counts of users and orders so an operator can see they are unchanged. |
| `database/seed.js` | `--catalog-only` now **forwards** to `database/seed-catalog.js` (`spawnSync`, same argv/env, exit code propagated) instead of implementing the catalogue path itself; header rewritten to state this is the demo dataset programme and never for production. The destructive demo path is unchanged. |
| `database/catalog.js` | Removed the now-unused non-idempotent `insertCatalog()` helper; header documents the two consumers and their different write strategies. Data unchanged. |
| `package.json` | `seed:catalog` → `database/seed-catalog.js`; new `test:catalog-seed`. |
| `tests/catalog-seed.test.js` **(new)** | 73 assertions per dialect (SQLite scratch file; PostgreSQL disposable database when run with `--pg`, schema pre-applied with `database/migrate.js` as a separate step). Covers the ten required scenarios, see below. |
| Docs | `README.md` §18/§19/§22, `DEPLOYMENT.md` §2c-1/§4e/§6, `PRODUCTION-MIGRATION-PLAN.md` §4.1 + steps 5a/5b, `PRODUCTION-VERIFICATION.md` fourth addendum, `CICS-Connect-AUDIT-REPORT.md` §18, `.env.example`. |

**Why variants/images are only written for newly created products.** An administrator may rename, re-stock or delete an option row or an image of a catalogue product. Re-running the seed after a later deploy must not resurrect or alter it. By restricting variant/image writes to products the run itself created, a re-run on an existing catalogue writes **nothing** for existing products, whatever was done to them.

**The ten required scenarios, as tested (`tests/catalog-seed.test.js`):**

| # | Scenario | Assertions (highlights) |
|---|---|---|
| 1 | Catalogue visible without login | `GET /api/organizations` 200 with 4 rows, `GET /api/products` 200 with 12, `GET /api/products/:slug` 200 with 7 variants for the hoodie, bundled SVG served 200; `POST /api/cart/items` anonymous → 401 |
| 2 | Production init creates no demo accounts | after `seed:catalog`: users = 0, orders = 0, order_items = 0, cart_items = 0, sessions = 0, notifications = 0, activity_logs = 0, incidents = 0, devices = 0, vlans = 0, pickup_locations = 0; no `@cics.edu.ph` demo emails |
| 3 | Initial Super admin via existing secure setup | status `allowed=true, tokenRequired=true`; no token → 403; wrong token → 403; correct → 201 + session token; second attempt → 409; status now `allowed=false`; stored hash is bcrypt (`$2…`), never plaintext; exactly 1 user afterwards |
| 4 | Super admin creates Admins | `POST /api/admin/users` as super_admin → global admin 201; organisation-scoped admin 201 (`organizationCode: JPCS`, linked to JPCS's id); role census 1 super_admin + 2 admin + 0 student; anonymous → 401 |
| 5 | Student self-registration | `POST /api/auth/register` 201; role `student`; sign-in 200 with `expectedRole: student` |
| 6 | Students browse and order | `/api/home` 200 with 5 featured products; super admin creates a real pickup location (none is seeded); `POST /api/cart/items` 200; `POST /api/orders` 201 (pickup) |
| 7 | Stock validated and updated | hoodie M/Charcoal 7 → 5 after ordering 2; asking for 999 of a 120-stock item → 409 "only N left"; exactly 1 order / 1 order item |
| 8 | Repeated init does not overwrite existing data | after admin edits (name/price/archived, stock → 0, deleted variant, deleted image, renamed + inactivated org, product slug renamed): re-run leaves every edit intact, users/orders/carts/sessions unchanged |
| 9 | Repeated init creates no duplicates | second run on an untouched catalogue: `Organisations created : 0`, `Products created : 0`, `Variants created : 0`; all counts identical |
| 10 | Normal deploys do not recreate or reset data | `initDatabase()` on an empty database creates nothing; a full server boot after everything changes no counts; no demo emails at any point |

Plus the guards: production without confirmation → exit 1 (nothing written), `--force`/`--fresh` refused, `--dry-run` leaves the database empty, every bundled image path exists in `client/assets/products/`, initial inventory present (32 option rows).

**Results (this session, after the change).**

| Suite | SQLite | PostgreSQL 19 (disposable local instance, `127.0.0.1:5433`) |
|---|---|---|
| **catalog-seed (new)** | **73 / 0** | **73 / 0** |
| api | 129 | — (unchanged code; previously 129/129 on PG) |
| regression | 188 | — |
| organizations | 55 | — |
| management | 17 | — |
| migration | 22 | — |
| storage | 3 | — |
| security | 22 | — |
| migrate-check (SQLite + PG parts together) | 43 | 43 |
| startup-guard (SQLite + PG parts together) | 24 | 24 |
| setup | — | 52 |
| postgres | — | 19 |
| rls | — | 28 |
| `db:migrate -- --check` on the seeded PG db | — | `0 missing, 0 pending, RLS: enabled` |

No existing suite changed count: every number equals the baseline at `496da0b`.

**Expected effect on the real production database (derived from inspection of the documented production state; not executed):** the three placeholder organisations (`GPT`, `TEWUP NI GONZA`, `123`) and product `"1"` are left exactly as they are; the 4 organisations and 12 products are added alongside (7 organisations, 13 products, 33 variants, 13 image rows afterwards). No bundled slug equals `1`. The placeholders remain for the manual corrections in §5.2. Zero pickup locations are created — they are entered in the admin UI.

**Environment variables required (exact list, see `.env.example`):**

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | yes | `postgresql://…` (Supabase pooler or direct). Without it `NODE_ENV=production` **throws at boot** — no SQLite fallback |
| `NODE_ENV` | yes | `production` |
| `SETUP_TOKEN` | first run | one-shot; remove or rotate after the Super admin exists (the server refuses setup once a super_admin exists regardless) |
| `SETUP_EMAIL` | optional | default `superadmin@cics.edu.ph`; the founding account's fixed address |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STORAGE_BUCKET` | for uploads | server-only; the bundled catalogue images need none of these |
| `PG_POOL_MAX` | optional | pool size |
| `DB_AUTO_MIGRATE` | optional | default `true`; set `false` **after** the first migration to make later schema changes explicit operator steps |
| `CORS_ORIGINS` | optional | only if the API is called from a different origin |
| `SEED_PASSWORD`, `DB_PATH` | never in production | demo seed only / SQLite only |

No new variable was introduced. Nothing in `vercel.json` changed (no hooks added): the deployment still cannot seed.

**Deployment checklist for this step (remaining, all needing your approval):** backup → `db:migrate -- --check` → `db:migrate` → `seed:catalog -- --dry-run` (read the plan) → `NODE_ENV=production … seed:catalog -- --confirm-production` → deploy → `/setup` → create Admins → create pickup locations → correct placeholders → smoke pass. Full text: `PRODUCTION-MIGRATION-PLAN.md` §4 and §4.1.

**Verified vs. untested.** Verified locally on both dialects (all of the above). **Not performed:** anything against the real Supabase database; a Vercel deploy; the Playwright browser suites this round (no `server/` or `client/` code changed — only `database/`, `tests/`, docs); `seed:catalog` against a Supabase pooler connection string.

### 5.3 Production migration plan (requires explicit approval before running) — full text in `PRODUCTION-MIGRATION-PLAN.md`

**How the schema is actually applied.** The application applies its schema on every cold start: `initDatabase()` → `ensureSchema('postgres')` executes `schema.postgres.sql` and the 12 `ADD COLUMN IF NOT EXISTS` statements under `pg_advisory_lock(918273645)`. Every path that calls it can therefore change the database: `api/index.js` (Vercel handler, first request of each new instance), `server/index.js` (local start), `database/migrate.js` (apply), `database/check.js`, `database/seed.js`, `database/create-admin.js`. A Vercel deployment modifies the Supabase schema **at the first request served by an instance of the new build** — not at build time — and only when the deployed schema differs from the database; the old build's instances never issue the new DDL. `db:migrate -- --check` is the single exception: since the follow-up commit it is read-only.

**Controlled process (each step needs approval):** approve the plan → Supabase backup (`Database → Backups`, or `pg_dump`) → read-only preview (`npm run db:migrate -- --check` plus the `information_schema` queries in the plan; expect 1 table missing, 12 columns pending) → deploy (the first request applies §1) *or* pre-apply explicitly with `npm run db:migrate` during a low-traffic window (the old build tolerates the additions) → verify (`--check` reports 0/0, `RLS: enabled`; `/api/health`) → create the real pickup locations → correct placeholder records → live smoke pass. The RLS statements are part of the schema file, so they are applied with the table; no separate dashboard step is required for `incident_events`.

**Rollback:** redeploy `main` @ `4e5d62f` (the old build ignores the added columns/table); optional `DROP COLUMN IF EXISTS` / `DROP TABLE IF EXISTS incident_events` statements are listed in the plan and only make sense together with the application rollback.
No env var changes are needed. No record is modified. Rollback: the columns/table are additive and ignored by the old build, so redeploying `main` is sufficient; dropping them is optional.

---

## 6. Remaining issues, limits of this verification, and deployment requirements

1. **B7 region mismatch** (Vercel `iad1` ↔ Supabase `ap-southeast-2`) — unchanged; changing the Vercel region needs approval. Expect ~200 ms DB round trips until then.
2. **Storage upload positive path** — BLOCKED locally. Recommend one run of `tests/browser/qa-upload.mjs` against a staging deployment (or a non-production Supabase project) before relying on uploads in production; the bucket is already public with a 5 MB object limit, which comfortably covers the app's 4.5 MB.
3. **Email-based password reset** — does not exist and was out of scope (needs a provider + credentials).
4. **`empty-ui.mjs`** needs a database with no super admin; it self-skips on a seeded DB.
5. **Root `app.js`** kept (documented alternate Vercel entry); `api/index.js` + `vercel.json` are the active entry.
5a. **Row Level Security is declared in the schema only for `incident_events`** (the table this release adds). The other 20 tables have RLS enabled through the Supabase dashboard, which a fresh project created from `schema.postgres.sql` would not reproduce. Recommended follow-up (not in this branch): declare `ENABLE ROW LEVEL SECURITY` for every table in the schema file and verify each in the dashboard.
5b. **Schema is applied automatically on cold start by design (default).** Since `45457ab` an opt-in `DB_AUTO_MIGRATE=false` makes `initDatabase()` verify (read-only) instead of apply and refuse to serve with `SCHEMA_BEHIND` until an operator has run `npm run db:migrate` — the way to make production migrations explicit operator steps. The current production env does not set it, so the first request of a new deployment applies §1 (all statements additive and idempotent); the plan recommends setting it **after** the migration has been applied.
6. Deployment requirements from `DEPLOYMENT.md`, plus the first-run token: env `DATABASE_URL, NODE_ENV, SETUP_TOKEN (first run), SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_STORAGE_BUCKET, PG_POOL_MAX` (optional `SETUP_EMAIL, DB_AUTO_MIGRATE, CORS_ORIGINS`); run §5.3 after approval, then `seed:catalog` (§4.7 / plan §4.1) and `/setup`; then perform the §5.2 corrections and a live smoke pass (login per portal, catalog, add to cart, checkout with a real pickup location, admin pages).

---

## 7. Recommendation

**Ready for a staged production rollout, pending approval.** Merge `feature/final-production-fixes` → `main`, deploy, run the additive migration (§5.3), create the real pickup locations (§5.2) **immediately** — that alone unblocks checkout (B1) — then do the live smoke pass and the `qa-upload` staging run. Decide separately on the Vercel region (B7).

Commits: `accc2bf` role separation · `f8d34c7` migrations · `1d4e08d` labels · `919e0b8` mixed-org checkout + regression suite · `b8f1118` pickup admin + scheduling · `f198c89` recommended sections + variant model · `69931a1` network/users/orgs/audit trail/forced password change · `5040c8e` incident dialog, single authed limits route, browser suites · `f5a4c73` PG boolean fix, dead code removal · `d1c49f9` docs + report · *(follow-up, after independent review)* read-only `--check`, RLS + privilege revoke for `incident_events`, `migrate-check`/`rls` suites, incident-endpoint 403 checks, startup-path review, docs · *(finalization pass)* `ca7101d` organization CRUD + guarded delete · `45457ab` `DB_AUTO_MIGRATE=false` start-up guard · `a31f32a` case-insensitive search on PostgreSQL · `42d28b3` CORS wiring, chart escaping, security suite · `193c919` RLS service-role review, Storage staging procedure · *(final docs)*.
