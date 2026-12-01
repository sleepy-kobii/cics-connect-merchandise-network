import { api } from '../../api.js';
import {
  esc,
  fmtMoney,
  iconSvg,
  errorBlock,
  emptyState,
  toast,
  openModal,
  confirmDialog,
  debounce,
  mediaMarkup,
} from '../../dom.js';
import { adminLayout, wireLayoutEvents } from '../../layouts.js';
import { createImageField } from '../../components/image-field.js';
import { productStatusLabel } from '../../labels.js';

function paginationMarkup(meta) {
  if (!meta || meta.totalPages <= 1) return '';
  return `<div class="pagination">
    <span>Showing ${(meta.page - 1) * meta.limit + 1}–${Math.min(meta.page * meta.limit, meta.total)} of ${meta.total}</span>
    <div class="pagination__pages">
      <button class="pagination__page" data-page="${meta.page - 1}" ${meta.page === 1 ? 'disabled' : ''}>‹</button>
      ${Array.from({ length: meta.totalPages }, (_, i) => i + 1)
        .filter((p) => p === 1 || p === meta.totalPages || Math.abs(p - meta.page) <= 1)
        .map((p) => `<button class="pagination__page ${p === meta.page ? 'is-active' : ''}" data-page="${p}">${p}</button>`)
        .join('')}
      <button class="pagination__page" data-page="${meta.page + 1}" ${meta.page === meta.totalPages ? 'disabled' : ''}>›</button>
    </div>
  </div>`;
}

const OPTION_TYPES = [
  { value: 'size', label: 'Size' },
  { value: 'color', label: 'Color' },
  { value: 'material', label: 'Material' },
  { value: 'custom', label: 'Custom' },
];

/**
 * Variant editor. A variant is one option of one option type.
 *  - create: free rows (type select + value + stock), add/remove locally
 *  - edit:   existing variants as rows (stock editable, removable when safe)
 *            plus free rows to add new options
 */
function variantEditorMarkup(product) {
  const rows = product?.variants ?? [];
  return `
    <div class="field">
      <label class="field__label">${product ? 'Options &amp; stock' : 'Options'}</label>
      <div class="variant-editor" id="variant-editor">
        <div class="variant-editor__head">
          <span>Option type</span><span>Option value</span><span>Stock</span><span></span>
        </div>
        <div id="variant-rows">
          ${rows.map((v) => `
            <div class="variant-row" data-existing="${v.id}">
              <select class="select" data-vtype aria-label="Option type">
                ${OPTION_TYPES.map((t) => `<option value="${t.value}" ${t.value === v.optionType ? 'selected' : ''}>${t.label}</option>`).join('')}
              </select>
              <input class="input" data-vvalue value="${esc(v.optionValue ?? v.size ?? '')}" aria-label="Option value" />
              <input class="input" data-vstock type="number" min="0" value="${v.stock}" aria-label="Stock" />
              <button type="button" class="icon-btn" data-remove-row title="Remove option" ${rows.length <= 1 ? 'disabled' : ''}>✕</button>
            </div>`).join('')}
          ${product ? '' : `
            <div class="variant-row">
              <select class="select" data-vtype aria-label="Option type">
                ${OPTION_TYPES.map((t, i) => `<option value="${t.value}" ${i === 0 ? 'selected' : ''}>${t.label}</option>`).join('')}
              </select>
              <input class="input" data-vvalue placeholder="e.g. M, Navy, Cotton" aria-label="Option value" />
              <input class="input" data-vstock type="number" min="0" value="0" aria-label="Stock" />
              <button type="button" class="icon-btn" data-remove-row title="Remove option">✕</button>
            </div>`}
        </div>
        <button type="button" class="btn btn--ghost btn--sm" id="add-variant-row">+ Add option</button>
      </div>
      <span class="field__hint">${product
    ? 'Each row is one option. Change stock and save. Use "+ Add option" for new options; removing a saved option is immediate and only allowed when no order references it.'
    : 'Each row is one option (for example Size: M, Size: L, Color: Navy). A product needs at least one option.'}</span>
    </div>`;
}

