> **Archived document.** This records work as it happened and contains paths and
> file counts that no longer match the codebase. For how the system works and
> how to deploy it, read [`../../README.md`](../../README.md) and
> [`../../DEPLOYMENT.md`](../../DEPLOYMENT.md).

# CICS Connect — final master development prompt: progress log

Working copy: `/home/user/cics-connect/`
Pre-edit backup: `/home/user/cics-connect/.backup/` (server, database, client, tests)

---

## Phase status

| # | Requirement | Status |
|---|---|---|
| 1 | Brand-new site (empty DB + first-run superadmin) | **Done — proven by `tests/setup.test.js` (50/50)** |
| 2 | Strict 3-tier RBAC, server-enforced | **Done — 18 new assertions in `tests/api.test.js`** |
| 3 | Add to Cart modal/drawer | **Done — `client/js/components/quick-add.js`** |
| 4 | Product image upload → Supabase Storage | **Done — backend + admin UI + CSP fix** |
| 5 | Router topology layout | **Done — SVG connectors computed from geometry + zoom/pan/fit** |
| 6 | Notification panel | **Done — fixed 380×520 frame, scrolling list, mobile pinned** |
| 7 | UI/UX + empty-state pass | **Done — `empty-ui.mjs` (16), `ux-sweep.mjs` (10), `topo-pan-mobile.mjs` (5)** |
| 8 | Deployment docs | **Done — `DEPLOYMENT.md`, `README.md`, `DELIVERY.md`; `DEPLOYMENT-PLAN.md` marked historical** |
| 9 | Security review | **Done — findings and verified results in `README.md` §12** |
| 10 | Testing | **Done — every number below is from a real run** |
| 13 | Final report | *Not started* |

---

## Test results (actual, this session)

| Suite | Command | Result |
|---|---|---|
| API | `node tests/api.test.js` | **117 passed, 0 failed** |
| Migration / dialect parity | `node tests/migration.test.js` | **22 passed, 0 failed** |
| Brand-new instance | `node tests/setup.test.js` | **50 passed, 0 failed** |
| Cart line rules | `node cart-lines-test.mjs` | **14 passed, 0 failed** |
| Quick-add modal (browser) | `node qa-test.mjs` | **17 passed, 0 failed** |
| Sizes-less product + responsive | `node qa-nosize.mjs` | **14 passed, 0 failed** |
| Image upload UI (browser) | `node qa-upload.mjs` | **10 passed, 0 failed** |
| Image render + fallback | `node qa-image.mjs`, `node qa-fallback.mjs` | **2 + 3 passed, 0 failed** |
| Topology geometry + zoom/pan | `node topo-audit.mjs` | **9 passed, 0 failed** |
| Topology orphan handling | `node orphan-test.mjs` | **4 passed, 0 failed** |
| Notification panel | `node notif-audit.mjs` | **7 passed, 0 failed** |
| Notification mark-all + DB sync | `node notif-markall.mjs` | **7 passed, 0 failed** |
| Notification mobile (empty state) | `node notif-empty.mjs` | **2 passed, 0 failed** |
| Empty-state sweep (fresh DB) | `node empty-ui.mjs` | **16 passed, 0 failed** |
| UI/UX sweep | `node ux-sweep.mjs` | **10 passed, 0 failed** |
| Topology pan/pinch on mobile | `node topo-pan-mobile.mjs` | **5 passed, 0 failed** |
| Admin tier boundary (browser) | `node admin-tier.mjs` | **12 passed, 0 failed** |
| Full UI smoke | `node tests/ui.test.mjs` | **no console errors, no failed requests** |
| Interaction flows | `node tests/interaction.test.mjs` | **36 passed, 0 failed** |

Both main suites are **idempotent** — three consecutive runs leave the database
with the same 4 active organizations and 12 active products, and the API suite now
restocks the hoodie before checkout so it cannot run dry.

Every suite honours `BASE_URL`, so they can be pointed at any instance, including
a freshly unzipped copy on a spare port:
`BASE_URL=http://localhost:3900 node qa-test.mjs`.

---

## Real bugs found and fixed this session

1. **Uploaded images never rendered.** `mediaMarkup()` in `dom.js` ignored
   `item.imageUrl` and always drew generated SVG artwork. Every layer (catalogue,
   cart, orders, admin) now renders the stored URL, with a capture-phase
   delegated `error` listener falling back to artwork if an object is deleted.

2. **CSP would have blocked every Supabase image.** `img-src 'self' data:` meant
   an upload could succeed and the photo would still never display. Now permits
   the configured `SUPABASE_URL` origin plus `https://*.supabase.co`.

3. **Inline `onerror=` violated the CSP.** Caught by the browser harness
   (`script-src 'self'`). Replaced with the delegated listener above.

