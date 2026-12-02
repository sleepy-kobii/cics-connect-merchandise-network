# CICS Connect — Phase 1 Audit Report (All 16 Phases)

**Date:** 2026-12-01 · **Auditor:** Arena Agent Mode · **Mode:** READ-ONLY (no source, DB, env, or deployment changes)

> **Status (1 December 2026, later the same day):** every approved finding below was implemented on the
> development branch `feature/final-production-fixes` (base `main` @ `4e5d62f`) and re-verified locally —
> see `FINAL-IMPLEMENTATION-REPORT.md` for the implementation and **§17** of this file for the finalization
> pass (organization deletion, start-up guard, a PostgreSQL search defect, CORS wiring, RLS service-role
> review, Storage staging). Nothing has been merged, pushed, deployed, or run against production.

| | |
|---|---|
| Repository | `github.com/sleepy-kobii/cics-connect-merchandise-network` @ `4e5d62f` (branch `main`) |
| Production | Vercel project `cics-connect` → `https://cics-connect.vercel.app` · deployment `dpl_8etjWTkixdGSU8euPy6WgB4SfhrT` · **READY/PROMOTED, same SHA as repo HEAD** |
| Database | Supabase `hjwbujwadmarzfospdln` (`cics-connect`, ap-southeast-2, Postgres 17) · 20 tables · RLS enabled on all |
| Storage | Supabase bucket `product-images` — **public**, 5 MB, `image/jpeg|png|webp` |
| Local verification | `npm install` ✓ · seed ✓ · `npm test` **119/119** ✓ · `test:management` **17/17** ✓ · 8 targeted probes ✓ · `node --check` on all JS: 0 failures |
| Not executed | 25 Playwright browser suites (no Chromium in sandbox), `test:setup`/`test:postgres`/`test:migration` (need PostgreSQL) |

**Legend:** ✅ Implemented & verified · 🟡 Partially implemented · ❌ Broken (exists but wrong) · ⛔ Missing · ❓ Unable to verify

---

## 0. Executive summary

The codebase is **well-architected and in far better shape than the brief assumes**: Express 5 API with a strict `{success,data,meta}` envelope, a hand-rolled dual-dialect DB adapter (SQLite ↔ Postgres) with real transactions, server-side RBAC on every admin route, Supabase Storage uploads with magic-byte validation, a strict CSP, and a 136-check API test suite that passes. Production is live, healthy, and running exactly the repo HEAD.

However, **several requirements in the brief were deliberately *not* implemented by the previous developer** (and in one case the tests assert the opposite of your requirement), and **the production database is essentially empty test data** — including **zero pickup locations, which makes checkout impossible in production right now**.

**Critical blockers found:**

| # | Severity | Finding | Evidence |
|---|---|---|---|
| B1 | 🔴 Critical | **Production checkout is impossible** — `pickup_locations` has 0 rows; `orders.pickup_location_id` is NOT NULL and the service requires an active location | Live `GET /api/pickup-locations` → `[]`; `order.service.js:103` |
| B2 | 🔴 Critical | **Cross-role login is allowed by design.** Backend `login()` takes no role; role tabs are "presentation only"; a test asserts a superadmin *can* log in via the Student tab | `auth.service.js:48`, `auth.routes.js:21`, `auth.js:97-101,240-247`, `role-bypass-test.mjs:52-53`; **Probe 1: super_admin creds + `role:"student"` → HTTP 200, role `super_admin`** |
| B3 | 🟠 High | **Device edit erases VLAN.** `updateDevice` writes `vlan_id = NULL` whenever `vlanId` is omitted; the Edit modal never sends it | `network.service.js:139-147`, `deviceDetail.js:196-201`; **Probe 2 confirmed (vlanId 30 → null)** |
| B4 | 🟠 High | **Audit log never written.** `activity_logs` table exists; nothing inserts into it | `grep "INSERT INTO activity_logs"` → none; 0 rows in prod |
| B5 | 🟠 High | **Production data is manual test rows**, not the sample catalogue: orgs `GPT` / `TEWUP NI GONZA` / `123`, one product named `"1"` priced ₱1, every network table empty | Live DB queries (section 14) |
| B6 | 🟡 Medium | **Mixed-organization carts are rejected at checkout** (409), which conflicts with Phase 6's "add to cart from 4 org sections on the checkout page" | `order.service.js:109-112`; **Probe 3 → HTTP 409** |
| B7 | 🟡 Medium | **DB latency 214 ms** on `/api/health` — Vercel function runs in `iad1` (US East), Supabase is in `ap-southeast-2` (Sydney) | Live health response |

---

## 1. Phase 1 — Codebase & production audit

**Architecture (preserved as-is):** Node 20 + Express 5 (`server/`), vanilla ES-module SPA (`client/`, no build step), dual DB adapter with SQL dialect translation (`server/db/`), Supabase Storage via REST (`storage.service.js`), Vercel single serverless function (`api/index.js` + `vercel.json` rewrite). ~8.4k lines client, ~4k server, ~4.1k tests.

**Classifications (Phase 1 deliverables):**

| Item | Status | Notes |
|---|---|---|
| Fully functional | ✅ | Catalog, cart, orders/ownership, order state machine, notifications API, product CRUD + images, org CRUD (backend), user CRUD, device CRUD (except VLAN bug), incident state machine, reports/CSV, RBAC, sessions, uploads |
| Partially implemented | 🟡 | Checkout (no schedule), product variants (no option types / dynamic list), pickup admin (none), IPAM (reserve only), incidents (no assignment/notes/timeline), reports (no date range/PDF), topology (no link management), org/user forms (UX), monitoring (no filters/warnings) |
| Broken | ❌ | Cross-role login gate (absent by design); device VLAN wipe; `?org=` filter link from org cards ignored; "Export" buttons on Devices/Incidents download the wrong report; monitoring "Last updated" shows `now()` |
| Missing | ⛔ | Recommended-merchandise section; pickup date/time slots; pickup-location admin; variant option types + add/remove UI; alert→incident; audit log writes; must-change-password; user sorting; PDF export; date-range filters |
| Duplicate / conflicting | ⚠️ | Root `app.js` is a second Vercel entry point — **dead** (Vercel bundles only `api/index.js`); `database/schema.mysql.sql` unreferenced; `JOURNEY` const in `orders.js` unused; two rate-limiters (`middleware/rateLimit.js` + inline in `setup.routes.js`) |
| FE/BE inconsistencies | ⚠️ | Status labels (UI "Active/Archived" ↔ required "Available/Not Available"); pickup status "Processing" ↔ "Pending"; add-variant API exists with no UI; `?org=` link; Export buttons |
| DB integrity | ✅/🟡 | Schema 1:1 across dialects (20 tables, column counts match); FKs + CHECKs present; 🟡 no migration-version table (idempotent `IF NOT EXISTS` bootstrap only); 🟡 `orders.organization_id NOT NULL` forces single-org orders |
| Security | ✅/❌ | ✅ bcrypt, bearer sessions with expiry, RBAC, org scoping, whitelist validator (mass-assignment safe), CSP/HSTS/nosniff live, uploads sniffed, service key server-only, super_admin protected; ❌ no role gate at login; 🟡 in-memory rate limit (per-instance) |
| Deployment | ✅/🟡 | ✅ live & healthy at HEAD; 🟡 region mismatch (B7); 🟡 app accepts 5 MB uploads but Vercel's function body limit is 4.5 MB; 🟡 dead `app.js` |

