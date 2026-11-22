import { api, auth } from '../../api.js';
import { esc, fmtMoney, iconSvg, errorBlock, toast } from '../../dom.js';
import { adminLayout, wireLayoutEvents } from '../../layouts.js';
import { barChart, horizontalBars, donutChart } from '../../charts.js';

const TABS = ['orders', 'merchandise', 'network'];

export async function adminReportsPage({ outlet }) {
  outlet.innerHTML = await adminLayout(`
    <div class="page-head">
      <div class="page-head__text">
        <h1>Reports &amp; analytics</h1>
        <p class="page-head__sub">Unified merchandise and network analytics for operational planning.</p>
      </div>
      <div class="page-head__actions">
        <button class="btn btn--ghost" id="export-csv">${iconSvg('download')} Export CSV</button>
        <button class="btn btn--ghost" id="print-report">${iconSvg('receipt')} Print / PDF</button>
        <button class="btn btn--primary" id="generate">${iconSvg('chart')} Generate report</button>
      </div>
    </div>

    <div class="tabs" id="report-tabs">
      <button class="tab is-active" data-tab="orders">Orders</button>
      <button class="tab" data-tab="merchandise">Merchandise</button>
      ${auth.user?.role === 'super_admin' ? '<button class="tab" data-tab="network">Network</button>' : ''}
    </div>

    <div id="report-body"><div class="loading-block"><div class="spinner"></div><span>Loading analytics…</span></div></div>
  `, 'Reports & analytics');
  wireLayoutEvents(outlet, { isAdmin: true });

  const body = outlet.querySelector('#report-body');
  let activeTab = 'orders';

  async function load() {
    body.innerHTML = `<div class="loading-block"><div class="spinner"></div><span>Loading…</span></div>`;
    try {
      const data = await api.get(`/admin/reports/${activeTab}`);
      body.innerHTML = activeTab === 'orders' ? renderOrders(data)
        : activeTab === 'merchandise' ? renderMerchandise(data)
        : renderNetwork(data);
    } catch (err) {
      body.innerHTML = errorBlock(err.message);
    }
  }

  function renderOrders(data) {
    return `
      <div class="kpi-grid">
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Total orders</span>
          <span class="kpi__icon">${iconSvg('receipt')}</span></div>
          <div class="kpi__value">${data.totals.orders.toLocaleString()}</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Total revenue</span>
          <span class="kpi__icon kpi__icon--green">${iconSvg('chart')}</span></div>
          <div class="kpi__value">${fmtMoney(data.totals.revenue)}</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Average order value</span>
          <span class="kpi__icon kpi__icon--purple">${iconSvg('tag')}</span></div>
          <div class="kpi__value">${fmtMoney(data.totals.average)}</div></div>
      </div>

      <div class="dash-grid dash-grid--even">
        <div class="card"><div class="card__head"><div class="card__title">Orders by status</div></div>
          <div class="card__body">${horizontalBars(
            data.byStatus.map((s) => ({
              label: s.label.replace(/_/g, ' '), value: s.value,
              color: { processing: '#2563eb', ready_for_pickup: '#f59e0b', completed: '#16a34a', cancelled: '#94a3b8' }[s.label],
            })),
          )}</div></div>
        <div class="card"><div class="card__head"><div class="card__title">Revenue by organization</div></div>
          <div class="card__body">${horizontalBars(
            data.byOrg.map((o) => ({ label: o.code, value: o.revenue })),
            { formatValue: (v) => fmtMoney(v) },
          )}</div></div>
      </div>`;
  }

  function renderMerchandise(data) {
    return `
      <div class="kpi-grid">
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Healthy stock</span>
          <span class="kpi__icon kpi__icon--green">${iconSvg('box')}</span></div>
          <div class="kpi__value">${data.inventory.healthy ?? 0}</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Low stock</span>
          <span class="kpi__icon kpi__icon--amber">${iconSvg('alert')}</span></div>
          <div class="kpi__value">${data.inventory.lowStock ?? 0}</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Out of stock</span>
          <span class="kpi__icon kpi__icon--red">${iconSvg('alert')}</span></div>
          <div class="kpi__value">${data.inventory.outOfStock ?? 0}</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Units in stock</span>
          <span class="kpi__icon">${iconSvg('box')}</span></div>
          <div class="kpi__value">${data.inventory.totalUnits ?? 0}</div></div>
      </div>

      <div class="dash-grid">
        <div class="card"><div class="card__head">
          <div><div class="card__title">Sales by organization</div>
            <div class="card__sub">Revenue excluding cancelled orders</div></div></div>
          <div class="card__body">
            ${barChart(data.salesByOrg.map((o) => ({ label: o.code, value: Math.round(o.revenue) })),
              { color: '#2563eb', height: 200 })}
          </div></div>
        <div class="card"><div class="card__head">
          <div><div class="card__title">Orders per month</div>
            <div class="card__sub">Last 7 months</div></div></div>
          <div class="card__body">
            ${barChart(data.ordersPerMonth, { color: '#0d9488', height: 200 })}
          </div></div>
      </div>

      <div class="card"><div class="card__head"><div class="card__title">Best-selling products</div></div>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>#</th><th>Product</th><th>Units sold</th><th>Revenue</th></tr></thead>
          <tbody>${data.bestSellers.length ? data.bestSellers.map((p, i) => `<tr>
            <td class="muted">${i + 1}</td><td class="table__strong">${esc(p.name)}</td>
            <td>${p.units}</td><td class="table__strong">${fmtMoney(p.revenue)}</td>
          </tr>`).join('') : `<tr><td colspan="4">
            <div class="table-empty">No sales yet — best-selling products appear once orders are completed.</div>
          </td></tr>`}</tbody>
        </table></div></div>`;
  }

  function renderNetwork(data) {
    const severityColors = { critical: '#dc2626', high: '#f59e0b', medium: '#2563eb', low: '#94a3b8' };
    return `
      <div class="alert alert--info">${iconSvg('alert')}
        <span><strong>Simulated data.</strong> Device metrics are generated sample data —
        this deployment does not poll real network hardware.</span></div>

      <div class="dash-grid">
        <div class="card"><div class="card__head">
          <div><div class="card__title">Device uptime</div>
            <div class="card__sub">Highest uptime devices (%)</div></div></div>
          <div class="card__body">
            ${barChart(data.deviceUptime, { color: '#16a34a', height: 200 })}
          </div></div>
        <div class="card"><div class="card__head">
          <div><div class="card__title">Incidents by severity</div>
            <div class="card__sub">All recorded incidents</div></div></div>
          <div class="card__body">
            ${donutChart(data.incidentsBySeverity.map((s) => ({
              label: s.label, value: s.value, color: severityColors[s.label] ?? '#94a3b8',
            })), { centerValue: data.incidentsBySeverity.reduce((a, b) => a + b.value, 0) })}
          </div></div>
      </div>

      <div class="card"><div class="card__head">
        <div><div class="card__title">Network utilization</div>
          <div class="card__sub">Average throughput (Mbps)</div></div></div>
        <div class="card__body">
          ${barChart(data.utilization, { color: '#7c3aed', height: 190 })}
        </div></div>`;
  }

  outlet.querySelector('#report-tabs').addEventListener('click', (event) => {
    const tab = event.target.closest('[data-tab]');
    if (!tab) return;
    outlet.querySelectorAll('#report-tabs .tab').forEach((t) => t.classList.remove('is-active'));
    tab.classList.add('is-active');
    activeTab = tab.dataset.tab;
    load();
  });

  outlet.querySelector('#export-csv').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await api.download(`/admin/reports/export?report=${activeTab}`, `cics-${activeTab}-report.csv`);
      toast('CSV exported.', 'success');
    } catch {
      toast('Export failed.', 'error');
    } finally {
      button.disabled = false;
    }
  });

  outlet.querySelector('#print-report').addEventListener('click', () => window.print());
  outlet.querySelector('#generate').addEventListener('click', () => {
    toast('Report regenerated from live data.', 'success');
    load();
  });

  load();
}
