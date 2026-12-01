# CICS Connect — Production Readiness Verification

> **Addendum — 2026-12-01, branch `feature/final-production-fixes`.** This document
> describes the production deployment as verified at commit `4e5d62f` (main). The
> audit fixes developed since then live on the development branch and are **not
> deployed**; see `FINAL-IMPLEMENTATION-REPORT.md` for what changed, the local test
> evidence, and the exact production migration plan. Two expectations in this file
> change with that release: the upload size limit is **4.5 MB** (section 3, was
> 5 MB — a 5 MB file now yields 413), and accounts created or reset by a superadmin
> are issued a temporary password that must be changed at first login
> (`users.must_change_password`, section 5).
>
> **Second addendum — follow-up commit after independent review (same branch, still not deployed).**
> Two findings were corrected and re-verified locally: (1) `npm run db:migrate -- --check` is now
> genuinely read-only (it used to start the database layer, which applies the schema like a cold
> start; `tests/migrate-check.test.js` proves identical fingerprints before/after on SQLite and
> PostgreSQL); (2) the new `incident_events` table is created with Row Level Security enabled and
> anon/authenticated privileges revoked, both declared in `schema.postgres.sql` and proven by
> `tests/rls.test.js`. The exact production procedure — startup paths, cold-start behaviour, backup,
> read-only preview, sequence and rollback — is `PRODUCTION-MIGRATION-PLAN.md`. Nothing has been run
> against production.
>
> **Third addendum — finalization pass (same branch, still not deployed).** Five further commits:
> complete organization CRUD with a guarded permanent delete (refused while members, products or
> orders exist; deactivation offered instead; activity log), an opt-in `DB_AUTO_MIGRATE=false`
> verify-only start-up, a case-insensitive search fix for PostgreSQL (the production dialect missed
> mixed-case queries), `CORS_ORIGINS` actually wired (same-origin only unless listed; never
> credentialed), a service-role review for the `incident_events` RLS, and a Storage staging
> procedure/script whose network part is **NOT PERFORMED**. Local results: SQLite 475/475,
> PostgreSQL 538/538, 25 Playwright suites 487 PASS / 0 FAIL / 6 BLOCKED / 1 skipped. See
> `FINAL-IMPLEMENTATION-REPORT.md` §4.6 and `CICS-Connect-AUDIT-REPORT.md` §17.
>
> **Fourth addendum — catalogue-only production initialisation (same branch, still not deployed).**
> The deployment story for a brand-new production database was made explicit and tested end to end:
> a dedicated, additive `npm run seed:catalog` (`database/seed-catalog.js`) installs the 4 student
> organisations and 12 products (variants with initial stock, bundled images) and **nothing else**;
> the first Super admin comes from the existing one-shot `/setup` token flow; real Admins are created
> by the Super admin; students register themselves; the demo dataset (`npm run seed`) is a separate
> programme that refuses production. The new suite `tests/catalog-seed.test.js` passed **73/73 on
> SQLite and 73/73 on PostgreSQL 19** (disposable local instance) — including "second run creates
> no duplicates", "administrator edits, zero stock, deleted variants/images and renamed organisations
> survive a re-run", "boot never seeds", "no demo accounts at any point". All existing suites were
> re-run with unchanged counts (api 129, regression 188, organizations 55, management 17, migration 22,
> storage 3, security 22, migrate-check 43, startup-guard 24, setup 52, postgres 19, rls 28).
> **Not performed:** any run against the real Supabase database (by instruction), a Vercel deploy,
> and the Playwright browser suites this round. Details: `FINAL-IMPLEMENTATION-REPORT.md` §4.7,
> procedure: `PRODUCTION-MIGRATION-PLAN.md` §4.1.

Follow-up to `DELIVERY-REPORT.md`. This round did two things: verified the
remaining gaps, and fixed the three defects that verification exposed.

---

## 1. The automated test count

### What the number was, and what it is now

The previous report claimed **645**. That figure was correct for the suites that
existed at the time: the table in section 16 of that report sums to exactly 645,
which is why the claim was made. There was no inflation.

