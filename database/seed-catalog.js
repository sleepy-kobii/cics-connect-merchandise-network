#!/usr/bin/env node
// Production-safe catalogue initialisation.
//
//   npm run seed:catalog                                  # local SQLite
//   DATABASE_URL=postgres://... npm run seed:catalog      # Supabase / any PostgreSQL
//   NODE_ENV=production DATABASE_URL=... npm run seed:catalog -- --confirm-production
//
// Installs ONLY the merchandise catalogue: the four student organisations,
// their products, the products' variants (option rows with initial stock) and
// the bundled image references. Nothing else is written — no user accounts, no
// orders, carts, sessions, notifications, activity logs, incidents or network
// inventory. Those belong to the demo dataset (database/seed.js), which is a
// separate programme that must never be pointed at production.
//
// Guarantees, all of which are covered by tests/catalog-seed.test.js:
//
//   * additive  — a record is inserted only when nothing with its natural key
//                 exists (organisations by `code`, products by `slug`). Every
//                 existing row is left exactly as it is: names, descriptions,
//                 prices, images and stock are never updated or overwritten.
//   * idempotent— running it twice creates no duplicates and changes nothing.
//   * bounded   — variants and images are written only for products THIS run
//                 created. Option rows an administrator added, renamed,
//                 re-stocked or deleted are never touched or re-created.
//   * safe      — refuses NODE_ENV=production without --confirm-production,
//                 refuses to run when the schema is not installed yet, and
//                 never opens the development demo seed.
//
// It is a separate step from schema migration (npm run db:migrate) on purpose:
// migration changes structure, this changes content. Run it once after the
// first migration; later deployments do not need it and nothing here runs on
// boot, so a redeploy can never reset stock or resurrect archived products.

import { config } from '../server/config/env.js';
import { initDatabase, db, closeDatabase } from '../server/db/index.js';
import { CATALOG, ORGANIZATIONS } from './catalog.js';

const CONFIRM_PRODUCTION = process.argv.includes('--confirm-production');
const DRY_RUN = process.argv.includes('--dry-run');

function fail(message) {
  console.error(`\nCatalogue seed refused: ${message}\n`);
  process.exit(1);
}

// --- Guards -----------------------------------------------------------------

if (config.isProduction && !CONFIRM_PRODUCTION) {
  fail(
    'NODE_ENV=production. This writes to a live database, so it must be an '
    + 'explicit decision. Re-run with --confirm-production once you have '
    + 'confirmed DATABASE_URL points at the intended database and a backup exists.',
  );
}

// `--force` and `--fresh` are the demo seed's destructive switches. Accepting
// them here would suggest they do something; they must never be part of a
// catalogue deployment, so refuse rather than silently ignore.
for (const flag of ['--force', '--fresh', '--catalog-only']) {
  if (process.argv.includes(flag)) {
    fail(
      `${flag} belongs to the demo seed (database/seed.js) and is not accepted here. `
      + 'The catalogue seed is always additive and needs no override flag.',
    );
  }
}

if (!config.databaseUrl && config.isVercel) {
  fail('DATABASE_URL is not set; the Vercel filesystem is not persistent.');
}

if (!config.databaseUrl && config.isProduction) {
  fail('DATABASE_URL is required in production.');
}

// --- Helpers ------------------------------------------------------------------

function log(...args) {
  console.log(...args);
}

/** Natural key -> id for every organisation currently in the database. */
async function loadOrganizations(t) {
  const rows = await t.all(`SELECT id, code FROM organizations`, []);
  return new Map(rows.map((r) => [String(r.code).toUpperCase(), r.id]));
}

/** Natural key -> id for every product currently in the database. */
async function loadProducts(t) {
  const rows = await t.all(`SELECT id, slug FROM products`, []);
  return new Map(rows.map((r) => [String(r.slug), r.id]));
}

/** Every SKU currently in the database, across all products. */
async function loadSkus(t) {
  const rows = await t.all(`SELECT sku FROM product_variants`, []);
  return new Set(rows.map((r) => String(r.sku).toUpperCase()));
}

/** Variant SKU exactly as the demo seed and the admin UI's convention build it. */
function skuFor(slug, size, color) {
  return `${slug}-${size}-${color}`.toUpperCase().replace(/\s+/g, '-');
}

/** Image path stored on products; served from client/assets/products/<slug>.svg. */
function imageUrlFor(slug) {
  return `assets/products/${slug}.svg`;
}

// --- The seed itself ------------------------------------------------------------