4. **A product image could never be cleared.** Three separate causes:
   `validate()` treated `''` as "field absent"; the PATCH schema had no way to
   express nullability; `COALESCE(?, image_url)` kept the old value. Added an
   explicit `nullable` rule, `nullable: true` on `imageUrl`, and an explicit
   `hasOwnProperty` branch in `updateProduct`.

5. **No-size products leaked a fake size.** The detail endpoint returned
   `sizes: ["One Size"]` while the list endpoint returned `[]`, so the modal
   would show a one-option size picker. Detail now matches the list contract.

6. **Misleading upload error.** A GIF produced "No file received" because
   `express.raw` only buffers three content types. Now names the real cause.

7. **Setup endpoint probed before authenticating.** Field validation ran before
   the token check, so an unauthenticated caller could probe the validator.
   Token gate now runs first (403, not 422).

8. **Notification panel was badly broken.** It grew to **1607px** with 20 items
   while `overflow: hidden` clipped the overflow — the oldest notifications were
   simply unreachable. Rebuilt as a fixed 380×520 frame with a scrolling body.
   On mobile the right-anchored menu hung **116px off the left edge**; it is now
   pinned to the viewport below 720px.

9. **"Mark all read" silently did nothing.** `document.addEventListener('click',
   closeAllMenus)` tore the whole menu out of the DOM on the same click, before
   the handler's `await` resolved. Clicks inside a menu are now exempt and the
   handler captures its nodes before awaiting.

10. **The unread badge never cleared.** `refreshNotificationBadge` only wrote the
    badge when the count was non-zero, so a stale "20" stayed on the bell after
    everything was read.

11. **Topology connectors detached and orphans faked a hierarchy.** Connectors
    were CSS pseudo-elements that drifted from the boxes they joined. They are
    now SVG paths computed from the measured rectangles of both endpoints
    (verified: 14/14 connectors land exactly on a node edge, 0 misaligned).
    Devices with no uplink were being stacked *under an unrelated node*, which
    read as a parent-child relationship that did not exist in the data — they
    now appear in a separate "Unlinked devices" panel. The seed was also missing
    3 uplinks; added.

12. **Test suites were not idempotent.** Cart leftovers and a never-deleted test
   organization made repeated runs fail. Both suites now reset state.

13. **Organization management was open to regular admins.** The routes had no
    `superOnly` guard, `/admin/organizations` was marked `requiresAdmin` on the
    client, and the sidebar showed it to everyone. A regular admin could create,
    edit and re-scope organizations — the one thing that should be reserved for
    the top tier. Fixed in all three layers (routes, `bootstrap.js`, `layouts.js`)
    and asserted in `tests/api.test.js` and `tests/migration.test.js`.
    *Why the tests missed it:* the suite used the super admin's token for those
    calls, so a missing guard was invisible. Probing every role against every
    admin group with `curl` is what caught it.

14. **Tightening #13 broke two core admin workflows.** Reading the organization
    list is public (`GET /api/organizations`), but the product form and the
    orders filter were fetching `/admin/organizations` for their dropdowns — so
    a regular admin got a **403 and an empty dropdown**, and could no longer
    create a product. Both now read the public list. Found only because
    `tests/interaction.test.mjs` actually drove the "add product" form; the
    API tests all passed while the UI was broken.

15. **`/admin/users` had no client guard.** The route was `requiresAdmin`, so a
    regular admin could open the user-management page and see a bare shell of
    403s. Now `requiresSuperAdmin`, matching the sidebar and the server.

16. **Login had no rate limiting.** Nothing stopped an unlimited password
    guessing loop. Added `server/middleware/rateLimit.js`: 8 failures per 15
    minutes per IP, `429` with `Retry-After`, failures-only counting so a shared
    campus NAT does not lock out a whole lab. Verified: 8×401 then 429.

17. **The dashboard's onboarding banner linked regular admins to a page they
    cannot open.** For a non-super-admin the "Add an organization" button is now
    omitted rather than leading to a redirect.

18. **`qa-image.mjs` depended on a manual database edit** that any reseed wiped,
    so it failed for reasons unrelated to the code. It now sets up and restores
    its own fixture.

19. **The API suite would eventually fail on an empty shelf.** It picked the
    fattest hoodie variant, but repeated checkout runs drain stock; it now
    restocks before the checkout section and is stable across repeated runs.

20. **Every test suite hardcoded `localhost:3000`.** Twenty-nine files could only
    run against a server on that exact port, so verifying the unzipped deliverable
    (which had to run on a spare port) was silently hitting the *original* server
    and passing for the wrong reason. All suites now read `BASE_URL` with the old
    value as the default. Proven with a negative control: pointing a suite at a
    dead port makes it fail, which is what a real check should do.

