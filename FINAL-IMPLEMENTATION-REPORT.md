# CICS Connect — Final Implementation Report

**Date:** 1 December 2026 · **Branch:** `feature/final-production-fixes` · **Base:** `main` @ `4e5d62f` · **Head:** see `git log` (9 implementation commits + docs)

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
| **Schema (decision 3)** | Additive, idempotent, reversible migrations: `users.must_change_password`, `product_variants.option_type / option_value`, `pickup_locations.instructions / time_slots / lead_days / max_advance_days / slot_capacity`, `orders.pickup_date / pickup_time_slot`, `network_incidents.resolution_notes`, `network_links.source`; new table `incident_events`. `npm run db:migrate -- --check` reports the plan without applying it. |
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

### 3.2 Backend (`server/`, `api/`)
* `services/activity.service.js` (new) — audit trail writer/reader.
* `services/network.service.js` — `updateDevice` VLAN preservation, VLANs, links, incidents (timeline, status transitions, notes, assignee), alerts, `devicesCsv()` / `incidentsCsv()`.
* `services/admin.service.js` — `USER_SORTS` whitelist, `createdAt` / `mustChangePassword` in `listUsers`, flag set on create/reset, pickup-location admin + availability.
* `services/auth.service.js` — `mustChangePassword` in `publicUser`, cleared by `POST /auth/change-password`.
* `services/orders.service.js` — mixed-organisation checkout (one order per org, single transaction), scheduled pickup.
* `services/storage.service.js` — 4.5 MB limit, `describeLimits()`.
* `routes/admin.routes.js` — devices/incidents/links/VLANs/IP-addresses CRUD, `GET /activity-logs`, `GET /product-images/limits`, users `sort`/`dir`, pickup-locations admin; `logActivity` hooks.
* `routes/auth.routes.js` — `expectedRole` → 403 `ROLE_MISMATCH`.

### 3.3 Frontend (`client/`)
* New pages: `pages/change-password.js`, `pages/admin/vlans.js`, `pages/admin/activity.js`; new component `components/network-options.js` (VLAN/device selects from the registry); `components/product-card.js` (shared card + recommended-section rendering).
* Edited: `layouts.js` (nav entries, footer links), `router.js` (must-change-password guard), `bootstrap.js` (routes), `auth.js` (portal → `expectedRole`, redirect), `admin/{users,organizations,merchandise,devices,deviceDetail,ipAddresses,incidents,topology,monitoring,orders}.js`, `pages/{home,product,catalog,cart,orders}.js`, `styles/app.css`.

### 3.4 Security
* Portal/role mismatch rejected server-side (B2) — a direct API call cannot bypass the UI tabs.
* `GET /product-images/limits` requires the admin role (a duplicate unauthenticated registration introduced mid-branch was removed in `5040c8e`).
* Super-admin-only routes (`superOnly`) for VLANs, links, users, organisations, activity log; students receive 403 on all exports (regression-tested).
* Temporary passwords are generated client-side (12+ chars, mixed classes), shown once, never logged; the activity log records *that* a password was set/reset, never the value.
* Upload policy: magic-byte check, 4.5 MB cap, UUID object names, `x-upsert: false`.

---

## 4. Test results

All results below are from the **final commit** (`f5a4c73`), run locally in the sandbox on 1 December 2026. "Fresh seed" means `node database/seed.js --fresh` immediately before the run.

### 4.1 API / integration suites — SQLite (fresh seed, server `:3100`)

| Suite | Result | Verdict |
|---|---|---|
| `tests/api.test.js` | 125 passed, 0 failed | **PASS** |
| `tests/regression.test.js` (sections 1–8, every corrected finding) | 183 passed, 0 failed | **PASS** |
| `tests/management.test.js` | 17 passed, 0 failed | **PASS** |
| `tests/migration.test.js` | 22 passed, 0 failed | **PASS** |
| `tests/storage.test.js` (object-API stub) | 3 passed, 0 failed | **PASS** |

### 4.2 API / integration suites — PostgreSQL 17 (scratch DB `cics_test`, server `:3102`)