async function seedCatalogue(t) {
  const summary = {
    organizations: { created: [], skipped: [] },
    products: { created: [], skipped: [] },
    variantsCreated: 0,
    imagesCreated: 0,
  };

  // 1. Organisations: only missing codes. Existing rows — including their
  //    status, names, descriptions and colours — are never modified.
  const orgs = await loadOrganizations(t);
  const orgIdByCode = new Map(orgs);
  for (const [code, name, description, category, accent] of ORGANIZATIONS) {
    const key = String(code).toUpperCase();
    if (orgs.has(key)) {
      summary.organizations.skipped.push(code);
      continue;
    }
    await t.run(
      `INSERT INTO organizations (code, name, description, category, accent_color, status)
       VALUES (?, ?, ?, ?, ?, 'active')`,
      [code, name, description, category, accent],
    );
    const row = await t.get(`SELECT id FROM organizations WHERE code = ?`, [code]);
    orgIdByCode.set(key, row.id);
    orgs.set(key, row.id);
    summary.organizations.created.push(code);
  }

  // 2. Products: only missing slugs, and only when the organisation exists.
  const products = await loadProducts(t);
  const skus = await loadSkus(t);
  for (const [orgCode, name, slug, description, category, price, variants] of CATALOG) {
    if (products.has(slug)) {
      summary.products.skipped.push(slug);
      continue;
    }
    const orgId = orgIdByCode.get(String(orgCode).toUpperCase());
    if (!orgId) {
      // An organisation with this code is neither in the database nor in the
      // bundled list; cannot attach the product, so leave it out rather than
      // guess. (Not reachable with the bundled data, but keeps the invariant.)
      summary.products.skipped.push(`${slug} (organisation ${orgCode} missing)`);
      continue;
    }
    await t.run(
      `INSERT INTO products (organization_id, name, slug, description, category, base_price, image_url, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active')`,
      [orgId, name, slug, description, category, price, imageUrlFor(slug)],
    );
    const row = await t.get(`SELECT id FROM products WHERE slug = ?`, [slug]);
    const productId = row.id;
    products.set(slug, productId);

    // 3. Variants only for the product just created. Size and colour are the
    //    two option dimensions (option_type/option_value stay NULL, exactly
    //    like the bundled catalogue in catalog.js and the rows the demo data
    //    and browser suites rely on; the client's pickers read size/color for
    //    such rows). The SKU set guards UNIQUE(sku) in case an administrator
    //    already owns a product using one of these SKUs.
    for (const [size, color, stock] of variants) {
      const sku = skuFor(slug, size, color);
      if (skus.has(sku)) continue;
      await t.run(
        `INSERT INTO product_variants
           (product_id, size, color, sku, stock_qty, low_stock_threshold)
         VALUES (?, ?, ?, ?, ?, 10)`,
        [productId, size, color, sku, stock],
      );
      skus.add(sku);
      summary.variantsCreated += 1;
    }

    // 4. One bundled image reference per product (served from client/assets).
    await t.run(
      `INSERT INTO product_images (product_id, image_url, sort_order) VALUES (?, ?, 0)`,
      [productId, imageUrlFor(slug)],
    );
    summary.imagesCreated += 1;

    summary.products.created.push(slug);
  }

  return summary;
}

// --- Main ------------------------------------------------------------------------

async function main() {
  await initDatabase();

  const before = await db().get(
    `SELECT
       (SELECT COUNT(*) FROM organizations) AS organizations,
       (SELECT COUNT(*) FROM products) AS products,
       (SELECT COUNT(*) FROM product_variants) AS variants,
       (SELECT COUNT(*) FROM users) AS users,
       (SELECT COUNT(*) FROM orders) AS orders`,
    [],
  );

  log('CICS Connect — catalogue seed (additive, no demo data)');
  log(`  dialect        : ${config.databaseUrl ? 'postgres' : 'sqlite'}`);
  log(`  NODE_ENV       : ${process.env.NODE_ENV || 'development'}`);
  if (DRY_RUN) log('  mode           : dry run (transaction is rolled back)');
  log('');
  // PostgreSQL returns COUNT(*) as a string; normalise for arithmetic/printing.
  const n = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Number(v)]));
  const b = n(before);
  log(`Before: ${b.organizations} organisations, ${b.products} products, `
    + `${b.variants} variants, ${b.users} users, ${b.orders} orders`);

  // A dry run executes the real plan inside the transaction and then rolls it
  // back, so the report is exactly what an apply would write.
  let summary;
  await db().tx(async (t) => {
    summary = await seedCatalogue(t);
    if (DRY_RUN) {
      // Roll back everything so a dry run leaves the database untouched.
      throw new DryRunRollback();
    }
  }).catch((err) => {
    if (!(err instanceof DryRunRollback)) throw err;
    summary.rolledBack = true;
  });

  const after = n(await db().get(
    `SELECT
       (SELECT COUNT(*) FROM organizations) AS organizations,
       (SELECT COUNT(*) FROM products) AS products,
       (SELECT COUNT(*) FROM product_variants) AS variants,
       (SELECT COUNT(*) FROM users) AS users,
       (SELECT COUNT(*) FROM orders) AS orders`,
    [],
  ));

  log('');
  log(`Organisations created : ${summary.organizations.created.length}`
    + (summary.organizations.created.length ? ` (${summary.organizations.created.join(', ')})` : ''));
  log(`Organisations kept    : ${summary.organizations.skipped.length} existing`);
  log(`Products created      : ${summary.products.created.length}`
    + (summary.products.created.length ? ` (${summary.products.created.join(', ')})` : ''));
  log(`Products kept         : ${summary.products.skipped.length} existing`);
  log(`Variants created      : ${summary.variantsCreated}`);
  log(`Images created        : ${summary.imagesCreated}`);
  log('');
  log(`After : ${after.organizations} organisations, ${after.products} products, `
    + `${after.variants} variants, ${after.users} users, ${after.orders} orders`);
  if (b.users !== after.users || b.orders !== after.orders) {
    // Cannot happen — the seed never writes those tables — but an operator
    // reading the log should never have to trust that.
    log('WARNING: user/order counts changed during the run; investigate before deploying.');
  }
  if (summary.rolledBack) {
    log('');
    log('Dry run complete — nothing was written. Re-run without --dry-run to apply.');
  } else {
    log('');
    log('No accounts, orders, carts, sessions, notifications, activity logs, '
      + 'incidents or network records were created.');
    if (after.users === 0) log('Create the first super administrator at /setup.');
  }

  await closeDatabase();
}

class DryRunRollback extends Error {
  constructor() {
    super('dry run');
    this.name = 'DryRunRollback';
  }
}

main().catch(async (err) => {
  console.error('\nCatalogue seed failed:');
  console.error(err?.message || err);
  await closeDatabase().catch(() => {});
  process.exit(1);
});
