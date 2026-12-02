import { esc, fmtMoney, mediaMarkup } from '../dom.js';

/*
 * Product card shared by the catalog and the checkout recommendations.
 * `product` is the public card shape from GET /api/products.
 */
export function productCard(product, { hideOrg = false } = {}) {
  const outOfStock = product.stockStatus === 'out_of_stock';
  return `<article class="product-card">
    <a href="/product/${esc(product.slug)}" data-link class="product-card__media">${mediaMarkup(product)}</a>
    <div class="product-card__body">
      ${hideOrg ? '' : `<span class="product-card__org">${esc(product.organization.code)}</span>`}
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
