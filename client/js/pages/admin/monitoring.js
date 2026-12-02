import { api } from '../../api.js';
import { esc, fmtDate, fmtRelative, iconSvg, errorBlock, toast, confirmDialog } from '../../dom.js';
import { adminLayout, wireLayoutEvents } from '../../layouts.js';
import { groupedBarChart, donutChart, horizontalBars } from '../../charts.js';

export async function adminMonitoringPage({ outlet }) {
  outlet.innerHTML = await adminLayout(`
    <div class="page-head">
      <div class="page-head__text">
        <h1>Network monitoring</h1>
        <p class="page-head__sub">Real-time visibility across CICS routers, switches, and wireless access points.</p>
      </div>
      <div class="page-head__actions">
        <button class="btn btn--ghost" id="refresh">${iconSvg('refresh')} Refresh</button>
        <button class="btn btn--primary" id="export-snapshot">${iconSvg('download')} Export snapshot</button>
      </div>
    </div>
    <div class="alert alert--info">${iconSvg('alert')}
      <span><strong>Simulated telemetry.</strong> Metrics on this page are stored sample data for the
      academic deployment, not live SNMP polling of physical hardware. Packet loss is not measured.</span></div>
    <div id="mon-body"><div class="loading-block"><div class="spinner"></div><span>Loading monitoring data…</span></div></div>
  `, 'Network monitoring');
  wireLayoutEvents(outlet, { isAdmin: true });

  const body = outlet.querySelector('#mon-body');

  const statusCopy = {
    healthy: { text: 'All systems operational', dot: '' },
    operational_with_exceptions: { text: 'Operational with exceptions', dot: 'status-banner__dot--warn' },
    degraded: { text: 'Degraded — devices offline', dot: 'status-banner__dot--bad' },
  };

  async function load() {
    try {
      const [summary, traffic, alerts, types, incidents] = await Promise.all([
        api.get('/admin/network/summary'),
        api.get('/admin/network/traffic'),
        api.get('/admin/network/alerts'),
        api.get('/admin/network/device-types'),
        api.get('/admin/incidents?limit=5'),
      ]);

      // /admin/incidents wraps its rows as { items, stats }.
      const incidentsItems = incidents?.items ?? [];

      const copy = statusCopy[summary.health] ?? statusCopy.operational_with_exceptions;
      const warnings = alerts.filter((a) => a.kind === 'metric');
      const latest = traffic.at(-1);

      body.innerHTML = `
        <div class="kpi-grid">
          <div class="kpi"><div class="kpi__top"><span class="kpi__label">Total devices</span>
            <span class="kpi__icon">${iconSvg('router')}</span></div>
            <div class="kpi__value">${summary.total}</div>
            <div class="kpi__delta kpi__delta--muted">Monitored endpoints</div></div>
          <div class="kpi"><div class="kpi__top"><span class="kpi__label">Online</span>
            <span class="kpi__icon kpi__icon--green">${iconSvg('wifi')}</span></div>
            <div class="kpi__value">${summary.online}</div>
            <div class="kpi__delta">Reachable</div></div>
          <div class="kpi"><div class="kpi__top"><span class="kpi__label">Offline</span>
            <span class="kpi__icon kpi__icon--red">${iconSvg('alert')}</span></div>
            <div class="kpi__value">${summary.offline}</div>
            <div class="kpi__delta" style="color:var(--red-600)">Needs attention</div></div>
          <div class="kpi"><div class="kpi__top"><span class="kpi__label">Maintenance</span>
            <span class="kpi__icon kpi__icon--amber">${iconSvg('settings')}</span></div>
            <div class="kpi__value">${summary.maintenance}</div>
            <div class="kpi__delta kpi__delta--muted">Scheduled work</div></div>
          <div class="kpi"><div class="kpi__top"><span class="kpi__label">Warnings</span>
            <span class="kpi__icon kpi__icon--amber">${iconSvg('bolt')}</span></div>
            <div class="kpi__value">${warnings.length}</div>
            <div class="kpi__delta kpi__delta--muted">Latest stored CPU / memory above 85%</div></div>
        </div>

        <div class="dash-grid" style="grid-template-columns:1fr 1.2fr">
          <div class="card"><div class="card__body">
            <div style="display:flex;gap:12px;flex-wrap:wrap">
              <div class="flex-1" style="min-width:120px">
                <div class="tiny muted">Network uptime</div>
                <div class="kpi__value" style="font-size:28px">${summary.uptimePct}%</div>
                <div class="tiny" style="color:var(--green-600)">Average across devices</div>
              </div>
              <div class="flex-1" style="min-width:120px">
                <div class="tiny muted">Active incidents</div>
                <div class="kpi__value" style="font-size:28px">${summary.openIncidents}</div>
                <div class="tiny" style="color:var(--red-600)">Open or acknowledged</div>
              </div>
            </div>
          </div></div>
          <div class="status-banner">
            <span class="status-banner__dot ${copy.dot}"></span>
            <div class="flex-1">
              <div class="status-banner__label">Overall system status</div>
              <div class="status-banner__value">${esc(copy.text)}</div>
            </div>
            <span class="badge ${summary.offline ? 'badge--red' : summary.maintenance ? 'badge--amber' : 'badge--green'}">
              ${summary.offline ? 'Degraded' : summary.maintenance ? 'Monitoring' : 'Healthy'}
            </span>
            <div class="status-banner__note">Stored snapshot · loaded ${fmtDate(new Date().toISOString(), { withTime: true })}</div>
          </div>
        </div>

        <div class="dash-grid">
          <div class="card"><div class="card__head">
            <div><div class="card__title">Traffic and utilization</div>
              <div class="card__sub">Aggregated throughput across devices (Mbps) from stored samples</div></div></div>
            <div class="card__body">
              ${traffic.length
                ? `${groupedBarChart(traffic.map((t) => t.label),
                    [{ label: 'Throughput', values: traffic.map((t) => t.value) }], { height: 200 })}
                   <div class="kpi-grid" style="grid-template-columns:repeat(3,1fr);margin-top:12px">
                     <div><div class="tiny muted">Avg latency (${esc(latest.label)})</div>
                       <div class="strong">${latest.latency != null ? `${Math.round(latest.latency)} ms` : '—'}</div></div>
                     <div><div class="tiny muted">Peak throughput</div>
                       <div class="strong">${Math.max(...traffic.map((t) => Number(t.value) || 0))} Mbps</div></div>
                     <div><div class="tiny muted">Packet loss</div>
                       <div class="strong" title="No probe data is stored, so this cannot be shown">Not measured</div></div>
                   </div>`
                : '<div class="chart-empty">No telemetry recorded yet</div>'}
            </div></div>

          <div class="card"><div class="card__head">
            <div><div class="card__title">Device status</div>
              <div class="card__sub">Current inventory distribution</div></div></div>
            <div class="card__body">
              ${donutChart([
                { label: 'Online', value: summary.online, color: '#16a34a' },
                { label: 'Offline', value: summary.offline, color: '#dc2626' },
                { label: 'Maintenance', value: summary.maintenance, color: '#f59e0b' },
              ], { centerValue: summary.total, centerLabel: 'devices' })}
              <div style="margin-top:16px">
                ${horizontalBars(types.map((t) => ({
                  label: t.type.replace(/_/g, ' '), value: t.count, color: '#2563eb',
                })), { formatValue: (v) => `${v}` })}
              </div>
            </div></div>
        </div>

        <div class="dash-grid">
          <div class="card"><div class="card__head">
            <div><div class="card__title">Active alerts</div>
              <div class="card__sub">Offline / maintenance devices and stored-metric warnings</div></div>
              <div class="card__actions">
                <select class="select select--sm" id="alert-filter" aria-label="Filter alerts">
                  <option value="">All alerts</option><option value="critical">Critical</option>
                  <option value="high">Warnings</option><option value="medium">Maintenance</option>
                </select></div></div>
            <div class="card__body">
              <div id="alert-list">${alertListMarkup(alerts)}</div>
            </div></div>

          <div class="card"><div class="card__head">
            <div><div class="card__title">Recent incidents</div>
              <div class="card__sub">Latest recorded and resolved issues</div></div>
            <div class="card__actions"><a class="link-btn" href="/admin/network/incidents" data-link>View all →</a></div></div>
            <div class="table-wrap"><table class="table">
              <thead><tr><th>Incident</th><th>Severity</th><th>Status</th><th>Age</th></tr></thead>
              <tbody>${incidentsItems.map((i) => `<tr>
                <td><span class="table__strong">${esc(i.code)}</span><br>
                  <span class="tiny muted">${esc(i.title).slice(0, 40)}</span></td>
                <td><span class="badge ${i.severity === 'critical' ? 'badge--red'
                  : i.severity === 'high' ? 'badge--amber' : 'badge--blue'}">${esc(i.severity)}</span></td>
                <td><span class="badge ${i.status === 'resolved' ? 'badge--green' : i.status === 'acknowledged' ? 'badge--amber' : 'badge--red'}">
                  ${esc(i.status)}</span></td>
                <td class="tiny muted">${fmtRelative(i.createdAt)}</td>
              </tr>`).join('') || '<tr><td colspan="4" class="muted center">No incidents</td></tr>'}</tbody>
            </table></div></div>
        </div>`;
      body.querySelector('#alert-filter')?.addEventListener('change', (event) => {
        const value = event.target.value;
        body.querySelector('#alert-list').innerHTML = alertListMarkup(value ? alerts.filter((a) => a.severity === value) : alerts);
        wireAlertActions(alerts);
      });
      wireAlertActions(alerts);
    } catch (err) {
      body.innerHTML = errorBlock(err.message);
    }
  }

  const SEVERITY_COLOR = { critical: 'var(--red-600)', high: 'var(--amber-600)', medium: 'var(--blue-600)', low: 'var(--text-400)' };
  function alertListMarkup(list) {
    return list.length ? `<div class="alert-list">
      ${list.map((a) => `<div class="alert-item alert-item--${a.severity === 'critical' ? 'critical' : 'medium'}" data-alert>
        <span class="alert-item__dot" style="background:${SEVERITY_COLOR[a.severity] ?? SEVERITY_COLOR.low}"></span>
        <div class="flex-1"><div class="alert-item__title">${esc(a.title)}
          <span class="badge ${a.kind === 'metric' ? 'badge--amber' : a.severity === 'critical' ? 'badge--red' : 'badge--blue'}">${a.kind === 'metric' ? 'warning' : esc(a.severity)}</span></div>
          <div class="alert-item__detail">${esc(a.detail ?? '')}${a.kind === 'metric' ? ' · from stored metrics' : ''}</div></div>
        <button type="button" class="btn btn--ghost btn--xs" data-incident-from-alert='${esc(JSON.stringify({ title: a.title, description: a.detail ?? '', deviceId: a.deviceId ?? null, location: a.location ?? '', severity: a.severity }))}'>
          ${iconSvg('alert')} Create incident</button>
      </div>`).join('')}
    </div>` : `<div class="alert-item alert-item--low">
      <span class="alert-item__dot" style="background:var(--green-600)"></span>
      <div class="alert-item__title">No active alerts</div></div>`;
  }

  /**
   * "Create incident" raises an incident from an alert. It always asks for
   * confirmation — incidents are never generated automatically from stored
   * samples — and the resulting incident is marked as alert-sourced.
   */
  function wireAlertActions() {
    body.querySelectorAll('[data-incident-from-alert]').forEach((button) => button.addEventListener('click', async () => {
      const prefill = JSON.parse(button.dataset.incidentFromAlert);
      if (!(await confirmDialog({ title: 'Create incident from this alert?', message: `“${prefill.title}” will be reported as a ${prefill.severity} incident.`, confirmLabel: 'Create incident' }))) return;
      try {
        await api.post('/admin/incidents', { ...prefill, source: 'alert' });
        toast('Incident created from alert.', 'success');
        load();
      } catch (err) { toast(err.message, 'error'); }
    }));
  }

  outlet.querySelector('#refresh').addEventListener('click', () => {
    toast('Refreshing monitor…');
    load();
  });
  outlet.querySelector('#export-snapshot').addEventListener('click', () => {
    api.download('/admin/reports/export?report=network', 'cics-network-snapshot.csv')
      .then(() => toast('Network snapshot exported.', 'success'))
      .catch(() => toast('Export failed.', 'error'));
  });

  load();
}
