import { api } from '../../api.js';
import { esc, iconSvg, errorBlock, toast, openModal } from '../../dom.js';
import { adminLayout, wireLayoutEvents } from '../../layouts.js';

const CATEGORIES = ['Student Organization', 'Academic Organization', 'Student Council', 'Program / Committee', 'Office'];
const COLOR_PRESETS = ['#2563EB', '#7C3AED', '#DB2777', '#EA580C', '#16A34A', '#0891B2', '#334155'];

/**
 * Accent colour picker: presets, a custom colour input, the HEX value in
 * text, and a live preview of how the code badge looks with it.
 */
function colorField(id, value) {
  const safe = /^#[0-9A-Fa-f]{6}$/.test(value ?? '') ? value : '#2563EB';
  return `<div class="field"><label class="field__label">Accent color</label>
    <div class="color-picker">
      ${COLOR_PRESETS.map((c) => `<button type="button" class="color-picker__swatch" data-preset="${c}" style="background:${c}"
          aria-label="Use ${c}" ${c.toLowerCase() === safe.toLowerCase() ? 'aria-pressed="true"' : ''}></button>`).join('')}
      <input class="input color-picker__custom" id="${id}" type="color" value="${safe}" aria-label="Custom color" />
      <input class="input color-picker__hex" id="${id}-hex" value="${safe.toUpperCase()}" maxlength="7" aria-label="Color hex value" spellcheck="false" />
      <span class="org-code-preview" id="${id}-preview" style="background:${safe}1a;color:${safe}">AB</span>
    </div>
    <span class="field__hint">Used for the organization badge and cards.</span></div>`;
}

/** Keeps the custom input, the HEX text and the preview in sync. */
function wireColorField(root, id) {
  const custom = root.querySelector(`#${id}`);
  const hex = root.querySelector(`#${id}-hex`);
  const preview = root.querySelector(`#${id}-preview`);
  const apply = (color) => {
    if (!/^#[0-9A-Fa-f]{6}$/.test(color)) return false;
    custom.value = color.toUpperCase();
    hex.value = color.toUpperCase();
    preview.style.background = `${color}1a`;
    preview.style.color = color;
    root.querySelectorAll('[data-preset]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.preset.toLowerCase() === color.toLowerCase())));
    return true;
  };
  custom.addEventListener('input', () => apply(custom.value));
  hex.addEventListener('input', () => { let v = hex.value.trim(); if (!v.startsWith('#')) v = `#${v}`; if (v.length === 4) v = `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`; apply(v); });
  root.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => apply(b.dataset.preset)));
  return () => custom.value;
}

/** The organization's identity, shown prominently in confirmations. */
function orgIdentity(org) {
  return `<div class="org-identity">
    <span class="org-card__icon" style="background:${esc(org.accentColor)}1a;color:${esc(org.accentColor)}">${esc(org.code.slice(0, 2))}</span>
    <div><div class="strong">${esc(org.name)}</div>
      <div class="tiny muted">Code <strong>${esc(org.code)}</strong> · ${esc(org.category)} · ${esc(org.status)}</div></div>
  </div>`;
}

const countText = (n, singular, plural = `${singular}s`) => `${n} ${n === 1 ? singular : plural}`;

