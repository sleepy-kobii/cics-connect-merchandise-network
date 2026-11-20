import { api } from '../../api.js';
import {
  esc, iconSvg, errorBlock, emptyState, toast, openModal, debounce,
} from '../../dom.js';
import { adminLayout, wireLayoutEvents } from '../../layouts.js';

const STATUS_BADGE = { assigned: 'badge--green', available: 'badge--gray', reserved: 'badge--blue' };

export async function adminIpAddressesPage({ outlet }) {
  const state = { q: '', vlan: '', status: '', page: 1 };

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
          <thead><tr><th>IP address</th><th>Device</th><th>MAC address</th><th>VLAN</th><th>Location</th><th>Status</th></tr></thead>
          <tbody>${data.items.map((ip) => `<tr>
            <td class="table__strong">${esc(ip.ipAddress)}</td>
            <td>${esc(ip.device ?? '—')}</td>
            <td class="tiny">${esc(ip.macAddress ?? '—')}</td>
            <td>${ip.vlanId ?? '—'}</td>
            <td class="tiny">${esc(ip.location ?? '—')}</td>
            <td><span class="badge ${STATUS_BADGE[ip.status]}">${esc(ip.status)}</span></td>
          </tr>`).join('')}</tbody>
        </table>`;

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

  outlet.querySelector('#reserve-ip').addEventListener('click', () => {
    const modal = openModal({
      title: 'Reserve IP address',
      subtitle: 'Reserved addresses are held for a device or service before assignment.',
      body: `<form id="ip-form">
        <div class="field"><label class="field__label">IP address</label>
          <input class="input" id="ip-address" placeholder="192.168.10.200" required />
          <span class="field__hint">IPv4 dotted notation. Must not already exist in the registry.</span></div>
        <div class="field"><label class="field__label">VLAN</label>
          <select class="select" id="ip-vlan-select">
            <option value="10">10 — Admin</option><option value="20">20 — Faculty</option>
            <option value="30">30 — Student</option><option value="40">40 — Labs</option>
          </select></div>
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
          vlanId: Number(modal.root.querySelector('#ip-vlan-select').value),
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

  load();
}
