/**
 * The sample merchandise catalogue.
 *
 * This is deliberately kept apart from the demo dataset. The products are real
 * content — organisations sell these — so a production install seeds the
 * catalogue while skipping the fake students, orders and network records.
 *
 * Two consumers, two write strategies for the same data:
 *   database/seed.js           demo dataset — insertOrganizations/insertProducts
 *                              below, plain inserts into an emptied database;
 *   database/seed-catalog.js   production install — additive and idempotent,
 *                              inserts only organisations/products that are
 *                              missing and never updates an existing row.
 *
 * Shape: [orgCode, name, slug, description, category, priceInCentavos, variants]
 * where each variant is [size, color, stock].
 */

export const CATALOG = [
  ['INTESS', 'Organization T-Shirt', 'organization-t-shirt', 'Heavyweight cotton tee with the INTESS crest. Preshrunk, 100% cotton.', 'Apparel', 35000,
    [['S', 'Navy', 18], ['M', 'Navy', 24], ['L', 'Navy', 16], ['XL', 'Navy', 6]]],
  ['ACCESS', 'Classic Polo Shirt', 'classic-polo-shirt', 'Pique polo with embroidered ACCESS patch. Breathable, campus-ready.', 'Apparel', 52000,
    [['S', 'Navy', 12], ['M', 'Navy', 20], ['L', 'Navy', 14], ['XL', 'Navy', 9]]],
  ['JPCS', 'CICS Essential Hoodie', 'cics-essential-hoodie', 'A mid-weight everyday hoodie with a soft brushed interior, durable ribbed cuffs, and an embroidered JPCS crest on the chest.', 'Apparel', 78000,
    [['S', 'Charcoal', 4], ['M', 'Charcoal', 7], ['L', 'Charcoal', 3], ['XL', 'Charcoal', 2],
     ['M', 'Navy', 6], ['L', 'Navy', 5], ['M', 'Heather', 4]]],
  ['SC', 'Official ID Lace', 'official-id-lace', 'Woven lanyard with safety breakaway clasp and metal hook. Includes card holder.', 'Accessories', 12000,
    [['One Size', 'Blue', 42]]],
  ['SC', 'Campus Tote Bag', 'campus-tote-bag', 'Heavy canvas tote with reinforced handles. Fits a 15-inch laptop.', 'Accessories', 28000,
    [['One Size', 'Natural', 0]]],
  ['JPCS', 'Circuit Club Cap', 'circuit-club-cap', 'Structured six-panel cap with embroidered emblem and adjustable strap.', 'Headwear', 26000,
    [['One Size', 'Navy', 11]]],
  ['INTESS', 'Developer Sticker Pack', 'developer-sticker-pack', 'Waterproof vinyl stickers featuring languages, tools, and community logos.', 'Accessories', 5000,
    [['One Size', 'Assorted', 120]]],
  ['SC', 'CICS Varsity Jacket', 'cics-varsity-jacket', 'Wool-body varsity jacket with leather sleeves and chenille lettering.', 'Apparel', 125000,
    [['M', 'Navy', 3], ['L', 'Navy', 4]]],
  ['ACCESS', 'Organization T-Shirt (Access)', 'access-organization-t-shirt', 'Soft cotton tee with the ACCESS wordmark across the chest.', 'Apparel', 34000,
    [['S', 'White', 15], ['M', 'White', 22], ['L', 'White', 18], ['XL', 'White', 8]]],
  ['JPCS', 'CICS Polo Shirt', 'cics-polo-shirt', 'Lightweight drifit polo for org events and competitions.', 'Apparel', 48000,
    [['M', 'Blue', 16], ['L', 'Blue', 11], ['XL', 'Blue', 7]]],
  ['INTESS', 'CICS Sublimated Shirt', 'cics-sublimated-shirt', 'Full sublimation jersey with the official CICS print.', 'Apparel', 62000,
    [['S', 'Blue', 9], ['M', 'Blue', 14], ['L', 'Blue', 10]]],
  ['SC', 'CICS Lanyard (Blue)', 'cics-lanyard-blue', 'Woven blue lanyard with the CICS logo and safety clasp.', 'Accessories', 11000,
    [['One Size', 'Blue', 55]]],
];

/** The four student organisations every install starts with. */
export const ORGANIZATIONS = [
  ['INTESS', 'INTESS', 'Integrated Technology Students Society', 'Student Organization', '#2563EB'],
  ['ACCESS', 'ACCESS', 'Association of Computer Science Students', 'Course Organization', '#0D9488'],
  ['JPCS', 'JPCS', 'Junior Philippine Computer Society', 'Student Organization', '#7C3AED'],
  ['SC', 'SC', 'CICS Student Council', 'Council', '#B45309'],
];

/** Inserts the four organisations. Returns a map of code -> id. */
export async function insertOrganizations(t) {
  const orgStmt = `INSERT INTO organizations (code, name, description, category, accent_color, status)
     VALUES (?, ?, ?, ?, ?, 'active')`;
  for (const row of ORGANIZATIONS) await t.run(orgStmt, row);

  return Object.fromEntries(
    (await t.all('SELECT id, code FROM organizations', [])).map((o) => [o.code, o.id]),
  );
}

/**
 * Writes the merchandise catalogue, its variants and image rows inside an
 * existing transaction. Returns a map of slug -> product id.
 */
export async function insertProducts(t, org) {
  const productStmt = `INSERT INTO products (organization_id, name, slug, description, category, base_price, image_url)
     VALUES (?,?,?,?,?,?,?)`;
  const variantStmt = `INSERT INTO product_variants (product_id, size, color, sku, stock_qty, low_stock_threshold)
     VALUES (?,?,?,?,?,?)`;
  const productIds = {};

  for (const [orgCode, name, slug, description, category, price, variants] of CATALOG) {
    await t.run(productStmt, [org[orgCode], name, slug, description, category, price, `assets/products/${slug}.svg`]);
    const pid = (await t.get('SELECT id FROM products WHERE slug = ?', [slug])).id;
    productIds[slug] = pid;
    for (const [size, color, stock] of variants) {
      await t.run(variantStmt, [pid, size, color, `${slug}-${size}-${color}`.toUpperCase().replace(/\s+/g, '-'), stock, 10]);
    }
    await t.run('INSERT INTO product_images (product_id, image_url, sort_order) VALUES (?,?,0)', [pid, `assets/products/${slug}.svg`]);
  }

  return { productIds };
}
