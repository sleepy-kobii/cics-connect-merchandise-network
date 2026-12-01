const BASE = process.env.BASE_URL || 'http://localhost:3000';
const tok = async () => (await (await fetch(`${BASE}/api/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ identifier: 'jamie.mendoza@cics.edu.ph', password: 'CicsConnect2024!', expectedRole: 'student' }),
})).json()).data.token;
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const get = async (p, t) => (await fetch(`${BASE}${p}`, { headers: auth(t) })).json();
const post = async (p, t, b) => {
  const r = await fetch(`${BASE}${p}`, { method: 'POST', headers: { ...auth(t), 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
  return { status: r.status, json: await r.json().catch(() => null) };
};

let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)); };

const t = await tok();
// clean slate
for (const item of (await get('/api/cart', t)).data.items) {
  await fetch(`${BASE}/api/cart/items/${item.id}`, { method: 'DELETE', headers: auth(t) });
}

// --- requirement: a product WITHOUT sizes must work -----------------------
const nosize = (await get('/api/products/official-id-lace')).data;
check('no-size product reports empty sizes array', nosize.sizes.length === 0, JSON.stringify(nosize.sizes));
check('no-size product still has a variant', nosize.variants.length > 0, `${nosize.variants.length} variants`);
const nv = nosize.variants.find((v) => v.stock > 0);
check('no-size variant is in stock', Boolean(nv), JSON.stringify(nosize.variants.map(v => v.stock)));
const addNoSize = await post('/api/cart/items', t, { variantId: nv.id, quantity: 2 });
check('add sizes-less product to cart (200)', addNoSize.status === 200, `status=${addNoSize.status}`);

// --- requirement: same product, different size = separate lines -----------
const sized = (await get('/api/products/organization-t-shirt')).data;
const bySize = {};
for (const v of sized.variants) if (v.stock > 0 && !bySize[v.size]) bySize[v.size] = v;
const sizeNames = Object.keys(bySize);
check('sized product offers 2+ in-stock sizes', sizeNames.length >= 2, sizeNames.join(','));
const a = await post('/api/cart/items', t, { variantId: bySize[sizeNames[0]].id, quantity: 1 });
const b = await post('/api/cart/items', t, { variantId: bySize[sizeNames[1]].id, quantity: 1 });
check('add size A (200)', a.status === 200, `status=${a.status}`);
check('add size B (200)', b.status === 200, `status=${b.status}`);

const cart = (await get('/api/cart', t)).data;
const shirtLines = cart.items.filter((i) => i.slug === 'organization-t-shirt');
check('two sizes create two cart lines', shirtLines.length === 2, `${shirtLines.length} lines`);
check('the two lines have different sizes',
  new Set(shirtLines.map((i) => i.size)).size === 2, shirtLines.map(i => i.size).join(','));

// adding the same variant again must merge, not duplicate
const again = await post('/api/cart/items', t, { variantId: bySize[sizeNames[0]].id, quantity: 1 });
const cart2 = (await get('/api/cart', t)).data;
const shirtLines2 = cart2.items.filter((i) => i.slug === 'organization-t-shirt');
check('re-adding the same size merges into one line', shirtLines2.length === 2, `${shirtLines2.length} lines`);
const merged = shirtLines2.find((i) => i.size === sizeNames[0]);
check('merged line quantity went 1 -> 2', merged?.quantity === 2, `qty=${merged?.quantity}`);

// --- stock cap enforced server-side ---------------------------------------
const tiny = sized.variants.slice().sort((x, y) => x.stock - y.stock)[0];
const over = await post('/api/cart/items', t, { variantId: tiny.id, quantity: 999 });
check('over-stock quantity rejected (409 or 422)', [409, 422].includes(over.status), `status=${over.status}`);

// line totals & subtotal arithmetic
const sum = cart2.items.reduce((s, i) => s + i.unitPrice * i.quantity, 0);
check('cart subtotal equals sum of line totals', Math.abs(sum - cart2.subtotal) < 0.01, `${sum} vs ${cart2.subtotal}`);
check('no-size line keeps its own label', cart2.items.some((i) => i.size === 'One Size'), cart2.items.map(i=>i.size).join(','));

// cleanup
for (const item of (await get('/api/cart', t)).data.items) {
  await fetch(`${BASE}/api/cart/items/${item.id}`, { method: 'DELETE', headers: auth(t) });
}
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