The **586** in the request does not match any subset of that table. I could not
reconstruct it: the left column alone is 563, the right column alone is 82, and
645 − 586 = 59 matches no single suite or obvious pair. My best guess is the
right-hand column (82) being missed on a pass through the table, giving 563.

**The current measured total is 683.** It reconciles exactly:

```
645  previous total (unchanged suites)
+19  password-reset.mjs   (new this round)
+19  postgres.test.js     (new this round)
=683
```

Every number below was read from a suite's own result line in this session, not
copied forward. `ui.test.mjs` reports a verdict ("no console errors, no failed
requests, no render failures") rather than a count, so it contributes 0
assertions — it is a smoke gate, not a check count.

| Backend suite | Checks |
|---|---|
| `api.test.js` | 119 |
| `migration.test.js` | 22 |
| `setup.test.js` | 52 |
| **subtotal** | **193** |

| Browser suite | Checks | | Browser suite | Checks |
|---|---|---|---|---|
| `role-responsive` | 174 | | `role-bypass` | 11 |
| `selection-workflow` | 54 | | `qa-upload` | 10 |
| `interaction` | 36 | | `ux-sweep` | 10 |
| `role-switch` | 33 | | `topo-audit` | 9 |
| `password-reset` | 19 | | `notif-audit` | 9 |
| `qa-test` | 17 | | `notif-markall` | 7 |
| `empty-ui` | 17 | | `anim-check` | 7 |
| `qa-nosize` | 14 | | `topo-pan-mobile` | 5 |
| `cart-lines` | 14 | | `notif-empty` | 4 |
| `admin-tier` | 12 | | `orphan` | 4 |
| `qa-fallback` | 3 | | `qa-image` | 2 |
| **subtotal** | | | | **471** |

| PostgreSQL-only | Checks |
|---|---|
| `postgres.test.js` | 19 |

**193 + 471 + 19 = 683.**

### Results that are re-runs, not new assertions

`api`, `migration` and `setup` were also executed against PostgreSQL. Those runs
prove backend portability, and are the same 119 / 22 / 52 assertions against a
different driver — so they are reported separately and **not** added to the total.
Counting them as new checks would be exactly the inflation this request warns
against.

### A caveat worth stating

683 is the sum of suites passing **individually from a clean seed**, not one
unbroken 683-check run. Several suites write to `data/cics-connect.db` (cart,
orders, passwords), so running the whole set back-to-back without reseeding
produces false failures. This is documented in `tests/README.md`. Three suites
need preconditions and pass when given them: `qa-upload` (10) needs a storage
endpoint, `empty-ui` (17) needs a database with no super admin, and
`selection-workflow` (54) needs an unmodified cart.

---

## 2. PostgreSQL test results

**A real PostgreSQL 17.11 server was installed and used.** This is not a mock and
not an emulation: `DATABASE_URL` was pointed at a local PostgreSQL and the app
selected its own `postgres` driver, created `schema.postgres.sql`, and ran against
it. `GET /api/health` independently confirmed `{"driver":"postgres","reachable":true}`.

### What was verified against real PostgreSQL

| Area | Result |
|---|---|
| Connection + pooling | 119/119 API checks; health reports 2 ms latency |
| Schema initialisation | Created by the app on boot; 7 core tables present in `information_schema` |
| Migrations | 22/22 |
| Setup flow end to end | 52/52 on a scratch database it creates and drops |
| Registration + authentication | Included in the 119: login, wrong password, suspended account, logout invalidation |
| Three-role permissions | admin and student both 403 on every network route; super admin 200 |
| Superadmin setup | 52/52, including the fixed email and empty-state dashboards |
| Catalog, variants, inventory | Included in the 119 |
| Cart operations | 20 parallel adds respected stock; cart capped at available quantity |
| Checkout + order creation | Order written, stock decremented 7→0, cart emptied, all in one transaction |
| Notifications | Created on checkout; list, mark-one, mark-all |
| Network management | Summary, topology, devices, IPs, incidents all pass |
| Dashboard calculations | Totals match the reports suite |
| Transactions and concurrency | See below — **a real defect found here** |

### The defect PostgreSQL exposed

Two simultaneous checkouts with **ample stock** produced one 201 and one 409 whose
message read *"That record already exists."* That is wrong twice over: the order
was perfectly valid, and the message described a database constraint rather than
the user's situation.

Cause: `nextOrderCode()` computes `MAX(order_code) + 1` and `orders.order_code` is
unique. Two transactions read the same maximum, and the loser aborted on the
unique index. **SQLite hid this entirely**, because it serialises writers — which
is precisely why "SQLite passing" was never evidence about PostgreSQL.

Fix: a bounded retry that wraps the *whole* transaction (`ORDER_CODE_RETRIES = 5`).
The retry must be outside `db().tx`, because after a statement fails PostgreSQL
aborts the transaction and every later statement returns "current transaction is
aborted"; each attempt therefore opens a fresh transaction and re-reads the
maximum.

After the fix, on real PostgreSQL:

| Scenario | Result |
|---|---|
| 2 concurrent checkouts, ample stock | **both 201**, distinct codes CC-1124 / CC-1125 |
| Duplicate order codes in table | none |
| 2 concurrent checkouts, 3 units for 6 wanted | exactly one 201, one 409 — and the message is now *"Only 0 of CICS Essential Hoodie left in stock."* |
| Stock after the genuine race | 0, never negative |
| Refused checkout | cart intact, no order row written, stock unchanged |

`tests/postgres.test.js` (19 checks) pins all of this. It is wired up as
`npm run test:postgres` and **skips cleanly** when no PostgreSQL `DATABASE_URL` is
set, so it never reports a false pass.

### What is still NOT proven for Supabase

The database engine is verified. **The Supabase service is not**, and the
difference matters:

1. **No live Supabase instance was contacted.** No credentials were available in
   this environment. All of this ran against a local PostgreSQL 17 server that I
   installed and controlled.
2. **The transaction pooler is untested.** Supabase production uses PgBouncer in
   transaction mode, which forbids session-level features (prepared statements,
   `SET`, advisory locks). The app's queries were not exercised through a pooler.
   `PG_POOL_MAX=3` is documented for it but that is configuration, not evidence.
3. **TLS/`sslmode`** was not exercised — the test server used a local socket.
4. **Supabase's PostgreSQL extensions, roles and RLS settings** were not present.
5. **Cold starts against a pooled remote host** — the ~2 ms latency measured here
   will not hold over the network, and no timeout behaviour was observed.

---

## 3. Supabase Storage results

**No real bucket exists, so this remains unverified against Supabase.** No
`SUPABASE_URL`, service-role key or bucket was available. I will not call this
production-ready.

What I did instead, and what it does prove: a stand-in server implementing
Supabase's documented object API was used to run the app's **own** storage code.
That closes the gap the previous report left open — the flow is proven to work end
to end, but **only against a stub**.

| Behaviour | Result | Confidence |
|---|---|---|
| Upload | Real bytes uploaded through `storage.service.js` | Code path proven, service unproven |
| Formats | png, jpeg, webp accepted; GIF refused | Server-side, driver-independent |
| Size limit | 5 MB; 6 MB → **413** naming the limit | Server-side |
| Replacement | Field replaces the URL, old object deleted | Code path proven |
| Deletion | DELETE request issued for the parsed key | Code path proven |
| Retrieval | Uploaded URL fetched anonymously → **200 image/png** | Stub only |
| URL shape | `/storage/v1/object/public/<bucket>/<uuid>.<ext>` | Matches Supabase's format |
| Authorization | Anonymous **write** → 401; student upload → **403** | Enforced by the app |
| Service-role key | Sent only in the server-side `Authorization` header; absent from `/api/health`, `/api/settings`, `/api/users`, `/api/dashboard/summary`, `/api/organizations` | Verified |

### Images rendering on the real pages

Previously untested. An uploaded image was attached to a product and rendered in a
browser, checking `naturalWidth > 0` rather than just the `src` attribute:

| Page | Renders | Failed storage requests |
|---|---|---|
| Catalog | yes | none |
| Product detail | yes | none |
| Cart (with an item) | yes | none |
| Admin merchandise | yes | none |

**The one thing that cannot be checked without a bucket:** whether it is *public*.
A private bucket leaves the URLs in the database but makes every image 400 in the
browser. The stub serves public reads, so it cannot detect that misconfiguration.
**Create the bucket as public, or all uploaded images break at render time.**

---

## 4. Vercel readiness findings

No deployment was performed — you asked for approval first, and I did not push.

| Check | Finding |
|---|---|
| Entry point | `app.js` default-exports an async handler; imports and runs correctly |
| Express serverless compatibility | Handler invoked with real req/res answered all routes; `trust proxy` set to 1 for Vercel TLS termination |
| Static frontend delivery | `/styles/app.css` 200 `text/css`; `/` 200 `text/html` |
| API routing | `/api/health` 200 JSON; `/api/nope` 404 JSON (not HTML) |
| SPA routing | `/admin/users` 200 HTML with the app root present |
| Asset 404 correctness | `/assets/nope.svg` → 404 `text/plain`, not 200 HTML |
| Environment variables | `validateEnv()` fails loudly at cold start; `.env.example` documents every variable read |
| PostgreSQL connectivity | Verified in production mode through the handler |
| Database cold start | `initDatabase()` memoised once per instance |
| `/api/health` | 200 with driver, reachable, latency; never the connection string |
| Error handling on bad DB | Bad `DATABASE_URL` → clean **503** `DATABASE_UNAVAILABLE`, no stack trace |
| `vercel.json` | Valid; `maxDuration: 10` (Hobby-safe) and a 1-hour asset cache |

What this cannot establish: Vercel's actual bundling of `better-sqlite3` (a native
module, unused when `DATABASE_URL` is set, but it is in `dependencies`), real cold
start duration, and whether the Hobby plan's limits suit the traffic. **The native
`better-sqlite3` dependency inside a serverless bundle is the most likely deploy
failure**, and only a real deploy can rule it out.