---

## 2. Phase 2 — Authentication & role separation

| Requirement | Status | Evidence |
|---|---|---|
| Student login authenticates **only** students | ❌ | `login({identifier,password})` has no role parameter (`auth.service.js:48`); route validates only `identifier`/`password` (`auth.routes.js:21-27`). **Probe 1:** super_admin creds with `role:"student"` → **200, role `super_admin`** |
| Admin login only admins / Super Admin login only super_admin | ❌ | Same root cause |
| Selecting login type determines expected role; backend verifies | ❌ | Client sends no role (`auth.js:232-236`); comment at `auth.js:97-101`: *"Presentation only… not to gate access"*; `auth.js:240-247`: *"never block a valid login"* |
| Clear error on wrong-role account | ⛔ | Not applicable until gate exists |
| Block cross-role via direct API | ❌ | Probe 1 (direct API) |
| Preserve hashing/security & accounts | ✅ | bcrypt cost 10 (12 for setup); no schema change needed for the fix |
| Redirect to correct dashboard | ✅ | `auth.js:252` routes by **actual** role |
| Logout & session expiry | ✅ | `logout` deletes session row; `findUserByToken` checks `expires_at`; 401 → client clears token (`api.js:49-56`); API test §14 passes. 🟡 Note: **one active session per account** — a new login revokes prior sessions (Probe 8). "Remember me" checkbox is cosmetic (fixed 7-day TTL) |
| Backend authorization on direct URL | ✅ | `requireRole`/`requireExactRole`/`superOnly`; live: `/api/admin/users` and `/api/admin/network/topology` → **401** unauthenticated; API test §3 (12 checks) passes |
| Profile → Admin Console hides "My Orders"; can't return | 🟡 | `studentLayout` shows "Admin Console" (`layouts.js:openUserMenu`); `adminLayout` sidebar has **no** "Storefront / My Orders" link — only the brand logo (→ `/`) returns. `/account` always renders the student layout even for staff. Guest-only `/login` redirects staff to `/admin`, so there is no explicit way back |
| Tests | ⚠️ | `tests/browser/role-bypass-test.mjs:52-53` **asserts the current (wrong) behavior**: *"superadmin logging in via the Student tab still gets super_admin… and lands in the admin console."* Must be inverted |

**Fix shape (for approval):** add optional `expectedRole` to `POST /auth/login` (enum student/admin/super_admin); service rejects mismatch with **403 `ROLE_MISMATCH`** and a clear message; client sends the active tab's role; keep post-login redirect by actual role; update `role-bypass-test.mjs`; add "Storefront" link in admin user menu + sidebar footer; render `/account` with the staff layout for staff.

---

## 3. Phase 3 — Merchandise cart

| Requirement | Status | Evidence |
|---|---|---|
| Variant selection before add | ✅ | `quick-add.js` modal (nothing added until Confirm); `product.js` inline pickers. API-level verified; UI suites exist (`selection-workflow.mjs` 54 checks) — **not executed by me** |
| Sizes incl. One Size | ✅ | `'One Size'` sentinel excluded from pickers (`catalog.service.js:toCard`, `quick-add.js:43`) |
| Disable unavailable/out-of-stock variants | ✅ | `quick-add.js:paint()` disables per-option when no stock; product page `sizeHasStock` |
| Qty increase/decrease, min 1, ≤ stock | ✅ | Route `min:1,max:10` (`cart.routes.js:19`); service cap `min(stock, 10)` (`cart.service.js:73-82`); API tests "over-stock add rejected (409)", "zero quantity rejected (422)" |
| Correct name/image/variant/price/qty | ✅ | `getCart()` joins products/variants/orgs; `mediaMarkup()` with generated-SVG fallback |
| Variants as separate lines | ✅ | `UNIQUE(user_id, variant_id)`; same variant merges, different size → new line |
| Subtotals/totals immediate | ✅ | Server-computed from `products.base_price`; never trusts client |
| Persistence | ✅ | DB-backed `cart_items` (survives devices/browsers) |
| No duplicate/invalid entries | ✅ | Unique constraint + transactional add |
| Backend validation (ids, ownership, stock, price) | ✅ | `addItem` re-reads variant inside tx; status/stock checks |
| Responsive | 🟡 | CSS breakpoints 1080/900/720/560 exist; `.cart-layout` collapses at 1080 — not browser-verified |
| Option types beyond Size/Color (Material/Custom) | ⛔ | Data model is `size` + `color` only (see Phase 5) |

---

## 4. Phase 4 — Checkout & order processing

| Requirement | Status | Evidence |
|---|---|---|
| Retrieve cart; show image/name/variant/qty/price/subtotal | ✅ | `cart.js:renderDetailsStage()` |
| Totals from trusted backend prices | ✅ | `createOrderOnce` sums `p.base_price` inside tx |
| Re-validate stock; block invalid/unavailable | ✅ | `order.service.js:115-119`; DECREMENT guarded `stock_qty >= ?` |
| Prevent duplicate submissions | 🟡 | Client disables button only; **no idempotency key** — two concurrent requests with sufficient stock would create two orders |
| Transaction + rollback; stock deduction consistent | ✅ | `db().tx` (dedicated connection BEGIN/COMMIT/ROLLBACK on PG); API tests §5 pass; `postgres.test.js` covers rollback on PG (not run) |
| Clear cart only after success | ✅ | `DELETE FROM cart_items` is the last step inside the tx |
| Meaningful success/error messages | ✅ | Toast + inline alert; `?placed=1` confirmation |
| Students see only own orders | ✅ | `getOrderForUser` compares `user_id` → 404 otherwise |
| Order history & admin management preserved | ✅ | `/orders`, `/orders/:code`, admin list/detail/status |
| **Pickup location cards** (name, building, instructions), single select, highlight | 🟡 | Cards from `GET /pickup-locations` ✓, single-select + `is-active` ✓; **no "instructions" field** (schema has `room`/`open_hours` only) |
| **Pickup date selection** | ⛔ | Not in UI, API, or schema |
| **Configurable time slots; block unavailable** | ⛔ | Not in UI, API, or schema |
| Require pickup location / schedule | 🟡 | Location required ✓ (`order.routes.js:11`, service validates active); schedule N/A |
| Save pickup info with order; show in confirmation | 🟡 | Location saved ✓ and shown on tracking/receipt ✓; date/slot N/A |
| **Pickup status** Pending → Ready → Collected; admin updates; student sees | ✅ | `processing/ready_for_pickup/completed(/cancelled)` with enforced state machine (`ALLOWED_TRANSITIONS`), history timeline, notifications; label mapping "Processing"→"Pending" is cosmetic |
| **Pickup location administration** (add/edit/activate/deactivate, dynamic) | ⛔ | **No routes, no UI** (`GET/POST /api/admin/pickup-locations` → 404, Probe 7). Student list *is* dynamic ✓ |
| Payment-at-pickup preserved | ✅ | Copy + receipt state "Pay at pickup" |
| Mixed-org cart | ⚠️ | **Rejected 409** (Probe 3) — conflicts with Phase 6 (see Blockers) |
| **Production** | 🔴 | **0 pickup locations → checkout cannot succeed** (B1) |

