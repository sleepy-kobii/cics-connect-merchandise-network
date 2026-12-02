# Supabase Storage — Staging Verification Procedure

**Status of the live run: NOT PERFORMED.** No non-production Supabase project exists in this
workspace and no staging credentials were provided, so the real upload path has **not** been
exercised against Supabase Storage. Everything that can be verified without a project has been
(see §4). This document is the procedure to close that gap **without touching production**.

---

## 1. Why staging

Product images are the only part of the application that leaves the database: `POST
/api/admin/product-images` receives the raw image, validates it (`server/services/storage.service.js`)
and uploads it to Supabase Storage with the **service-role key**. The key bypasses row-level
security. Testing that path against the production project would (a) write test objects into the
production bucket and (b) use the production service key on a developer machine. Neither is
acceptable, so the verification runs against a separate project and bucket.

## 2. One-time setup (owner, ~10 minutes, Supabase dashboard)

1. **Create a separate project** (Supabase dashboard → *New project*), e.g. `cics-connect-staging`.
   Free tier is enough. Note the project reference (the `<ref>` in `https://<ref>.supabase.co`).
   It must **not** be the production project.
2. **Create a separate bucket**: *Storage → New bucket* → name `product-images-staging` →
   **Public** = on (the application renders the public URL; a private bucket would 400 on every
   image). Upload limit: 5 MB (the app enforces 4.5 MB itself).
3. **Create a dedicated key** for staging: *Project Settings → API Keys → Generate new key*
   (`secret` type, name `staging_storage_test`). Use this key — never copy the production key.
4. Keep the production project reference handy for the guard below.

Do **not** point the production Vercel project at this project. Nothing here changes Vercel.

## 3. Run the staging verification

```bash
export STAGING_SUPABASE_URL="https://<staging-ref>.supabase.co"
export STAGING_SUPABASE_SERVICE_ROLE_KEY="<staging secret key>"
export STAGING_STORAGE_BUCKET="product-images-staging"
export STAGING_CONFIRM="this-is-not-production"
export PRODUCTION_SUPABASE_PROJECT_REF="<production-ref>"     # recommended extra guard

npm run test:storage:staging
```

`tests/staging/storage-staging.mjs` loads the application's **real** storage service with these
values and runs:

| # | Check | Expected |
|---|---|---|
| 1 | Upload policy | 4.5 MB cap; formats jpg/png/webp |
| 2 | Magic-byte validation (local) | real PNG/JPEG/WebP accepted with the right extension; a script declared `image/png` → 422; a PNG declared `image/jpeg` → 422; empty → 422; > 4.5 MB → 422; truncated → 422 |
| 3 | Authorization | an upload with **no** key is refused by Storage (4xx) |
| 4 | UUID naming | object key is `<uuid>.<ext>` — the client filename cannot influence the path |
| 5 | Upload + retrieval | public URL returns 200, `image/png`, byte-identical content |
| 6 | Replacement / removal | `deleteProductImage` removes the first object (URL then 404/400), the replacement is served; foreign URLs and other buckets are ignored |
| 7 | Cleanup | every object created by the run is deleted; the bucket listing shows none left |

Exit codes: `0` all passed · `1` a check failed · `2` **not performed** (a precondition is
missing or a guard refused: wrong host, bucket name without "staging"/"test", missing
confirmation phrase, or the URL matches `PRODUCTION_SUPABASE_PROJECT_REF`).

## 4. What has been verified locally without a project

`node tests/staging/storage-staging.mjs` with no credentials runs checks 1–2 only and exits `2`
(network section **not performed**). Result on this branch: 11 passed, 0 failed locally. Also
covered without Storage: `tests/storage.test.js` (3 checks — the upload route's object-API stub
path), `tests/management.test.js` (503 `IMAGE_STORAGE_UNCONFIGURED` when unconfigured), and the
`tests/rls.test.js` static review that the service key is referenced only by the storage service
and never by the database layer or any client file.

## 5. Optional: the full HTTP path against staging

To exercise the browser → `POST /api/admin/product-images` → Storage chain end to end, run a
**local** server that is configured with the staging project (not production):

```bash
# local SQLite server, staging Storage — never the production DATABASE_URL
env -u DATABASE_URL \
  SUPABASE_URL="$STAGING_SUPABASE_URL" \
  SUPABASE_SERVICE_ROLE_KEY="$STAGING_SUPABASE_SERVICE_ROLE_KEY" \
  SUPABASE_STORAGE_BUCKET="$STAGING_STORAGE_BUCKET" \
  DB_PATH=/tmp/cics-staging.db PORT=3120 node -r dotenv/config server/index.js
```

then `npm run seed` into `/tmp/cics-staging.db` (`DB_PATH=/tmp/cics-staging.db node database/seed.js --fresh`)
and `BASE_URL=http://localhost:3120 node tests/browser/qa-upload.mjs` — it signs in as an
administrator, uploads a real image through the product form, replaces it, removes it, and
archives the test product. Afterwards delete the bucket objects (the suite removes what it
uploaded) and the `/tmp` database.

## 6. Cleanup

* The script deletes every object it created, also on failure.
* When staging is no longer needed: *Storage → delete bucket*, *Project Settings → Delete project*.
* Never commit `.env` files with staging keys; export them in the shell only.

## 7. Production after staging passes

Production needs no new configuration: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and
`SUPABASE_STORAGE_BUCKET=product-images` are already set in Vercel (see `DEPLOYMENT.md`). After a
production deployment, perform **one** manual upload of a real product image through the admin UI
and remove it again — this is the only production write the storage path needs, and it is done by
the owner, not by this procedure.
