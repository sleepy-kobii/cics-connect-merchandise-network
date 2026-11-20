import { api } from '../api.js';
import { esc, fmtMoney, iconSvg, errorBlock, mediaMarkup, toast, loadingBlock } from '../dom.js';
import { studentLayout, wireLayoutEvents, refreshCartBadge } from '../layouts.js';
import { navigate } from '../router.js';

function relatedCard(product) {
  return `<article class="product-card">
    <a href="/product/${esc(product.slug)}" data-link class="product-card__media">${mediaMarkup(product)}</a>
    <div class="product-card__body">
      <span class="product-card__org">${esc(product.organization.code)}</span>
      <a class="product-card__name" href="/product/${esc(product.slug)}" data-link>${esc(product.name)}</a>
      <div class="product-card__price">${fmtMoney(product.price)}</div>
      <div class="product-card__meta">
        <span class="badge ${product.stockStatus === 'in_stock' ? 'badge--green'
          : product.stockStatus === 'low_stock' ? 'badge--amber' : 'badge--gray'}">
          ${product.stockStatus === 'in_stock' ? 'In stock'
            : product.stockStatus === 'low_stock' ? `Low · ${product.stock}` : 'Out of stock'}
        </span>
      </div>
      <a class="btn btn--primary btn--sm btn--block product-card__cta" href="/product/${esc(product.slug)}" data-link>
        View item
      </a>
    </div>
  </article>`;
}

