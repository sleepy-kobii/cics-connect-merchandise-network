# AGENTS.md

Working notes for anyone — human or automated — changing this codebase. It
describes how the project is organised and the rules the existing code follows,
so new code looks like it belongs.

If something here disagrees with the code, the code wins and this file is wrong.

---

## Architecture in one paragraph

An Express 5 application serves a static single-page client and a JSON API from
the same process and the same origin. Routes validate and delegate; services
hold the business logic and all SQL; the client is plain ES modules with no
build step. There is one database layer with two drivers (SQLite for local work,
PostgreSQL for deployment) behind a dialect adapter. Nothing is bundled,
transpiled, or fetched from a CDN at runtime.

## Directory map

| Path | Holds | Rule |
|---|---|---|
| `server/app.js` | Middleware order, static files, API mounts, SPA fallback | Wiring only, no business logic |
| `server/config/env.js` | Every environment variable and its default | The only place that reads `process.env` |
| `server/middleware/` | Auth/RBAC guards, error handler, rate limiting | Cross-cutting concerns |
| `server/routes/` | One file per feature area | Validate the request, call one service, shape the response. **No SQL.** |
| `server/services/` | Business logic and SQL | One file per feature area. Never touches `req`/`res`. |
| `server/db/` | Connection, dialect adapter, drivers | The only place that knows SQL dialect differences |
| `server/utils/` | `ApiError`, response helpers, validation, asset hashing | Small and dependency-free |
| `database/` | Schemas, migrations, seeds, the catalogue fixture | `catalog.js` is shared by both seeds |
| `client/js/` | Router, API wrapper, pages, components | ES modules, imported directly by the browser |
| `client/styles/` | `tokens.css` (variables) and `app.css` (everything else) | Tokens before literals |
| `tests/` | `api`, `setup`, `migration` suites | Node scripts, no test framework |
| `tests/browser/` | Playwright suites | Must import `_support.mjs` for paths |

## The request lifecycle

```
request
  → rate limiter (writes only)
  → requireAuth            parses the bearer token, attaches req.user
  → requireRole / requireExactRole
  → validate(body, schema) coerces, rejects unknown fields, throws 422
  → service function       all SQL and business rules live here
  → ok() / created()       { success: true, data }
  → error middleware        { success: false, error: { code, message, fields? } }
```

Every response uses one of two shapes, always:

```json
{ "success": true,  "data": ... }
{ "success": false, "error": { "code": "CONFLICT", "message": "…", "fields": { "email": "…" } } }
```

`fields` appears only for validation failures, keyed by input name, because the
client renders errors under the matching input.

## Conventions

**Naming.** `camelCase` for variables and functions, `PascalCase` for classes,
`UPPER_SNAKE_CASE` for environment variables. Database columns are
`snake_case`; the service layer maps them to `camelCase` before returning, so
driver casing never reaches the client.

**Errors.** Throw `ApiError`; never `res.status(...).json(...)` for a failure.
Use the helper that matches the HTTP status: `badRequest` (400),
`unauthorized` (401), `forbidden` (403), `notFound` (404), `conflict` (409),
`unprocessable` (422), `tooManyRequests` (429).

**Validation.** Declare a schema inline in the route with `validate()`. Types are `string`,
`email`, `int`, `enum`, `money`, `array` and `object`. It returns **only** the
declared fields, so anything else the client sends is dropped before the service
sees it — a client cannot mass-assign a column, but note that unknown fields are
silently ignored rather than rejected.

**SQL.** Parameterised, always — `?` placeholders, rewritten to `$n` on
PostgreSQL by `dialect.js`. Multi-step writes go inside `db().tx()`. Stock and
quantity checks re-read the row inside the transaction rather than trusting a
value read earlier in the request.

**Accessibility.** Interactive elements are real `<button>`/`<a>` elements.
Modals trap focus, close on Escape, and restore focus to the trigger. The
keyboard path is not optional.

**Styling.** Use the variables in `tokens.css` (`--color-primary`, `--space-4`,
`--radius-md`, …). Do not add a colour literal to `app.css`. No inline `style`
attributes — they defeat the CSP and cannot be themed.

## Things that will bite you

These are all real bugs that have happened here once already.

- **`node --check` is not enough.** It cannot catch an `await` precedence bug or
  a CSP violation. Load the page after changing anything that renders HTML.
- **A strict CSP blocks inline `onclick=` and `onerror=`.** Attach listeners in
  JS. The `error` event does not bubble, so use a capture-phase listener.
- **Restart the server after editing `server/`.** There is no hot reload in
  production mode; `npm run dev` uses `--watch`.
- **Seeding while the server holds the SQLite file** produces `disk I/O error`.
  Stop the server first.
- **`DB_PATH` isolates the database; a hardcoded path does not.** `--fresh`
  deletes whatever `config.dbPath` points at. Never reintroduce a literal
  `data/cics-connect.db` in a script.
- **Do not seed demo data into production.** `npm run seed` is for development;
  `npm run seed:catalog` is the production-safe one.
- **There is exactly one super admin, with a fixed address.** Any new code path
  that creates a super admin must enforce `config.setupEmail`, or it is a
  privilege-escalation hole.
- **`'One Size'` is a sentinel**, not a size. The product modal skips the size
  picker when a product has no real variants.
- **`COALESCE(col, ?)` makes a nullable field impossible to clear.** Branch the
  SQL instead.
- **A passing test does not prove a permission rule.** Probe every role with a
  real request — this caught an admin reaching a super-admin endpoint.
- **A suite that hardcodes its port will happily test the wrong server.** Read
  `process.env.BASE_URL`.
- **Playwright device presets are touch-only.** Dispatch a `PointerEvent` with
  `pointerType: 'touch'` rather than calling `.click()`.
- **Rate limiting breaks suites that log in repeatedly.** Set
  `DISABLE_RATE_LIMIT=1` in tests only, never in production.
- **Browsers cache ES modules.** That is why `assetVersion.js` hashes the client
  bundle at boot and `server/app.js` injects `?v=<hash>` into the served HTML.
  If you add a client file that is loaded by URL, it needs the same treatment.

## Before you call it done

```bash
npm test                 # backend contract
npm run test:setup       # first-run setup (needs PostgreSQL)
npm run test:migration   # schema parity  (needs PostgreSQL)
npm run test:browser     # Playwright, against a running server
```

Then check by hand, because the suites do not cover it:

1. Each of the three roles logs in and sees only its own navigation.
2. A student can add a product to the cart, pick a size, and check out.
3. The console is clean on every page you touched.
4. The layout still works at 390 px.
5. `npm run db:check` reports no integrity problems.

Do not push to GitHub or deploy without explicit approval.
