import { api } from '../../api.js';
import {
  esc, iconSvg, errorBlock, emptyState, toast, openModal, confirmDialog, debounce,
} from '../../dom.js';
import { adminLayout, wireLayoutEvents } from '../../layouts.js';
import { fetchVlans, fetchDevices, vlanOptions, deviceOptions } from '../../components/network-options.js';

const STATUS_BADGE = { assigned: 'badge--green', available: 'badge--gray', reserved: 'badge--blue' };

export async function adminIpAddressesPage({ outlet }) {
  const state = { q: '', vlan: '', status: '', page: 1 };
  const registry = { vlans: [], devices: [] };

  outlet.innerHTML = await adminLayout(`
    <div class="page-head">
      <div class="page-head__text">
        <h1>IP address management</h1>
        <p class="page-head__sub">Track address allocation, reservations, and VLAN assignments across the CICS network.</p>
      </div>
      <div class="page-head__actions">
        <button class="btn btn--ghost" id="print-ip">${iconSvg('download')} Export / Print</button>
        <button class="btn btn--primary" id="reserve-ip">${iconSvg('plus')} Reserve IP</button>
      </div>
    </div>

    <div class="kpi-grid" id="ip-kpis">
      ${'<div class="skeleton skeleton--kpi"></div>'.repeat(3)}
    </div>

    <div class="filter-bar">
      <div class="search-input">
        <span class="search-input__icon">${iconSvg('search')}</span>
        <input class="input" id="ip-search" placeholder="Search IP, device, or MAC" />
      </div>
      <select class="select" id="ip-vlan">
        <option value="">All VLANs</option>
        <option value="10">10 — Admin</option><option value="20">20 — Faculty</option>
        <option value="30">30 — Student</option><option value="40">40 — Labs</option>
      </select>
      <select class="select" id="ip-status">
        <option value="">All statuses</option>
        <option value="assigned">Assigned</option>
        <option value="available">Available</option>
        <option value="reserved">Reserved</option>
      </select>
    </div>

    <div class="card">
      <div class="table-wrap" id="ip-table">
        <div class="loading-block"><div class="spinner"></div><span>Loading IP registry…</span></div>
      </div>
      <div id="ip-pagination"></div>
    </div>
  `, 'IP addresses');
  wireLayoutEvents(outlet, { isAdmin: true });

  const tableEl = outlet.querySelector('#ip-table');
  const pagEl = outlet.querySelector('#ip-pagination');

  // VLAN choices (filter + forms) come from the registry, never a fixed list.
  const vlanFilter = outlet.querySelector('#ip-vlan');
  vlanFilter.innerHTML = '<option value="">All VLANs</option><option value="" disabled>Loading VLANs…</option>';
  fetchVlans().then((vlans) => {
    registry.vlans = vlans;
    vlanFilter.innerHTML = `<option value="">All VLANs</option>${vlans.map((v) => `<option value="${v.vlanId}" ${String(v.vlanId) === state.vlan ? 'selected' : ''}>${v.vlanId} — ${esc(v.name)}</option>`).join('')}`;
  });
  fetchDevices().then((devices) => { registry.devices = devices; });

  async function load() {
    tableEl.innerHTML = `<div class="loading-block"><div class="spinner"></div><span>Loading…</span></div>`;
    const query = new URLSearchParams({ page: state.page, limit: 20 });
    if (state.q) query.set('q', state.q);
    if (state.vlan) query.set('vlan', state.vlan);
    if (state.status) query.set('status', state.status);

    try {
      const { data, meta } = await api.get(`/admin/ip-addresses?${query}`);
      const stats = data.stats;

      outlet.querySelector('#ip-kpis').innerHTML = `
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Total IPs</span>
          <span class="kpi__icon">${iconSvg('globe')}</span></div>
          <div class="kpi__value">${stats.total}</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Assigned</span>
          <span class="kpi__icon kpi__icon--green">${iconSvg('checkCircle')}</span></div>
          <div class="kpi__value">${stats.assigned}</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Available</span>
          <span class="kpi__icon kpi__icon--amber">${iconSvg('box')}</span></div>
          <div class="kpi__value">${stats.available}</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Reserved</span>
          <span class="kpi__icon kpi__icon--purple">${iconSvg('shield')}</span></div>
          <div class="kpi__value">${stats.reserved ?? 0}</div></div>`;

      const utilization = stats.total ? Math.round((stats.assigned / stats.total) * 100) : 0;

      if (!data.items.length) {
        tableEl.innerHTML = emptyState({
          icon: 'globe', title: 'No IP addresses match',
          message: 'Adjust the filters to see other records.',
        });
        pagEl.innerHTML = '';
        return;
      }

      tableEl.innerHTML = `
        <div style="padding:14px 16px;border-bottom:1px solid var(--border)">
          <div style="display:flex;justify-content:space-between;font-size:11.5px;margin-bottom:6px">
            <span class="muted">Address utilization</span>
            <span class="strong">${stats.assigned}/${stats.total} assigned · ${utilization}%</span>
          </div>
          <div class="split-bar">
            <div class="split-bar__seg" style="width:${utilization}%;background:var(--blue-600)"></div>
          </div>
        </div>
        <table class="table">
          <thead><tr><th>IP address</th><th>Device</th><th>MAC address</th><th>VLAN</th><th>Location / note</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>${data.items.map((ip) => `<tr>
            <td class="table__strong">${esc(ip.ipAddress)}</td>
            <td>${esc(ip.device ?? '—')}</td>
            <td class="tiny">${esc(ip.macAddress ?? '—')}</td>
            <td>${ip.vlanId ?? '—'}</td>
            <td class="tiny">${esc(ip.location ?? '—')}</td>
            <td><span class="badge ${STATUS_BADGE[ip.status]}">${esc(ip.status)}</span></td>
            <td><div class="table__actions">
              <button class="btn btn--ghost btn--xs" data-edit-ip="${ip.id}">${iconSvg('edit')} Edit</button>
              ${ip.status === 'assigned' ? `<button class="btn btn--ghost btn--xs" data-release-ip="${ip.id}">Release</button>` : ''}
              <button class="btn btn--danger btn--xs" data-delete-ip="${ip.id}" title="Remove from registry">${iconSvg('trash')}</button>
            </div></td>
          </tr>`).join('')}</tbody>
        </table>`;

      tableEl.querySelectorAll('[data-edit-ip]').forEach((button) => button.addEventListener('click', () => openEdit(data.items.find((x) => x.id === Number(button.dataset.editIp)))));
      tableEl.querySelectorAll('[data-release-ip]').forEach((button) => button.addEventListener('click', async () => {
        const ip = data.items.find((x) => x.id === Number(button.dataset.releaseIp));
        if (!(await confirmDialog({ title: `Release ${ip.ipAddress}?`, message: `The address leaves ${ip.device} and becomes available for reassignment.`, confirmLabel: 'Release address' }))) return;
        try { await api.patch(`/admin/ip-addresses/${ip.id}`, { status: 'available' }); toast(`${ip.ipAddress} released.`, 'success'); load(); } catch (err) { toast(err.message, 'error'); }
      }));
      tableEl.querySelectorAll('[data-delete-ip]').forEach((button) => button.addEventListener('click', async () => {
        const ip = data.items.find((x) => x.id === Number(button.dataset.deleteIp));
        if (!(await confirmDialog({ title: `Remove ${ip.ipAddress} from the registry?`, message: 'The address record is deleted. Devices keep their configuration; only the registry entry is removed.', confirmLabel: 'Remove address', danger: true }))) return;
        try { await api.delete(`/admin/ip-addresses/${ip.id}`); toast('Address removed.', 'success'); load(); } catch (err) { toast(err.message, 'error'); }
      }));

      pagEl.innerHTML = meta.totalPages > 1 ? `<div class="pagination">
        <span>Showing ${(meta.page - 1) * meta.limit + 1}–${Math.min(meta.page * meta.limit, meta.total)} of ${meta.total} addresses</span>
        <div class="pagination__pages">
          <button class="pagination__page" data-page="${meta.page - 1}" ${meta.page === 1 ? 'disabled' : ''}>‹</button>
          <span class="pagination__page is-active">${meta.page}</span>
          <button class="pagination__page" data-page="${meta.page + 1}" ${meta.page === meta.totalPages ? 'disabled' : ''}>›</button>
        </div></div>` : `<div class="pagination"><span>${meta.total} addresses</span></div>`;
    } catch (err) {
      tableEl.innerHTML = errorBlock(err.message);
    }
  }

  outlet.querySelector('#ip-search').addEventListener('input', debounce((event) => {
    state.q = event.target.value.trim(); state.page = 1; load();
  }, 320));
  outlet.querySelector('#ip-vlan').addEventListener('change', (event) => {
    state.vlan = event.target.value; state.page = 1; load();
  });
  outlet.querySelector('#ip-status').addEventListener('change', (event) => {
    state.status = event.target.value; state.page = 1; load();
  });

  pagEl.addEventListener('click', (event) => {
    const button = event.target.closest('[data-page]');
    if (!button || button.disabled) return;
    state.page = Number(button.dataset.page);
    load();
  });

  outlet.querySelector('#print-ip').addEventListener('click', () => window.print());

  outlet.querySelector('#reserve-ip').addEventListener('click', async () => {
    const [vlans] = await Promise.all([fetchVlans(), fetchDevices()]);
    registry.vlans = vlans;
    const modal = openModal({
      title: 'Reserve IP address',
      subtitle: 'Reserved addresses are held for a device or service before assignment.',
      body: `<form id="ip-form">
        <div class="field"><label class="field__label">IP address</label>
          <input class="input" id="ip-address" placeholder="192.168.10.200" required />
          <span class="field__hint">IPv4 dotted notation. Must not already exist in the registry.</span></div>
        <div class="field"><label class="field__label">VLAN</label>
          <select class="select" id="ip-vlan-select">${vlanOptions(vlans, '')}</select></div>
        <div class="field"><label class="field__label">Note</label>
          <input class="input" id="ip-note" placeholder="e.g. Reserved for new AP" /></div>
        <div id="ip-alert"></div>
      </form>`,
      footer: `<button class="btn btn--ghost" data-act="cancel">Cancel</button>
               <button class="btn btn--primary" data-act="save">Reserve address</button>`,
    });

    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
    modal.root.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const ipAddress = modal.root.querySelector('#ip-address').value.trim();
        await api.post('/admin/ip-addresses', {
          ipAddress,
          vlanId: modal.root.querySelector('#ip-vlan-select').value === '' ? null : Number(modal.root.querySelector('#ip-vlan-select').value),
          note: modal.root.querySelector('#ip-note').value.trim(),
        });
        toast('IP address reserved.', 'success');
        modal.close();
        // Jump to the new record so the operator can confirm it landed,
        // instead of leaving them on page 1 of a 250-address registry.
        state.q = ipAddress;
        state.page = 1;
        const searchInput = outlet.querySelector('#ip-search');
        if (searchInput) searchInput.value = ipAddress;
        load();
      } catch (err) {
        modal.root.querySelector('#ip-alert').innerHTML =
          `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`;
        button.disabled = false;
      }
    });
  });

  /** Edit one registry entry: attach to a device, change status/VLAN/MAC/note. */
  function openEdit(ip) {
    const modal = openModal({
      title: `Edit ${ip.ipAddress}`,
      subtitle: 'Attach the address to a device, release it, or move it to another VLAN.',
      body: `<form id="ip-edit-form">
        <div class="field"><label class="field__label">Device</label>
          <select class="select" id="ipe-device">${deviceOptions(registry.devices, ip.device ? registry.devices.find((d) => d.hostname === ip.device)?.id ?? '' : '')}</select>
          <span class="field__hint">Choosing a device marks the address as assigned. Each device holds one registered address.</span></div>
        <div class="form-row">
          <div class="field"><label class="field__label">Status</label>
            <select class="select" id="ipe-status">
              ${['assigned', 'available', 'reserved'].map((s) => `<option value="${s}" ${ip.status === s ? 'selected' : ''}>${s[0].toUpperCase() + s.slice(1)}</option>`).join('')}
            </select></div>
          <div class="field"><label class="field__label">VLAN</label>
            <select class="select" id="ipe-vlan">${vlanOptions(registry.vlans, ip.vlanId ?? '')}</select></div>
        </div>
        <div class="form-row">
          <div class="field"><label class="field__label">MAC address</label>
            <input class="input" id="ipe-mac" value="${esc(ip.macAddress ?? '')}" /></div>
          <div class="field"><label class="field__label">Location / note</label>
            <input class="input" id="ipe-note" value="${esc(ip.location ?? '')}" /></div>
        </div>
        <div id="ipe-alert"></div>
      </form>`,
      footer: `<button class="btn btn--danger" data-act="remove">${iconSvg('trash')} Remove</button>
               <span class="ml-auto"></span>
               <button class="btn btn--ghost" data-act="cancel">Cancel</button>
               <button class="btn btn--primary" data-act="save">Save changes</button>`,
    });
    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
    // Choosing a device implies "assigned"; choosing available/reserved clears the device.
    const deviceSelect = modal.root.querySelector('#ipe-device');
    const statusSelect = modal.root.querySelector('#ipe-status');
    deviceSelect.addEventListener('change', () => { if (deviceSelect.value) statusSelect.value = 'assigned'; else if (statusSelect.value === 'assigned') statusSelect.value = 'available'; });
    statusSelect.addEventListener('change', () => { if (statusSelect.value !== 'assigned') deviceSelect.value = ''; });
    modal.root.querySelector('[data-act="remove"]').addEventListener('click', async () => {
      if (!(await confirmDialog({ title: `Remove ${ip.ipAddress} from the registry?`, message: 'Only the registry entry is removed.', confirmLabel: 'Remove address', danger: true }))) return;
      try { await api.delete(`/admin/ip-addresses/${ip.id}`); toast('Address removed.', 'success'); modal.close(); load(); } catch (err) { toast(err.message, 'error'); }
    });
    modal.root.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await api.patch(`/admin/ip-addresses/${ip.id}`, {
          deviceId: deviceSelect.value === '' ? null : Number(deviceSelect.value),
          status: statusSelect.value,
          vlanId: modal.root.querySelector('#ipe-vlan').value === '' ? null : Number(modal.root.querySelector('#ipe-vlan').value),
          macAddress: modal.root.querySelector('#ipe-mac').value.trim(),
          note: modal.root.querySelector('#ipe-note').value.trim() || null,
        });
        toast('Address updated.', 'success');
        modal.close();
        load();
      } catch (err) {
        modal.root.querySelector('#ipe-alert').innerHTML = `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`;
        button.disabled = false;
      }
    });
  }

  load();
}
