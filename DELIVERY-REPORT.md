# CICS Connect — Final Delivery Report

Audited against the full 18-section improvement brief. Every section below states
what was verified, how it was verified, and — where it matters — what could not be
verified here.

Date of audit: 18 November 2026 · Codebase: 156 files · Stack unchanged.

---

## 1. What was inspected

The audit read the actual source rather than trusting earlier completion notes.
That mattered: three of the findings below were regressions that a summary would
have called done.

| Layer | Read |
|---|---|
| Server | `server/app.js`, `index.js`, all 6 route files, 9 services, middleware, config |
| Data | `schema.sql`, `schema.postgres.sql`, both seeds, migration scripts |
| Client | 20 page modules, 2 components, `layouts.js`, `dom.js`, `api.js`, `app.css` |
| Deploy | `app.js` (Vercel entry), `package.json`, `.env.example`, `.gitignore`, docs |
| Tests | 23 browser suites + 3 Node suites, `_support.mjs`, fixtures |

**Method.** Static reading was treated as a hypothesis; every claim was then
exercised against a running server. Permission rules were probed with real tokens
from all three roles, not just checked for the presence of `superOnly`. Money
totals were reconciled against raw SQL. Where a suite could not run for lack of
credentials, a stub was built so the code path still executed.

---

## 2. Stack preserved

Node 20+ / Express 5 / vanilla ES modules / SQLite locally / Supabase Postgres in
production / Supabase Storage / bcrypt / plain CSS. Runtime dependencies are still
exactly `express`, `pg`, `better-sqlite3`, `bcryptjs`.

No React, Next.js, MongoDB, Firebase or Cloudinary was introduced, and **no new
dependency was added at any point in this round** — including for the mock storage
server used in testing, which runs on Node's built-in `http` module.

---

## 3. Codebase organisation and cleanliness

One module per concern, imports one level deep, no barrel files. A sweep found
**zero unreferenced modules** in both `client/js` and `server`: every file is
imported by something.

Nine exported symbols were only ever used inside their own file. Seven were
genuine leaks and their `export` keyword has been removed — `sniffImageType`,
`assertValidImage`, `isoText`, `superAdminExists`, `getOrderForUser`,
`toNumberedPlaceholders`, `productArtwork`. This is not cosmetic: an `export`
advertises a supported entry point, and a reader cannot tell a deliberate API from
an accident.

**One item is deliberately left in place and flagged rather than deleted.** See
§16, item 1.

---

## 4. Exactly three roles

`student`, `admin`, `super_admin`. `org_leader` is gone from the schema, the
services, the validator and the UI; the only surviving mention is a comment in
`middleware/auth.js` recording that it was removed, which is history, not code.

Defence is at three independent layers, each verified separately:

| Layer | Test | Result |
|---|---|---|
| API validation | `POST /admin/users` with `role: "org_leader"` | 422, `role: "Must be one of: student, admin."` |
| Database constraint | raw `INSERT` bypassing the API | `CHECK constraint failed: role IN ('student','admin','super_admin')` |
| UI | role selector, nav, route guards | 3 tabs only; admin nav has no network section |

**Admins cannot reach network management.** All 16 network routes carry
`superOnly`. Probing with a live admin token and a live student token: every one of
`network/summary`, `network/topology`, `devices`, `ip-addresses`, `incidents`,
`maintenance` returned **403 for both**. The admin sidebar does not render the
network group at all, and typing the URL client-side redirects — but the 403 is
what actually matters, and it holds independently of the UI.

---

## 5. First-time superadmin setup

Founding address `superadmincics@g.batstate-u.edu.ph`, enforced server-side: the
form field is `readonly`, pre-filled by `/api/setup/status`, and a request naming a
different address is rejected with 400 regardless of what the browser sends.

