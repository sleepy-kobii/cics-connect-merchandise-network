import { api } from '../api.js';
import { esc } from '../dom.js';
import { openQuickAdd } from './quick-add.js';
import { productCard } from './product-card.js';

/*
 * "Recommended merchandise" on the checkout page.
 *
 * One section per organization. Nothing here is hardcoded beyond the display
 * ORDER of the four organizations named in the brief: the organizations, their
 * names, colours and products all come from the database through the public
 * catalog endpoints, which already exclude unavailable products and inactive
 * organizations. A product is only ever listed under its own organization, and
 * sections without eligible products are not rendered.
 */
const PREFERRED_ORDER = ['JPCS', 'INTESS', 'ACCESS', 'SC'];
const MAX_PER_ORG = 8;

export async function renderRecommended(container, { onAdded } = {}) {
  if (!container) return;
  container.innerHTML = '<div class="loading-block"><div class="spinner"></div><span>Loading recommendations…</span></div>';

  let orgs;
  let products;
  try {
    // Paginated endpoints resolve to { data, meta }; take the rows.
    const [orgList, productList] = await Promise.all([
      api.get('/organizations'),
      api.get('/products?limit=100&availability=in_stock&sort=featured'),
    ]);
    orgs = Array.isArray(orgList) ? orgList : orgList?.data ?? [];
    products = Array.isArray(productList) ? productList : productList?.data ?? [];
  } catch (err) {
    container.innerHTML = `<div class="tiny muted">Recommendations are unavailable right now. ${esc(err.message)}</div>`;
    return;
  }

  const orgByCode = new Map(orgs.map((o) => [o.code, o]));
  const groups = new Map();
  for (const product of products) {
    const code = product.organization?.code;
    const org = orgByCode.get(code);
    // Only products whose organization is registered AND active are shown.
    if (!org || (org.status && org.status !== 'active')) continue;
    if (!groups.has(code)) groups.set(code, { org, products: [] });
    groups.get(code).products.push(product);
  }

  const codes = [...groups.keys()].sort((a, b) => {
    const ia = PREFERRED_ORDER.indexOf(a);
    const ib = PREFERRED_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });

  if (!codes.length) {
    container.innerHTML = '<div class="tiny muted" style="padding:8px 0">No other merchandise is available right now.</div>';
    return;
  }

  container.innerHTML = codes.map((code) => {
    const { org, products: list } = groups.get(code);
    return `
      <section class="rec-section" data-org="${esc(code)}" aria-label="${esc(org.name)} merchandise">
        <div class="rec-section__head">
          <div class="rec-section__title">
            <span class="rec-section__dot" style="background:${esc(org.accentColor || '#2563EB')}"></span>
            <span class="rec-section__name">${esc(org.name)}</span>
            <span class="tiny muted">${esc(code)} · ${list.length} available</span>
          </div>
          <a class="link-btn rec-section__all" href="/catalog?org=${encodeURIComponent(code)}" data-link>View all ${iconArrow()}</a>
        </div>
        <div class="rec-section__row">
          ${list.slice(0, MAX_PER_ORG).map((p) => productCard(p, { hideOrg: true })).join('')}
        </div>
      </section>`;
  }).join('');

  // Add to Cart — reuses the quick-add modal, which requires variant selection.
  container.querySelectorAll('[data-add]:not([disabled])').forEach((button) => {
    button.addEventListener('click', () => {
      const section = button.closest('[data-org]');
      const code = section?.dataset.org;
      const product = groups.get(code)?.products.find((p) => p.id === Number(button.dataset.add));
      if (!product) return;
      openQuickAdd(product, { onAdded });
    });
  });
}

function iconArrow() {
  return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>';
}