| Suite | Result | Verdict |
|---|---|---|
| `tests/postgres.test.js` (concurrent checkout / stock races) | 19 passed, 0 failed | **PASS** |
| `tests/regression.test.js` | 183 passed, 0 failed | **PASS** |
| `tests/management.test.js` | 17 passed, 0 failed | **PASS** |
| `tests/api.test.js` | 125 passed, 0 failed | **PASS** |
| `tests/migration.test.js` | 22 passed, 0 failed | **PASS** |
| `tests/setup.test.js` (first-run setup) | 52 passed, 0 failed | **PASS** |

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

**Totals:** API/integration — SQLite 350/350; PostgreSQL 418/418 (incl. the PG-only `postgres` and `setup` suites); `storage` 3/3 is dialect-independent. Browser — 459 checks passed, 0 failed, 6 blocked (one suite), 1 suite not applicable.

### 4.4 What the browser run caught (and was fixed)
Three defects surfaced only in the browser suites and were fixed before this report:
1. **Acknowledge/Resolve dialog never opened** — `listUsers` now returns a paginated shape, so the technician list threw (`adminList.map is not a function`). The dialog now opens immediately and fills the list when it arrives (`5040c8e`).
2. **Duplicate `/product-images/limits` route** without the admin role check (`5040c8e`).
3. **PostgreSQL 42804** on user creation/reset (boolean column, integer literal) (`f5a4c73`).

Three suites were stale relative to approved behaviour and were updated (not the app): staff logins must select the Superadmin portal (403 `ROLE_MISMATCH` is the intended result of not doing so); product creation fills one option row (variant model); `qa-upload` reads the storage capability and reports **BLOCKED** instead of failing.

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

### 5.3 Production migration plan (requires explicit approval before running)
```bash
# 1. read-only: show what would change (expected: 12 columns marked pending + incident_events table)
npm run db:migrate -- --check
# 2. apply (idempotent; safe to re-run)
npm run db:migrate
# 3. verify
npm run db:check
```
No env var changes are needed. No record is modified. Rollback: the columns/table are additive and ignored by the old build, so redeploying `main` is sufficient; dropping them is optional.

---

## 6. Remaining issues, limits of this verification, and deployment requirements

1. **B7 region mismatch** (Vercel `iad1` ↔ Supabase `ap-southeast-2`) — unchanged; changing the Vercel region needs approval. Expect ~200 ms DB round trips until then.
2. **Storage upload positive path** — BLOCKED locally. Recommend one run of `tests/browser/qa-upload.mjs` against a staging deployment (or a non-production Supabase project) before relying on uploads in production; the bucket is already public with a 5 MB object limit, which comfortably covers the app's 4.5 MB.
3. **Email-based password reset** — does not exist and was out of scope (needs a provider + credentials).
4. **`empty-ui.mjs`** needs a database with no super admin; it self-skips on a seeded DB.
5. **Root `app.js`** kept (documented alternate Vercel entry); `api/index.js` + `vercel.json` are the active entry.
6. Deployment requirements unchanged from `DEPLOYMENT.md`: env `DATABASE_URL, NODE_ENV, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_STORAGE_BUCKET, PG_POOL_MAX`; run §5.3 after approval; then perform the §5.2 corrections and a live smoke pass (login per portal, catalog, add to cart, checkout with a real pickup location, admin pages).

---

## 7. Recommendation

**Ready for a staged production rollout, pending approval.** Merge `feature/final-production-fixes` → `main`, deploy, run the additive migration (§5.3), create the real pickup locations (§5.2) **immediately** — that alone unblocks checkout (B1) — then do the live smoke pass and the `qa-upload` staging run. Decide separately on the Vercel region (B7).

Commits: `accc2bf` role separation · `f8d34c7` migrations · `1d4e08d` labels · `919e0b8` mixed-org checkout + regression suite · `b8f1118` pickup admin + scheduling · `f198c89` recommended sections + variant model · `69931a1` network/users/orgs/audit trail/forced password change · `5040c8e` incident dialog, single authed limits route, browser suites · `f5a4c73` PG boolean fix, dead code removal · *(docs)*.