- **POST only.** `GET /api/setup?token=x` → 404. The token never appears in a URL.
- **Atomic.** `createInitialSuperAdmin` runs inside a transaction with an
  `INSERT … WHERE NOT EXISTS (SELECT 1 FROM users WHERE role='super_admin')`.
  Proof, not inference: **8 simultaneous requests produced exactly one 201 and
  seven 409s, leaving exactly one `super_admin` row.**
- **Rate-limited.** 12 rapid attempts gave `403 ×10`, then `429` with
  `Retry-After: 900`.
- **Disabled after success.** Once set up, even the *correct* token returns
  `409 "Initial setup has already been completed."`, and `/api/setup/status`
  reports `allowed: false`.
- **Never hardcoded.** The password is whatever the operator types (min 12 chars);
  the token comes from `SETUP_TOKEN` and is compared with a constant-time check.

---

## 6. Login role selector

Three-option segmented control with icons, a sliding indicator, and real tablist
semantics: `role="tablist"`, roving `tabindex`, `aria-selected`, and
Arrow/Home/End navigation. Verified: `ArrowRight` moved selection *and* focus from
Student to Admin.

Student registration is shown **only** for the Student tab; it is hidden for Admin
and Superadmin. Registration enforces the institutional domain and the `23-00000`
student-ID shape. The login screen contains **no demo buttons and no prefilled
credentials**.

Responsive: at 390 px the selector narrows to 276 px inside a 342 px card with no
horizontal overflow; at 768 px it is 358 px inside 424 px.

---

## 7. Sample catalogue kept; fake operational data gone

The shipped catalogue is **preserved exactly** — 12 products, 32 variants, 4
organisations. Nothing was renamed or replaced.

`npm run seed:catalog` (the production path) creates **only** that, and was
measured on a fresh database:

| Table | Rows | |
|---|---|---|
| products / variants / organizations | 12 / 32 / 4 | intended |
| users, orders, order_items, cart_items, sessions | **0** | correct |
| notifications, devices, ip_addresses | **0** | correct |

`npm run seed` creates the development fixtures, and the two are separate scripts.
The development seed **refuses to run when `NODE_ENV=production`**:
`"Refusing to seed: NODE_ENV=production."`

Pages present empty states instead of fake statistics. Verified across seven
operational pages on a freshly initialised install.

---

## 8. Add-to-cart modal

Built previously; re-verified this round, all 54 checks passing. Clicking *Add to
Cart* opens the modal and adds nothing until Confirm. Only real variants are
rendered (the hoodie shows 4 sizes, not 7), `One Size` never produces a picker,
out-of-stock options are disabled rather than hidden, quantity defaults to 1, the
stepper caps at stock and `MAX_PER_ITEM`, and the subtotal recomputes on every
change (₱780 → ₱2,340 at qty 3).

Backend independently rejects what the frontend would allow: unknown variant 404,
quantity 0/−3/1.5 → 422, quantity 999 → 409, out-of-stock → 409, archived product
→ 409, client-supplied price ignored, and 20 parallel adds of the same variant
produced **exactly 10 accepted**.

---

## 9. Supabase Storage upload

**This section was previously untestable and is now proven.** Storage could not be
configured without live Supabase credentials, so a stub implementing Supabase's
object API was written and the real client code — the actual
`storage.service.js` path — was exercised end to end.

Result: **10/10 checks pass**, up from 7 passed / 2 failed.

| Behaviour | Verified |
|---|---|
| Formats | `image/png`, `image/jpeg` (.jpg **and** .jpeg), `image/webp` accepted; GIF refused |
| Magic bytes | a text file sent as `Content-Type: image/png` is rejected — the header is not trusted |
| Size cap | 5 MB; oversized now returns **413** naming the limit |
| Permissions | student upload → **403** |
| Preview | uploaded image renders in the form |
| Replace / remove | both present; remove clears the URL and deletes the object |
| Round trip | product saves with the URL, object retrievable, removing clears it |
| Key secrecy | no API response contains the service-role key |

Two defects were found and fixed here: oversized uploads returned a **500
"Something went wrong"** (a server-fault message for a client mistake), and the
error handler had no mapping for `entity.too.large` at all. Now `413
PAYLOAD_TOO_LARGE — "That file is too large. The limit is 5 MB."`

