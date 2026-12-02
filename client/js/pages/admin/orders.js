import { api } from '../../api.js';
import {
  esc, fmtMoney, fmtDate, iconSvg, errorBlock, emptyState, toast, openModal,
  confirmDialog, debounce,
} from '../../dom.js';
import { adminLayout, wireLayoutEvents } from '../../layouts.js';

const BADGE = {
  processing: 'badge--blue',
  ready_for_pickup: 'badge--amber',
  completed: 'badge--green',
  cancelled: 'badge--gray',
};

const NEXT_ACTIONS = {
  processing: [
    { status: 'ready_for_pickup', label: 'Mark ready for pickup', cls: 'btn--primary' },
    { status: 'cancelled', label: 'Cancel order', cls: 'btn--danger' },
  ],
  ready_for_pickup: [
    { status: 'completed', label: 'Mark collected', cls: 'btn--primary' },
    { status: 'cancelled', label: 'Cancel order', cls: 'btn--danger' },
  ],
  completed: [],
  cancelled: [],
};

export async function adminOrdersPage({ outlet }) {
  const state = {
    q: new URLSearchParams(location.search).get('q') ?? '',
    status: '',
    org: '',
    page: 1,
  };

  outlet.innerHTML = await adminLayout(`
    <div class="page-head">
      <div class="page-head__text">
        <h1>Orders</h1>
        <p class="page-head__sub">Manage the order lifecycle from pending to pickup.</p>
      </div>
      <div class="page-head__actions">
        <button class="btn btn--ghost" id="export-orders">${iconSvg('download')} Export CSV</button>
      </div>
    </div>

    <div class="filter-bar">
      <div class="search-input">
        <span class="search-input__icon">${iconSvg('search')}</span>
        <input class="input" id="order-search" placeholder="Search order code or student" value="${esc(state.q)}" />
      </div>
      <select class="select" id="order-status">
        <option value="">All statuses</option>
        <option value="processing">Pending</option>
        <option value="ready_for_pickup">Ready for pickup</option>
        <option value="completed">Collected</option>
        <option value="cancelled">Cancelled</option>
      </select>
      <select class="select" id="order-org"><option value="">All organizations</option></select>
    </div>

    <div class="card">
      <div class="table-wrap" id="orders-table">
        <div class="loading-block"><div class="spinner"></div><span>Loading orders…</span></div>
      </div>
      <div id="orders-pagination"></div>
    </div>
  `, 'Orders');
  wireLayoutEvents(outlet, { isAdmin: true });

  try {
    // Public list: orders are managed by regular admins too, and organization
    // *management* is the super-admin-only action, not reading the codes.
    const orgs = await api.get('/organizations');
    outlet.querySelector('#order-org').insertAdjacentHTML('beforeend',
      orgs.map((o) => `<option value="${esc(o.code)}">${esc(o.code)}</option>`).join(''));
  } catch { /* non-fatal */ }

  const tableEl = outlet.querySelector('#orders-table');
  const pagEl = outlet.querySelector('#orders-pagination');

  async function load() {
    tableEl.innerHTML = `<div class="loading-block"><div class="spinner"></div><span>Loading…</span></div>`;
    const query = new URLSearchParams({ page: state.page, limit: 15 });
    if (state.q) query.set('q', state.q);
    if (state.status) query.set('status', state.status);
    if (state.org) query.set('org', state.org);

    try {
      const { data, meta } = await api.get(`/admin/orders?${query}`);
      if (!data.length) {
        tableEl.innerHTML = emptyState({
          icon: 'receipt', title: 'No orders match',
          message: 'Try a different search or status filter.',
        });
        pagEl.innerHTML = '';
        return;
      }

      tableEl.innerHTML = `<table class="table">
        <thead><tr>
          <th>Order</th><th>Student</th><th>Org</th><th>Items</th><th>Total</th>
          <th>Status</th><th>Placed</th><th>Actions</th>
        </tr></thead>
        <tbody>
          ${data.map((order) => `<tr>
            <td class="table__strong">${esc(order.orderCode)}</td>
            <td>${esc(order.student)}<br><span class="tiny muted">${esc(order.studentId ?? '')}</span></td>
            <td><span class="badge badge--blue">${esc(order.organization)}</span></td>
            <td>${order.items}</td>
            <td class="table__strong">${fmtMoney(order.total)}</td>
            <td><span class="badge ${BADGE[order.status]}">${esc(order.statusLabel)}</span></td>
            <td class="tiny muted nowrap">${fmtDate(order.placedAt)}</td>
            <td><div class="table__actions">
              <button class="btn btn--ghost btn--xs" data-view="${order.id}">${iconSvg('eye')} View</button>
              ${NEXT_ACTIONS[order.status]?.length
                ? `<button class="btn btn--primary btn--xs" data-advance="${order.id}" data-status="${order.status}">Update</button>`
                : ''}
            </div></td>
          </tr>`).join('')}
        </tbody>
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

  async function viewOrder(id) {
    try {
      const order = await api.get(`/admin/orders/${id}`);
      const modal = openModal({
        title: `Order ${order.orderCode}`,
        subtitle: `${order.contact.name} · ${order.contact.email} · ${order.contact.mobile}`,
        wide: true,
        body: `
          <div class="info-list" style="margin-bottom:16px">
            <div class="info-row"><span class="info-row__label">Status</span>
              <span class="info-row__value"><span class="badge ${BADGE[order.status]}">${esc(order.statusLabel)}</span></span></div>
            <div class="info-row"><span class="info-row__label">Organization</span>
              <span class="info-row__value">${esc(order.organization.code)}</span></div>
            <div class="info-row"><span class="info-row__label">Pickup</span>
              <span class="info-row__value">${esc(order.pickup.name)} · ${esc(order.pickup.room)}</span></div>
            ${order.pickupDate ? `<div class="info-row"><span class="info-row__label">Pickup schedule</span>
              <span class="info-row__value">${esc(order.pickupDate)}${order.pickupTimeSlot ? ` · ${esc(order.pickupTimeSlot)}` : ''}</span></div>` : ''}
            ${order.pickup.instructions ? `<div class="info-row"><span class="info-row__label">Instructions</span>
              <span class="info-row__value" style="white-space:normal">${esc(order.pickup.instructions)}</span></div>` : ''}
            <div class="info-row"><span class="info-row__label">Placed</span>
              <span class="info-row__value">${fmtDate(order.placedAt, { withTime: true })}</span></div>
          </div>
          <table class="table">
            <thead><tr><th>Item</th><th>Variant</th><th>Qty</th><th>Total</th></tr></thead>
            <tbody>
              ${order.items.map((i) => `<tr>
                <td>${esc(i.name)}</td><td>${esc(i.variantLabel)}</td>
                <td>${i.quantity}</td><td>${fmtMoney(i.lineTotal)}</td></tr>`).join('')}
              <tr><td colspan="3" class="strong" style="text-align:right">Total</td>
                <td class="table__strong">${fmtMoney(order.total)}</td></tr>
            </tbody>
          </table>
          <h4 style="margin:16px 0 8px">Timeline</h4>
          <div class="timeline">
            ${order.history.map((h) => `<div class="timeline__item is-done">
              <span class="timeline__dot">${iconSvg('check')}</span>
              <div class="timeline__title">${esc(h.label)}</div>
              <div class="timeline__meta">${esc(h.note)} · ${fmtDate(h.at, { withTime: true })}</div>
            </div>`).join('')}
          </div>`,
        footer: `<button class="btn btn--ghost" data-act="close">Close</button>`,
      });
      modal.root.querySelector('[data-act="close"]').addEventListener('click', modal.close);
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function advanceOrder(id, currentStatus) {
    const actions = NEXT_ACTIONS[currentStatus] ?? [];
    const modal = openModal({
      title: 'Update order status',
      subtitle: 'The student is notified automatically.',
      body: `<div style="display:flex;flex-direction:column;gap:9px">
        ${actions.map((a) => `<button class="btn ${a.cls} btn--block" data-next="${a.status}">${esc(a.label)}</button>`).join('')}
        <p class="tiny muted">Current status cannot be skipped — orders move one step at a time.</p>
      </div>`,
      footer: `<button class="btn btn--ghost" data-act="cancel">Cancel</button>`,
    });
    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);

    modal.root.querySelectorAll('[data-next]').forEach((button) => {
      button.addEventListener('click', async () => {
        if (button.dataset.next === 'cancelled') {
          const ok = await confirmDialog({
            title: 'Cancel this order?',
            message: 'Stock will be returned to inventory. This cannot be undone.',
            confirmLabel: 'Cancel order', danger: true,
          });
          if (!ok) return;
        }
        button.disabled = true;
        try {
          await api.patch(`/admin/orders/${id}/status`, { status: button.dataset.next });
          toast('Order status updated.', 'success');
          modal.close();
          load();
        } catch (err) {
          toast(err.message, 'error');
          button.disabled = false;
        }
      });
    });
  }

  outlet.querySelector('#order-search').addEventListener('input', debounce((event) => {
    state.q = event.target.value.trim(); state.page = 1; load();
  }, 320));
  outlet.querySelector('#order-status').addEventListener('change', (event) => {
    state.status = event.target.value; state.page = 1; load();
  });
  outlet.querySelector('#order-org').addEventListener('change', (event) => {
    state.org = event.target.value; state.page = 1; load();
  });
  outlet.querySelector('#export-orders').addEventListener('click', () => {
    api.download('/admin/reports/export?report=orders', 'cics-orders.csv');
  });

  pagEl.addEventListener('click', (event) => {
    const button = event.target.closest('[data-page]');
    if (!button || button.disabled) return;
    state.page = Number(button.dataset.page);
    load();
  });

  tableEl.addEventListener('click', (event) => {
    const viewBtn = event.target.closest('[data-view]');
    if (viewBtn) { viewOrder(Number(viewBtn.dataset.view)); return; }
    const advanceBtn = event.target.closest('[data-advance]');
    if (advanceBtn) advanceOrder(Number(advanceBtn.dataset.advance), advanceBtn.dataset.status);
  });

  load();
}
