import { api } from '../../api.js';
import { esc, fmtDate, iconSvg, errorBlock, emptyState, toast } from '../../dom.js';
import { adminLayout, wireLayoutEvents } from '../../layouts.js';

const ACTION_LABELS = {
  'product.create': 'Created a product', 'product.update': 'Updated a product', 'product.archive': 'Marked a product Not Available',
  'variant.add': 'Added an option', 'variant.delete': 'Removed an option', 'variant.stock': 'Updated stock',
  'order.status': 'Changed an order status',
  'organization.create': 'Created an organization', 'organization.update': 'Updated an organization',
  'pickup.create': 'Created a pickup location', 'pickup.update': 'Updated a pickup location', 'pickup.status': 'Changed a pickup location status',
  'user.create': 'Created a user', 'user.update': 'Updated a user', 'user.reset_password': 'Reset a user password',
  'device.create': 'Registered a device', 'device.update': 'Updated a device', 'device.delete': 'Deleted a device', 'device.status': 'Changed a device status',
  'incident.create': 'Reported an incident', 'incident.update': 'Updated an incident', 'incident.acknowledged': 'Acknowledged an incident', 'incident.resolved': 'Resolved an incident',
  'link.create': 'Added a topology connection', 'link.update': 'Changed a topology connection', 'link.delete': 'Removed a topology connection',
  'vlan.create': 'Added a VLAN', 'vlan.update': 'Updated a VLAN', 'vlan.delete': 'Deleted a VLAN',
  'ip.update': 'Updated an IP address', 'ip.delete': 'Removed an IP address',
};

const ENTITY_LINK = {
  product: (id) => `/admin/merchandise?q=${encodeURIComponent(`#${id}`)}`,
  order: () => '/admin/orders',
  user: () => '/admin/users',
  device: (id) => `/admin/network/devices/${id}`,
  incident: () => '/admin/network/incidents',
  organization: () => '/admin/organizations',
  pickup_location: () => '/admin/pickup',
  vlan: () => '/admin/network/vlans',
  network_link: () => '/admin/network/topology',
  ip_address: () => '/admin/network/ip-addresses',
};

/** Human-readable summary of the recorded metadata (never includes secrets). */
function describe(meta) {
  if (!meta || typeof meta !== 'object') return '';
  const parts = [];
  for (const [key, value] of Object.entries(meta)) {
    if (value === null || value === undefined || value === '') continue;
    const label = key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
    parts.push(value === true ? label : `${label}: ${String(value)}`);
  }
  return parts.join(' · ');
}

/**
 * Audit trail of administrative actions (activity_logs). Every state-changing
 * admin route writes a row through logActivity(); this page reads them.
 */
export async function adminActivityPage({ outlet }) {
  outlet.innerHTML = await adminLayout(`
    <div class="page-head">
      <div class="page-head__text">
        <h1>Activity log</h1>
        <p class="page-head__sub">Who changed what, and when — merchandise, orders, users, organizations, pickup locations and the network registry.</p>
      </div>
      <div class="page-head__actions">
        <button class="btn btn--ghost" id="refresh-activity">${iconSvg('refresh')} Refresh</button>
      </div>
    </div>
    <div class="filter-bar">
      <select class="select" id="activity-action" aria-label="Filter by action">
        <option value="">All actions</option>
      </select>
    </div>
    <div class="card">
      <div class="table-wrap" id="activity-table">
        <div class="loading-block"><div class="spinner"></div><span>Loading activity…</span></div>
      </div>
      <div id="activity-pagination"></div>
    </div>`, 'Activity log');
  wireLayoutEvents(outlet, { isAdmin: true });

  const tableEl = outlet.querySelector('#activity-table');
  const pagEl = outlet.querySelector('#activity-pagination');
  const state = { page: 1, action: '' };
  const limit = 30;

  async function load() {
    try {
      const query = new URLSearchParams({ page: state.page, limit });
      if (state.action) query.set('action', state.action);
      const { data, meta } = await api.get(`/admin/activity-logs?${query}`);
      const select = outlet.querySelector('#activity-action');
      const known = new Set([...select.options].map((o) => o.value).filter(Boolean));
      for (const item of data) {
        if (!known.has(item.action)) {
          select.insertAdjacentHTML('beforeend', `<option value="${esc(item.action)}" ${state.action === item.action ? 'selected' : ''}>${esc(ACTION_LABELS[item.action] ?? item.action)}</option>`);
          known.add(item.action);
        }
      }
      if (!data.length) {
        tableEl.innerHTML = emptyState({ icon: 'clock', title: 'No activity recorded', message: 'Administrative changes will appear here.' });
        pagEl.innerHTML = '';
        return;
      }
      tableEl.innerHTML = `<table class="table">
        <thead><tr><th>When</th><th>Administrator</th><th>Action</th><th>Details</th><th></th></tr></thead>
        <tbody>${data.map((a) => `<tr>
          <td class="tiny muted nowrap">${fmtDate(a.createdAt, { withTime: true })}</td>
          <td class="tiny">${esc(a.actor ?? a.actorEmail ?? 'System')}</td>
          <td><span class="badge badge--blue">${esc(ACTION_LABELS[a.action] ?? a.action)}</span></td>
          <td class="tiny">${esc(a.entity)}${a.entityId ? ` #${a.entityId}` : ''}${describe(a.meta) ? ` · ${esc(describe(a.meta))}` : ''}</td>
          <td class="tiny">${ENTITY_LINK[a.entity] ? `<a class="link-btn" href="${ENTITY_LINK[a.entity](a.entityId)}" data-link>Open</a>` : ''}</td>
        </tr>`).join('')}</tbody>
      </table>`;
      pagEl.innerHTML = meta.totalPages > 1 ? `<div class="pagination">
        <span>Showing ${(meta.page - 1) * meta.limit + 1}–${Math.min(meta.page * meta.limit, meta.total)} of ${meta.total}</span>
        <div class="pagination__pages">
          <button class="pagination__page" data-page="${meta.page - 1}" ${meta.page === 1 ? 'disabled' : ''}>‹</button>
          <span class="pagination__page is-active">${meta.page}</span>
          <button class="pagination__page" data-page="${meta.page + 1}" ${meta.page === meta.totalPages ? 'disabled' : ''}>›</button>
        </div></div>` : '';
    } catch (err) {
      tableEl.innerHTML = errorBlock(err.message);
    }
  }

  outlet.querySelector('#activity-action').addEventListener('change', (event) => { state.action = event.target.value; state.page = 1; load(); });
  outlet.querySelector('#refresh-activity').addEventListener('click', () => { toast('Activity refreshed.'); load(); });
  pagEl.addEventListener('click', (event) => {
    const button = event.target.closest('[data-page]');
    if (!button || button.disabled) return;
    state.page = Number(button.dataset.page);
    load();
  });

  await load();
}
