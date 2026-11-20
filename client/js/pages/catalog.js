import { api } from '../api.js';
import {
  esc, fmtMoney, iconSvg, skeletonCards, errorBlock, emptyState, mediaMarkup,
  debounce, qs,
} from '../dom.js';
import { studentLayout, wireLayoutEvents, refreshCartBadge } from '../layouts.js';
import { openQuickAdd } from '../components/quick-add.js';

const SORTS = [
  { value: 'featured', label: 'Featured first' },
  { value: 'price_asc', label: 'Price: low to high' },
  { value: 'price_desc', label: 'Price: high to low' },
  { value: 'newest', label: 'Newest arrivals' },
  { value: 'name', label: 'Name A–Z' },
];

function productCard(product) {
  const outOfStock = product.stockStatus === 'out_of_stock';
  return `<article class="product-card">
    <a href="/product/${esc(product.slug)}" data-link class="product-card__media">${mediaMarkup(product)}</a>
    <div class="product-card__body">
      <span class="product-card__org">${esc(product.organization.code)}</span>
      <a class="product-card__name" href="/product/${esc(product.slug)}" data-link>${esc(product.name)}</a>
      <div class="product-card__price">${fmtMoney(product.price)}</div>
      <div class="product-card__meta">
        <div class="product-card__sizes">
          ${(product.sizes.length ? product.sizes : ['One size']).slice(0, 4)
            .map((s) => `<span class="size-chip">${esc(s)}</span>`).join('')}
        </div>
        <span class="badge ${product.stockStatus === 'in_stock' ? 'badge--green'
          : product.stockStatus === 'low_stock' ? 'badge--amber' : 'badge--gray'}">
          ${product.stockStatus === 'in_stock' ? 'In stock'
            : product.stockStatus === 'low_stock' ? `Low · ${product.stock}` : 'Out of stock'}
        </span>
      </div>
      <button class="btn btn--primary btn--sm btn--block product-card__cta" data-add="${product.id}"
        ${outOfStock ? 'disabled' : ''}>${outOfStock ? 'Out of stock' : 'Add to Cart'}</button>
    </div>
  </article>`;
}

