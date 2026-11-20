import { api } from '../api.js';
import { esc, fmtMoney, fmtDate, iconSvg, skeletonCards, skeletonKpis, errorBlock, mediaMarkup, emptyState } from '../dom.js';
import { studentLayout, wireLayoutEvents, refreshCartBadge } from '../layouts.js';
import { openQuickAdd } from '../components/quick-add.js';

function greeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

const STATUS_META = {
  processing: { label: 'Processing', icon: 'clock', color: 'var(--blue-600)' },
  ready_for_pickup: { label: 'Ready for pickup', icon: 'box', color: 'var(--amber-600)' },
  completed: { label: 'Completed', icon: 'checkCircle', color: 'var(--green-600)' },
  cancelled: { label: 'Cancelled', icon: 'alert', color: 'var(--text-500)' },
};

function productCard(product) {
  const outOfStock = product.stockStatus === 'out_of_stock';
  return `<article class="product-card">
    <a href="/product/${esc(product.slug)}" data-link class="product-card__media">
      ${mediaMarkup(product)}
    </a>
    <div class="product-card__body">
      <span class="product-card__org">${esc(product.organization.code)}</span>
      <a class="product-card__name" href="/product/${esc(product.slug)}" data-link>${esc(product.name)}</a>
      <div class="product-card__price">${fmtMoney(product.price)}</div>
      <div class="product-card__meta">
        <div class="product-card__sizes">
          ${(product.sizes.length ? product.sizes : ['One size']).slice(0, 4).map((s) => `<span class="size-chip">${esc(s)}</span>`).join('')}
        </div>
        <span class="badge ${product.stockStatus === 'in_stock' ? 'badge--green' : product.stockStatus === 'low_stock' ? 'badge--amber' : 'badge--gray'}">
          ${product.stockStatus === 'in_stock' ? 'In stock' : product.stockStatus === 'low_stock' ? `Low · ${product.stock}` : 'Out of stock'}
        </span>
      </div>
      <button class="btn btn--primary btn--sm btn--block product-card__cta" data-add="${product.id}"
        ${outOfStock ? 'disabled' : ''}>
        ${outOfStock ? 'Out of stock' : 'Add to Cart'}
      </button>
    </div>
  </article>`;
}

export async function homePage({ outlet }) {
  outlet.innerHTML = studentLayout(`
    <div class="container page">
      <div id="home-hero">${skeletonKpis(1)}</div>
      <div class="section-head"><h2>Shop by organization</h2></div>
      <div id="home-orgs"><div class="org-grid">${'<div class="skeleton" style="height:62px"></div>'.repeat(4)}</div></div>
      <div class="section-head"><h2>Featured merchandise</h2>
        <a class="link-btn" href="/catalog" data-link>View catalog</a></div>
      <div id="home-featured">${skeletonCards(5)}</div>
      <div class="section-head"><h2>Order status summary</h2>
        <a class="link-btn" href="/orders" data-link>My orders</a></div>
      <div id="home-summary">${skeletonKpis(4)}</div>
    </div>
  `);
  wireLayoutEvents(outlet);

  const [homeResult, orgsResult] = await Promise.allSettled([
    api.get('/home'),
    api.get('/organizations'),
  ]);

  if (homeResult.status === 'rejected') {
    outlet.querySelector('#home-hero').innerHTML = errorBlock(homeResult.reason.message);
    return;
  }

  const home = homeResult.value;
  const orgs = orgsResult.status === 'fulfilled' ? orgsResult.value : [];

  // ---- Hero
  outlet.querySelector('#home-hero').innerHTML = `
    <section class="hero">
      <div class="hero__text">
        <span class="hero__eyebrow">${iconSvg('bolt')} CICS Connect</span>
        <h1>${greeting()}, ${esc(home.firstName)}.</h1>
        <p class="hero__sub">Browse official CICS organization merchandise and track every order from checkout to campus pickup.</p>
        <div class="hero__actions">
          <a class="btn btn--primary" href="/catalog" data-link>${iconSvg('cart')} Browse Catalog</a>
          <a class="btn btn--ghost" href="/orders" data-link>${iconSvg('truck')} Track Orders</a>
        </div>
      </div>
      <div class="hero__order">
        ${home.activeOrder ? `
          <div class="hero__order-label">Active order</div>
          <div class="hero__order-code">${esc(home.activeOrder.orderCode)}</div>
          <div class="hero__order-badge">${esc(home.activeOrder.statusLabel)}</div>
          <div class="hero__order-meta">Placed ${fmtDate(home.activeOrder.placedAt)} · ${esc(home.activeOrder.organizationCode)}</div>
          <a class="link-btn" href="/orders/${esc(home.activeOrder.orderCode)}" data-link
             style="margin-top:9px;display:inline-block;color:#93c5fd">Track this order →</a>
        ` : `
          <div class="hero__order-label">Active order</div>
          <div class="hero__order-empty">No active orders right now.<br>Start with the merchandise catalog.</div>
        `}
      </div>
    </section>`;

  // ---- Organizations
  outlet.querySelector('#home-orgs').innerHTML = orgs.length ? `
    <div class="org-grid">
      ${orgs.map((org) => `
        <a class="org-card" href="/catalog?org=${encodeURIComponent(org.code)}" data-link>
          <span class="org-card__icon" style="background:${org.accentColor}1a;color:${org.accentColor}">${esc(org.code.slice(0, 2))}</span>
          <span>
            <span class="org-card__name">${esc(org.code)}</span>
            <span class="org-card__desc">${esc(org.description)}</span>
          </span>
        </a>`).join('')}
    </div>` : errorBlock('Could not load organizations.');

  // ---- Featured
  // A brand-new installation has no products at all. An empty grid leaves the
  // student staring at nothing, so say what to expect instead.
  outlet.querySelector('#home-featured').innerHTML = home.featured.length
    ? `<div class="product-grid">${home.featured.map(productCard).join('')}</div>`
    : emptyState({
      icon: 'box',
      title: 'No merchandise listed yet',
      message: 'Organizations have not published any products. Check back after the next release drop.',
      action: '<a class="btn btn--ghost btn--sm" href="/catalog" data-link>Browse the catalog</a>',
    });

  // ---- Status summary
  const summary = home.summary;
  outlet.querySelector('#home-summary').innerHTML = `
    <div class="status-summary">
      ${Object.entries(STATUS_META).slice(0, 3).map(([key, meta]) => `
        <div class="status-summary__item">
          <span class="status-summary__icon" style="background:${meta.color}14;color:${meta.color}">${iconSvg(meta.icon)}</span>
          <span>
            <span class="status-summary__count">${summary[key] ?? 0}</span>
            <span class="status-summary__label">${meta.label}</span>
          </span>
        </div>`).join('')}
      <div class="status-summary__item">
        <span class="status-summary__icon" style="background:var(--bg-subtle);color:var(--text-500)">${iconSvg('receipt')}</span>
        <span>
          <span class="status-summary__count">${Object.values(summary).reduce((a, b) => a + b, 0)}</span>
          <span class="status-summary__label">Total orders</span>
        </span>
      </div>
    </div>`;

  // ---- Add to cart
  // Opens the same selection modal as the catalog. Picking a size silently on
  // the user's behalf was the one place this page disagreed with the rest of
  // the app, and it could add the wrong variant.
  outlet.addEventListener('click', (event) => {
    const button = event.target.closest('[data-add]');
    if (!button) return;
    event.preventDefault();
    const product = home.featured.find((p) => p.id === Number(button.dataset.add));
    if (!product) return;
    openQuickAdd(product, { onAdded: () => refreshCartBadge(outlet) });
  });
}