/** Wires add/remove of option rows inside `root`. Rows with data-existing are saved variants. */
function wireVariantEditor(root, { onRemoveExisting } = {}) {
  const rows = () => [...root.querySelectorAll('#variant-rows .variant-row')];
  const freeRow = () => {
    const div = document.createElement('div');
    div.className = 'variant-row';
    div.innerHTML = `
      <select class="select" data-vtype aria-label="Option type">
        ${OPTION_TYPES.map((t, i) => `<option value="${t.value}" ${i === 0 ? 'selected' : ''}>${t.label}</option>`).join('')}
      </select>
      <input class="input" data-vvalue placeholder="e.g. M, Navy, Cotton" aria-label="Option value" />
      <input class="input" data-vstock type="number" min="0" value="0" aria-label="Stock" />
      <button type="button" class="icon-btn" data-remove-row title="Remove option">✕</button>`;
    return div;
  };
  root.querySelector('#add-variant-row').addEventListener('click', () => {
    root.querySelector('#variant-rows').appendChild(freeRow());
  });
  root.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-remove-row]');
    if (!btn) return;
    const row = btn.closest('.variant-row');
    if (!row.dataset.existing) { row.remove(); return; }
    // Saved options go through the API (it refuses when an order references
    // the option or it is the last one) so the list never shows a stale row.
    if (onRemoveExisting) await onRemoveExisting(Number(row.dataset.existing), row);
  });
}

/** Reads the editor: { updates:[{id, stock}], additions:[{optionType, optionValue, stock}] } */
function readVariantEditor(root) {
  const updates = [];
  const additions = [];
  const seen = new Set();
  for (const row of root.querySelectorAll('#variant-rows .variant-row')) {
    const stock = Number(row.querySelector('[data-vstock]').value);
    if (!Number.isInteger(stock) || stock < 0) throw new Error('Stock must be a whole number of 0 or more.');
    if (row.dataset.existing) {
      updates.push({ id: Number(row.dataset.existing), stock });
      continue;
    }
    const optionType = row.querySelector('[data-vtype]').value;
    const optionValue = row.querySelector('[data-vvalue]').value.trim();
    if (!optionValue) throw new Error('Enter a value for every option row (or remove the row).');
    const key = `${optionType}:${optionValue.toLowerCase()}`;
    if (seen.has(key)) throw new Error(`"${optionValue}" is listed twice.`);
    seen.add(key);
    additions.push({ optionType, optionValue, stock });
  }
  return { updates, additions };
}

function productForm(product, orgs) {
  return `
    <form id="product-form">
      <div class="field">
        <label class="field__label" for="p-name">Product name</label>
        <input class="input" id="p-name" value="${esc(product?.name ?? '')}" required />
      </div>
      <div class="form-row">
        <div class="field">
          <label class="field__label" for="p-org">Organization</label>
          ${product
            ? `<input class="input" id="p-org" value="${esc(product.organization)}" readonly style="background:var(--bg-subtle)" />`
            : `<select class="select" id="p-org">
                 ${orgs.map((o) => `<option value="${esc(o.code)}">${esc(o.code)} — ${esc(o.name)}</option>`).join('')}
               </select>`}
        </div>
        <div class="field">
          <label class="field__label" for="p-category">Category</label>
          <input class="input" id="p-category" value="${esc(product?.category ?? 'Apparel')}" />
        </div>
      </div>
      <div class="form-row">
        <div class="field">
          <label class="field__label" for="p-price">Price (₱)</label>
          <input class="input" id="p-price" type="number" min="0" step="0.01" value="${product?.price ?? ''}" required />
        </div>
        <div class="field">
          <label class="field__label" for="p-status">Status</label>
          <select class="select" id="p-status">
            <option value="active" ${product?.status !== 'archived' ? 'selected' : ''}>Available</option>
            <option value="archived" ${product?.status === 'archived' ? 'selected' : ''}>Not Available</option>
          </select>
          <span class="field__hint">Available products can be browsed and ordered. Not Available products are hidden from the student catalog; existing orders are kept.</span>
        </div>
      </div>
      <div class="field">
        <label class="field__label" for="p-desc">Description</label>
        <textarea class="textarea" id="p-desc">${esc(product?.description ?? '')}</textarea>
      </div>

      <div class="field" id="p-image-slot"></div>

      ${variantEditorMarkup(product)}

      <div id="product-alert"></div>
    </form>`;
}