export async function catalogPage({ outlet }) {
  const params = new URLSearchParams(location.search);
  const state = {
    q: params.get('q') ?? '',
    org: params.get('org') ?? '',
    category: params.get('category') ?? '',
    availability: params.get('availability') ?? '',
    sort: params.get('sort') ?? 'featured',
    page: Number(params.get('page')) || 1,
  };

  outlet.innerHTML = studentLayout(`
    <div class="container page">
      <nav class="breadcrumb"><a href="/" data-link>Home</a> / <span>Merchandise</span></nav>
      <div class="page-head">
        <div class="page-head__text">
          <h1>Merchandise catalog</h1>
          <p class="page-head__sub">Official products from INTESS, ACCESS, JPCS, and the Student Council.</p>
        </div>
        <span class="badge badge--green" id="catalog-count">Loading…</span>
      </div>

      <div class="catalog-toolbar">
        <div class="search-input">
          <span class="search-input__icon">${iconSvg('search')}</span>
          <input class="input" id="catalog-search" type="search" placeholder="Search by product or organization"
                 value="${esc(state.q)}" aria-label="Search products" />
        </div>
        <select class="select" id="filter-org" aria-label="Filter by organization"><option value="">All organizations</option></select>
        <select class="select" id="filter-category" aria-label="Filter by category"><option value="">All categories</option></select>
        <select class="select" id="filter-availability" aria-label="Filter by availability">
          <option value="">Any price</option>
          <option value="in_stock">In stock only</option>
        </select>
        <select class="select" id="filter-sort" aria-label="Sort products">
          ${SORTS.map((s) => `<option value="${s.value}" ${state.sort === s.value ? 'selected' : ''}>${s.label}</option>`).join('')}
        </select>
        <button class="btn btn--ghost btn--sm" id="clear-filters">Clear</button>
      </div>

      <div class="catalog-meta">
        <span class="catalog-meta__count" id="catalog-result-count"></span>
        <span class="catalog-meta__live">${iconSvg('checkCircle')} Live inventory</span>
      </div>

      <div id="catalog-results">${skeletonCards(8)}</div>
      <div id="catalog-pagination"></div>
    </div>
  `);

  wireLayoutEvents(outlet);

  const results = qs('#catalog-results', outlet);
  const paginationEl = qs('#catalog-pagination', outlet);
  let lastItems = [];

  // Populate filters from the API so they can never drift from real data.
  try {
    const [orgs, categories] = await Promise.all([api.get('/organizations'), api.get('/products/categories')]);
    qs('#filter-org', outlet).insertAdjacentHTML('beforeend',
      orgs.map((o) => `<option value="${esc(o.code)}" ${state.org === o.code ? 'selected' : ''}>${esc(o.code)}</option>`).join(''));
    qs('#filter-category', outlet).insertAdjacentHTML('beforeend',
      categories.map((c) => `<option value="${esc(c)}" ${state.category === c ? 'selected' : ''}>${esc(c)}</option>`).join(''));
    qs('#filter-availability', outlet).value = state.availability;
  } catch { /* filters degrade gracefully */ }

  function syncUrl() {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries(state)) {
      if (value && !(key === 'page' && value === 1) && !(key === 'sort' && value === 'featured')) {
        next.set(key, value);
      }
    }
    const qsPart = next.toString();
    history.replaceState(null, '', `/catalog${qsPart ? `?${qsPart}` : ''}`);
  }

  async function load() {
    results.innerHTML = skeletonCards(8);
    const query = new URLSearchParams();
    if (state.q) query.set('q', state.q);
    if (state.org) query.set('org', state.org);
    if (state.category) query.set('category', state.category);
    if (state.availability) query.set('availability', state.availability);
    query.set('sort', state.sort);
    query.set('page', state.page);
    query.set('limit', 12);

    try {
      const { data, meta } = await api.get(`/products?${query}`);
      lastItems = data;
      qs('#catalog-count', outlet).textContent = `${meta.total} product${meta.total === 1 ? '' : 's'} available`;
      qs('#catalog-result-count', outlet).textContent = meta.total
        ? `Showing ${(meta.page - 1) * meta.limit + 1}–${Math.min(meta.page * meta.limit, meta.total)} of ${meta.total} products`
        : '';

      if (!data.length) {
        results.innerHTML = emptyState({
          icon: 'search',
          title: 'No products match those filters',
          message: 'Try a different search term, organization, or availability filter.',
          action: '<button class="btn btn--ghost btn--sm" id="empty-clear">Clear filters</button>',
        });
        qs('#empty-clear', results)?.addEventListener('click', clearFilters);
      } else {
        results.innerHTML = `<div class="product-grid">${data.map(productCard).join('')}</div>`;
      }
      renderPagination(meta);
      syncUrl();
    } catch (err) {
      results.innerHTML = errorBlock(err.message);
    }
  }

  function renderPagination(meta) {
    if (!meta || meta.totalPages <= 1) { paginationEl.innerHTML = ''; return; }
    const pages = [];
    for (let p = 1; p <= meta.totalPages; p++) {
      if (p === 1 || p === meta.totalPages || Math.abs(p - meta.page) <= 1) pages.push(p);
      else if (pages.at(-1) !== '…') pages.push('…');
    }
    paginationEl.innerHTML = `<div class="pagination" style="border-top:0;justify-content:center;padding:20px 0 0">
      <button class="pagination__page" data-page="${meta.page - 1}" ${meta.page === 1 ? 'disabled' : ''}>‹</button>
      ${pages.map((p) => p === '…'
        ? '<span class="pagination__page" style="border:0;background:none">…</span>'
        : `<button class="pagination__page ${p === meta.page ? 'is-active' : ''}" data-page="${p}">${p}</button>`).join('')}
      <button class="pagination__page" data-page="${meta.page + 1}" ${meta.page === meta.totalPages ? 'disabled' : ''}>›</button>
    </div>`;
  }

  function clearFilters() {
    Object.assign(state, { q: '', org: '', category: '', availability: '', sort: 'featured', page: 1 });
    qs('#catalog-search', outlet).value = '';
    qs('#filter-org', outlet).value = '';
    qs('#filter-category', outlet).value = '';
    qs('#filter-availability', outlet).value = '';
    qs('#filter-sort', outlet).value = 'featured';
    load();
  }

  qs('#catalog-search', outlet).addEventListener('input', debounce((event) => {
    state.q = event.target.value.trim();
    state.page = 1;
    load();
  }, 320));

  for (const [id, key] of [['#filter-org', 'org'], ['#filter-category', 'category'],
    ['#filter-availability', 'availability'], ['#filter-sort', 'sort']]) {
    qs(id, outlet).addEventListener('change', (event) => {
      state[key] = event.target.value;
      state.page = 1;
      load();
    });
  }

  qs('#clear-filters', outlet).addEventListener('click', clearFilters);

  paginationEl.addEventListener('click', (event) => {
    const button = event.target.closest('[data-page]');
    if (!button || button.disabled) return;
    state.page = Number(button.dataset.page);
    load();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  // "Add to Cart" opens the size/quantity picker rather than silently choosing
  // a variant for the student.
  results.addEventListener('click', (event) => {
    const button = event.target.closest('[data-add]');
    if (!button) return;
    event.preventDefault();
    const card = lastItems.find((p) => p.id === Number(button.dataset.add));
    if (!card) return;
    openQuickAdd(card, { onAdded: () => refreshCartBadge(outlet) });
  });

  load();
}
