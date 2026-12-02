import { api } from '../api.js';
import {
  esc, fmtMoney, fmtDate, fmtRelative, iconSvg, loadingBlock, errorBlock, emptyState, mediaMarkup, toast,
} from '../dom.js';
import { studentLayout, wireLayoutEvents } from '../layouts.js';
import { orderStatusLabel } from '../labels.js';

const STATUS_BADGE = {
  processing: 'badge--blue',
  ready_for_pickup: 'badge--amber',
  completed: 'badge--green',
  cancelled: 'badge--gray',
};

// Pickup workflow as the student reads it: Pending → Ready for pickup → Collected.
// `processing` is the stored value for "Pending".

export function orderListPage({ outlet }) {
  outlet.innerHTML = studentLayout(`
    <div class="container page">
      <div class="page-head">
        <div class="page-head__text">
          <h1>My Orders</h1>
          <p class="page-head__sub">Every order you have placed across CICS organizations.</p>
        </div>
        <div class="page-head__actions">
          <a class="btn btn--primary" href="/catalog" data-link>${iconSvg('cart')} Browse catalog</a>
        </div>
      </div>
      <div class="tabs" id="order-tabs">
        <button class="tab is-active" data-filter="">All orders</button>
        <button class="tab" data-filter="processing">Pending</button>
        <button class="tab" data-filter="ready_for_pickup">Ready for pickup</button>
        <button class="tab" data-filter="completed">Collected</button>
        <button class="tab" data-filter="cancelled">Cancelled</button>
      </div>
      <div id="orders-list">${loadingBlock('Loading orders…')}</div>
    </div>`);
  wireLayoutEvents(outlet);

  const list = outlet.querySelector('#orders-list');
  let orders = [];
  let filter = '';

  function render() {
    const filtered = filter ? orders.filter((o) => o.status === filter) : orders;

    if (!filtered.length) {
      list.innerHTML = emptyState({
        icon: 'receipt',
        title: filter ? 'No orders with that status' : 'You have not placed an order yet',
        message: filter
          ? 'Try a different status filter to see your other orders.'
          : 'Once you check out from the catalog, your orders and their pickup status appear here.',
        action: '<a class="btn btn--primary" href="/catalog" data-link>Browse catalog</a>',
      });
      return;
    }

    list.innerHTML = `<div style="display:flex;flex-direction:column;gap:12px">
      ${filtered.map((order) => `
        <div class="card">
          <div class="card__body" style="display:flex;gap:16px;align-items:center;flex-wrap:wrap">
            <div style="min-width:150px">
              <div class="strong">${esc(order.orderCode)}</div>
              <div class="tiny muted">${fmtDate(order.placedAt, { withTime: true })}</div>
            </div>
            <div style="min-width:120px">
              <div class="tiny muted">Organization</div>
              <div class="strong">${esc(order.organization.code)}</div>
            </div>
            <div style="min-width:110px">
              <div class="tiny muted">Items</div>
              <div class="strong">${order.itemCount} item${order.itemCount === 1 ? '' : 's'}</div>
            </div>
            <div style="min-width:100px">
              <div class="tiny muted">Total</div>
              <div class="strong">${fmtMoney(order.total)}</div>
            </div>
            <span class="badge ${STATUS_BADGE[order.status]}">${esc(order.statusLabel)}</span>
            <div style="margin-left:auto;display:flex;gap:8px">
              <a class="btn btn--ghost btn--sm" href="/orders/${esc(order.orderCode)}" data-link>Track order</a>
            </div>
          </div>
        </div>`).join('')}
    </div>`;
  }

  outlet.querySelector('#order-tabs').addEventListener('click', (event) => {
    const tab = event.target.closest('[data-filter]');
    if (!tab) return;
    outlet.querySelectorAll('#order-tabs .tab').forEach((t) => t.classList.remove('is-active'));
    tab.classList.add('is-active');
    filter = tab.dataset.filter;
    render();
  });

  api.get('/orders')
    .then((data) => { orders = data; render(); })
    .catch((err) => { list.innerHTML = errorBlock(err.message); });
}