export async function adminMerchandisePage({ outlet }) {
  const state = { q: '', org: '', status: 'active', page: 1 };
  const searchParams = new URLSearchParams(location.search);
  state.q = searchParams.get('q') ?? '';
  // Organization cards link here as /admin/merchandise?org=CODE; honour it.
  // (This used to read only `q`, so the org filter silently did nothing.)
  state.org = (searchParams.get('org') ?? '').toUpperCase();

  outlet.innerHTML = await adminLayout(`
    <div class="page-head">
      <div class="page-head__text">
        <h1>Merchandise management</h1>
        <p class="page-head__sub">Create and edit products and control whether they are Available to students.</p>
      </div>
      <div class="page-head__actions">
        <button class="btn btn--primary" id="add-product">${iconSvg('plus')} Add product</button>
      </div>
    </div>

    <div class="filter-bar">
      <div class="search-input">
        <span class="search-input__icon">${iconSvg('search')}</span>
        <input class="input" id="prod-search" placeholder="Search product name" value="${esc(state.q)}" />
      </div>
      <select class="select" id="prod-org"><option value="">All organizations</option></select>
      <select class="select" id="prod-status">
        <option value="active">Available</option>
        <option value="archived">Not Available</option>
        <option value="all">All</option>
      </select>
    </div>

    <div class="card">
      <div class="table-wrap" id="prod-table">
        <div class="loading-block"><div class="spinner"></div><span>Loading products…</span></div>
      </div>
      <div id="prod-pagination"></div>
    </div>
  `, 'Merchandise');
  wireLayoutEvents(outlet, { isAdmin: true });

  let orgs = [];
  try {
    // Reading the organization *list* is public; managing organizations is
    // super-admin only. A regular admin still needs the codes to create a
    // product, so this must not hit /admin/organizations (403 for them).
    orgs = await api.get('/organizations');
    const orgSelect = outlet.querySelector('#prod-org');
    orgSelect.insertAdjacentHTML('beforeend',
      orgs.map((o) => `<option value="${esc(o.code)}">${esc(o.code)}</option>`).join(''));
    // Reflect a ?org=CODE deep link (from an organization card) in the control.
    if (state.org && [...orgSelect.options].some((o) => o.value === state.org)) orgSelect.value = state.org;
  } catch { /* non-fatal */ }

  const tableEl = outlet.querySelector('#prod-table');
  const pagEl = outlet.querySelector('#prod-pagination');

  async function load() {
    tableEl.innerHTML = `<div class="loading-block"><div class="spinner"></div><span>Loading…</span></div>`;
    const query = new URLSearchParams({ status: state.status, page: state.page, limit: 12 });
    if (state.q) query.set('q', state.q);
    if (state.org) query.set('org', state.org);

    try {
      const { data, meta } = await api.get(`/admin/products?${query}`);
      if (!data.length) {
        tableEl.innerHTML = emptyState({
          icon: 'tag', title: 'No products found',
          message: 'Adjust the filters or create a new product.',
        });
        pagEl.innerHTML = '';
        return;
      }

      tableEl.innerHTML = `<table class="table">
        <thead><tr>
          <th>Product</th><th>Organization</th><th>Category</th><th>Price</th>
          <th>Stock</th><th>Status</th><th>Actions</th>
        </tr></thead>
        <tbody>
          ${data.map((p) => `<tr>
            <td>
              <div style="display:flex;align-items:center;gap:10px">
                <span style="width:38px;height:38px;border-radius:8px;overflow:hidden;flex-shrink:0;background:var(--bg-subtle)">
                  ${mediaMarkup(p)}
                </span>
                <span>
                  <span class="table__strong" style="display:block">${esc(p.name)}</span>
                  <span class="tiny muted">${esc(p.slug)}</span>
                </span>
              </div>
            </td>
            <td><span class="badge badge--blue">${esc(p.organization)}</span></td>
            <td>${esc(p.category)}</td>
            <td class="table__strong">${fmtMoney(p.price)}</td>
            <td><span class="badge ${p.stock === 0 ? 'badge--gray' : p.stock <= 10 ? 'badge--amber' : 'badge--green'}">${p.stock}</span></td>
            <td><span class="badge ${p.status === 'active' ? 'badge--green' : 'badge--gray'}">${esc(productStatusLabel(p.status))}</span></td>
            <td><div class="table__actions">
              <button class="btn btn--ghost btn--xs" data-edit="${p.id}">${iconSvg('edit')} Edit</button>
              ${p.status === 'active'
                ? `<button class="btn btn--danger btn--xs" data-archive="${p.id}">${iconSvg('trash')} Mark Not Available</button>`
                : ''}
            </div></td>
          </tr>`).join('')}
        </tbody>
      </table>`;
      pagEl.innerHTML = paginationMarkup(meta);
    } catch (err) {
      tableEl.innerHTML = errorBlock(err.message);
    }
  }

  function openCreate() {
    let imageField;
    const modal = openModal({
      title: 'Add product',
      subtitle: 'The product appears in the catalog immediately.',
      wide: true,
      body: productForm(null, orgs),
      footer: `<button class="btn btn--ghost" data-act="cancel">Cancel</button>
               <button class="btn btn--primary" data-act="save">Create product</button>`,
      onClose: () => imageField?.cleanup(),
    });

    imageField = createImageField({ product: null });
    modal.root.querySelector('#p-image-slot').appendChild(imageField.element);
    wireVariantEditor(modal.root);

    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
    modal.root.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      if (imageField.isUploading()) {
        modal.root.querySelector('#product-alert').innerHTML =
          `<div class="alert alert--error">${iconSvg('alert')}<span>Wait for the image upload to finish before saving.</span></div>`;
        return;
      }
      button.disabled = true;
      try {
        await api.post('/admin/products', {
          name: modal.root.querySelector('#p-name').value.trim(),
          organization: modal.root.querySelector('#p-org').value,
          category: modal.root.querySelector('#p-category').value.trim(),
          basePrice: modal.root.querySelector('#p-price').value,
          description: modal.root.querySelector('#p-desc').value.trim(),
          imageUrl: imageField.getValue(),
          variants: readVariantEditor(modal.root).additions,
        });
        await imageField.commit();
        toast('Product created.', 'success');
        modal.close();
        load();
      } catch (err) {
        await imageField.rollback();
        modal.root.querySelector('#product-alert').innerHTML =
          `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`;
        button.disabled = false;
      }
    });
  }

  async function openEdit(id) {
    const product = await api.get(`/admin/products/${id}`);
    let imageField;
    const modal = openModal({
      title: `Edit ${product.name}`,
      subtitle: `${product.organization} · ${product.variants.length} variant(s)`,
      wide: true,
      body: productForm(product, orgs),
      footer: `<button class="btn btn--ghost" data-act="cancel">Cancel</button>
               <button class="btn btn--primary" data-act="save">Save changes</button>`,
      onClose: () => imageField?.cleanup(),
    });

    imageField = createImageField({ product });
    modal.root.querySelector('#p-image-slot').appendChild(imageField.element);
    wireVariantEditor(modal.root, {
      onRemoveExisting: async (variantId, row) => {
        if (!confirmDialog('Remove this option? Cart lines for it are removed too.')) return;
        try {
          await api.delete(`/admin/products/${id}/variants/${variantId}`);
          row.remove();
          toast('Option removed.', 'success');
        } catch (err) {
          toast(err.message, 'error');
        }
      },
    });

    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
    modal.root.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      let productSaved = false;
      if (imageField.isUploading()) {
        modal.root.querySelector('#product-alert').innerHTML =
          `<div class="alert alert--error">${iconSvg('alert')}<span>Wait for the image upload to finish before saving.</span></div>`;
        return;
      }
      button.disabled = true;
      try {
        await api.patch(`/admin/products/${id}`, {
          name: modal.root.querySelector('#p-name').value.trim(),
          category: modal.root.querySelector('#p-category').value.trim(),
          basePrice: modal.root.querySelector('#p-price').value,
          description: modal.root.querySelector('#p-desc').value.trim(),
          status: modal.root.querySelector('#p-status').value,
          imageUrl: imageField.getValue(),
        });
        productSaved = true;

        // Persist each option change individually so partial failures are visible.
        const { updates, additions } = readVariantEditor(modal.root);
        for (const u of updates) {
          await api.patch(`/admin/variants/${u.id}`, { stock: u.stock });
        }
        for (const a of additions) {
          await api.post(`/admin/products/${id}/variants`, a);
        }

        await imageField.commit();
        toast('Product updated.', 'success');
        modal.close();
        load();
      } catch (err) {
        if (productSaved && imageField.getValue() !== (product.imageUrl || '')) {
          await api.patch(`/admin/products/${id}`, { imageUrl: product.imageUrl || '' }).catch(() => null);
        }
        await imageField.rollback();
        modal.root.querySelector('#product-alert').innerHTML =
          `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`;
        button.disabled = false;
      }
    });
  }

  outlet.querySelector('#add-product').addEventListener('click', openCreate);
  outlet.querySelector('#prod-search').addEventListener('input', debounce((event) => {
    state.q = event.target.value.trim();
    state.page = 1;
    load();
  }, 320));
  outlet.querySelector('#prod-org').addEventListener('change', (event) => {
    state.org = event.target.value; state.page = 1; load();
  });
  outlet.querySelector('#prod-status').addEventListener('change', (event) => {
    state.status = event.target.value; state.page = 1; load();
  });

  pagEl.addEventListener('click', (event) => {
    const button = event.target.closest('[data-page]');
    if (!button || button.disabled) return;
    state.page = Number(button.dataset.page);
    load();
  });

  tableEl.addEventListener('click', async (event) => {
    const editBtn = event.target.closest('[data-edit]');
    if (editBtn) { openEdit(Number(editBtn.dataset.edit)); return; }

    const archiveBtn = event.target.closest('[data-archive]');
    if (archiveBtn) {
      const ok = await confirmDialog({
        title: 'Mark as Not Available?',
        message: 'The product disappears from the student catalog and can no longer be ordered. Existing orders keep their snapshot. You can make it Available again by editing it.',
        confirmLabel: 'Mark Not Available', danger: true,
      });
      if (!ok) return;
      try {
        await api.delete(`/admin/products/${archiveBtn.dataset.archive}`);
        toast('Product marked Not Available.', 'success');
        load();
      } catch (err) {
        toast(err.message, 'error');
      }
    }
  });

  load();
}