The service-role key is read only on the server, only for upload and delete, and
is never returned by `/api/health`, `/admin/settings`, `/admin/users`,
`/admin/dashboard/summary` or `/admin/organizations` (all checked).

---

## 10. Router topology

Superadmin-gated (403 for admin and student). Spacing measured rather than eyeballed:
**15 nodes, 0 overlapping pairs** at 1440 px, on a pan/zoom canvas with a legend
(11 online / 2 offline / 2 maintenance) and a "Fit to screen" control. Mobile pan is
covered by its own suite.

---

## 11. Notification bell and panel

Renders real database records only — each item carries a genuine order code and
timestamp ("Order CC-1024 is being processed · 6 min ago"). Unread badge, "N new"
count, and Mark-all-read all work.

**One real bug found and fixed: Escape did nothing.** The dropdown had an
outside-click handler but no keyboard dismissal, so a keyboard user could open the
panel and not close it. `layouts.js` now handles Escape, closes the menu, and
returns focus to the button that opened it. Reopening still works. Two regression
checks were added to `notif-audit` (now 9/9).

On a database with no notifications, the panel shows an empty state rather than a
blank box.

---

## 12. Dashboards and empty states

Every figure comes from a real query. Reconciled against raw SQL on a live database:

| KPI | Dashboard | Database | |
|---|---|---|---|
| Total orders | 84 | 100 rows − 16 cancelled = 84 | correct |
| Total sales | ₱84,190 | 8,419,000 cents ÷ 100 | correct |
| Products | 13 | 13 active (14 total, 1 archived) | correct |
| Organizations | 4 | 4 active | correct |
| Orders by org | 24+24+20+16 | sums to exactly 84 | correct |

Money is stored in integer cents and divided once at the boundary; that is
deliberate and correct, and the earlier concern that `totalSales` was 100× too
small was resolved by confirming the storage unit against product prices.

A freshly initialised install shows populated zero-states and empty-state copy on
the operational pages instead of invented numbers.

---

## 13. Security review

| Check | Result |
|---|---|
| RBAC on network routes | 16/16 `superOnly`; 403 for admin and student |
| Role escalation | `org_leader` blocked at API *and* database |
| Setup token | POST-only, constant-time compare, rate-limited, single use |
| Setup race | 8 concurrent → 1 success |
| Secret leakage | no key or hash in any audited response |
| Upload validation | magic bytes, not `Content-Type` |
| Upload authorisation | `requireRole('admin')` on POST and DELETE |
| Error hygiene | no stack traces or SQL in responses; parsed-body and size errors mapped |
| Session invalidation | token rejected after logout |
| `.gitignore` | `.env`, `data/`, `*.db`, logs, `shots/` ignored; `.env.example` tracked |
| Seed in production | refuses when `NODE_ENV=production` |

Parameterised SQL throughout; passwords hashed with bcrypt (cost 12 for the
founding account).

---

## 14. Production readiness

- **`/api/health`** returns `driver`, `reachable`, `latencyMs` and never the
  connection string.
- **`vercel.json` created.** It was absent. It is optional — `app.js` is a valid
  Vercel default export — so it is written to be *safe* rather than clever:
  `maxDuration: 10` (inside the Hobby limit, so it can never block a deploy) and a
  one-hour cache for `/assets/*`. It deliberately does **not** claim
  `immutable`-for-a-year, because those filenames are not content-hashed and a
  redeploy that changed artwork would otherwise serve stale images for 12 months.
