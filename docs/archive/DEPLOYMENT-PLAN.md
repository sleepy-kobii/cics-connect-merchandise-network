# CICS Connect — Production Audit & Vercel Migration Plan

> **Historical document — kept as a record of the audit, not as instructions.**
> This was written before implementation, when the plan was "migrate, change no
> behaviour". That scope was later replaced by a much larger build (new features,
> tighter RBAC, a first-run setup flow). **The plan was carried out and then
> exceeded.** For how the system actually works and how to deploy it, read
> [`DEPLOYMENT.md`](DEPLOYMENT.md). For what was built and verified, see
> [`DELIVERY.md`](DELIVERY.md).
>
> Two things below are deliberately left as written because they record what was
> true at audit time, and are now out of date:
> - Test counts ("99 HTTP checks", "2 Playwright suites") — the suites now total
>   **117** API checks, **22** migration checks, **50** setup checks, plus 14
>   browser suites.
> - The seed figure of "17 users" — the current seed creates **34**.
> - §6 "Decisions I need from you" — all four were answered: **Neon/Supabase
>   Postgres**, **SQLite locally / Postgres in production**, **empty schema with a
>   single operator-created super admin** (no demo accounts), and **tests run
>   against both**.

Original status line follows.

Status: **Phase 1 complete — awaiting decisions before implementation.**
Scope: migrate the persistent store off local SQLite, harden config, prepare Vercel.
No application behaviour, UI, or features will change.

---

## 1. What the app is made of (as found)

| Area | Detail |
|---|---|
| Runtime | Node.js, Express 5, ES modules (`"type": "module"`) |
| DB driver | `better-sqlite3` (synchronous, native) |
| Entry point | `server/index.js` — builds the app **and calls `app.listen()` at import time** |
| DB access | `openDatabase()` in `server/config/database.js`, memoised singleton |
| SQL surface | **150** `prepare()/exec()` call sites across **1,403** lines in 7 service files |
| Transactions | **4** (`auth.login`, `order.create`, `order.status`, `admin.createProduct`) |
| Runtime schema | `database/schema.sql` executed on every boot (SQLite dialect) |
| Seed | `database/seed.js` — 19 tables, ~3,000 rows, bcrypt hashes at runtime |
| Frontend | Vanilla ES modules + hand-written CSS, served statically from `client/` |
| Tests | `tests/api.test.js` (99 HTTP checks), 2 Playwright suites, all black-box over HTTP |
| Health | `GET /api/health` **already exists** |
| MySQL schema | `database/schema.mysql.sql` **already exists** (hand-written, 20 tables) |

### What actually depends on SQLite

1. `server/config/database.js` — the driver, the WAL/foreign-key pragmas, file creation, `mkdirSync`, `readFileSync` of the schema.
2. `server/services/*.js` — **only via four driver-isms**, not SQL dialect:
   - `.get()` → row or `undefined`
   - `.all()` → array
   - `.run()` → `{ changes, lastInsertRowid }`
   - `db().transaction(fn)` → synchronous wrapper
3. `database/seed.js` — deletes and re-inserts everything inside one transaction.
4. `server/middleware/error.js` — maps `SQLITE_CONSTRAINT_UNIQUE` to HTTP 409.

Everything else is portable SQL. That is the good news: **the schema and the 150 queries are essentially standard SQL**; the migration cost is in the *driver API*, not the SQL.

### Verified safe already

- **SQL injection**: dynamic `WHERE` fragments are hardcoded strings; every user value is bound as a parameter. `prepare()` templates interpolate only internal identifiers.
- **Stock race**: `UPDATE product_variants SET stock_qty = stock_qty - ? WHERE id = ? AND stock_qty >= ?` plus a `.changes === 0` rollback — correct and portable to Postgres.
- **Passwords**: bcrypt cost 10, constant-time comparison including for unknown accounts (no user enumeration).
- **RBAC**: enforced server-side in middleware; client guards are decorative only.
- **Error envelope**: internal errors never leak stack traces or SQL.

---

## 2. Findings that must be fixed for Vercel

### Blocking

| # | Finding | Why it blocks |
|---|---|---|
| B1 | **`server/index.js` calls `app.listen()` on import** | Vercel imports the app as a serverless handler; binding a port breaks the function. Must split: `server/app.js` builds the app, `server/index.js` only listens, `api/index.js` re-exports. |
| B2 | **SQLite file under `data/`** | Serverless filesystem is read-only and ephemeral. Any write (cart, order, session) fails or silently vanishes. |
| B3 | **Synchronous DB driver** | `better-sqlite3` cannot talk to Postgres, and all 150 call sites are synchronous. |
| B4 | **No `vercel.json`** | SPA fallback and `/api` separation must be declared, otherwise a deep link returns 404 or API 404s return HTML. |
| B5 | **Schema applied via `readFileSync` at boot** | Works, but re-running DDL per cold start is wasteful and races across concurrent instances. Needs an idempotent, once-per-database init plus a migration runner. |

### Non-blocking but should be addressed

| # | Finding |
|---|---|
| N1 | `config.demoPassword` is a hardcoded demo password in application config. Harmless at runtime (only the seeder reads it) but it should move to env and be refused in production. |
| N2 | `.env.example` does not exist; no startup validation of required env vars. |
| N3 | `.gitignore` covers `node_modules/`, `data/`, `.env` already — good, keep it. |
| N4 | `notFoundHandler` is mounted **after** the SPA catch-all, so unknown `/api/*` GETs hit Express's default HTML 404 instead of the JSON envelope. Verified by the test suite's "unknown API route returns 404 JSON" — it passes today only because `/api` is mounted first; worth tightening anyway. |
| N5 | Sessions never get pruned; expired rows accumulate. Needs a cheap opportunistic delete. |
| N6 | Node engine is `>=18`; Vercel runs Node 20/22. Pin to `>=20`. |

