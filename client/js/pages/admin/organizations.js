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

  async function load() {
    try {
      const orgs = await api.get('/admin/organizations');
      const totals = orgs.reduce((acc, o) => ({
        members: acc.members + o.members,
        products: acc.products + o.products,
        orders: acc.orders + o.orders,
      }), { members: 0, products: 0, orders: 0 });

      body.innerHTML = `
        <div class="kpi-grid">
          <div class="kpi"><div class="kpi__top"><span class="kpi__label">Total organizations</span>
            <span class="kpi__icon">${iconSvg('org')}</span></div>
            <div class="kpi__value">${orgs.length}</div></div>
          <div class="kpi"><div class="kpi__top"><span class="kpi__label">Total members</span>
            <span class="kpi__icon kpi__icon--purple">${iconSvg('users')}</span></div>
            <div class="kpi__value">${totals.members}</div></div>
          <div class="kpi"><div class="kpi__top"><span class="kpi__label">Products listed</span>
            <span class="kpi__icon kpi__icon--green">${iconSvg('tag')}</span></div>
            <div class="kpi__value">${totals.products}</div></div>
          <div class="kpi"><div class="kpi__top"><span class="kpi__label">Orders completed</span>
            <span class="kpi__icon kpi__icon--amber">${iconSvg('receipt')}</span></div>
            <div class="kpi__value">${totals.orders}</div></div>
        </div>

        ${orgs.length ? '' : `<div class="card" style="margin-bottom:16px"><div class="card__body">
          <div class="table-empty">No organizations yet. Create one to start publishing merchandise.</div>
        </div></div>`}
        <div class="org-grid" style="grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:16px">
          ${orgs.map((org) => `
            <div class="card">
              <div class="card__body">
                <div style="display:flex;align-items:center;gap:12px;margin-bottom:16px">
                  <span class="org-card__icon" style="width:40px;height:40px;font-size:11px;background:${org.accentColor}1a;color:${org.accentColor}">
                    ${esc(org.code.slice(0, 2))}
                  </span>
                  <div>
                    <div class="strong" style="font-size:14px">${esc(org.code)}</div>
                    <div class="tiny muted">${esc(org.category)}</div>
                  </div>
                  <span class="badge ${org.status === 'active' ? 'badge--green' : 'badge--gray'} ml-auto">
                    ${esc(org.status)}
                  </span>
                </div>

                <div class="kpi-grid" style="grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:14px">
                  <div class="telemetry"><div class="telemetry__label">Members</div>
                    <div class="telemetry__value">${org.members}</div></div>
                  <div class="telemetry"><div class="telemetry__label">Products</div>
                    <div class="telemetry__value">${org.products}</div></div>
                  <div class="telemetry"><div class="telemetry__label">Orders</div>
                    <div class="telemetry__value">${org.orders}</div></div>
                </div>

                <div class="info-list" style="margin-bottom:14px">
                  <div class="info-row"><span class="info-row__label">Assigned administrator</span>
                    <span class="info-row__value">${org.leader
                      ? `${esc(org.leader)}${org.leaderEmail ? `<small class="tiny muted">${esc(org.leaderEmail)}</small>` : ''}`
                      : 'Unassigned'}</span></div>
                </div>

                <div style="display:flex;gap:8px">
                  <button class="btn btn--ghost btn--sm flex-1" data-edit="${org.id}">
                    ${iconSvg('edit')} Edit
                  </button>
                  <a class="btn btn--ghost btn--sm flex-1"
                     href="/admin/merchandise?org=${encodeURIComponent(org.code)}" data-link>
                    ${iconSvg('chart')} Catalog
                  </a>
                </div>
              </div>
            </div>`).join('')}
        </div>`;

      body.querySelectorAll('[data-edit]').forEach((button) => {
        button.addEventListener('click', () => {
          const org = orgs.find((o) => o.id === Number(button.dataset.edit));
          openEdit(org, load);
        });
      });
    } catch (err) {
      body.innerHTML = errorBlock(err.message);
    }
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