---

## 5. Password reset status

**The previous report was wrong on this point, and the feature was deceptive.**

It said password reset was not implemented. In fact `/forgot-password` existed with
an email field and a **"Send reset link"** button. Submitting it discarded the
address and always showed a notice — a form that looks functional and cannot work,
which is exactly what the brief forbids. It also hardcoded the demo account
`ana.delacruz@cics.edu.ph` as the contact, which would be a stranger on a real
deployment.

Checking before rewriting turned up something worse: **there was no recovery path
at all.** No mail transport, `PATCH /users/:id` accepts only role/organization/
status, and `create-admin.js` only ever provisions the first super admin. A student
who forgot their password could not be helped by anyone, and the page told them to
ask CICS staff — who had no tool.

### What was changed

| Change | Why |
|---|---|
| `/forgot-password` rewritten | States plainly that email resets are unavailable, offers no form, collects nothing |
| `POST /admin/users/:id/reset-password` added | Superadmin-only; the tool behind "ask an administrator" |
| "Reset password" action in Users | Superadmin UI for it, matching the existing Role/Suspend pattern |
| Reset revokes sessions | A reset must end existing access, not just change a hash |
| Superadmin accounts excluded | Same rule already applied to role and status changes |

**Status: password recovery works, email reset does not exist and is no longer
pretended to.** Verified by `tests/browser/password-reset.mjs` (19/19): a student
and a plain admin both get 403; a superadmin reset returns 200; the previous
session then returns 401; the old password returns 401; the new one returns 200;
the superadmin cannot be reset; and the self-service change-password flow accepts
the right current password and rejects a wrong one.