---

## 3. Recommended architecture

**Do not fork the app into two databases.** Keep one dialect in production (Postgres) and make SQLite the *local convenience* default.

```
server/db/
├── index.js          # chooses driver from DATABASE_URL, exposes db()
├── sqlite.js         # better-sqlite3 adapter  (behaviour identical to today)
├── postgres.js       # pg adapter (pg.Pool, per-request connection reuse)
├── dialect.js        # tiny SQL rewriter for the few dialect differences
└── schema/
    ├── schema.sqlite.sql   # current dialect (renamed, content unchanged)
    └── schema.postgres.sql # 1:1 port of schema.mysql.sql + sequence/type fixes
```

The adapter exposes the **same four methods** the services already use, so service code keeps its shape:

```js
await db().all(sql, params)   // → rows[]
await db().get(sql, params)   // → row | undefined
await db().run(sql, params)   // → { changes, id }
await db().tx(async (t) => { ... })  // explicit transaction handle
```

**The unavoidable consequence: services become `async`.** There is no honest way to keep 150 synchronous calls against a network database. That is ~7 files and ~60 exported functions, plus `await` in the route handlers that call them. `asyncHandler` already wraps every route, so Express 5 is fine with it. I will not fake it with a synchronous shim — that would deadlock or silently buffer writes.

### Dialect differences I will handle

| SQLite | Postgres | Count |
|---|---|---|
| `datetime('now')` | `CURRENT_TIMESTAMP` | 4 |
| `AUTOINCREMENT` | `GENERATED BY DEFAULT AS IDENTITY` | 19 tables |
| `CAST(SUBSTR(x,4) AS INTEGER)` | `SUBSTRING(x FROM 4)::INTEGER` | 2 |
| `INSERT … → lastInsertRowid` | `INSERT … RETURNING id` | 8 |
| `.changes` | `RETURNING` or `rowCount` | 6 |
| `LIKE … ESCAPE '\'` | same, but needs `ESCAPE '\'` rewritten (PG uses `ESCAPE ''` semantics) | 22 |
| `SUM(int)` → number | `SUM(int)` → **bigint, returned as a string by node-pg** | pervasive |
| `CHECK (x IN (…))` | native `enum` types or keep `CHECK` | 30 |

**The bigint trap is the one to get right:** node-pg returns `COUNT(*)` and `SUM()` as **strings**. Every `Math.ceil(total/limit)`, every KPI, every chart would silently break. I will register a type parser for OIDs 20 (int8) and 1700 (numeric) so numbers arrive as numbers, exactly like SQLite today.

---

## 4. Vercel packaging

```
api/index.js          # export default app  (Vercel's Express convention)
server/app.js         # buildApp(): all middleware + routes, no listen()
server/index.js       # local dev only: imports buildApp(), listens
vercel.json           # function config + SPA rewrite that excludes /api
```

- `GET /api/health` already exists — I will extend it to report DB reachability without leaking connection details.
- Unknown `/api/*` must return the JSON envelope, never `index.html`.
- Connection pooling: **one `pg.Pool` per warm instance**, `max: 1–3`, reused across invocations; Neon's pooler endpoint handles the rest. No `pool.end()` per request.
- No cron, no background timers, no writes outside the DB.

---

## 5. Migration of existing data

`database/migrate-sqlite-to-postgres.js`:
1. Open the SQLite file **read-only** (never mutate the source).
2. Create the Postgres schema.
3. Copy tables in FK order inside a single transaction, `OVERRIDING SYSTEM VALUE` for ids, then `setval()` every sequence.
4. Verify row counts per table and report a diff.
5. `--dry-run` by default; `--commit` to write; refuses to run against a non-empty target unless `--force`.

Nothing is deleted. The SQLite file stays as the local dev database and as the rollback copy.

---

## 6. Decisions I need from you

These change the shape of the work, so I will not guess:

1. **Target database** — Neon (recommended, free tier, serverless-friendly pooler) vs Supabase vs other?
2. **Local development** — keep SQLite locally (zero setup, two dialects to maintain) or use Postgres everywhere (one dialect, Docker/Neon branch required locally)?
3. **Seed data in production** — deploy with the demo dataset (17 users incl. known demo passwords) or empty schema + create only your admin account?
4. **Tests** — extend the suites to run twice (SQLite and Postgres), or run them against Postgres only after the cut-over?

---

## 7. Order of work (after decisions)

1. Introduce the DB abstraction; move `buildApp()` out of `listen()`. **Tests must stay green on SQLite — this is a pure refactor step.**
2. Convert services to `async`; re-run the 99-check suite. Still SQLite.
3. Add the Postgres adapter + schema; run the full suite against Postgres.
4. Add `vercel.json`, `api/index.js`, `/api/health` DB check, startup env validation.
5. Write the data migration script and the `.env.example`.
6. Update README + PowerShell deployment runbook.
7. Final: both suites green, plus a cold-start check of the serverless handler.

No commits, no deployment, no production resources — those stay with you.

---

## 8. Explicitly out of scope (unchanged behaviour)

UI, routes, features, RBAC rules, order/incident state machines, money handling, the design system, and the frontend build (there isn't one). If a change would alter observable app behaviour, I will stop and ask.