- **`.env.example` rewritten.** It was stale and actively misleading: it omitted
  `SETUP_TOKEN`, `SETUP_EMAIL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
  `SUPABASE_STORAGE_BUCKET` and `DB_PATH` — everything needed to start. A deployer
  following it would have had no way to create the first account and no image
  storage. Every variable the code reads is now documented and grouped by purpose.
- **Pooling** — `PG_POOL_MAX` defaults to 3, documented for the Supabase pooler.
- **Serverless** — database init is memoised once per instance; cold-start failure
  returns a clean 503 instead of crashing.

---

## 15. UI and responsiveness

Verified at 390 / 768 / 1440 px with no horizontal overflow on any checked page.

- **Login** at 390 px: three icon tabs fit, indicator tracks the active tab.
- **Add-to-cart** at 390 px: side-by-side media/info, stacked footer; the subtotal
  previously clipped behind the footer and no longer does (measured: subtotal
  bottom 622 px vs footer top 642 px).
- **Admin console** at 390 px: sidebar collapses to a drawer with a backdrop.
- **Topology** and **notifications**: fit the viewport, scroll internally.

---

## 16. Honest status: tested vs. not tested

### Tested — 645 automated checks, 0 failures

| Suite | Result | Suite | Result |
|---|---|---|---|
| `api` | **119/0** | `topo-audit` | 9/0 |
| `role-responsive` | **174/0** | `notif-audit` | 9/0 |
| `selection-workflow` | 54/0 | `notif-markall` | 7/0 |
| `setup` | 52/0 | `anim-check` | 7/0 |
| `interaction` | 36/36 | `topo-pan-mobile` | 5/0 |
| `role-switch` | 33/0 | `orphan` | 4/0 |
| `migration` | 22/0 | `notif-empty` | 4/0 |
| `qa-test` | 17/0 | `qa-fallback` | 3/0 |
| `empty-ui` | **17/0** | `qa-image` | 2/0 |
| `qa-nosize` | 14/0 | `qa-upload` | **10/0** |
| `cart-lines` | 14/0 | `admin-tier` | 12/0 |
| `role-bypass` | 11/0 | `ux-sweep` | 10/0 |
| `ui` smoke | no console errors, no failed requests, no render failures | | |

Two suites that previously could not run now do: `qa-upload` 7→**10/0** (via the
storage stub) and `empty-ui` skipped→**17/0** (via a fresh-database setup).

### Verified by hand, not automated
Concurrency (8 simultaneous setups), rate limiting, all four image formats, live
role probing with real tokens, and KPI-to-SQL reconciliation.

### Not tested here — needs credentials or an environment
1. **Real Supabase Storage.** Proved against a faithful stub, not a live bucket.
   Untested: bucket permissions, CDN behaviour, and whether the bucket is public
   (a private bucket would make uploaded URLs fail in the browser).
2. **Supabase Postgres.** All SQLite-backed here. `schema.postgres.sql` and the
   dialect layer exist but no live Postgres instance was available, so the
   Postgres-specific paths remain unproven end to end.
3. **Vercel.** No deploy was performed — the brief forbids it without approval.
   Zero-config detection and the `vercel.json` contents are unverified in situ.
4. **Email / password reset.** No mail transport is wired up.
5. **Cross-browser.** Chromium only via Playwright. Safari and Firefox untested.

### Judgment calls flagged for you

1. **`database/schema.mysql.sql` is dead code.** Nothing references it — not the
   app, not the scripts, not the tests. It contradicts "no MySQL" and "no dead
   code". It was *not* deleted, because an earlier report kept it deliberately as a
   reference mirror for an XAMPP submission, which is a product decision rather
   than a cleanup one. **Say the word and it goes.** Its one-line README mention
   goes with it.
2. **Two old suite files were wrong, not the app** — and were corrected rather than
   deleted. `empty-ui` asserted that merchandise and organisations should be empty
   on a fresh install, which contradicts the intentional sample catalogue, and
   asserted the settings page should say "PostgreSQL" even when SQLite is running.
   Both now assert the real invariant: catalogue pages are populated, operational
   pages are empty, and settings reports whichever driver is actually live.

---

## 17. Documentation

README and DEPLOYMENT were corrected against reality:

- Development credentials are now unmissably framed as **seed-created fixtures**,
  with an explicit statement that production starts with zero accounts.
- `DEPLOYMENT.md` no longer claims "no `vercel.json`"; it explains the file is
  optional and why.
- Added a section on `DB_PATH`: ignored when `DATABASE_URL` is set, but it decides
  which file `seed --fresh` deletes — the trap that produced two false test
  failures during this audit.
- `tests/README.md` and README now explain that `qa-upload` needs a storage
  endpoint (a stub suffices) rather than Supabase credentials, and that the
  notification suites read `data/cics-connect.db` directly.
- The seed's own output no longer calls its fixtures "Demo accounts".

---

## 18. Folder structure

```
cics-connect/
├── app.js                    Vercel entry point (default export)
├── vercel.json               optional: timeout + asset cache
├── package.json              scripts; Playwright is dev-only
├── .env.example              every variable the code reads
├── README.md  DEPLOYMENT.md  AGENTS.md  REFACTOR-REPORT.md
│
├── server/
│   ├── app.js                middleware, CSP, static, SPA fallback, /api
│   ├── index.js              local dev entry (SQLite)
│   ├── config/env.js         validated environment
│   ├── db/                   index, sqlite + postgres drivers, dialect
│   ├── middleware/           auth (RBAC), error, rate limit
│   ├── routes/               6 routers: auth, catalog, cart, orders, admin, setup
│   ├── services/             9: auth, cart, order, product, admin, report,
│   │                         network, storage, helpers
│   └── utils/                ApiError, validate, assetVersion
│
├── client/
│   ├── index.html            single entry, hashed asset URLs
│   ├── assets/products/      12 SVG illustrations
│   ├── styles/app.css        design tokens + components
│   └── js/
│       ├── pages/            7 public + 13 admin modules
│       ├── components/       quick-add modal, image field
│       └── layouts, dom, api, router, store
│
├── database/
│   ├── schema.sql            SQLite (local)
│   ├── schema.postgres.sql   Supabase
│   ├── schema.mysql.sql      unreferenced — see section 16
│   ├── seed.js               --catalog-only for production
│   └── migrate*.js  check.js  reset.js  create-admin.js
│
├── tests/
│   ├── api  migration  setup .test.js
│   └── browser/              23 Playwright suites + _support.mjs
│
└── docs/                     role-selector reference, archive/
```

---

## Screenshots

Captured during this audit at 1440×900 and 390×844 in `shots/`:

`DASH-final.png` (dashboard, real reconciled figures) · `TOPO-final.png` (15 nodes,
0 overlaps) · `NOTIF-student.png` (real order notifications) ·
`LOGIN-super_admin.png`, `LOGIN-admin.png`, `LOGIN-student.png` (role selector) ·
`LOGIN-390.png` / `LOGIN-768.png` (responsive) · `EMPTY-merch.png` (fresh install,
catalogue intact)

---

## Summary of changes made this round

| # | Change | Why |
|---|---|---|
| 1 | `vercel.json` created | Absent despite Vercel being the stated host |
| 2 | `.env.example` rewritten | Omitted 6 variables needed to deploy, listed 5 obsolete ones |
| 3 | Oversized upload → `413`, not `500` | A client mistake was reported as a server fault |
| 4 | Escape closes the notification panel | Keyboard users could not dismiss it |
| 5 | 7 redundant `export` keywords removed | Advertised entry points that nothing used |
| 6 | `qa-upload` now verifiable via a storage stub | Upload was previously untested for lack of credentials |
| 7 | `empty-ui` corrected and grounded in a fresh install | Asserted behaviour that contradicted the sample catalogue |
| 8 | +6 regression checks (413, Escape x2, seeded-catalogue, format) | So the fixed bugs cannot silently return |
| 9 | README / DEPLOYMENT / tests-README corrected | Documented a `vercel.json` that did not exist and mislabelled fixtures |

**No test was deleted or weakened to make a suite pass.** The two suites whose
expectations changed were asserting the opposite of correct behaviour, and the
reasoning is recorded in section 16.
