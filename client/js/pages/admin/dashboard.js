import { api, auth } from '../../api.js';
import { esc, fmtMoney, iconSvg, errorBlock } from '../../dom.js';
import { adminLayout, wireLayoutEvents } from '../../layouts.js';
import { barChart, horizontalBars } from '../../charts.js';

export async function adminDashboardPage({ outlet }) {
  // Layout is rendered twice: a skeleton first so the shell appears instantly,
  // then the full markup once the incident badge is known.
  outlet.innerHTML = await adminLayout(`
    <div class="page-head">
      <div class="page-head__text">
        <h1>Dashboard overview</h1>
        <p class="page-head__sub">Merchandise performance and operational activity across CICS Connect.</p>
      </div>
      <div class="page-head__actions">
        <button class="btn btn--ghost" id="download-summary">${iconSvg('download')} Download summary</button>
      </div>
    </div>
    <div id="dash-body"><div class="loading-block"><div class="spinner"></div><span>Loading dashboard…</span></div></div>
  `, 'Dashboard');
  wireLayoutEvents(outlet, { isAdmin: true });

  const body = outlet.querySelector('#dash-body');

  try {
    const [summary, ordersByOrg, recent, low, sales] = await Promise.all([
      api.get('/admin/dashboard/summary'),
      api.get('/admin/dashboard/orders-by-organization'),
      api.get('/admin/dashboard/recent-orders'),
      api.get('/admin/dashboard/low-stock'),
      api.get('/admin/dashboard/sales-over-time?range=6m'),
    ]);

    // On a brand-new installation every figure is zero. Rather than presenting a
    // wall of zeroes, explain what to do first.
    const isFresh = summary.totalOrders === 0 && summary.products === 0;
    const onboarding = isFresh ? `
      <div class="card" style="margin-bottom:16px;border-color:var(--blue-200, #bfdbfe);background:var(--blue-50, #eff6ff)">
        <div class="card__body" style="display:flex;gap:14px;align-items:flex-start;flex-wrap:wrap">
          <span style="width:36px;height:36px;border-radius:10px;background:#fff;display:inline-flex;align-items:center;justify-content:center;color:var(--blue-600);flex-shrink:0">
            ${iconSvg('bolt')}
          </span>
          <div style="min-width:0;flex:1">
            <div style="font-size:14px;font-weight:700;margin-bottom:3px">Welcome to CICS Connect</div>
            <div class="small muted" style="line-height:1.6">
              This workspace is empty. Start by creating an organization, adding a product with stock,
              then registering the people who will manage it. Dashboard figures fill in as students order.
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            ${auth.user?.role === 'super_admin'
              ? '<a class="btn btn--primary btn--sm" href="/admin/organizations" data-link>Add an organization</a>'
              : ''}
            <a class="btn btn--ghost btn--sm" href="/admin/merchandise" data-link>Add a product</a>
          </div>
        </div>
      </div>` : '';

    body.innerHTML = `
      ${onboarding}
      <div class="kpi-grid">
        <div class="kpi">
          <div class="kpi__top"><span class="kpi__label">Total orders</span>
            <span class="kpi__icon">${iconSvg('receipt')}</span></div>
          <div class="kpi__value">${summary.totalOrders.toLocaleString()}</div>
          <div class="kpi__delta">${summary.pendingOrders} awaiting processing</div>
        </div>
        <div class="kpi">
          <div class="kpi__top"><span class="kpi__label">Total sales</span>
            <span class="kpi__icon kpi__icon--green">${iconSvg('chart')}</span></div>
          <div class="kpi__value">${fmtMoney(summary.totalSales)}</div>
          <div class="kpi__delta">Excludes cancelled orders</div>
        </div>
        <div class="kpi">
          <div class="kpi__top"><span class="kpi__label">Products</span>
            <span class="kpi__icon kpi__icon--purple">${iconSvg('tag')}</span></div>
          <div class="kpi__value">${summary.products}</div>
          <div class="kpi__delta kpi__delta--muted">Active listings</div>
        </div>
        <div class="kpi">
          <div class="kpi__top"><span class="kpi__label">Organizations</span>
            <span class="kpi__icon kpi__icon--amber">${iconSvg('org')}</span></div>
          <div class="kpi__value">${summary.organizations}</div>
          <div class="kpi__delta kpi__delta--muted">All active</div>
        </div>
      </div>

      <div class="dash-grid">
        <div class="card">
          <div class="card__head">
            <div><div class="card__title">Sales over time</div>
              <div class="card__sub">Orders and revenue by month</div></div>
            <div class="card__actions">
              <select class="select" id="sales-range" style="height:32px;min-width:110px">
                <option value="6m">Last 6 months</option>
                <option value="12m">Last 12 months</option>
              </select>
            </div>
          </div>
          <div class="card__body" id="sales-chart">
            ${barChart(sales.map((s) => ({ label: s.label, value: s.orders })), { height: 210 })}
          </div>
        </div>

        <div class="card">
          <div class="card__head">
            <div><div class="card__title">Orders by organization</div>
              <div class="card__sub">All-time order volume</div></div>
          </div>
          <div class="card__body">
            ${horizontalBars(ordersByOrg.map((o) => ({
              label: o.code, value: o.orders, color: o.accentColor,
            })), { formatValue: (v) => `${v} orders` })}
          </div>
        </div>
      </div>

      <div class="dash-grid">
        <div class="card">
          <div class="card__head">
            <div><div class="card__title">Recent orders</div>
              <div class="card__sub">Latest transactions requiring attention</div></div>
            <div class="card__actions"><a class="link-btn" href="/admin/orders" data-link>View all →</a></div>
          </div>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>Order</th><th>Student</th><th>Org</th><th>Total</th><th>Status</th></tr></thead>
              <tbody>
                ${recent.map((order) => `<tr>
                  <td><a href="/admin/orders?q=${esc(order.orderCode)}" data-link class="table__strong">${esc(order.orderCode)}</a></td>
                  <td>${esc(order.student)}</td>
                  <td>${esc(order.organization)}</td>
                  <td>${fmtMoney(order.total)}</td>
                  <td><span class="badge ${statusBadge(order.status)}">${esc(order.statusLabel)}</span></td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card__head">
            <div><div class="card__title">Low-stock alerts</div>
              <div class="card__sub">Products below the stock threshold</div></div>
          </div>
          <div class="card__body">
            ${low.length ? `<div class="alert-list">
              ${low.map((product) => `<div class="alert-item alert-item--medium">
                <span class="alert-item__dot" style="background:var(--amber-600)"></span>
                <div class="flex-1">
                  <div class="alert-item__title">${esc(product.name)}</div>
                  <div class="alert-item__detail">${esc(product.organization)} · ${product.stock} left</div>
                </div>
                <a class="link-btn" href="/admin/inventory" data-link>Restock</a>
              </div>`).join('')}
            </div>` : `<div class="alert-item alert-item--low">
              <span class="alert-item__dot" style="background:var(--green-600)"></span>
              <div class="alert-item__title">${
                summary.products === 0
                  ? 'No products yet — add merchandise to start tracking stock.'
                  : 'All products are above their stock threshold.'}</div></div>`}
            <a class="btn btn--ghost btn--sm btn--block" href="/admin/inventory" data-link style="margin-top:12px">
              ${iconSvg('box')} Manage inventory
            </a>
          </div>
        </div>
      </div>`;

    outlet.querySelector('#sales-range').addEventListener('change', async (event) => {
      const range = event.target.value;
      const data = await api.get(`/admin/dashboard/sales-over-time?range=${range}`);
      outlet.querySelector('#sales-chart').innerHTML =
        barChart(data.map((s) => ({ label: s.label, value: s.orders })), { height: 210 });
    });

    outlet.querySelector('#download-summary').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await api.download('/admin/reports/export?report=orders', 'cics-orders-summary.csv');
      } finally {
        button.disabled = false;
      }
    });
  } catch (err) {
    body.innerHTML = errorBlock(err.message);
  }
}

function statusBadge(status) {
  return {
    processing: 'badge--blue',
    ready_for_pickup: 'badge--amber',
    completed: 'badge--green',
    cancelled: 'badge--gray',
  }[status] ?? 'badge--gray';
}