---

## 5. Phase 5 — Product management & variants

**A. Status**

| Requirement | Status | Evidence |
|---|---|---|
| UI shows Available / Not Available | ⛔ | Form select, filter, and badge show `Active/Archived` (`merchandise.js:60-64, 101-106, 188`) |
| Map to existing model without new values | ✅ (feasible) | DB `CHECK (status IN ('active','archived'))`; a pure label map (`active`→Available, `archived`→Not Available) satisfies the requirement with **no migration** |
| Available → browsable; Not Available → not purchasable | ✅ | `listProducts`/`getProductBySlug` filter `status='active'`; `addItem`/`createOrder` reject non-active |
| Preserve records | ✅ | Archive is a status change, not a delete |

**B. Variants**

| Requirement | Status | Evidence |
|---|---|---|
| Rename "Initial Variant" → "Product Variants"; fields Option Type / Option Value / Initial Stock | ⛔ | Create modal has one fixed row: Size / Color / Initial stock (`merchandise.js:85-91`) |
| Option types Size/Color/Material/Custom | ⛔ | Schema has only `size`, `color` (`product_variants`); no `option_type`/`option_value` |
| Default One Size | ✅ | `v.size || 'One Size'`, `v.color || 'Default'` (`admin.service.js:createProduct`) |
| Add Variant button (dynamic) | ⛔ (UI) / 🟡 (API) | `POST /admin/products/:id/variants` **exists but has no UI caller** |
| Remove variant when safe | ⛔ | No route (`DELETE /api/admin/variants/1` → 404) |
| Per-variant stock; auto total | ✅ | `SUM(v.stock_qty)` in SQL everywhere |
| Prevent duplicate combinations | 🟡 | Only via `sku UNIQUE` → generic 409 "That record already exists"; no friendly per-row error |
| Prevent negative stock | ✅ | `CHECK (stock_qty >= 0)` + `min:0` validation |
| Backend validation of variant list | 🟡 | `variants` validated only as non-empty array; items use `?? 0` fallbacks; no per-item type/length checks |
| Save in existing structure | ✅ | `product_variants` |
| Display in catalog/cart/checkout | ✅ | Size/color chips, variant labels |
| Editing doesn't erase inventory/history | ✅ | `updateProduct` never touches variants; stock edited per-variant; `order_items` snapshot |

---

## 6. Phase 6 — Recommended merchandise on checkout

| Requirement | Status | Evidence |
|---|---|---|
| Four org sections (JPCS, INTESS, ACCESS, CICS SC) | ⛔ | **No "Recommended" section exists** in `cart.js`; `grep -i recommended client/js/pages/cart.js` → 0 |
| Dynamic from DB relationships | ⛔ (reusable ✅) | `GET /products?org=CODE` already returns available, in-stock-eligible products per org — can be reused |
| Image/name/price/variants/stock; View All; Add to Cart w/ variant selection; totals update | ⛔ | `openQuickAdd()` + `refreshCartBadge()` are reusable |
| Hide empty sections; preserve checkout | ⛔ | N/A |
| **Conflict** | ⚠️ | Adding from multiple orgs produces a cart that **checkout rejects** (B6). Decision required (section 15) |

> Note: the DB org codes are `INTESS`, `ACCESS`, `JPCS`, `SC` ("CICS Student Council"). The brief's "ACCES" is assumed to mean `ACCESS`.

---

## 7. Phase 7 — Notifications

| Requirement | Status | Evidence |
|---|---|---|
| Bell dimensions/alignment/padding | ✅ (code) | `.icon-btn` 36×36 (34 on mobile), grid-centered 16px icon (`app.css:1280-1290`) |
| Badge position; no clip/stretch | ✅ (code) | `top:-4px; right:-4px; min-width:16px; height:16px; padding:0 4px; border:2px` — `.topnav` has **no `overflow:hidden`**, so it is not clipped |
| Dropdown position/size; internal scroll | ✅ (code) | `right:0; top:calc(100%+8px); z-index:60`; `.dropdown__menu--notif` `max-height:min(520px, 100vh-88px)` with scrolling `.notif-panel__body` |
| Text wrapping | ✅ (code) | `overflow-wrap:anywhere` on title/message |
| Read vs unread | ✅ | `.notif-item--unread` tint + blue dot; `is_read` from API |
| API preserved | ✅ | `GET /notifications` (+unread meta), `PATCH /notifications/:id/read`; API test §4 passes; mark-all-read fans out PATCHes |
| Responsive; not hidden behind elements | ✅ (code) | `position:fixed; top:62px; left/right:12px` under 720px; z-index 60 > content, < modal (150) |
| Actions work | ✅ (code) | Click → mark read + navigate; "Mark all read" |
| Browser visual verification | ❓ | `notif-*.mjs` suites exist; **not executed by me** |
| Staff notifications | ⚠️ | Bell exists only in `studentLayout` (by design); admins receive none |
| Minor leak | 🟡 | `wireLayoutEvents` adds `document` click/keydown listeners on every render without removing them (`layouts.js:206-222`) |

---

## 8. Phase 8 — Organization management

| Requirement | Status | Evidence |
|---|---|---|
| Uppercase codes; uniqueness; clear duplicate error | ✅ | `normalizeOrganizationCode`, pre-check with `fields.code` (`admin.service.js:createOrganization/updateOrganization`) |
| Helper text for code; category dropdown | ⛔ | Free-text inputs; no hints (`organizations.js:100-118`) |
| Name required; empty prevented | ✅ | Route `required:true` |
| Multiline description (optional) | ⛔ | Single-line `<input>`; optional ✓ |
| Color presets; HEX display; custom; live preview | ⛔ | Native `<input type="color">` only |
| Active default; status descriptions | 🟡 | Default ✓; no descriptions |
| Logo upload | ⛔ | Not supported by architecture (correctly skipped) |
| Inline validation; loading; success/error; no double submit | ✅ | Button disabled during request; alert box; toasts |
| **Editing** names/codes/status/activation; inactive editable | ✅ | Edit modal sends all fields; list includes inactive; API tests pass |
| Duplicate-code validation on edit | ✅ | `WHERE code = ? AND id != ?` |
| Delete orgs | ✅ (absent) | No delete route — correct |
| Legacy prod data quirk | ⚠️ | Prod org code `TEWUP NI GONZA` (spaces) violates the current pattern; saving its edit form will fail until the code is corrected (validation error, not data loss) |
| Bug | ❌ | Org card "Catalog" → `/admin/merchandise?org=CODE`, but `merchandise.js:100` reads only `q` → filter silently ignored |

