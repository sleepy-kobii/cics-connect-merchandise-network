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

  // Picker groups come from the server (`pickers`): one per option type
  // (Size / Color / Material / Custom). "One Size" is never a choice, so a
  // product without real options simply has no picker.
  const groups = (product.pickers ?? []).filter((g) => g.values.length > 0);
  // Value of variant `v` for option group `key`. Option-typed rows carry it in
  // optionType/optionValue; legacy size × colour rows carry their two dimensions
  // in size/color, which is what the color group compares against.
  const valueOf = (v, key) => {
    if (v.optionType === key && v.optionValue) return v.optionValue;
    if (key === 'size') { const s = v.size; return s && s !== 'One Size' ? s : null; }
    if (key === 'color') { const c = v.color; return c && c !== 'Default' ? c : null; }
    return null;
  };
  // Default to the first option of each group that actually has stock.
  const firstAvailable = product.variants.find((v) => v.stock > 0) ?? product.variants[0];
  const selection = { quantity: 1 };
  groups.forEach((g) => {
    const preset = firstAvailable ? valueOf(firstAvailable, g.key) : null;
    selection[g.key] = g.values.includes(preset) ? preset : g.values[0];
  });

  const matches = (v, sel) => groups.every((g) => { const want = sel[g.key]; return !want || valueOf(v, g.key) === want; });
  const variantsFor = (sel) => product.variants.filter((v) => matches(v, sel));
  const stockFor = (sel) => variantsFor(sel).reduce((sum, v) => sum + v.stock, 0);
  // An option is unavailable only when it has no stock in ANY combination.
  const valueHasStock = (key, value) => product.variants.some((v) => valueOf(v, key) === value && v.stock > 0);
  // Values of `key` that exist alongside the other groups' current choices.
  const valuesCompatibleWith = (key) => [...new Set(variantsFor({ ...selection, [key]: null }).map((v) => valueOf(v, key)).filter(Boolean))];

  const selectedVariant = () => {
    const exact = variantsFor(selection).find((v) => v.stock > 0);
    if (exact) return exact;
    return null;
  };

  // Only real images are shown — no placeholder thumbnails repeating the main image.
  const gallery = [...new Set([...(product.images ?? []), product.imageUrl].filter(Boolean))];

  function render() {
    const stock = stockFor(selection);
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
          <div class="pdp__main" id="pdp-main">${mediaMarkup(product)}</div>
          ${gallery.length > 1 ? `<div class="pdp__thumbs">
            ${gallery.map((src, i) => `<button class="pdp__thumb ${i === 0 ? 'is-active' : ''}"
              aria-label="View image ${i + 1}" data-thumb="${i}">${mediaMarkup({ ...product, imageUrl: src })}</button>`).join('')}
          </div>` : ''}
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

          ${groups.map((g) => {
            const isSize = g.key === 'size';
            const isColor = g.key === 'color';
            const values = valuesCompatibleWith(g.key);
            const list = (values.length ? values : g.values);
            const itemClass = isSize ? 'size-option' : isColor ? 'color-option' : 'option-option';
            return `
            <div class="option-group" data-group="${esc(g.key)}">
              <div class="option-group__head">
                <span class="option-group__label">${isSize ? 'Select size' : esc(g.label)}</span>
                <span class="option-group__value">Selected: ${esc(selection[g.key])}</span>
              </div>
              <div class="${isSize ? 'size-options' : isColor ? 'color-options' : 'option-options'}" role="radiogroup" aria-label="${esc(g.label)}">
                ${list.map((value) => `<button class="${itemClass} ${value === selection[g.key] ? 'is-active' : ''}"
                  data-opt="${esc(g.key)}" data-val="${esc(value)}"${isSize ? ` data-size="${esc(value)}"` : ''}${isColor ? ` data-color="${esc(value)}"` : ''}
                  ${valueHasStock(g.key, value) ? '' : 'disabled aria-disabled="true"'} role="radio" aria-checked="${value === selection[g.key]}">
                  ${isColor ? `<span class="color-option__dot" style="background:${colorDot(value)}"></span>` : ''}${esc(value)}</button>`).join('')}
              </div>
            </div>`;
          }).join('')}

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
    container.querySelectorAll('[data-opt]').forEach((button) => {
      button.addEventListener('click', () => {
        const key = button.dataset.opt;
        selection[key] = button.dataset.val;
        // Move any other group whose choice no longer combines with this one.
        groups.forEach((g) => {
          if (g.key === key) return;
          if (selection[g.key] && !valuesCompatibleWith(g.key).includes(selection[g.key])) {
            const fallback = valuesCompatibleWith(g.key)[0];
            if (fallback) selection[g.key] = fallback;
          }
        });
        selection.quantity = 1;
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
        const main = container.querySelector('#pdp-main');
        const img = button.querySelector('img');
        if (main && img) main.innerHTML = img.outerHTML;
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