export async function orderTrackingPage({ outlet, params }) {
  outlet.innerHTML = studentLayout(`<div class="container page">
    ${loadingBlock('Loading order…')}</div>`);
  wireLayoutEvents(outlet);

  const container = outlet.querySelector('.container');
  const query = new URLSearchParams(location.search);
  const justPlaced = query.get('placed') === '1';
  // A cart spanning several organizations is checked out as one order per
  // organization; the confirmation lists every order code that was created.
  // (`params` is the route match { code }; the sibling codes travel in the query string.)
  const siblingCodes = (query.get('codes') ?? '').split(',').map((c) => c.trim()).filter(Boolean);

  let order;
  try {
    order = await api.get(`/orders/${params.code}`);
  } catch (err) {
    container.innerHTML = errorBlock(err.message) +
      '<a class="btn btn--ghost" href="/orders" data-link>Back to my orders</a>';
    return;
  }

  // Build the timeline: each completed status stamps its history entry.
  const historyByStatus = {};
  for (const entry of order.history) {
    if (!historyByStatus[entry.status]) historyByStatus[entry.status] = entry;
  }

  const STEP_NOTES = {
    processing: 'Your order was received and is pending preparation.',
    ready_for_pickup: 'Bring your student ID (or a photo of it) to the pickup counter.',
    completed: 'Order collected at the pickup counter.',
  };
  // Four stages: the "placed" event, then one per status using the display
  // labels (Pending / Ready for Pickup / Collected). The underlying status
  // values are unchanged.
  const steps = [
    { key: 'processing', label: 'Order placed', note: historyByStatus.processing?.note ?? 'Order received.' },
    { key: 'processing2', label: orderStatusLabel('processing'), note: STEP_NOTES.processing },
    { key: 'ready_for_pickup', label: orderStatusLabel('ready_for_pickup'), note: historyByStatus.ready_for_pickup?.note || STEP_NOTES.ready_for_pickup },
    { key: 'completed', label: orderStatusLabel('completed'), note: historyByStatus.completed?.note || STEP_NOTES.completed },
  ];

  const rank = { processing: 1, ready_for_pickup: 2, completed: 3, cancelled: 0 };
  const currentRank = rank[order.status] ?? 1;
  const stepRank = { processing: 1, processing2: 1, ready_for_pickup: 2, completed: 3 };

  container.innerHTML = `
    ${justPlaced ? `<div class="alert alert--info">${iconSvg('checkCircle')}
      <span><strong>${siblingCodes.length > 1 ? `${siblingCodes.length} orders placed successfully` : 'Order placed successfully'}.</strong>
        ${siblingCodes.length > 1
          ? `Your cart contained items from ${siblingCodes.length} organizations, so one order was created for each:
             ${siblingCodes.map((code) => `<a href="/orders/${encodeURIComponent(code)}" data-link style="font-weight:700">${esc(code)}</a>`).join(', ')}. `
          : 'Keep your order code — '}
        You will need each order code at the pickup counter.</span></div>` : ''}

    <div class="track-head">
      <div style="flex:1;min-width:220px">
        <nav class="breadcrumb"><a href="/orders" data-link>My Orders</a> / <span>${esc(order.orderCode)}</span></nav>
        <h1>Track Order ${esc(order.orderCode)}</h1>
        <p class="page-head__sub">Placed ${fmtDate(order.placedAt, { withTime: true })} · ${fmtRelative(order.placedAt)}</p>
      </div>
      <button class="btn btn--ghost" id="download-receipt">${iconSvg('download')} Download Receipt</button>
    </div>

    <div class="track-chips">
      <div class="track-chip">
        <span class="track-chip__icon">${iconSvg('clock')}</span>
        <span><span class="track-chip__label">Current status</span>
          <span class="track-chip__value"><span class="badge ${STATUS_BADGE[order.status]}">${esc(order.statusLabel)}</span></span></span>
      </div>
      <div class="track-chip">
        <span class="track-chip__icon">${iconSvg('org')}</span>
        <span><span class="track-chip__label">Organization</span>
          <span class="track-chip__value">${esc(order.organization.code)}</span></span>
      </div>
      <div class="track-chip">
        <span class="track-chip__icon">${iconSvg('pin')}</span>
        <span><span class="track-chip__label">Pickup location</span>
          <span class="track-chip__value">${esc(order.pickup.name)}</span></span>
      </div>
      ${order.pickupDate ? `<div class="track-chip">
        <span class="track-chip__icon">${iconSvg('clock')}</span>
        <span><span class="track-chip__label">Pickup schedule</span>
          <span class="track-chip__value">${esc(order.pickupDate)}${order.pickupTimeSlot ? ` · ${esc(order.pickupTimeSlot)}` : ''}</span></span>
      </div>` : ''}
      <div class="track-chip">
        <span class="track-chip__icon">${iconSvg('receipt')}</span>
        <span><span class="track-chip__label">Total</span>
          <span class="track-chip__value">${fmtMoney(order.total)}</span></span>
      </div>
    </div>

    <div class="track-layout">
      <div class="card">
        <div class="card__head">
          <div><div class="card__title">Order journey</div>
            <div class="card__sub">Live status from ${esc(order.organization.code)}</div></div>
        </div>
        <div class="card__body">
          <div class="timeline">
            ${steps.map((step) => {
              const done = currentRank >= (stepRank[step.key] ?? 0);
              const entry = historyByStatus[step.key];
              return `<div class="timeline__item ${done ? 'is-done' : ''}">
                <span class="timeline__dot">${done ? iconSvg('check') : ''}</span>
                <div class="timeline__title">${esc(step.label)}
                  ${done && step.key === order.status ? '<span class="badge badge--blue">Current</span>' : ''}</div>
                <div class="timeline__meta">${esc(step.note)}</div>
                <div class="timeline__meta">${entry ? fmtDate(entry.at, { withTime: true }) : 'Pending'}</div>
              </div>`;
            }).join('')}
          </div>
        </div>
      </div>

      <aside>
        <div class="card" style="margin-bottom:16px">
          <div class="card__head"><div class="card__title">Products</div>
            <span class="card__sub ml-auto">${order.items.length} item${order.items.length === 1 ? '' : 's'}</span></div>
          <div class="card__body" style="padding-top:0;padding-bottom:6px">
            ${order.items.map((item) => `
              <div class="order-line">
                <div class="order-line__media">${mediaMarkup(item)}</div>
                <div>
                  <div class="order-line__name">${esc(item.name)}</div>
                  <div class="order-line__variant">${esc(item.variantLabel)} · Qty ${item.quantity}</div>
                </div>
                <div class="order-line__price">${fmtMoney(item.lineTotal)}</div>
              </div>`).join('')}
            <div class="summary-row summary-row--total" style="padding:12px 0">
              <span>Total</span><span>${fmtMoney(order.total)}</span>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card__head"><div class="card__title">Pickup information</div></div>
          <div class="card__body">
            <div class="strong">${esc(order.pickup.name)}</div>
            <div class="small muted">${esc(order.pickup.building)} · ${esc(order.pickup.room)}</div>
            <div class="small muted" style="margin-top:6px">${esc(order.pickup.openHours)}</div>
            <div class="info-strip" style="margin-top:12px">
              ${iconSvg('shield')}
              <div><strong>Present your student ID</strong><span>Pay the total in cash at the counter.</span></div>
            </div>
          </div>
        </div>
      </aside>
    </div>`;

  container.querySelector('#download-receipt').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await api.download(`/orders/${order.orderCode}/receipt`, `receipt-${order.orderCode}.txt`);
      toast('Receipt downloaded.', 'success');
    } catch {
      toast('Could not download the receipt.', 'error');
    } finally {
      button.disabled = false;
    }
  });
}