An email provider was **not** added. It needs a dependency and credentials you have
not supplied, and adding one unasked would be scope creep. If you want it, that is
a deliberate next step.

---

## 6. Remaining security concerns

| # | Concern | Severity | Status |
|---|---|---|---|
| 1 | **Bucket privacy is unverified.** A private bucket silently breaks every uploaded image. | High on deploy | Needs a real bucket |
| 2 | **Transaction pooler untested.** PgBouncer transaction mode is incompatible with session-level features; untested here. | High on deploy | Needs Supabase |
| 3 | **`better-sqlite3` in a serverless bundle.** A native module Vercel must compile or exclude. | Medium | Needs a real deploy |
| 4 | **No email reset** means account recovery depends on a superadmin being reachable. | Medium | By design, documented |
| 5 | **`SCHEMA.MYSQL.SQL` is still dead code** — unreferenced, contradicts "no MySQL". | Low | Awaiting your decision |
| 6 | Password reset is a deliberate privilege: a compromised superadmin resets anyone. Mitigated only by there being one superadmin. | Low | Inherent |
| 7 | Setup-token rate limiting is in-memory, so it resets on cold start and is per-instance. | Low | Noted, not changed |
| 8 | No CSRF token — mitigated because the API authenticates with a bearer header, not a cookie. | Low | Verified by design |

