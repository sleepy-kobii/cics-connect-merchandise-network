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

  // Picker groups come from the server (`pickers`: [{ key, label, values }]).
  // A product with one option type (e.g. only sizes, or a custom option list)
  // gets one group; a legacy size × colour product gets two. "One Size" never
  // appears as a choice.
  const allGroups = (detail.pickers ?? []).filter((g) => g.values.length > 0);
  // A single colour is still worth stating, it just needs no picker.
  const singleColor = allGroups.find((g) => g.key === 'color' && g.values.length === 1) ?? null;
  const groups = allGroups.filter((g) => g !== singleColor);
  const group = (key) => groups.find((g) => g.key === key) ?? null;
  const hasSize = Boolean(group('size'));
  const hasColor = Boolean(group('color'));
  const oneColor = singleColor ? singleColor.values[0] : null;

  const stocksOf = (predicate) => variants.filter(predicate).reduce((n, v) => n + v.stock, 0);

  // Value of variant `v` for option group `key`. Option-typed rows carry it in
  // optionType/optionValue; legacy size × colour rows carry their two dimensions
  // in size/color, which is what the color group must compare against.
  const valueOf = (v, key) => {
    if (v.optionType === key && v.optionValue) return v.optionValue;
    if (key === 'size') { const s = v.size; return s && s !== 'One Size' ? s : null; }
    if (key === 'color') { const c = v.color; return c && c !== 'Default' ? c : null; }
    return null;
  };

  const matches = (v, sel) => groups.every((g) => {
    const want = sel[g.key];
    if (!want) return true;
    return valueOf(v, g.key) === want;
  });

  /** selection is keyed by option type: { size: 'L', color: 'Navy', material: null } */
  const selection = Object.fromEntries(groups.map((g) => [g.key, null]));
  selection.quantity = 1;

  /* ---------------------------------------------------------------- helpers */

  const variantsFor = (sel) => variants.filter((v) => matches(v, sel));

  /**
   * True when at least one variant has `value` for `key` and stock — by default
   * in combination with the other groups' current choices, or in ANY
   * combination when `alone` is set (used when painting, so a valid option is
   * never greyed out merely because it does not combine with the first pick).
   */
  const selectable = (key, value, { alone = false } = {}) => {
    const sel = alone ? {} : { ...selection };
    if (value === null) delete sel[key]; else sel[key] = value;
    return variantsFor(sel).some((v) => v.stock > 0);
  };

  const allChosen = () => groups.every((g) => Boolean(selection[g.key]));

  /**
   * The variant the current options resolve to. When a group is still pending
   * there is nothing to add, so this returns null.
   */
  const chosenVariant = () => (allChosen() ? variantsFor(selection).find((v) => v.stock > 0) ?? null : null);

/**
   * Per-line cap, mirroring `MAX_PER_ITEM` in the cart service. The server
   * rejects anything larger with a 409, so the stepper must not offer it —
   * letting the customer reach 42 when the limit is 10 only produces a failure
   * at the last possible moment.
   */
  const MAX_PER_ITEM = 10;

  /** Stock for the current pair, or for the whole product before a choice. */
  const availableStock = () => {
    const match = variantsFor(selection).filter((v) => v.stock > 0);
    if (match.length) return match.reduce((n, v) => n + v.stock, 0);
    return Object.values(selection).some(Boolean) ? 0 : stocksOf(() => true);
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

        ${groups.map((g) => {
          // Legacy hooks: the size and color groups keep their ids/classes so
          // existing styling and tests continue to apply.
          const isSize = g.key === 'size';
          const isColor = g.key === 'color';
          const listClass = isSize ? 'size-options' : isColor ? 'color-options' : 'option-options';
          const itemClass = isSize ? 'size-option' : isColor ? 'color-option' : 'option-option';
          const id = isSize ? 'qa-sizes' : isColor ? 'qa-colors' : `qa-${g.key}s`;
          const noteId = isSize ? 'qa-size-note' : isColor ? 'qa-color-note' : `qa-${g.key}-note`;
          return `<fieldset class="option-group" data-group="${esc(g.key)}">
          <legend class="option-group__head">
            <span class="option-group__label">${esc(g.label)}</span>
            <span class="option-group__value" id="${noteId}">Choose ${/^[aeiou]/i.test(g.label) ? 'an' : 'a'} ${esc(g.label.toLowerCase())}</span>
          </legend>
          <div class="${listClass}" role="radiogroup" aria-label="${esc(g.label)}" id="${id}">
            ${g.values.map((value) => {
              // An option is unavailable only when no variant with that value
              // has stock in ANY combination of the other groups.
              const stock = stocksOf((v) => valueOf(v, g.key) === value);
              return `<button type="button" class="${itemClass}" data-opt="${esc(g.key)}" data-val="${esc(value)}"
                ${isSize ? `data-size="${esc(value)}"` : ''}${isColor ? `data-color="${esc(value)}"` : ''}
                role="radio" aria-checked="false" ${stock === 0 ? 'disabled aria-disabled="true"' : ''}
                title="${stock === 0 ? 'Out of stock' : `${stock} available`}">${esc(value)}</button>`;
            }).join('')}
          </div>
        </fieldset>`;
        }).join('')}

        ${oneColor ? `<div class="option-group">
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
    root.querySelectorAll('[data-opt]').forEach((btn) => {
      const key = btn.dataset.opt;
      const active = btn.dataset.val === selection[key];
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
      btn.disabled = !selectable(key, btn.dataset.val, { alone: true });
    });

    // Stock line
    if (!variant) {
      const chosen = groups.filter((g) => selection[g.key]).map((g) => selection[g.key]);
      stockEl.className = 'quick-add__stock quick-add__stock--out';
      stockEl.textContent = allChosen()
        ? `${chosen.join(' / ')} is out of stock. Choose another option.`
        : 'Select an option to continue.';
    } else {
      stockEl.className = `quick-add__stock ${variant.stock <= 5 ? 'quick-add__stock--low' : ''}`;
      stockEl.textContent = variant.stock <= 5
        ? `Only ${variant.stock} left in stock`
        : `${variant.stock} in stock`;
    }

    // Contextual notes next to each label
    groups.forEach((g) => {
      const note = root.querySelector(`[data-group="${g.key}"] .option-group__value`);
      if (note) note.textContent = selection[g.key] ? `Selected: ${selection[g.key]}` : `Choose ${/^[aeiou]/i.test(g.label) ? 'an' : 'a'} ${g.label.toLowerCase()}`;
    });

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

  // Choosing an option keeps the other groups' choices when a variant with
  // that combination exists; otherwise each conflicting group falls back to
  // any value that does, so the selection never lands on a non-existent variant.
  root.querySelectorAll('[data-opt]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.opt;
      selection[key] = btn.dataset.val;
      groups.forEach((g) => {
        if (g.key === key) return;
        if (selection[g.key] && !selectable(g.key, selection[g.key])) {
          selection[g.key] = g.values.find((val) => selectable(g.key, val)) ?? null;
        }
        if (!selection[g.key]) selection[g.key] = g.values.find((val) => selectable(g.key, val)) ?? null;
      });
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
      const optionLabel = variant.label && variant.label !== 'One Size' ? variant.label
        : [variant.size !== 'One Size' ? variant.size : null, variant.color !== 'Default' ? variant.color : null].filter(Boolean).join(' / ');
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
  groups.forEach((g) => {
    selection[g.key] = g.values.find((val) => selectable(g.key, val)) ?? null;
  });
  paint();
}