21. **The three notification suites depended on work done by hand.** They assumed
    Jamie had a specific set of notifications, so `notif-markall.mjs` skipped when
    nothing was unread and `notif-empty.mjs` crashed when something was. A green
    run proved nothing. They now share `tests/notif-fixture.mjs`, which provisions
    exactly the rows each check needs and restores the original set afterwards.
    *Two further mistakes were made writing that helper, both caught by checking
    the row count rather than the test score:* restoring with the captured `id`
    violated the UNIQUE constraint and silently lost every row, and restoring
    without clearing first appended a fixture set on each run (14 → 28 → 36 rows).
    Restore is now "delete the user's rows, then reinsert the snapshot", and the
    count is verified stable at 0 across three consecutive rounds.

22. **Doc counts had drifted from reality.** Verifying against a freshly seeded
    database showed the seed creates **17 users** (1/9/7), **32 variants** and
    **97 orders** — the docs claimed 34 users, 46 variants and 111 orders. All
    corrected. Lesson recorded: recount from a clean seed, never carry a number
    forward from an earlier draft.

---

## Follow-up work (after the ten requirements)

**Login role selector.** Replaced the three bare buttons with a segmented
control: light track, equal thirds, blue thumb that slides from the measured
geometry of the selected option, icon + label per role (shield / building /
graduation cap).

Geometry was taken from the supplied reference by measuring the raw pixels
rather than eyeballing it:

| | reference (43px track) | built |
|---|---|---|
| pill height / track | 0.744 | 0.742 |
| pill width / cell | 0.915 | 0.913 |
| pill inset in cell | ~6px | 5px |
| track corner arc | 0.21 × height | 10px @ 38px |
| pill corner arc | 0.125 × height | 5px |
| track fill | `#F1F4F9` | `#f1f4f9` |
| inactive ink | `#666F7C` | `#666f7c` |

The reference has a Staff column; CICS Connect keeps three roles as specified.

Highlights:

- The thumb is positioned in JS, not by `%` widths, so unequal labels
  ("Superadmin" vs "Admin") still line up exactly.
- The control changes wording only. Verified by logging a student in while the
  Superadmin tab was selected: they land in the student area and all six admin
  endpoint groups return 403.
- Labels are never truncated. Below 460px the type scales down; below 375px the
  icons drop so the words still fit. Swept across 29 viewport widths from 320 to
  1440 — no clipping, no horizontal scroll, cells stay equal.
- Full tablist keyboard behaviour (arrows, Home/End, roving tabindex), a clear
  focus ring, and `prefers-reduced-motion` support.

**The redesign appeared not to ship.** The selector was in the files and served
correctly — `document.querySelectorAll('.role-tab').length` was 0 on the live
page — but the browser kept showing the old unstyled buttons. Cause: the app
ships unbundled, so `app.css` and `pages/auth.js` keep the same filenames between
changes; with `Cache-Control: public, max-age=0` a browser could hold the old
copies and never notice. Fixed properly rather than by asking for a hard reload:

- `server/app.js` sends `no-cache, must-revalidate` on static assets.
- `server/utils/assetVersion.js` hashes every client asset at boot and the server
  injects `?v=<hash>` into `index.html` as it serves it, so the token cannot
  drift from the files the way a hand-maintained version string does.
- `client/index.html` is now served through that injector for both `/` and the
  SPA fallback.

*Mistake made while doing this:* the first version called `readFileSync` without
importing it, so `/login` returned `500 index.html is missing`. Caught by curling
the page instead of assuming the refactor worked.

Bugs found while building it: the global `svg:not([width])` rule forced the icons
to 16px and truncated "Superadmin"; the thumb's `left: 4px` double-counted the
track padding and pushed it past the right edge; dropping the icons at mobile
widths kept the labels intact but produced unequal cells, so the type now scales
instead; and the thumb was positioned from the *border* box while living inside
the border, which put it 1px left of centre with lopsided 6/4 insets. That last
one was caught only by asserting symmetry, not by looking at it — a 1px offset is
invisible in a screenshot.

## Key design decisions recorded

- **Catalog "Add to Cart" no longer silently picks a variant.** It opens a
  picker with image, name, price, in-stock sizes only, stock, quantity capped at
  stock, and a live subtotal. Cancel/confirm, CORS-safe, no new dependencies.
- **Two sizes of one product = two cart lines** (cart is keyed on `variant_id`);
  re-adding the same size merges quantity instead of duplicating.
- **Uploads send raw bytes via XHR**, not multipart — avoids a parser dependency
  and gives a real progress event. The server sniffs magic bytes and ignores the
  declared content type.
- **`image_url` stores only the public URL.** The service-role key stays server
  side and is never sent to the browser.

---

## Commands used for verification

```powershell
# local
npm install
node database/seed.js
node server/index.js
node tests/api.test.js
node tests/migration.test.js

# brand-new instance (needs PostgreSQL reachable)
$env:PGPASSWORD="postgres"
node tests/setup.test.js
```

Remaining: the final report and rebuilding the delivery zip. Everything else in
the phase table is complete and verified by a real run.