---

## 9. Phase 9 — User & administrator management

| Requirement | Status | Evidence |
|---|---|---|
| Org dropdown dynamic from DB | ✅ | `/admin/organizations` → `<select>` (`users.js:78-84`) |
| Store org **ID**; validate exists; respect status | 🟡 | Create sends `organizationCode` → resolved to id ✓; edit sends `organizationId` validated ✓; inactive orgs are listed (no status rule) |
| Three canonical roles; no `org_leader` | ✅ | `CHECK (role IN (...))`; API tests "admin cannot create a super_admin (403)", "`org_leader` blocked at API and DB" |
| Super admin needs no org; admin scoped; students follow rules | ✅ | `organizationScope()`; Probe 6: scoped admin → `/admin/organizations` 403; API test "cross-org edit 403 / own-org 200" |
| Prevent unauthorized reassignment; preserve relationships | ✅ | Only `superOnly` routes can PATCH users; super_admin rows are immutable (`updateUser`/`resetUserPassword` guards) |
| Create admin with org; email/ID uniqueness | ✅ | `createUser` tx checks both; `management.test.js` passes |
| Password visibility toggle; temporary password generator | ⛔ | Field is plain `type="text"`, no generator (`users.js:352`) |
| Must change password on first login | ⛔ | No `must_change_password` column/flow |
| Prevent duplicate submit; clear messages | ✅ | Disabled button; field-level + alert errors |
| New accounts log in via correct portal | 🟡 | Works today because there is no role gate; depends on Phase 2 fix |
| Table: name/email/role/org/status/created/last login | 🟡 | All but **created date** (column exists; `listUsers` doesn't select it) |
| Search / org / role / status filters; pagination | ✅ | All present; role filter omits "Super admin" option |
| Sorting | ⛔ | None (`ORDER BY u.id`) |
| Backend enforcement; no privilege escalation | ✅ | Verified (tests + live 401) |

---

## 10. Phase 10 — Network management (six modules)

> **Production reality:** `devices`, `vlans`, `network_links`, `ip_addresses`, `network_incidents`, `device_metrics`, `device_maintenance` all have **0 rows** in production. Every module will render its empty state.

**A. Monitoring** — `monitoring.js`, `network.service.js`

| Requirement | Status | Evidence |
|---|---|---|
| Overall health; total/online/offline | ✅ | `deviceSummary()`; "Simulated telemetry" banner present ✓ |
| Devices with warnings | ⛔ | No warning state (status enum is online/offline/maintenance); could be derived from stored metrics (CPU/mem thresholds) without fabricating |
| Bandwidth / latency / packet loss / uptime | 🟡 | Uptime ✓ (stored `uptime_pct` avg); throughput chart ✓; latency returned by `/network/traffic` but not rendered; **packet loss not stored** → must be labeled unavailable |
| Historical charts from stored data | ✅ | `device_metrics` series |
| Alerts | ✅ | `listAlerts()` from device status (offline=critical, maintenance=medium) |
| Filter by device/status/date | ⛔ | None |
| Distinguish simulated vs real | ✅/🟡 | Banner ✓; but "Last updated {now()}" implies live refresh 🟡 |

**B. Devices** — `devices.js`, `deviceDetail.js`

| Requirement | Status | Evidence |
|---|---|---|
| CRUD; routers/switches/APs/servers/firewalls | ✅ | Routes + UI; API tests §11 |
| Details; IP/MAC/location/model/status | ✅ | Detail page |
| Maintenance history | 🟡 | Table ✓; entries only auto-created on "mark maintenance"; no add-entry UI |
| Availability checks | ⛔ (correct) | Not possible; "Run Diagnostics" shows a **fake success toast not labeled simulated** 🟡 |
| Label simulated actions | 🟡 | Restart dialog says "simulated"; diagnostics does not |
| VLAN dropdown from DB | ⛔ | Hardcoded 10/20/30/40 (`devices.js:150-153`, `ipAddresses.js:38-42`) |
| **Edit preserves VLAN** | ❌ | **Probe 2: vlanId 30 → null** (B3) |
| Export button | ❌ | Downloads the *network report* (uptime/incidents), not devices |

**C. IP Address Management** — `ipAddresses.js`

| Requirement | Status | Evidence |
|---|---|---|
| Manage IPs; assigned/available/reserved tracking | 🟡 | List + stats ✓; **reserve only** — no assign-to-device, release, edit, delete (Probe 7: PATCH/DELETE → 404) |
| Subnet/VLAN association | 🟡 | `vlan_id` FK ✓; VLAN filter hardcoded |
| Conflict detection / duplicate prevention | 🟡 | `ip_address UNIQUE` + pre-check → 409; no subnet-aware conflict detection |
| Associate with devices | 🟡 | Read-only join on `ip_addresses.device_id`; no write path |
| Subnet utilization stats; search/filter | 🟡 | Global utilization bar ✓; no per-subnet; search/VLAN/status filters ✓ |

**D. Topology** — `topology.js`

| Requirement | Status | Evidence |
|---|---|---|
| Show all device types; parent-child from stored links | ✅ | `buildTree()` from `network_links`; types labeled |
| Spacing/labels/overlap/lines | ✅ (code) | `.topo-children gap:28px; margin-top:58px`; node `min/max-width` with ellipsis; SVG elbows computed from live rects |
| Manage connections | ⛔ | No API (`POST /api/admin/network/links` → 404), no UI |
| Online/offline states; unlinked separated | ✅ | Color classes; `.topo-orphans` block |
| Device details interaction | ⛔ | Nodes are not clickable |
| Manual vs discovered | ⛔ | No `source` column |
| Based on actual stored relationships | ✅ | No fabricated links |
| Browser verification | ❓ | `topo-audit.mjs`, `topo-pan-mobile.mjs` exist; not executed |

**E. Topology interaction**

| Requirement | Status | Evidence |
|---|---|---|
| Smooth zoom in/out; wheel zoom; limits | ✅ (code) | `zoomBy` 0.35–2.5×, cursor-anchored; buttons; wheel (`passive:false`); pinch |
| Drag pan; touch pan | ✅ (code) | Pointer events + `touch-action:none`; `.topo-node` excluded from pan start → no accidental node moves |
| Fit-to-screen; reset | 🟡 | Fit ✓; no separate reset (fit serves as reset) |
| Labels/lines aligned during zoom | ✅ (code) | `drawLinks()` recomputes after every transform; ResizeObserver |
| Preserve device dragging | N/A | Not supported today; not required |
| Mobile/desktop | ✅ (code) | Responsive viewport height; not browser-verified |

**F. Incidents** — `incidents.js`

| Requirement | Status | Evidence |
|---|---|---|
| Open → Acknowledged → Resolved | ✅ | `ALLOWED_INCIDENT_TRANSITIONS` enforced; API tests |
| Four severities; manual creation | ✅ | Enum + create modal |
| Generate from monitoring alerts | ⛔ | No route/UI |
| Technician assignment | 🟡 | Acknowledge auto-assigns to the actor; no technician picker; no assignee list endpoint |
| Resolution notes | ⛔ | No column/field |
| Timeline | ⛔ | Only `created/acknowledged/resolved` timestamps |
| Complete history; filters | ✅ | List + search/severity/status + KPIs |
| Prevent duplicates for same alert | ⛔ | N/A until alert generation exists |
| Export button | ❌ | Downloads the *network report*, not incidents |

**G. Reports & analytics** — `reports.js`, `report.service.js`

| Requirement | Status | Evidence |
|---|---|---|
| Uptime / device availability | 🟡 | Uptime from stored `uptime_pct`; no availability-from-history report |
| IP utilization / incidents / maintenance history reports | ⛔ | Not present (incidents only as severity donut) |
| Date-range filters | ⛔ | None |
| PDF export | 🟡 | `window.print()` (browser print dialog), not a generated PDF |
| CSV export | ✅ | Real CSV for orders/merchandise/network |
| Accurate; from stored records; label simulated | ✅ | Aggregates from DB; network tab labeled "Simulated data" |

**Integration & audit**

| Requirement | Status | Evidence |
|---|---|---|
| Devices ↔ IPs; topology ↔ devices; alerts ↔ devices | ✅ | FKs/joins |
| Alerts → incidents | ⛔ | — |
| Reports from stored history | ✅ | — |
| **Audit logs for admin actions** | ❌ | `activity_logs` exists, **never written** (B4) |
| No fabricated data | ✅ | Seed is dev-only and refuses `NODE_ENV=production`; UI labels simulated telemetry |

---

## 11. Phase 11 — The original seven fixes (regression summary)

| # | Area | Status | Notes |
|---|---|---|---|
| 1 | Merchandise cart | ✅ | Variant/qty/stock/persistence/calculations verified at API level |
| 2 | Checkout | 🟡 | Transaction/ownership ✓; schedule ⛔; idempotency 🟡; **prod blocked by 0 pickup locations** |
| 3 | Notifications | ✅ (code) / ❓ (visual) | CSS already corrected; browser suites not run |
| 4 | Network topology | 🟡 | Rendering ✓; link management ⛔; prod empty |
| 5 | Topology interaction | ✅ (code) / ❓ (visual) | zoom/pan/pinch/fit present |
| 6 | Product images | ✅ | Supabase Storage (bucket public ✓, live URL resolves ✓, magic-byte sniff, replace/remove/rollback, SVG fallback). 🟡 5 MB app limit vs 4.5 MB Vercel body limit |
| 7 | Org & admin management | ✅/🟡 | Backend solid; form UX gaps; `?org=` bug |

---

## 12. Phase 12 — UI/UX consistency & responsiveness

Design tokens centralized (`tokens.css`), consistent `.btn/.card/.table/.modal/.field` classes, breakpoints at 1080/900/720/560 and several narrow-phone widths, admin sidebar becomes a drawer with backdrop under 900px, tables wrapped in `.table-wrap`. 🟡 **Not browser-verified by me** (no Chromium). Observed inconsistencies: `/account` always uses the student shell; dead `JOURNEY`; product page renders 4 identical thumbnails as a fake gallery; stacked error alerts on repeated checkout failure (`cart.js:257`); `wireLayoutEvents` listener leak.

---

## 13. Phase 13 — Security, DB integrity, performance

| Area | Status | Notes |
|---|---|---|
| Auth / hashing / sessions | ✅ | bcrypt; opaque 32-byte tokens; expiry; revoke on logout/reset |
| RBAC / org scoping | ✅ | Verified by tests + live 401s |
| Role gate at login | ❌ | B2 |
| Input validation | ✅ | Whitelist validator; LIKE escaping; JSON limit 256 KB; upload limit + sniffing |
| Secrets | ✅ | Service key read only in `storage.service.js`; not in any response; `.env` ignored; prod env vars are `sensitive`/`encrypted` |
| Headers | ✅ | Live: CSP, HSTS, X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy |
| Rate limiting | 🟡 | In-memory, per-instance (documented) |
| Order ownership / price integrity | ✅ | Server-derived |
| DB parity & safety | ✅/🟡 | 1:1 schema; `IF NOT EXISTS` bootstrap under advisory lock; no destructive startup ops; 🟡 no migration version table |
| Perf: catalog pagination | 🟡 | In-memory slice (documented) |
| Perf: N+1 | 🟡 | `listOrdersForUser` shapes each order with 2 extra queries; `/home` sequential product fetches (deliberate for pool size) |
| Perf: region | ❗ | **214 ms DB RTT** (iad1 ↔ ap-southeast-2) (B7) |
| Perf: bundle | 🟡 | Every page module eagerly imported by `bootstrap.js`; no build step (acceptable for the course constraint) |
| Upload limit | 🟡 | 5 MB app vs 4.5 MB Vercel |

---

## 14. Phase 14 — Production deployment verification (LIVE, read-only)

| Check | Result |
|---|---|
| Vercel project | `cics-connect` (`prj_OjVFp2PiY4ot463ZgUBL0Dz4BsYA`), framework `express`, Git-linked to the repo, production branch `main`, Hobby, Fluid compute, Node 26.x, function region `iad1`, `maxDuration 30` |
| Latest production deployment | `dpl_8etjWTkixdGSU8euPy6WgB4SfhrT` — **READY/PROMOTED**, commit `4e5d62f` = repo HEAD; aliases `cics-connect.vercel.app` |
| Entry point | Build output bundles **only `api/index.js`** (with `client/**` + `schema.postgres.sql` included). Root `app.js` is dead |
| Env vars (production target) | `DATABASE_URL` (sensitive), `NODE_ENV`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (sensitive), `SUPABASE_STORAGE_BUCKET`, `PG_POOL_MAX`. **No `SETUP_TOKEN`** → first-run setup correctly disabled |
| `GET /api/health` | `status: ok`, `driver: postgres`, `reachable: true`, `latencyMs: 214`, `env: production` |
| `GET /` | 200 HTML with CSP/HSTS/etc.; `cache-control: no-cache, must-revalidate` |
| Unauthenticated `/api/admin/users`, `/api/admin/network/topology` | **401** ✓ |
| Supabase | Project ACTIVE_HEALTHY; 20 tables; **RLS enabled on all**; no recorded migrations (schema applied by app bootstrap) |
| Storage bucket | `product-images`: public ✓, 5 MB ✓, mime `jpeg/png/webp` ✓; product #1 image URL resolves from Storage ✓ |
| **Data** | 6 users (1 super_admin, 1 admin, 4 students), 3 orgs (`GPT`, `TEWUP NI GONZA`, `123`), **1 product ("1", ₱1)**, 1 variant, **0 pickup locations**, 0 orders, 0 notifications, **0 rows in every network table**, 0 activity logs |
| Not verifiable via connector | Deployment file tree (Fluid: "File tree not found") — not needed |

---

## 15. Phase 15 — Testing performed in this audit

| Suite | Result |
|---|---|
| `npm install` (clean) | ✓ |
| `node --check` on every `.js/.mjs` | 0 failures |
| `database/seed.js --fresh` (scratch SQLite) | ✓ |
| `npm test` (api.test.js) | **119 passed, 0 failed** |
| `npm run test:management` | **17 passed, 0 failed** |
| Probe 1 cross-role login | Confirms bug (200 for any role) |
| Probe 2 device VLAN wipe | Confirms bug (restored afterward) |
| Probe 3 mixed-org checkout | 409 confirmed |
| Probe 4 pickup shape | No instructions/slots |
| Probe 5 status vocab | `active, archived` |
| Probe 6 scoped admin org list | 403 |
| Probe 7 missing routes | 9 × 404 |
| Probe 8 session model | One session per account |
| Live production probes | health, products, pickup-locations, organizations, headers, 401s |
| **Not run** | `test:storage`, `test:setup`, `test:migration`, `test:postgres`, all 25 Playwright suites |

---

## 16. Outstanding blockers & decisions required before implementation

**Decisions for you (I will not guess):**

1. **Cross-role login (B2).** Approve adding `expectedRole` to `POST /auth/login` with a **403 `ROLE_MISMATCH`** rejection, sending the active tab's role from the client, and **inverting `role-bypass-test.mjs`**. (The current behavior was an explicit design choice.)
2. **Mixed-org carts vs. Phase 6 (B6).** Options: **(a)** split a mixed cart into one order per organization inside a single transaction (my recommendation — preserves `orders.organization_id NOT NULL` and per-org admin scoping); **(b)** keep single-org checkout and have the Recommended section warn/limit to the cart's org.
3. **Schema additions (all additive, idempotent, SQLite + Postgres):** `orders.pickup_date`, `orders.pickup_time_slot`; `pickup_locations.instructions`, `pickup_locations.time_slots` (JSON text), `pickup_locations.lead_days`; `product_variants.option_type`, `product_variants.option_value`; `network_incidents.resolution_notes`; `network_links.source` (`manual|discovered`); `users.must_change_password`; `incident_events` table (timeline). Approve the set.
4. **Production data (B1/B5).** Checkout is impossible until ≥1 active pickup location exists. After the admin UI ships, you (or I, with explicit authorization) create locations. Also decide whether to run the guarded `npm run seed:catalog` against production (adds the 12-product sample catalogue; refuses if products exist — currently 1 test product exists, so it would no-op unless that row is archived/removed). I will **not** write to production without your explicit go-ahead.
5. **Vercel region (B7).** Setting the function region to `ap-southeast-1` (Singapore) would cut ~200 ms per query round-trip. This is a project-settings change — needs your authorization.
6. **Upload limit.** Align the app limit to 4.5 MB (Vercel's function body cap) or keep 5 MB and document the platform limit.
7. **Playwright suites.** Install Chromium (~150 MB) in the sandbox to run the 25 browser suites? Recommended before packaging.
8. **Dead code removal** (packaging phase): root `app.js`, `database/schema.mysql.sql`, `JOURNEY`. Approve?
9. **One-session-per-account.** Keep (current) or allow multiple concurrent sessions?
10. **Label mapping** only (no schema change): product `active/archived` → "Available / Not Available"; order `processing` → "Pending". Confirm.

**Hard limitations (cannot be fixed in code):** real-time SNMP/ping/traffic measurement, physical device control, email delivery — all must remain labeled simulated/unavailable.

---

*No source files, database records, environment variables, or deployments were modified during this audit. The local test server was stopped and the scratch database lives in `/tmp`.*

---

## 17. Finalization pass — what the review of the implementation found and fixed

Scope of the pass: the final master instruction (feature completion, security, testing,
documentation, production handoff). Branch `feature/final-production-fixes`, after the follow-up
commit `2652450`. Five code commits plus this documentation commit; none of them touching `main`,
GitHub, Vercel, Supabase or any production record.

### 17.1 Status of the original blockers (B1–B7)

| # | Status on the branch | Where |
|---|---|---|
| B1 checkout impossible (0 pickup locations) | Admin UI + scheduling implemented (`b8f1118`); **still requires the owner to create real locations in production** — none were invented | implementation report §5.3 |
| B2 cross-role login | Fixed — `expectedRole`, 403 `ROLE_MISMATCH` (`accc2bf`); browser + API suites inverted | regression §1 |
| B3 device edit erases VLAN | Fixed — omitted `vlanId` is preserved (`69931a1`) | regression §7 |
| B4 audit log never written | Fixed — every state-changing admin operation logs, incl. `organization.delete` | regression §7, `organizations.test.js` |
| B5 production data are manual test rows | **Open (owner action)** — placeholder orgs `GPT` / `TEWUP NI GONZA` / `123` and product `"1"` are preserved untouched; with the new guarded delete an *empty* placeholder organization can be removed from the UI, one with records must be deactivated or corrected | migration plan §4 step 7 |
| B6 mixed-organization carts | Fixed — one order per organization in a single transaction (`919e0b8`) | regression §3 |
| B7 Vercel `iad1` ↔ Supabase `ap-southeast-2` | **Open (owner decision)** — no project settings were changed | — |

### 17.2 Findings of this pass

| # | Area | Finding | Severity | Fix | Commit | Verification (local) |
|---|---|---|---|---|---|---|
| F1 | Organization management | CRUD incomplete: no details endpoint, no delete, list counted only active products / completed orders, no search or filters on the page | Requirement gap | `GET /api/admin/organizations/:id` (record, dependency counts, members, merchandise, blockers); `DELETE /api/admin/organizations/:id` — transaction, row lock, dependency re-count, foreign keys as the final guard, 409 with named blockers + `deactivate` alternative, 404/400/403; activity log with the administrator; page: search, status/category filters, details dialog, delete dialog with both states | `ca7101d` | `organizations.test.js` 55/55 on SQLite **and** PostgreSQL 17; `browser/organizations.test.mjs` 28/28 (both dialog states, create dialog, 390 px viewport) |
| F2 | Start-up vs migration | Migrations could not be separated from ordinary start-up (every cold start applies DDL) | Medium (operational) | Opt-in `DB_AUTO_MIGRATE=false`: start-up opens the database **without** applying schema, verifies every table/column/RLS flag read-only and refuses to serve with `SCHEMA_BEHIND` (503 from the Vercel handler, boot failure locally). Default unchanged | `45457ab` | `startup-guard.test.js` 24/24 (15 SQLite + 9 PostgreSQL; fingerprints identical before/after a refused start; default still migrates; RLS gap detected) |
| F3 | Search on PostgreSQL | `LIKE` is case-sensitive on PostgreSQL but not on SQLite: the storefront search for "lace" missed "Official ID Lace" on the production dialect; the same for every admin list filter | **High** (wrong results in production) | `ILIKE` at all 21 search predicates; the SQLite shim maps `ILIKE` → `LIKE` | `a31f32a` | 4 new checks in `api.test.js` (129/129 on both dialects); the Playwright suite that exposed it (`selection-workflow`) 54/54 on PostgreSQL |
| F4 | CORS | `CORS_ORIGINS` was documented and read into config but never used (same-origin only regardless) | Low | Allow-list middleware: listed origins only, never credentialed (Bearer tokens, no cookies); empty list = unchanged behaviour | `42d28b3` | `security.test.js` 22/22 |
| F5 | RLS / service role | The review asked for explicit consideration of Supabase's `service_role` (BYPASSRLS) and for policies consistent with the application model | Informational | Documented and tested: a BYPASSRLS+granted role is **not** stopped by RLS or REVOKE — by design; the key is referenced only by `config/env.js` and `storage.service.js` (Storage API only), never by the database layer, `api/`, or any client file. Policies: intentionally **none** (default deny) because the application's authorization model is its own sessions table + Express middleware + owner connection, not Supabase Auth — an `auth.uid()` policy would be inconsistent with it and a permissive one a hole | `193c919` | `rls.test.js` 28/28 |
| F6 | Storage | The real upload path (Supabase Storage) remains unverified; no non-production project exists | Open (staging) | `docs/STORAGE-STAGING-PROCEDURE.md` + `tests/staging/storage-staging.mjs` (real storage service against a staging project/bucket; refuses production-looking targets) | `193c919` | **Network checks NOT PERFORMED** (no staging credentials); local policy/magic-byte checks 11/11 |
| F7 | Charts | SVG `<title>`/legend values interpolated without escaping (server aggregates, so not exploitable) | Informational | `esc()` added | `42d28b3` | `ui.test` clean |

No database change in this pass: no new table, column, index, or policy. The schema files are
byte-identical to the follow-up commit (`2652450`).

### 17.3 Security and code-quality review (§12 of the final instruction)

| Item | Result | Evidence |
|---|---|---|
| Authentication / authorization | OK — session table + Bearer token, `requireExactRole` for super-admin routes, organisation scope for admins, one session per account (kept by decision) | `api.test.js`, `regression.test.js` §1/§6, `organizations.test.js` (403 for admin/student, 401 anonymous) |
| SQL injection | OK — every query is parameterized; the only interpolations are whitelisted fragments (`where.join`, placeholder lists, `USER_SORTS`) | review of every `${` inside SQL in `server/services`, `server/routes` |
| XSS | OK — user data rendered through `esc()`; `openModal`/`confirmDialog`/`toast` escape; CSP `script-src 'self'` without `unsafe-inline`; chart values now escaped too | heuristic scan of client templates; `security.test.js` |
| Unsafe file uploads | OK — magic-byte sniffing, declared-type match, 4.5 MB cap, UUID keys, `x-upsert:false`, admin-only route | `storage.test.js`, staging script local checks, `management.test.js` |
| Missing validation | OK — `validate()` schemas on every mutating route; id params validated on the new routes | 422/400 checks across suites |
| Insecure endpoints | OK — new incident and organization routes are `superOnly` | regression §6, `organizations.test.js` |
| CORS | Fixed — see F4 | `security.test.js` |
| CSP | OK — strict, `img-src` limited to self + Supabase hosts | `security.test.js` |
| Transactions | OK — checkout, stock, status changes and the new delete run in `tx()`; rollback proven | `postgres.test.js`, `migration.test.js`, `organizations.test.js` |
| Foreign-key protection | OK — RESTRICT on orders, CASCADE only where children are owned (variants, images, cart lines); the organization delete checks dependencies first and relies on the FKs as the final guard | `schema.postgres.sql` review, `organizations.test.js` |
| Memory leaks / duplicate listeners | OK — no `document`/`window` listeners added by pages; pools closed on shutdown; read-only handles closed | grep review |
| Unnecessary queries / slow paths | Acceptable — organisation list uses correlated counts over a handful of rows; dashboard unchanged | — |
| Unused code / dependencies | None removed in this pass; runtime dependencies remain 5 (`express`, `pg`, `better-sqlite3`, `bcryptjs`, `dotenv`) | `package.json` |
| Broken routes / console errors | OK — `ui.test` visits 24 pages with zero console errors / failed requests; missing assets return real 404s | `security.test.js`, `ui.test.mjs` |

### 17.4 Test results of the finalization pass (actual, local)

| Suite | SQLite (`/tmp` scratch) | PostgreSQL 17 (scratch DB) |
|---|---|---|
| api | 129 | 129 |
| regression | 188 | 188 |
| organizations (new) | 55 | 55 |
| management | 17 | 17 |
| migration | 22 | 22 |
| storage | 3 | — |
| postgres (races) / setup | — | 19 / 52 |
| migrate-check (SQLite part / PG part) | 24 | 19 |
| startup-guard (new; SQLite part / PG part) | 15 | 9 |
| security (new; own servers) | 22 | — |
| rls | — | 28 |
| **Total** | **475 / 0 failed** | **538 / 0 failed** |
| Storage staging (new) | 11 local checks passed; network **NOT PERFORMED** | — |

Browser (Playwright + Chromium, all 25 suites; PostgreSQL-backed server, except the four suites
that read the SQLite file directly, which ran against the SQLite server): **487 PASS / 0 FAIL /
6 BLOCKED** (`qa-upload`: storage not configured) **/ 1 skipped** (`empty-ui` needs a database
without a super admin) **/ 1 informational** (`ref-compare`), `ui.test` clean on 24 pages. The new
`organizations.test.mjs` accounts for +28.

### 17.5 Production readiness checklist (local ≠ staging ≠ production)

| Item | Local (done — evidence above) | Staging | Production |
|---|---|---|---|
| Development branch verified | ✅ 17 commits beyond `main`@`4e5d62f` (11 earlier + 5 finalization code commits + 1 docs commit), `f5a4c73` ancestor | n/a | n/a |
| Git bundle verified | ✅ `git bundle verify`, SHA-256, clean-clone import test | n/a | n/a |
| Organization CRUD + deletion safeguards | ✅ API + browser | ☐ one empty organization deleted, one with records refused | ☐ after deploy |
| Database migration review | ✅ `--check` read-only proven; plan written | ☐ run `--check` against the staging DB | ☐ `--check` against production (read-only) → approve |
| RLS verification | ✅ local PostgreSQL scratch DB | ☐ `has_table_privilege('anon', …)` = false on staging | ☐ same on production after migration |
| Production backup | n/a | n/a | ☐ Supabase backup before any DDL |
| Staging deployment | n/a | ☐ Vercel preview of the branch (no production env) | n/a |
| Supabase Storage staging verification | ☐ **not performed** (no staging project) | ☐ `npm run test:storage:staging` | ☐ one manual image upload by the owner |
| Pickup location configuration | ✅ admin UI tested; **no locations invented** | ☐ | ☐ create the real locations (0 exist) |
| Production smoke tests | n/a | ☐ | ☐ logins per portal, catalog, cart, checkout with a real location, tracking, incidents, activity log |
| Rollback procedure | ✅ documented (application: promote previous deployment; schema: additive, optional DROPs) | ☐ rehearse on staging | ☐ only with approval |

**Explicitly not verified:** anything against production (Supabase, Vercel, Storage), the staging
Storage path, real email/SNMP (not features of this system), and behaviour under concurrent
production load beyond the local race suite.

---

## 18. Catalogue-only production initialisation (commit after `496da0b`)

### 18.1 What the request established

Production must open with the merchandise catalogue and organisations already present, **without**
demo accounts or demo transactions; the first Super admin comes from the existing `/setup` token
flow; real Admins are created by that Super admin; students register themselves. The sample
merchandise is the intended initial catalogue and stays. No production command may run without
explicit authorisation.

### 18.2 Findings of the inspection

| # | Finding | Risk | Resolution |
|---|---|---|---|
| 1 | `seed:catalog` was `database/seed.js --catalog-only`: the catalogue path shared a file with the `TRUNCATE … CASCADE` demo reset and shared its `--force` override | A flag mistake points the destructive demo seed at production | Catalogue seeding moved to its own programme, `database/seed-catalog.js`; `seed.js --catalog-only` forwards to it; the demo seed's flags are **rejected** by the catalogue programme; production requires `--confirm-production` |
| 2 | Catalogue path was all-or-nothing (`if products > 0 → nothing to do`) | On production (1 placeholder product) it would have installed **no catalogue** | Additive per-record logic: insert only the organisations/products whose `code`/`slug` is missing |
| 3 | Unconditional inserts (`INSERT INTO organizations` without key check) | Unique violation → whole transaction fails on a database that already has a colliding row | Existence checks per natural key (`code`, `slug`, `sku`) before each insert |
| 4 | Re-running could re-add deleted variants/images and (for existing products) nothing stopped future logic from touching them | Later deploys resurrecting administrator deletions | Variants/images written **only** for products created in the same run |
| 5 | No boot/build hook exists (`vercel.json` has no `buildCommand`, `package.json` no install hooks; `initDatabase()` migrates only) | — (positive finding) | Confirmed and documented: a Vercel deployment creates no accounts and no transactions by construction |
| 6 | `env.js` throws on `NODE_ENV=production` without a `postgres://` `DATABASE_URL` (also on Vercel) | — (positive finding) | Confirmed and documented: **no SQLite fallback in production** |
| 7 | Production's placeholder records (`GPT`, `TEWUP NI GONZA`, `123`, product `"1"`) | Overwrite by a careless seed | Verified by test that placeholders are kept untouched and the catalogue is added alongside; none of the bundled slugs equals `1` |

### 18.3 Implementation

* `database/seed-catalog.js` — additive, idempotent, bounded, guarded (see `FINAL-IMPLEMENTATION-REPORT.md` §4.7). One source of truth for the data (`database/catalog.js`), two write strategies.
* `database/seed.js` — `--catalog-only` forwards to the new programme; header states the demo programme is never for production. Demo path unchanged.
* `database/catalog.js` — unused non-idempotent `insertCatalog()` removed.
* `package.json` — `seed:catalog` → new programme; `test:catalog-seed` added.
* `tests/catalog-seed.test.js` — 73 assertions per dialect over the ten required scenarios plus the guards; SQLite scratch file and disposable PostgreSQL database (`--pg`), schema applied by `database/migrate.js` as a separate step.
* Docs: `README.md`, `DEPLOYMENT.md`, `PRODUCTION-MIGRATION-PLAN.md` §4.1, `PRODUCTION-VERIFICATION.md`, `FINAL-IMPLEMENTATION-REPORT.md` §4.7, `.env.example`.

### 18.4 Test results (actual, local)

`tests/catalog-seed.test.js`: **SQLite 73/73, PostgreSQL 19 73/73** (disposable instance on `127.0.0.1:5433`, created and dropped by the suite). Existing suites re-run with **unchanged counts**: api 129, regression 188, organizations 55, management 17, migration 22, storage 3, security 22, migrate-check 43, startup-guard 24 (both dialects in one run), setup 52, postgres 19, rls 28; `db:migrate -- --check` on the seeded PG database → `0 missing, 0 pending, RLS: enabled`.

Observed while re-running: the login rate limiter (8 failed attempts / 15 min / IP) is exhausted by `api.test.js`, so suites that log in must run against a **freshly started** server after it — an ordering property of the test harness, not a product defect; no suite was modified.

### 18.5 Production readiness (this step)

| Item | Local | Staging | Production |
|---|---|---|---|
| Catalogue seed additive / idempotent / bounded | ✅ both dialects | ☐ `--dry-run` against the staging DB | ☐ `--dry-run` first, then `--confirm-production` (approval) |
| No demo accounts / transactions from production init | ✅ asserted (users = 0, orders = 0 … after seed; 1 user only after `/setup`) | ☐ | ☐ `SELECT role, COUNT(*) FROM users GROUP BY role` after deploy — expect only real accounts |
| First Super admin via `/setup` token, one-shot | ✅ 403 / 403 / 201 / 409 / `allowed=false` | ☐ | ☐ then remove `SETUP_TOKEN` |
| Admin creation, org-scoped admin | ✅ 201 / linked to JPCS | ☐ | ☐ |
| Student registration + pickup order + stock | ✅ 7 → 5, over-stock 409 | ☐ needs a real pickup location | ☐ after locations exist |
| Boot never seeds; redeploy cannot reset stock | ✅ | ☐ | ☐ |
| SQLite fallback impossible in production | ✅ `validateEnv()` throws | — | ☐ `GET /api/health` → `driver: postgres` |

**Not performed:** any command against the real Supabase database, any Vercel deployment, the
Playwright browser suites this round (no `server/` or `client/` code changed).

