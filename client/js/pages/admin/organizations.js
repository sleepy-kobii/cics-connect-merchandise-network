import { api } from '../../api.js';
import { esc, iconSvg, errorBlock, toast, openModal } from '../../dom.js';
import { adminLayout, wireLayoutEvents } from '../../layouts.js';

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
            <input class="input" id="o-code" placeholder="e.g. CSS" required /></div>
          <div class="field"><label class="field__label">Category</label>
            <input class="input" id="o-category" value="Student Organization" /></div>
        </div>
        <div class="field"><label class="field__label">Name</label>
          <input class="input" id="o-name" required /></div>
        <div class="field"><label class="field__label">Description</label>
          <input class="input" id="o-desc" /></div>
        <div class="field"><label class="field__label">Accent color</label>
          <input class="input" id="o-color" type="color" value="#2563EB" style="height:40px;padding:4px" /></div>
        <div class="field"><label class="field__label">Status</label>
          <select class="select" id="o-status"><option value="active">Active</option><option value="inactive">Inactive</option></select></div>
        <div id="org-alert"></div>
      </form>`,
      footer: `<button class="btn btn--ghost" data-act="cancel">Cancel</button>
               <button class="btn btn--primary" data-act="save">Create organization</button>`,
    });

    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
    modal.root.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await api.post('/admin/organizations', {
          code: modal.root.querySelector('#o-code').value.trim(),
          name: modal.root.querySelector('#o-name').value.trim(),
          description: modal.root.querySelector('#o-desc').value.trim(),
          category: modal.root.querySelector('#o-category').value.trim(),
          accentColor: modal.root.querySelector('#o-color').value,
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
        <div class="field"><label class="field__label">Description</label>
          <input class="input" id="e-desc" value="${esc(org.description)}" /></div>
        <div class="form-row">
          <div class="field"><label class="field__label">Category</label>
            <input class="input" id="e-category" value="${esc(org.category)}" /></div>
          <div class="field"><label class="field__label">Status</label>
            <select class="select" id="e-status">
              <option value="active" ${org.status === 'active' ? 'selected' : ''}>Active</option>
              <option value="inactive" ${org.status === 'inactive' ? 'selected' : ''}>Inactive</option>
            </select></div>
        </div>
        <div class="field"><label class="field__label">Accent color</label>
          <input class="input" id="e-color" type="color" value="${esc(org.accentColor)}"
                 style="height:40px;padding:4px" /></div>
        <div id="org-alert"></div>
      </form>`,
      footer: `<button class="btn btn--ghost" data-act="cancel">Cancel</button>
               <button class="btn btn--primary" data-act="save">Save changes</button>`,
    });

    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
    modal.root.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await api.patch(`/admin/organizations/${org.id}`, {
          code: modal.root.querySelector('#e-code').value.trim(),
          name: modal.root.querySelector('#e-name').value.trim(),
          description: modal.root.querySelector('#e-desc').value.trim(),
          category: modal.root.querySelector('#e-category').value.trim(),
          status: modal.root.querySelector('#e-status').value,
          accentColor: modal.root.querySelector('#e-color').value,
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