/* ------------------------------------------------------------------ inventory */
export async function adminInventoryPage({ outlet }) {
  outlet.innerHTML = await adminLayout(`
    <div class="page-head">
      <div class="page-head__text">
        <h1>Inventory</h1>
        <p class="page-head__sub">Stock levels by variant, with low-stock and out-of-stock alerts.</p>
      </div>
    </div>
    <div class="kpi-grid" id="inv-kpis"></div>
    <div class="card">
      <div class="card__head">
        <div><div class="card__title">Stock by product</div>
          <div class="card__sub">Click a row to adjust variant quantities</div></div>
      </div>
      <div class="table-wrap" id="inv-table">
        <div class="loading-block"><div class="spinner"></div><span>Loading inventory…</span></div>
      </div>
    </div>
  `, 'Inventory');
  wireLayoutEvents(outlet, { isAdmin: true });

  const tableEl = outlet.querySelector('#inv-table');

  async function load() {
    try {
      const { data } = await api.get('/admin/products?status=active&limit=100');
      const outOfStock = data.filter((p) => p.stock === 0).length;
      const lowStock = data.filter((p) => p.stock > 0 && p.stock <= 10).length;
      const totalUnits = data.reduce((sum, p) => sum + p.stock, 0);

      outlet.querySelector('#inv-kpis').innerHTML = `
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Active products</span>
          <span class="kpi__icon">${iconSvg('tag')}</span></div>
          <div class="kpi__value">${data.length}</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Total units in stock</span>
          <span class="kpi__icon kpi__icon--green">${iconSvg('box')}</span></div>
          <div class="kpi__value">${totalUnits}</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Low stock</span>
          <span class="kpi__icon kpi__icon--amber">${iconSvg('alert')}</span></div>
          <div class="kpi__value">${lowStock}</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Out of stock</span>
          <span class="kpi__icon kpi__icon--red">${iconSvg('alert')}</span></div>
          <div class="kpi__value">${outOfStock}</div></div>`;

      tableEl.innerHTML = `<table class="table">
        <thead><tr><th>Product</th><th>Organization</th><th>Total stock</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>
          ${data.length ? data.map((p) => `<tr>
            <td class="table__strong">${esc(p.name)}</td>
            <td><span class="badge badge--blue">${esc(p.organization)}</span></td>
            <td>${p.stock} units</td>
            <td><span class="badge ${p.stock === 0 ? 'badge--gray' : p.stock <= 10 ? 'badge--amber' : 'badge--green'}">
              ${p.stock === 0 ? 'Out of stock' : p.stock <= 10 ? 'Low stock' : 'Healthy'}</span></td>
            <td><a class="btn btn--ghost btn--xs" href="/admin/inventory?edit=${p.id}" data-restock="${p.id}">
              ${iconSvg('edit')} Restock</a></td>
          </tr>`).join('') : '<tr><td colspan="5" class="muted center">No active products</td></tr>'}
        </tbody>
      </table>`;

      tableEl.querySelectorAll('[data-restock]').forEach((button) => {
        button.addEventListener('click', async (event) => {
          event.preventDefault();
          const product = await api.get(`/admin/products/${button.dataset.restock}`);
          const modal = openModal({
            title: `Restock ${product.name}`,
            subtitle: 'Set the stock quantity for each variant.',
            body: `<form id="restock-form">${product.variants.map((v) => `
              <div class="field">
                <label class="field__label">${esc(v.label || v.optionValue || v.size)}
                  <span class="tiny muted">· ${esc(v.sku)}</span></label>
                <input class="input" type="number" min="0" value="${v.stock}" data-variant="${v.id}" />
              </div>`).join('')}</form>`,
            footer: `<button class="btn btn--ghost" data-act="cancel">Cancel</button>
                     <button class="btn btn--primary" data-act="save">Save stock</button>`,
          });

          modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
          modal.root.querySelector('[data-act="save"]').addEventListener('click', async () => {
            try {
              for (const input of modal.root.querySelectorAll('[data-variant]')) {
                await api.patch(`/admin/variants/${input.dataset.variant}`, { stock: Number(input.value) });
              }
              toast('Stock updated.', 'success');
              modal.close();
              load();
            } catch (err) {
              toast(err.message, 'error');
            }
          });
        });
      });
    } catch (err) {
      tableEl.innerHTML = errorBlock(err.message);
    }
  }

  load();
}