export async function adminOrganizationsPage({ outlet }) {
  outlet.innerHTML = await adminLayout(`
    <div class="page-head">
      <div class="page-head__text">
        <h1>Organization management</h1>
        <p class="page-head__sub">Manage CICS organizations, merchandise catalogs, and administrator access.</p>
      </div>
      <div class="page-head__actions">
        <button class="btn btn--primary" id="add-org">${iconSvg('plus')} Add organization</button>
      </div>
    </div>
    <div id="orgs-body"><div class="loading-block"><div class="spinner"></div><span>Loading organizations…</span></div></div>
  `, 'Organizations');
  wireLayoutEvents(outlet, { isAdmin: true });

  const body = outlet.querySelector('#orgs-body');
  let allOrgs = [];
  const filters = { q: '', status: '', category: '' };

  function renderList() {
    const orgs = allOrgs.filter((o) => {
      if (filters.status && o.status !== filters.status) return false;
      if (filters.category && o.category !== filters.category) return false;
      if (filters.q) {
        const hay = `${o.code} ${o.name} ${o.description ?? ''} ${o.category} ${o.leader ?? ''} ${o.leaderEmail ?? ''}`.toLowerCase();
        if (!hay.includes(filters.q.toLowerCase())) return false;
      }
      return true;
    });
    const totals = allOrgs.reduce((acc, o) => ({
      members: acc.members + o.members,
      products: acc.products + o.products,
      orders: acc.orders + o.orders,
    }), { members: 0, products: 0, orders: 0 });
    const categories = [...new Set(allOrgs.map((o) => o.category).filter(Boolean))].sort();

    body.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Total organizations</span>
          <span class="kpi__icon">${iconSvg('org')}</span></div>
          <div class="kpi__value">${allOrgs.length}</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Total members</span>
          <span class="kpi__icon kpi__icon--purple">${iconSvg('users')}</span></div>
          <div class="kpi__value">${totals.members}</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Products listed</span>
          <span class="kpi__icon kpi__icon--amber">${iconSvg('tag')}</span></div>
          <div class="kpi__value">${totals.products}</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Orders completed</span>
          <span class="kpi__icon kpi__icon--amber">${iconSvg('receipt')}</span></div>
          <div class="kpi__value">${totals.orders}</div></div>
      </div>

      <div class="filter-bar">
        <div class="search-input">
          <span class="search-input__icon">${iconSvg('search')}</span>
          <input class="input" id="org-search" placeholder="Search code, name, description, or administrator" value="${esc(filters.q)}" />
        </div>
        <select class="select" id="org-status">
          <option value="">All statuses</option>
          <option value="active" ${filters.status === 'active' ? 'selected' : ''}>Active</option>
          <option value="inactive" ${filters.status === 'inactive' ? 'selected' : ''}>Inactive</option>
        </select>
        <select class="select" id="org-category">
          <option value="">All categories</option>
          ${categories.map((c) => `<option value="${esc(c)}" ${filters.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
        </select>
        <span class="tiny muted" style="margin-left:auto;white-space:nowrap">${orgs.length} of ${allOrgs.length} shown</span>
      </div>

      ${allOrgs.length ? '' : `<div class="card" style="margin-bottom:16px"><div class="card__body">
        <div class="table-empty">No organizations yet. Create one to start publishing merchandise.</div>
      </div></div>`}
      ${allOrgs.length && !orgs.length ? `<div class="card" style="margin-bottom:16px"><div class="card__body">
        <div class="table-empty">No organizations match these filters.</div>
      </div></div>` : ''}
      <div class="org-grid" style="grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:16px">
        ${orgs.map((org) => `
          <div class="card" data-org-card="${org.id}">
            <div class="card__body">
              <div style="display:flex;align-items:center;gap:12px;margin-bottom:16px">
                <span class="org-card__icon" style="width:40px;height:40px;font-size:11px;background:${esc(org.accentColor)}1a;color:${esc(org.accentColor)}">
                  ${esc(org.code.slice(0, 2))}
                </span>
                <div style="min-width:0">
                  <div class="strong" style="font-size:14px" title="${esc(org.name)}">${esc(org.name)}</div>
                  <div class="tiny muted">${esc(org.code)} · ${esc(org.category)}</div>
                </div>
                <span class="badge ${org.status === 'active' ? 'badge--green' : 'badge--gray'} ml-auto">
                  ${esc(org.status)}
                </span>
              </div>

              <div class="kpi-grid" style="grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:14px">
                <div class="telemetry"><div class="telemetry__label">Members</div>
                  <div class="telemetry__value">${org.members}</div></div>
                <div class="telemetry"><div class="telemetry__label">Products</div>
                  <div class="telemetry__value">${org.products}${org.productsTotal > org.products ? `<small class="tiny muted"> /${org.productsTotal}</small>` : ''}</div></div>
                <div class="telemetry"><div class="telemetry__label">Orders</div>
                  <div class="telemetry__value">${org.orders}${org.ordersTotal > org.orders ? `<small class="tiny muted"> /${org.ordersTotal}</small>` : ''}</div></div>
              </div>

              <div class="info-list" style="margin-bottom:14px">
                <div class="info-row"><span class="info-row__label">Assigned administrator</span>
                  <span class="info-row__value">${org.leader
                    ? `${esc(org.leader)}${org.leaderEmail ? `<small class="tiny muted">${esc(org.leaderEmail)}</small>` : ''}`
                    : 'Unassigned'}</span></div>
              </div>

              <div style="display:flex;gap:8px">
                <button class="btn btn--ghost btn--sm flex-1" data-view="${org.id}">${iconSvg('eye')} View</button>
                <button class="btn btn--ghost btn--sm flex-1" data-edit="${org.id}">${iconSvg('edit')} Edit</button>
              </div>
              <div style="display:flex;gap:8px;margin-top:8px">
                <a class="btn btn--ghost btn--sm flex-1" href="/admin/merchandise?org=${encodeURIComponent(org.code)}" data-link>
                  ${iconSvg('chart')} Catalog
                </a>
                <button class="btn btn--danger btn--sm flex-1" data-delete="${org.id}"
                  title="${org.hasRecords ? 'Has members, products or orders — deletion is blocked; deactivation is offered instead' : 'No members, products or orders — safe to delete'}">
                  ${iconSvg('trash')} Delete
                </button>
              </div>
            </div>
          </div>`).join('')}
      </div>`;

    body.querySelector('#org-search').addEventListener('input', (e) => { filters.q = e.target.value.trim(); renderList(); body.querySelector('#org-search').focus(); });
    body.querySelector('#org-status').addEventListener('change', (e) => { filters.status = e.target.value; renderList(); });
    body.querySelector('#org-category').addEventListener('change', (e) => { filters.category = e.target.value; renderList(); });
    body.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => openDetails(orgs.find((o) => o.id === Number(button.dataset.view)), load)));
    body.querySelectorAll('[data-edit]').forEach((button) => button.addEventListener('click', () => openEdit(orgs.find((o) => o.id === Number(button.dataset.edit)), load)));
    body.querySelectorAll('[data-delete]').forEach((button) => button.addEventListener('click', () => openDelete(orgs.find((o) => o.id === Number(button.dataset.delete)), load)));
  }

  async function load() {
    try {
      allOrgs = await api.get('/admin/organizations');
      renderList();
    } catch (err) {
      body.innerHTML = errorBlock(err.message);
    }
  }

  async function fetchDetails(id) {
    return api.get(`/admin/organizations/${id}`);
  }

  /** Deactivate = hide from the storefront, keep every record. */
  async function deactivate(org, modal) {
    try {
      await api.patch(`/admin/organizations/${org.id}`, { status: 'inactive' });
      toast(`${org.code} deactivated. Its records are kept.`, 'success');
      modal.close();
      load();
    } catch (err) {
      modal.root.querySelector('#org-alert').innerHTML =
        `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`;
    }
  }

  function countsGrid(d) {
    const cell = (label, value, hint = '') => `<div class="telemetry"><div class="telemetry__label">${label}</div>
      <div class="telemetry__value">${value}</div>${hint ? `<div class="tiny muted">${hint}</div>` : ''}</div>`;
    return `<div class="kpi-grid" style="grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:14px">
      ${cell('Members', d.dependencies.users, d.leader ? `admin: ${esc(d.leader)}` : 'no admin')}
      ${cell('Products', d.dependencies.products, `${d.products} active`)}
      ${cell('Orders', d.dependencies.orders, `${d.orders} completed`)}
      ${cell('Cart lines', d.dependencies.cartItems)}
      ${cell('Variants', d.dependencies.variants)}
      ${cell('Images', d.dependencies.images)}
      ${cell('Order items', d.dependencies.orderItems)}
      ${cell('Deletion', d.canDelete ? 'Allowed' : 'Blocked', d.canDelete ? 'empty organization' : 'has records')}
    </div>`;
  }

  function openDetails(org, reload) {
    if (!org) return;
    const modal = openModal({
      title: `Organization details`,
      subtitle: `${org.code} · ${org.name}`,
      wide: true,
      body: `<div class="loading-block"><div class="spinner"></div><span>Loading organization…</span></div><div id="org-alert"></div>`,
      footer: `<button class="btn btn--ghost" data-act="cancel">Close</button>
               <button class="btn btn--ghost" data-act="edit">${iconSvg('edit')} Edit</button>
               ${org.status === 'active' ? `<button class="btn btn--ghost" data-act="deactivate">Deactivate</button>` : ''}
               <button class="btn btn--danger" data-act="delete">${iconSvg('trash')} Delete…</button>`,
    });
    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
    modal.root.querySelector('[data-act="edit"]').addEventListener('click', () => { modal.close(); openEdit(org, reload); });
    modal.root.querySelector('[data-act="delete"]').addEventListener('click', () => { modal.close(); openDelete(org, reload); });
    modal.root.querySelector('[data-act="deactivate"]')?.addEventListener('click', () => deactivate(org, modal));

    fetchDetails(org.id).then((d) => {
      modal.root.querySelector('.modal__body').innerHTML = `
        ${orgIdentity(d)}
        <div class="info-list" style="margin-bottom:14px">
          <div class="info-row"><span class="info-row__label">Status</span>
            <span class="info-row__value"><span class="badge ${d.status === 'active' ? 'badge--green' : 'badge--gray'}">${esc(d.status)}</span></span></div>
          <div class="info-row"><span class="info-row__label">Category</span><span class="info-row__value">${esc(d.category)}</span></div>
          <div class="info-row"><span class="info-row__label">Accent color</span>
            <span class="info-row__value"><span class="badge" style="background:${esc(d.accentColor)}1a;color:${esc(d.accentColor)}">${esc(d.accentColor)}</span></span></div>
          <div class="info-row"><span class="info-row__label">Created</span><span class="info-row__value">${esc(String(d.createdAt ?? '').slice(0, 10))}</span></div>
          <div class="info-row"><span class="info-row__label">Description</span>
            <span class="info-row__value" style="white-space:pre-line">${d.description ? esc(d.description) : '<span class="muted">—</span>'}</span></div>
        </div>
        ${countsGrid(d)}
        <h4 class="tiny muted" style="margin:0 0 8px;text-transform:uppercase;letter-spacing:.04em">Members (${d.users.length}${d.dependencies.users > d.users.length ? ` of ${d.dependencies.users}` : ''})</h4>
        ${d.users.length ? `<div class="table-wrap" style="margin-bottom:14px"><table class="table">
          <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th></tr></thead>
          <tbody>${d.users.map((u) => `<tr><td>${esc(u.name)} <small class="muted">${esc(u.userCode)}</small></td>
            <td>${esc(u.email)}</td><td>${esc(u.role)}</td>
            <td><span class="badge ${u.status === 'active' ? 'badge--green' : 'badge--gray'}">${esc(u.status)}</span></td></tr>`).join('')}</tbody>
        </table></div>` : `<div class="table-empty" style="margin-bottom:14px">No users are assigned to this organization.</div>`}
        <h4 class="tiny muted" style="margin:0 0 8px;text-transform:uppercase;letter-spacing:.04em">Merchandise (${d.products.length}${d.dependencies.products > d.products.length ? ` of ${d.dependencies.products}` : ''})</h4>
        ${d.products.length ? `<div class="table-wrap"><table class="table">
          <thead><tr><th>Product</th><th>Price</th><th>Status</th></tr></thead>
          <tbody>${d.products.map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(String(p.price))}</td>
            <td><span class="badge ${p.status === 'active' ? 'badge--green' : 'badge--gray'}">${esc(p.statusLabel)}</span></td></tr>`).join('')}</tbody>
        </table></div>` : `<div class="table-empty">No products belong to this organization.</div>`}
        <div id="org-alert"></div>`;
    }).catch((err) => {
      modal.root.querySelector('.modal__body').innerHTML = errorBlock(err.message);
    });
  }

  /**
   * Permanent delete with an explicit confirmation. The server is the source
   * of truth: the dialog loads the record's dependencies first and either
   * offers "Delete permanently" (empty organization) or explains exactly why
   * deletion is blocked and offers deactivation instead. A 409 from the DELETE
   * itself (something was attached in between) switches to the blocked view.
   */
  function openDelete(org, reload) {
    if (!org) return;
    const modal = openModal({
      title: 'Delete organization?',
      subtitle: 'This cannot be undone.',
      body: `<div class="loading-block"><div class="spinner"></div><span>Checking this organization's records…</span></div><div id="org-alert"></div>`,
      footer: `<button class="btn btn--ghost" data-act="cancel">Cancel</button>`,
    });
    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);

    const renderBlocked = (d, blockers) => {
      modal.root.querySelector('.modal__body').innerHTML = `
        ${orgIdentity(d)}
        <div class="alert alert--warn">${iconSvg('alert')}<div>
          <strong>${esc(d.name)} (${esc(d.code)}) cannot be deleted.</strong><br>
          It has records that must be preserved:
          <ul style="margin:6px 0 0 18px">${blockers.map((b) => `<li>${countText(b.count, 'record')} — ${esc(b.label)}</li>`).join('')}</ul>
        </div></div>
        <p class="tiny muted" style="margin:0">Deleting would destroy these products or detach them from their orders and members, and the order history would lose the organization it belongs to. Deactivate the organization instead: it is hidden from the storefront and can no longer sell, while every order, product, and member keeps its history.</p>
        <div id="org-alert"></div>`;
      modal.root.querySelector('.modal__foot').innerHTML = `
        <button class="btn btn--ghost" data-act="cancel">Keep it</button>
        ${d.status === 'active' ? `<button class="btn btn--primary" data-act="deactivate">Deactivate instead</button>` : `<span class="tiny muted" style="align-self:center">Already inactive — nothing else to do.</span>`}`;
      modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
      modal.root.querySelector('[data-act="deactivate"]')?.addEventListener('click', () => deactivate(d, modal));
    };

    const renderSafe = (d) => {
      modal.root.querySelector('.modal__body').innerHTML = `
        ${orgIdentity(d)}
        <div class="alert alert--info">${iconSvg('shield')}<div>
          <strong>${esc(d.name)} (${esc(d.code)}) has no members, products, cart lines, or orders.</strong><br>
          Deleting it permanently removes the organization record. Nothing else is affected; the activity log keeps a record of who deleted it.
        </div></div>
        <div id="org-alert"></div>`;
      modal.root.querySelector('.modal__foot').innerHTML = `
        <button class="btn btn--ghost" data-act="cancel">Cancel</button>
        <button class="btn btn--danger" data-act="confirm">${iconSvg('trash')} Delete ${esc(d.code)} permanently</button>`;
      modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
      modal.root.querySelector('[data-act="confirm"]').addEventListener('click', async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await api.delete(`/admin/organizations/${d.id}`);
          toast(`Organization ${d.code} deleted.`, 'success');
          modal.close();
          reload();
        } catch (err) {
          if (err.status === 409 && Array.isArray(err.fields?.blockers) && err.fields.blockers.length) {
            renderBlocked(d, err.fields.blockers);
          } else {
            modal.root.querySelector('#org-alert').innerHTML =
              `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`;
            button.disabled = false;
          }
        }
      });
    };

    fetchDetails(org.id).then((d) => (d.canDelete ? renderSafe(d) : renderBlocked(d, d.blockers)))
      .catch((err) => { modal.root.querySelector('.modal__body').innerHTML = errorBlock(err.message); });
  }

  outlet.querySelector('#add-org').addEventListener('click', () => {
    const modal = openModal({
      title: 'Add organization',
      body: `<form id="org-form">
        <div class="form-row">
          <div class="field"><label class="field__label">Code</label>
            <input class="input" id="o-code" placeholder="e.g. JPCS" minlength="2" maxlength="20" required
                   pattern="[A-Za-z0-9]{2,20}" autocomplete="off" />
            <span class="field__hint">2–20 letters or numbers, no spaces. Shown on products and orders (upper-cased automatically); it cannot be confused with another organization.</span></div>
          <div class="field"><label class="field__label">Category</label>
            <select class="select" id="o-category">${CATEGORIES.map((c) => `<option>${c}</option>`).join('')}</select></div>
        </div>
        <div class="field"><label class="field__label">Name</label>
          <input class="input" id="o-name" required placeholder="Full organization name" /></div>
        <div class="field"><label class="field__label">Description <span class="muted">(optional)</span></label>
          <textarea class="textarea" id="o-desc" rows="3" placeholder="What the organization is, what it sells or organizes. Line breaks are kept."></textarea></div>
        ${colorField('o-color', '#2563EB')}
        <div class="field"><label class="field__label">Status</label>
          <select class="select" id="o-status">
            <option value="active">Active — visible in the storefront; its products can be ordered</option>
            <option value="inactive">Inactive — hidden from the storefront; records and orders are kept</option>
          </select></div>
        <div id="org-alert"></div>
      </form>`,
      footer: `<button class="btn btn--ghost" data-act="cancel">Cancel</button>
               <button class="btn btn--primary" data-act="save">Create organization</button>`,
    });

    const readColor = wireColorField(modal.root, 'o-color');
    modal.root.querySelector('#o-code').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
    modal.root.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await api.post('/admin/organizations', {
          code: modal.root.querySelector('#o-code').value.trim().toUpperCase(),
          name: modal.root.querySelector('#o-name').value.trim(),
          description: modal.root.querySelector('#o-desc').value.trim(),
          category: modal.root.querySelector('#o-category').value.trim(),
          accentColor: readColor(),
          status: modal.root.querySelector('#o-status').value,
        });
        toast('Organization created.', 'success');
        modal.close();
        load();
      } catch (err) {
        modal.root.querySelector('#org-alert').innerHTML =
          `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`;
        button.disabled = false;
      }
    });
  });

  function openEdit(org, reload) {
    if (!org) return;
    const modal = openModal({
      title: `Edit ${org.code}`,
      body: `<form id="org-edit">
        <div class="field"><label class="field__label">Code</label>
          <input class="input" id="e-code" value="${esc(org.code)}" minlength="2" maxlength="20" required /></div>
        <div class="field"><label class="field__label">Name</label>
          <input class="input" id="e-name" value="${esc(org.name)}" /></div>
        <div class="field"><label class="field__label">Description <span class="muted">(optional)</span></label>
          <textarea class="textarea" id="e-desc" rows="3">${esc(org.description ?? '')}</textarea></div>
        <div class="form-row">
          <div class="field"><label class="field__label">Category</label>
            <select class="select" id="e-category">
              ${[...new Set([...CATEGORIES, org.category].filter(Boolean))].map((c) => `<option ${c === org.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}
            </select></div>
          <div class="field"><label class="field__label">Status</label>
            <select class="select" id="e-status">
              <option value="active" ${org.status === 'active' ? 'selected' : ''}>Active — visible in the storefront; its products can be ordered</option>
              <option value="inactive" ${org.status === 'inactive' ? 'selected' : ''}>Inactive — hidden from the storefront; records and orders are kept</option>
            </select></div>
        </div>
        ${colorField('e-color', org.accentColor)}
        <div id="org-alert"></div>
      </form>`,
      footer: `<button class="btn btn--ghost" data-act="cancel">Cancel</button>
               <button class="btn btn--primary" data-act="save">Save changes</button>`,
    });

    const readColor = wireColorField(modal.root, 'e-color');
    modal.root.querySelector('#e-code').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
    modal.root.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await api.patch(`/admin/organizations/${org.id}`, {
          code: modal.root.querySelector('#e-code').value.trim().toUpperCase(),
          name: modal.root.querySelector('#e-name').value.trim(),
          description: modal.root.querySelector('#e-desc').value.trim(),
          category: modal.root.querySelector('#e-category').value.trim(),
          status: modal.root.querySelector('#e-status').value,
          accentColor: readColor(),
        });
        toast('Organization updated.', 'success');
        modal.close();
        reload();
      } catch (err) {
        modal.root.querySelector('#org-alert').innerHTML =
          `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`;
        button.disabled = false;
      }
    });
  }

  load();
}