export async function productPage({ outlet, params }) {
  outlet.innerHTML = studentLayout(`<div class="container page">
    ${loadingBlock('Loading product…')}</div>`);
  wireLayoutEvents(outlet);

  const container = outlet.querySelector('.container');

  let product;
  let related = [];
  try {
    [product, related] = await Promise.all([
      api.get(`/products/${params.slug}`),
      api.get(`/products/${params.slug}/related`).catch(() => []),
    ]);
  } catch (err) {
    container.innerHTML = errorBlock(err.message) +
      '<a class="btn btn--ghost" href="/catalog" data-link>Back to catalog</a>';
    return;
  }

  // `product.sizes` excludes the 'One Size' sentinel; a product without real
  // sizes simply has no size picker, which is the intended behaviour.
  const hasRealSizes = product.sizes.length > 0;
  const sizes = hasRealSizes ? product.sizes : [];
  // Default to the first size/colour combination that actually has stock.
  const firstAvailable = product.variants.find((v) => v.stock > 0) ?? product.variants[0];
  const selection = {
    size: firstAvailable?.size ?? sizes[0],
    color: firstAvailable?.color ?? product.colors[0],
    quantity: 1,
  };

  const stockFor = (size, color) => {
    const variants = product.variants.filter((v) => v.size === size && v.color === color);
    return variants.reduce((sum, v) => sum + v.stock, 0);
  };
  const sizeHasStock = (size) => product.variants.some((v) => v.size === size && v.stock > 0);
  const availableColors = (size) => [...new Set(product.variants.filter((v) => v.size === size).map((v) => v.color))];

  const selectedVariant = () => {
    const exact = product.variants.find((v) => v.size === selection.size && v.color === selection.color);
    if (exact && exact.stock > 0) return exact;
    return product.variants.find((v) => v.stock > 0) ?? null;
  };

  function render() {
    const stock = stockFor(selection.size, selection.color);
    const variant = selectedVariant();
    const maxQty = Math.max(1, Math.min(10, variant?.stock ?? 0));
    if (selection.quantity > maxQty) selection.quantity = maxQty;

    container.innerHTML = `
      <nav class="breadcrumb">
        <a href="/" data-link>Home</a> /
        <a href="/catalog" data-link>Merchandise</a> /
        <span>${esc(product.name)}</span>
      </nav>

      <div class="pdp">
        <div class="pdp__gallery">
          <div class="pdp__main">${mediaMarkup(product)}</div>
          <div class="pdp__thumbs">
            ${[0, 1, 2, 3].map((i) => `<button class="pdp__thumb ${i === 0 ? 'is-active' : ''}"
              aria-label="View image ${i + 1}" data-thumb="${i}">${mediaMarkup(product)}</button>`).join('')}
          </div>
        </div>

        <div>
          <div class="pdp__org">${esc(product.organization.code)} · ${esc(product.category)}</div>
          <div class="pdp__title-row">
            <h1 class="pdp__title">${esc(product.name)}</h1>
            <span class="badge ${stock === 0 ? 'badge--gray' : stock <= 10 ? 'badge--amber' : 'badge--green'}">
              ${stock === 0 ? 'Out of stock' : stock <= 10 ? `Low stock · ${stock} left` : `In stock · ${stock} left`}
            </span>
          </div>
          <div class="pdp__price">${fmtMoney(product.price)}</div>
          <p class="pdp__desc">${esc(product.description)}</p>

          ${hasRealSizes ? `
            <div class="option-group">
              <div class="option-group__head">
                <span class="option-group__label">Select size</span>
                <span class="option-group__value">Selected: ${esc(selection.size)}</span>
              </div>
              <div class="size-options">
                ${sizes.map((size) => `<button class="size-option ${size === selection.size ? 'is-active' : ''}"
                  data-size="${esc(size)}" ${sizeHasStock(size) ? '' : 'disabled'}>${esc(size)}</button>`).join('')}
              </div>
            </div>` : ''}

          ${availableColors(selection.size).length > 1 ? `
            <div class="option-group">
              <div class="option-group__head">
                <span class="option-group__label">Color</span>
                <span class="option-group__value">Selected: ${esc(selection.color)}</span>
              </div>
              <div class="color-options">
                ${availableColors(selection.size).map((color) => `
                  <button class="color-option ${color === selection.color ? 'is-active' : ''}" data-color="${esc(color)}">
                    <span class="color-option__dot" style="background:${colorDot(color)}"></span>${esc(color)}
                  </button>`).join('')}
              </div>
            </div>` : ''}

          <div class="option-group">
            <div class="option-group__head">
              <span class="option-group__label">Quantity</span>
              <span class="option-group__value">${stock > 0 ? `Max ${Math.min(10, stock)} per order` : 'Unavailable'}</span>
            </div>
            <div class="qty-stepper">
              <button data-qty="-1" ${selection.quantity <= 1 ? 'disabled' : ''} aria-label="Decrease quantity">−</button>
              <span class="qty-stepper__value">${selection.quantity}</span>
              <button data-qty="1" ${selection.quantity >= maxQty ? 'disabled' : ''} aria-label="Increase quantity">+</button>
            </div>
          </div>

          <div class="pdp__buy">
            <button class="btn btn--primary" id="add-to-cart" ${stock === 0 ? 'disabled' : ''}>
              ${iconSvg('cart')} ${stock === 0 ? 'Out of stock' : 'Add to Cart'}
            </button>
            <button class="btn btn--dark" id="buy-now" ${stock === 0 ? 'disabled' : ''}>Buy Now</button>
          </div>

          <div class="info-strip">
            ${iconSvg('pin')}
            <div>
              <strong>Available for campus pickup</strong>
              <span>Collect at the ${esc(product.organization.code)} office or the CICS Student Hub. Pay at pickup.</span>
            </div>
          </div>
        </div>
      </div>

      ${related.length ? `
        <div class="section-head"><h2>You may also like</h2></div>
        <div class="product-grid">${related.map(relatedCard).join('')}</div>` : ''}
    `;

    wire();
  }

  function colorDot(color) {
    const map = {
      charcoal: '#374151', navy: '#1e3a8a', heather: '#9ca3af', blue: '#2563eb',
      black: '#111827', white: '#f9fafb', natural: '#e7dcc8', assorted: '#a78bfa',
    };
    return map[String(color).toLowerCase()] ?? '#94a3b8';
  }

  function wire() {
    container.querySelectorAll('[data-size]').forEach((button) => {
      button.addEventListener('click', () => {
        selection.size = button.dataset.size;
        const colors = availableColors(selection.size);
        if (!colors.includes(selection.color)) selection.color = colors[0] ?? product.colors[0];
        render();
      });
    });
    container.querySelectorAll('[data-color]').forEach((button) => {
      button.addEventListener('click', () => {
        selection.color = button.dataset.color;
        render();
      });
    });
    container.querySelectorAll('[data-qty]').forEach((button) => {
      button.addEventListener('click', () => {
        selection.quantity = Math.max(1, selection.quantity + Number(button.dataset.qty));
        render();
      });
    });
    container.querySelectorAll('[data-thumb]').forEach((button) => {
      button.addEventListener('click', () => {
        container.querySelectorAll('[data-thumb]').forEach((b) => b.classList.remove('is-active'));
        button.classList.add('is-active');
      });
    });

    container.querySelector('#add-to-cart')?.addEventListener('click', (event) => addToCart(event.currentTarget, false));
    container.querySelector('#buy-now')?.addEventListener('click', (event) => addToCart(event.currentTarget, true));
  }

  async function addToCart(button, goToCart) {
    const variant = selectedVariant();
    if (!variant) { toast('That option is out of stock.', 'error'); return; }
    button.disabled = true;
    try {
      await api.post('/cart/items', { variantId: variant.id, quantity: selection.quantity });
      refreshCartBadge(outlet);
      if (goToCart) {
        navigate('/cart');
        return;
      }
      toast(`${selection.quantity} × ${product.name} added to cart.`, 'success');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  render();
}
