import { api } from '../../api.js';
import {
  esc, fmtRelative, iconSvg, errorBlock, emptyState, toast, openModal, confirmDialog, debounce,
} from '../../dom.js';
import { adminLayout, wireLayoutEvents } from '../../layouts.js';
import { fetchVlans, vlanOptions } from '../../components/network-options.js';

const STATUS_BADGE = { online: 'badge--green', offline: 'badge--red', maintenance: 'badge--amber' };
const TYPES = ['router', 'switch', 'access_point', 'firewall', 'server'];

export async function adminDevicesPage({ outlet }) {
  const state = { q: '', type: '', status: '', page: 1 };

  outlet.innerHTML = await adminLayout(`
    <div class="page-head">
      <div class="page-head__text">
        <h1>Network device inventory</h1>
        <p class="page-head__sub">Manage routers, switches, access points, and connected endpoint hardware.</p>
      </div>
      <div class="page-head__actions">
        <button class="btn btn--ghost" id="export-devices">${iconSvg('download')} Export</button>
        <button class="btn btn--primary" id="add-device">${iconSvg('plus')} Add Device</button>
      </div>
    </div>

    <div class="filter-bar">
      <div class="search-input">
        <span class="search-input__icon">${iconSvg('search')}</span>
        <input class="input" id="dev-search" placeholder="Search by hostname, name, or MAC" />
      </div>
      <select class="select" id="dev-type">
        <option value="">All types</option>
        ${TYPES.map((t) => `<option value="${t}">${t.replace('_', ' ')}</option>`).join('')}
      </select>
      <select class="select" id="dev-status">
        <option value="">All statuses</option>
        <option value="online">Online</option>
        <option value="offline">Offline</option>
        <option value="maintenance">Maintenance</option>
      </select>
    </div>

    <div class="card">
      <div class="table-wrap" id="dev-table">
        <div class="loading-block"><div class="spinner"></div><span>Loading devices…</span></div>
      </div>
      <div id="dev-pagination"></div>
    </div>
  `, 'Network devices');
  wireLayoutEvents(outlet, { isAdmin: true });

  const tableEl = outlet.querySelector('#dev-table');
  const pagEl = outlet.querySelector('#dev-pagination');

  async function load() {
    tableEl.innerHTML = `<div class="loading-block"><div class="spinner"></div><span>Loading…</span></div>`;
    const query = new URLSearchParams({ page: state.page, limit: 15 });
    if (state.q) query.set('q', state.q);
    if (state.type) query.set('type', state.type);
    if (state.status) query.set('status', state.status);

    try {
      const { data, meta } = await api.get(`/admin/devices?${query}`);
      if (!data.length) {
        tableEl.innerHTML = emptyState({
          icon: 'router', title: 'No devices match',
          message: 'Adjust the filters or register a new device.',
        });
        pagEl.innerHTML = '';
        return;
      }

      tableEl.innerHTML = `<table class="table">
        <thead><tr>
          <th>Hostname</th><th>Device</th><th>Type</th><th>IP address</th><th>VLAN</th>
          <th>Location</th><th>Status</th><th>Last checked</th><th>Actions</th>
        </tr></thead>
        <tbody>
          ${data.map((device) => `<tr>
            <td><a class="table__strong" href="/admin/network/devices/${device.id}" data-link>${esc(device.hostname)}</a></td>
            <td>${esc(device.deviceName)}</td>
            <td class="tiny">${esc(device.deviceType.replace('_', ' '))}</td>
            <td class="tiny">${esc(device.ipAddress ?? '—')}</td>
            <td>${device.vlanId ?? '—'}</td>
            <td class="tiny">${esc(device.location)}</td>
            <td><span class="badge ${STATUS_BADGE[device.status]}">${esc(device.status)}</span></td>
            <td class="tiny muted nowrap">${fmtRelative(device.lastCheckedAt)}</td>
            <td><div class="table__actions">
              <a class="btn btn--ghost btn--xs" href="/admin/network/devices/${device.id}" data-link>${iconSvg('eye')} View</a>
              <button class="btn btn--danger btn--xs" data-delete="${device.id}" data-name="${esc(device.hostname)}">
                ${iconSvg('trash')}</button>
            </div></td>
          </tr>`).join('')}
        </tbody>
      </table>`;

      pagEl.innerHTML = meta.totalPages > 1 ? `<div class="pagination">
        <span>Showing ${(meta.page - 1) * meta.limit + 1}–${Math.min(meta.page * meta.limit, meta.total)} of ${meta.total} devices</span>
        <div class="pagination__pages">
          <button class="pagination__page" data-page="${meta.page - 1}" ${meta.page === 1 ? 'disabled' : ''}>‹</button>
          <span class="pagination__page is-active">${meta.page}</span>
          <button class="pagination__page" data-page="${meta.page + 1}" ${meta.page === meta.totalPages ? 'disabled' : ''}>›</button>
        </div></div>` : `<div class="pagination"><span>${meta.total} devices</span></div>`;

      tableEl.querySelectorAll('[data-delete]').forEach((button) => {
        button.addEventListener('click', async () => {
          const ok = await confirmDialog({
            title: `Remove ${button.dataset.name}?`,
            message: 'The device and its telemetry history will be deleted. Related incidents keep their record but lose the device link.',
            confirmLabel: 'Delete device', danger: true,
          });
          if (!ok) return;
          try {
            await api.delete(`/admin/devices/${button.dataset.delete}`);
            toast('Device removed.', 'success');
            load();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      });
    } catch (err) {
      tableEl.innerHTML = errorBlock(err.message);
    }
  }

  outlet.querySelector('#dev-search').addEventListener('input', debounce((event) => {
    state.q = event.target.value.trim(); state.page = 1; load();
  }, 320));
  outlet.querySelector('#dev-type').addEventListener('change', (event) => {
    state.type = event.target.value; state.page = 1; load();
  });
  outlet.querySelector('#dev-status').addEventListener('change', (event) => {
    state.status = event.target.value; state.page = 1; load();
  });
  outlet.querySelector('#export-devices').addEventListener('click', () => {
    api.download('/admin/reports/export?report=devices', 'cics-devices.csv');
  });

  pagEl.addEventListener('click', (event) => {
    const button = event.target.closest('[data-page]');
    if (!button || button.disabled) return;
    state.page = Number(button.dataset.page);
    load();
  });

  outlet.querySelector('#add-device').addEventListener('click', async () => {
    const vlans = await fetchVlans();
    const modal = openModal({
      title: 'Add device',
      subtitle: 'Register a new device in the CICS network inventory.',
      body: `<form id="device-form">
        <div class="form-row">
          <div class="field"><label class="field__label">Hostname</label>
            <input class="input" id="d-host" placeholder="SW-006" required /></div>
          <div class="field"><label class="field__label">Device type</label>
            <select class="select" id="d-type">
              ${TYPES.map((t) => `<option value="${t}">${t.replace('_', ' ')}</option>`).join('')}
            </select></div>
        </div>
        <div class="field"><label class="field__label">Device name</label>
          <input class="input" id="d-name" placeholder="Lab 3 Switch" required /></div>
        <div class="form-row">
          <div class="field"><label class="field__label">Model</label>
            <input class="input" id="d-model" placeholder="Cisco Catalyst 2960" /></div>
          <div class="field"><label class="field__label">Serial number</label>
            <input class="input" id="d-serial" /></div>
        </div>
        <div class="form-row">
          <div class="field"><label class="field__label">MAC address</label>
            <input class="input" id="d-mac" placeholder="00:1A:2B:3C:4D:10" /></div>
          <div class="field"><label class="field__label">VLAN</label>
            <select class="select" id="d-vlan">${vlanOptions(vlans, '')}</select>
            <span class="field__hint">${vlans.length ? 'From the VLAN registry.' : 'No VLANs registered yet — add one under Network → VLANs.'}</span></div>
        </div>
        <div class="form-row">
          <div class="field"><label class="field__label">Location</label>
            <input class="input" id="d-location" placeholder="CICS Building - Lab 3" /></div>
          <div class="field"><label class="field__label">Status</label>
            <select class="select" id="d-status">
              <option value="online">Online</option><option value="offline">Offline</option>
              <option value="maintenance">Maintenance</option>
            </select></div>
        </div>
        <div id="device-alert"></div>
      </form>`,
      footer: `<button class="btn btn--ghost" data-act="cancel">Cancel</button>
               <button class="btn btn--primary" data-act="save">Add device</button>`,
    });

    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
    modal.root.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await api.post('/admin/devices', {
          hostname: modal.root.querySelector('#d-host').value.trim(),
          deviceName: modal.root.querySelector('#d-name').value.trim(),
          deviceType: modal.root.querySelector('#d-type').value,
          model: modal.root.querySelector('#d-model').value.trim(),
          serialNumber: modal.root.querySelector('#d-serial').value.trim(),
          macAddress: modal.root.querySelector('#d-mac').value.trim(),
          vlanId: modal.root.querySelector('#d-vlan').value === '' ? null : Number(modal.root.querySelector('#d-vlan').value),
          location: modal.root.querySelector('#d-location').value.trim(),
          status: modal.root.querySelector('#d-status').value,
        });
        toast('Device registered.', 'success');
        modal.close();
        load();
      } catch (err) {
        modal.root.querySelector('#device-alert').innerHTML =
          `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`;
        button.disabled = false;
      }
    });
  });

  load();
}
