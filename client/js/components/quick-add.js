import { api } from '../api.js';
import { esc, fmtMoney, iconSvg, mediaMarkup, toast, openModal } from '../dom.js';

/**
 * Add-to-cart selection modal.
 *
 * Nothing is added until the customer confirms. The modal reads the product
 * from the API, offers only the options that actually exist for that product,
 * and disables any option whose variants are all out of stock.
 *
 * How options are modelled
 * ------------------------
 * A product's options are the distinct values across its variants:
 *
 *   size   — omitted entirely when every variant is the 'One Size' sentinel,
 *            which is how a product with no sizes is stored
 *   colour — offered only when the product has more than one
 *
 * Several variants share a size (the hoodie has M in three colours), so the
 * pickers are rendered per *option value*, not per variant. Rendering one
 * button per variant produced duplicate size buttons and let a colour click
 * fail silently when the current size did not exist in it; both are fixed here.
 *
 * Price always comes from the product. Variants carry no price of their own, so
 * the subtotal is shown as `unit price × quantity` rather than implying that a
 * colour or size changes the price.
 *
 * `onAdded` fires after a successful add so the caller can refresh the badge.
 */
export async function openQuickAdd(product, { onAdded } = {}) {
  let detail;
  try {
    detail = await api.get(`/products/${product.slug}`);
  } catch (err) {
    toast(err.message, 'error');
    return;
  }

  const variants = detail.variants ?? [];
  if (!variants.some((v) => v.stock > 0)) {
    toast('This item is out of stock.', 'error');
    return;
  }

  // `sizes` excludes the 'One Size' sentinel server-side, so an empty list is
  // the honest test for "this product has no sizes".
  const sizes = detail.sizes ?? [];
  const colors = detail.colors ?? [];
  const hasSize = sizes.length > 0;
  const hasColor = colors.length > 1;
  // A single colour is still worth stating, it just needs no picker.
  const oneColor = colors.length === 1 ? colors[0] : null;

  const stocksOf = (predicate) => variants.filter(predicate).reduce((n, v) => n + v.stock, 0);

  const selection = { size: null, color: null, quantity: 1 };

  /* ---------------------------------------------------------------- helpers */

  const variantsFor = (size, color) => variants.filter((v) => {
    if (size && v.size !== size) return false;
    if (color && v.color !== color) return false;
    return true;
  });

  /** True when at least one variant matches and has stock. */
  const selectable = (size, color) => variantsFor(size, color).some((v) => v.stock > 0);

  /**
   * The variant the current option pair resolves to. When a size is pending
   * (no size chosen yet) there is nothing to add, so this returns null.
   */
  const chosenVariant = () => variantsFor(selection.size, selection.color)
    .find((v) => v.stock > 0) ?? null;

/**
   * Per-line cap, mirroring `MAX_PER_ITEM` in the cart service. The server
   * rejects anything larger with a 409, so the stepper must not offer it —
   * letting the customer reach 42 when the limit is 10 only produces a failure
   * at the last possible moment.
   */
  const MAX_PER_ITEM = 10;

  /** Stock for the current pair, or for the whole product before a choice. */
  const availableStock = () => {
    const match = variantsFor(selection.size, selection.color).filter((v) => v.stock > 0);
    if (match.length) return match.reduce((n, v) => n + v.stock, 0);
    return selection.size || selection.color ? 0 : stocksOf(() => true);
  };

  const maxQuantity = () => Math.min(MAX_PER_ITEM, availableStock());

  /* --------------------------------------------------------------- markup */

  const bodyHtml = `
    <div class="quick-add">
      <div class="quick-add__media">${mediaMarkup(detail)}</div>
      <div class="quick-add__info">
        <span class="product-card__org">${esc(detail.organization?.code ?? '')}</span>
        ${detail.description ? `<p class="quick-add__desc">${esc(detail.description)}</p>` : ''}
        <div class="quick-add__price">
          ${fmtMoney(detail.price)}
          <span class="quick-add__price-unit">each</span>
        </div>
        <div class="quick-add__stock" id="qa-stock" role="status"></div>

        ${hasSize ? `<fieldset class="option-group">
          <legend class="option-group__head">
            <span class="option-group__label">Size</span>
            <span class="option-group__value" id="qa-size-note">Choose a size</span>
          </legend>
          <div class="size-options" role="radiogroup" aria-label="Size" id="qa-sizes">
            ${sizes.map((size) => {
              const stock = stocksOf((v) => v.size === size);
              return `<button type="button" class="size-option" data-size="${esc(size)}"
                role="radio" aria-checked="false" ${stock === 0 ? 'disabled aria-disabled="true"' : ''}
                title="${stock === 0 ? 'Out of stock' : `${stock} available`}">${esc(size)}</button>`;
            }).join('')}
          </div>
        </fieldset>` : ''}

        ${hasColor ? `<fieldset class="option-group">
          <legend class="option-group__head">
            <span class="option-group__label">Color</span>
            <span class="option-group__value" id="qa-color-note">Choose a color</span>
          </legend>
          <div class="color-options" role="radiogroup" aria-label="Color" id="qa-colors">
            ${colors.map((color) => {
              // The colour is only unavailable if it has no stock in the
              // currently selected size; otherwise it stays open.
              const stock = stocksOf((v) => v.color === color && (!selection.size || v.size === selection.size));
              return `<button type="button" class="color-option" data-color="${esc(color)}"
                role="radio" aria-checked="false" ${stock === 0 ? 'disabled aria-disabled="true"' : ''}
                title="${stock === 0 ? 'Out of stock in this size' : `${stock} available`}">${esc(color)}</button>`;
            }).join('')}
          </div>
        </fieldset>` : oneColor ? `<div class="option-group">
          <div class="option-group__head">
            <span class="option-group__label">Color</span>
            <span class="option-group__value">${esc(oneColor)}</span>
          </div>
        </div>` : ''}

        <fieldset class="option-group">
          <legend class="option-group__head">
            <span class="option-group__label">Quantity</span>
            <span class="option-group__value" id="qa-max"></span>
          </legend>
          <div class="qty-stepper">
            <button type="button" data-qty="-1" aria-label="Decrease quantity">−</button>
            <span class="qty-stepper__value" id="qa-qty" aria-live="polite">1</span>
            <button type="button" data-qty="1" aria-label="Increase quantity">+</button>
          </div>
        </fieldset>

        <div class="quick-add__subtotal">
          <span>Subtotal</span>
          <strong id="qa-subtotal">${fmtMoney(detail.price)}</strong>
        </div>
      </div>
    </div>`;

  const modal = openModal({
    title: 'Add to cart',
    subtitle: detail.name,
    body: bodyHtml,
    footer: `<button class="btn btn--ghost" data-act="cancel">Cancel</button>
             <button class="btn btn--primary" data-act="add">${iconSvg('cart')} Add to Cart</button>`,
  });

  const root = modal.root;
  const addButton = root.querySelector('[data-act="add"]');
  const stockEl = root.querySelector('#qa-stock');

  /* ---------------------------------------------------------------- render */

  function paint() {
    const variant = chosenVariant();
    const max = Math.max(0, maxQuantity());

    // Keep the quantity inside whatever the current selection allows.
    if (max === 0) selection.quantity = Math.max(1, selection.quantity);
    else selection.quantity = Math.min(Math.max(1, selection.quantity), max);

    // A size is unavailable only when it has no stock in *any* colour; a colour
    // only when it has no stock in any size. Testing against the current pair
    // instead would grey out a valid option the moment it did not combine with
    // whatever was picked first, leaving the customer in a dead end with no
    // explanation. Clicking an option moves the other picker to a combination
    // that exists, so the two never land on an impossible variant.
    root.querySelectorAll('[data-size]').forEach((btn) => {
      const active = btn.dataset.size === selection.size;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
      btn.disabled = !selectable(btn.dataset.size, null);
    });

    root.querySelectorAll('[data-color]').forEach((btn) => {
      const active = btn.dataset.color === selection.color;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
      btn.disabled = !selectable(null, btn.dataset.color);
    });

    // Stock line
    if (!variant) {
      const pair = [selection.size, selection.color].filter(Boolean).join(' / ');
      stockEl.className = 'quick-add__stock quick-add__stock--out';
      stockEl.textContent = pair
        ? `${pair} is out of stock. Choose another option.`
        : 'Select an option to continue.';
    } else {
      stockEl.className = `quick-add__stock ${variant.stock <= 5 ? 'quick-add__stock--low' : ''}`;
      stockEl.textContent = variant.stock <= 5
        ? `Only ${variant.stock} left in stock`
        : `${variant.stock} in stock`;
    }

    // Contextual notes next to each label
    const sizeNote = root.querySelector('#qa-size-note');
    if (sizeNote) sizeNote.textContent = selection.size ? `Selected: ${selection.size}` : 'Choose a size';
    const colorNote = root.querySelector('#qa-color-note');
    if (colorNote) colorNote.textContent = selection.color ? `Selected: ${selection.color}` : 'Choose a color';

    root.querySelector('#qa-max').textContent = max <= 0
      ? 'Out of stock'
      : availableStock() > max ? `Max ${max} per order` : `Max ${max} available`;
    root.querySelector('#qa-qty').textContent = selection.quantity;

    const subtotal = detail.price * (max > 0 ? selection.quantity : 0);
    root.querySelector('#qa-subtotal').textContent = fmtMoney(subtotal);

    const minus = root.querySelector('[data-qty="-1"]');
    const plus = root.querySelector('[data-qty="1"]');
    minus.disabled = max === 0 || selection.quantity <= 1;
    plus.disabled = max === 0 || selection.quantity >= max;

    // A confirmation with no resolvable variant must be impossible to click,
    // and the label has to say why rather than just going dead.
    addButton.disabled = !variant;
    addButton.title = variant ? '' : 'Select an available option first';
  }

  /* --------------------------------------------------------------- events */

  // Choosing a size keeps the current colour when it exists in that size;
  // otherwise it falls back to any colour that does, so the pair never lands
  // on a combination that is not a real variant.
  root.querySelectorAll('[data-size]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const size = btn.dataset.size;
      selection.size = size;
      if (selection.color && !selectable(size, selection.color)) {
        selection.color = colors.find((c) => selectable(size, c)) ?? null;
      }
      if (!selection.color && hasColor) {
        selection.color = colors.find((c) => selectable(size, c)) ?? null;
      }
      selection.quantity = 1;
      paint();
    });
  });

  root.querySelectorAll('[data-color]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const color = btn.dataset.color;
      selection.color = color;
      if (selection.size && !selectable(selection.size, color)) {
        selection.size = sizes.find((s) => selectable(s, color)) ?? null;
      }
      if (!selection.size && hasSize) {
        selection.size = sizes.find((s) => selectable(s, color)) ?? null;
      }
      selection.quantity = 1;
      paint();
    });
  });

  root.querySelectorAll('[data-qty]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const max = maxQuantity();
      selection.quantity = Math.max(1, Math.min(max, selection.quantity + Number(btn.dataset.qty)));
      paint();
    });
  });

  root.querySelector('[data-act="cancel"]').addEventListener('click', () => modal.close());

  addButton.addEventListener('click', async () => {
    const variant = chosenVariant();
    if (!variant) return;

    addButton.disabled = true;
    addButton.setAttribute('aria-busy', 'true');
    const label = addButton.innerHTML;
    addButton.innerHTML = 'Adding…';

    try {
      await api.post('/cart/items', { variantId: variant.id, quantity: selection.quantity });
      modal.close();
      const optionLabel = [variant.size !== 'One Size' ? variant.size : null, variant.color]
        .filter(Boolean).join(' / ');
      toast(`${selection.quantity} × ${detail.name}${optionLabel ? ` (${optionLabel})` : ''} added to cart.`, 'success');
      onAdded?.();
    } catch (err) {
      // The server is the authority. If stock moved while the modal was open,
      // report it, re-read the product and let the customer choose again.
      toast(err.message, 'error');
      addButton.disabled = false;
      addButton.removeAttribute('aria-busy');
      addButton.innerHTML = label;
      try {
        const fresh = await api.get(`/products/${detail.slug}`);
        variants.splice(0, variants.length, ...(fresh.variants ?? []));
        if (stocksOf(() => true) === 0) {
          stockEl.className = 'quick-add__stock quick-add__stock--out';
          stockEl.textContent = 'This item just sold out.';
          addButton.disabled = true;
        } else {
          paint();
        }
      } catch { /* keep the modal usable with the numbers it already has */ }
    }
  });

  // Preselect only when there is nothing to choose, so the customer is never
  // nudged past a decision that matters.
  if (hasSize) {
    selection.size = sizes.find((s) => selectable(s, null)) ?? null;
  }
  if (hasColor) {
    selection.color = colors.find((c) => selectable(selection.size, c)) ?? null;
  }
  paint();
}