Everything else from the previous review still holds: 16/16 network routes
superadmin-only, `org_leader` rejected by both the API and the database, setup
token POST-only with a constant-time compare, atomic single-use setup (8
concurrent → one 201), 413 on oversized uploads, no secrets in any audited response.

---

## 7. Exact files modified this round

| File | Change |
|---|---|
| `server/services/order.service.js` | **Defect fix.** `createOrder` now retries on an order-code unique violation; the transaction body moved to `createOrderOnce` |
| `server/services/admin.service.js` | Added `resetUserPassword` (bcrypt + session revocation, superadmin excluded) |
| `server/routes/admin.routes.js` | Added `POST /users/:id/reset-password`, superadmin-only, password in body |
| `client/js/pages/admin/users.js` | Added the Reset password button and modal |
| `client/js/pages/auth.js` | Rewrote `forgotPasswordPage`; removed the fake send form and the hardcoded demo email |
| `tests/postgres.test.js` | **New.** 19 checks for PostgreSQL-only behaviour, skips without a server |
| `tests/browser/password-reset.mjs` | **New.** 19 checks for both recovery paths and the guest page |
| `package.json` | Added `test:postgres`; added `password-reset.mjs` to `test:browser` |
| `README.md` | Added "Recovering a password"; corrected the forgot-password description |
| `tests/README.md` | Added the stateful-suite warning and PostgreSQL instructions |
| `PRODUCTION-VERIFICATION.md` | This report |

Nothing was refactored, redesigned or renamed. The sample catalogue, the add-to-cart
modal, the three-role model and the eleven existing page modules are untouched.
No dependency was added. `package-lock.json` is unchanged.

---

## 8. What remains unverified

Stated plainly, because claiming otherwise is the failure mode this request exists
to prevent.

| Area | Why it is unverified |
|---|---|
| **Supabase PostgreSQL, the managed service** | No credentials. A local PostgreSQL 17 was used instead — same engine, none of Supabase's pooling, TLS, extensions or IAM |
| **Supabase connection pooler** | No Supabase project. Transaction-mode pooling is where serverless apps usually break |
| **Supabase Storage** | No bucket. Proved against a stub, which cannot show bucket privacy or CDN behaviour |
| **Bucket is public** | Not knowable without a bucket. Wrongly private = every image broken |
| **Vercel deployment** | Deliberately not deployed. Bundling, cold starts and plan limits need a real deploy |
| **Email password reset** | No provider wired, by decision. Recovery is superadmin-mediated |
| **Cross-browser** | Chromium only. Safari and Firefox were not exercised |
| **Load and performance** | No load testing. The 2 ms latency is a local socket, not a network |
| **Accessibility audit** | Keyboard paths and ARIA were checked; no screen-reader or automated a11y audit was run |

Given a Supabase project and approval to deploy, the remaining list becomes
testable in roughly this order: bucket privacy → pooler connectivity → Vercel build
→ live Storage → cross-browser.

---

## Bottom line

Three real defects were found and fixed, one of which **only PostgreSQL could
reveal** and one of which was a deceptive UI in a security-adjacent flow. The test
total is 683, reconciled from measured output. PostgreSQL compatibility is proven
against a real PostgreSQL server; **Supabase compatibility is not**, and Storage
remains stub-verified only. Vercel readiness is inspected and simulated, not
deployed.

That is a more honest position than the previous report, which is the point of this
round.
