import { api } from '../../api.js';
import { esc, iconSvg, errorBlock, emptyState, toast, openModal, confirmDialog } from '../../dom.js';
import { adminLayout, wireLayoutEvents } from '../../layouts.js';

/**
 * VLAN registry. The device and IP forms read their VLAN choices from this
 * list (GET /api/admin/network/vlans); nothing is hardcoded anymore.
 */
export async function adminVlansPage({ outlet }) {
  outlet.innerHTML = await adminLayout(`
    <div class="page-head">
      <div class="page-head__text">
        <h1>VLANs</h1>
        <p class="page-head__sub">Virtual LANs defined for the CICS network. Device and IP address forms pick from this registry.</p>
      </div>
      <div class="page-head__actions">
        <button class="btn btn--primary" id="add-vlan">${iconSvg('plus')} Add VLAN</button>
      </div>
    </div>
    <div class="card">
      <div class="table-wrap" id="vlan-table">
        <div class="loading-block"><div class="spinner"></div><span>Loading VLANs…</span></div>
      </div>
    </div>`, 'VLANs');
  wireLayoutEvents(outlet, { isAdmin: true });

  const tableEl = outlet.querySelector('#vlan-table');

  async function load() {
    try {
      const vlans = await api.get('/admin/network/vlans');
      if (!vlans.length) {
        tableEl.innerHTML = emptyState({ icon: 'network', title: 'No VLANs registered', message: 'Add the campus VLANs so devices and IP addresses can be grouped by network.' });
        return;
      }
      tableEl.innerHTML = `<table class="table">
        <thead><tr><th>VLAN</th><th>Name</th><th>Subnet</th><th>Location</th><th>Devices</th><th>Addresses</th><th>Actions</th></tr></thead>
        <tbody>${vlans.map((v) => `<tr>
          <td class="table__strong">${v.vlanId}</td>
          <td>${esc(v.name)}</td>
          <td class="tiny">${esc(v.subnet || '—')}</td>
          <td class="tiny">${esc(v.location || '—')}</td>
          <td>${v.deviceCount}</td>
          <td>${v.ipCount}</td>
          <td><div class="table__actions">
            <button class="btn btn--ghost btn--xs" data-edit="${v.id}">${iconSvg('edit')} Edit</button>
            <button class="btn btn--danger btn--xs" data-delete="${v.id}" data-vlan="${v.vlanId}" data-name="${esc(v.name)}" ${v.deviceCount || v.ipCount ? 'disabled title="In use — move devices/addresses first"' : ''}>${iconSvg('trash')}</button>
          </div></td>
        </tr>`).join('')}</tbody>
      </table>`;
      tableEl.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => openForm(vlans.find((v) => v.id === Number(b.dataset.edit)))));
      tableEl.querySelectorAll('[data-delete]').forEach((b) => b.addEventListener('click', async () => {
        if (!(await confirmDialog({ title: `Delete VLAN ${b.dataset.vlan}?`, message: `"${b.dataset.name}" is removed from the registry.`, confirmLabel: 'Delete VLAN', danger: true }))) return;
        try { await api.delete(`/admin/network/vlans/${b.dataset.delete}`); toast('VLAN deleted.', 'success'); load(); } catch (err) { toast(err.message, 'error'); }
      }));
    } catch (err) {
      tableEl.innerHTML = errorBlock(err.message);
    }
  }

  function openForm(vlan = null) {
    const modal = openModal({
      title: vlan ? `Edit VLAN ${vlan.vlanId}` : 'Add VLAN',
      subtitle: vlan ? (vlan.deviceCount || vlan.ipCount ? `${vlan.deviceCount} device(s) and ${vlan.ipCount} address(es) use this VLAN.` : 'Not in use.') : 'VLAN IDs are 1–4094 and must be unique.',
      body: `<form id="vlan-form">
        <div class="form-row">
          <div class="field"><label class="field__label">VLAN ID</label>
            <input class="input" id="v-id" type="number" min="1" max="4094" value="${vlan?.vlanId ?? ''}" required /></div>
          <div class="field"><label class="field__label">Name</label>
            <input class="input" id="v-name" value="${esc(vlan?.name ?? '')}" placeholder="e.g. Student" required /></div>
        </div>
        <div class="form-row">
          <div class="field"><label class="field__label">Subnet (optional)</label>
            <input class="input" id="v-subnet" value="${esc(vlan?.subnet ?? '')}" placeholder="e.g. 192.168.30.0/24" /></div>
          <div class="field"><label class="field__label">Location (optional)</label>
            <input class="input" id="v-location" value="${esc(vlan?.location ?? '')}" placeholder="e.g. CICS Building" /></div>
        </div>
        <div id="vlan-alert"></div>
      </form>`,
      footer: `<button class="btn btn--ghost" data-act="cancel">Cancel</button>
               <button class="btn btn--primary" data-act="save">${vlan ? 'Save changes' : 'Add VLAN'}</button>`,
    });
    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
    modal.root.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      const body = {
        vlanId: Number(modal.root.querySelector('#v-id').value),
        name: modal.root.querySelector('#v-name').value.trim(),
        subnet: modal.root.querySelector('#v-subnet').value.trim(),
        location: modal.root.querySelector('#v-location').value.trim(),
      };
      try {
        if (vlan) await api.patch(`/admin/network/vlans/${vlan.id}`, body);
        else await api.post('/admin/network/vlans', body);
        toast(vlan ? 'VLAN updated.' : 'VLAN added.', 'success');
        modal.close();
        load();
      } catch (err) {
        const fieldMsg = err.fields ? Object.values(err.fields).join(' ') : '';
        modal.root.querySelector('#vlan-alert').innerHTML = `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)} ${esc(fieldMsg)}</span></div>`;
        button.disabled = false;
      }
    });
  }

  outlet.querySelector('#add-vlan').addEventListener('click', () => openForm(null));
  await load();
}
