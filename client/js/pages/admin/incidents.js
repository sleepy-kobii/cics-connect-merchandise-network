import { api } from '../../api.js';
import {
  esc, fmtDate, fmtRelative, iconSvg, errorBlock, emptyState, toast, openModal,
  confirmDialog, debounce,
} from '../../dom.js';
import { adminLayout, wireLayoutEvents } from '../../layouts.js';

const SEVERITY_BADGE = { critical: 'badge--red', high: 'badge--amber', medium: 'badge--blue', low: 'badge--gray' };
const STATUS_BADGE = { open: 'badge--red', acknowledged: 'badge--amber', resolved: 'badge--green' };

export async function adminIncidentsPage({ outlet }) {
  const state = { q: '', severity: '', status: '', page: 1 };

  outlet.innerHTML = await adminLayout(`
    <div class="page-head">
      <div class="page-head__text">
        <h1>Network incidents</h1>
        <p class="page-head__sub">Report, assign, investigate, and resolve operational issues across CICS.</p>
      </div>
      <div class="page-head__actions">
        <button class="btn btn--ghost" id="export-incidents">${iconSvg('download')} Export list</button>
        <button class="btn btn--primary" id="report-incident">${iconSvg('plus')} Report incident</button>
      </div>
    </div>

    <div class="kpi-grid" id="incident-kpis">
      ${'<div class="skeleton skeleton--kpi"></div>'.repeat(4)}
    </div>

    <div class="filter-bar">
      <div class="search-input">
        <span class="search-input__icon">${iconSvg('search')}</span>
        <input class="input" id="inc-search" placeholder="Search incident code or title" />
      </div>
      <select class="select" id="inc-severity">
        <option value="">All severities</option>
        <option value="critical">Critical</option><option value="high">High</option>
        <option value="medium">Medium</option><option value="low">Low</option>
      </select>
      <select class="select" id="inc-status">
        <option value="">All statuses</option>
        <option value="open">Open</option>
        <option value="acknowledged">Acknowledged</option>
        <option value="resolved">Resolved</option>
      </select>
    </div>

    <div class="card">
      <div class="table-wrap" id="inc-table">
        <div class="loading-block"><div class="spinner"></div><span>Loading incidents…</span></div>
      </div>
      <div id="inc-pagination"></div>
    </div>
  `, 'Network incidents');
  wireLayoutEvents(outlet, { isAdmin: true });

  const tableEl = outlet.querySelector('#inc-table');
  const pagEl = outlet.querySelector('#inc-pagination');
  let devices = [];

  try {
    const result = await api.get('/admin/devices?limit=100');
    devices = result.data;
  } catch { /* non-fatal */ }

  async function load() {
    tableEl.innerHTML = `<div class="loading-block"><div class="spinner"></div><span>Loading…</span></div>`;
    const query = new URLSearchParams({ page: state.page, limit: 15 });
    if (state.q) query.set('q', state.q);
    if (state.severity) query.set('severity', state.severity);
    if (state.status) query.set('status', state.status);

    try {
      const { data, meta } = await api.get(`/admin/incidents?${query}`);
      const stats = data.stats;

      outlet.querySelector('#incident-kpis').innerHTML = `
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Total incidents</span>
          <span class="kpi__icon">${iconSvg('alert')}</span></div>
          <div class="kpi__value">${stats.total}</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Critical open</span>
          <span class="kpi__icon kpi__icon--red">${iconSvg('alert')}</span></div>
          <div class="kpi__value">${stats.critical ?? 0}</div>
          <div class="kpi__delta" style="color:var(--red-600)">Requires escalation</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Acknowledged</span>
          <span class="kpi__icon kpi__icon--amber">${iconSvg('clock')}</span></div>
          <div class="kpi__value">${stats.acknowledged ?? 0}</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Resolved</span>
          <span class="kpi__icon kpi__icon--green">${iconSvg('checkCircle')}</span></div>
          <div class="kpi__value">${stats.resolved ?? 0}</div></div>`;

      if (!data.items.length) {
        tableEl.innerHTML = emptyState({
          icon: 'alert', title: 'No incidents match',
          message: 'Adjust the filters to review other incidents.',
        });
        pagEl.innerHTML = '';
        return;
      }

      tableEl.innerHTML = `<table class="table">
        <thead><tr>
          <th>Incident</th><th>Device</th><th>Location</th><th>Severity</th>
          <th>Assignee</th><th>Status</th><th>Reported</th><th>Actions</th>
        </tr></thead>
        <tbody>${data.items.map((incident) => `<tr>
          <td>
            <span class="table__strong">${esc(incident.code)}</span><br>
            <span class="tiny muted">${esc(incident.title)}</span>
          </td>
          <td>${esc(incident.device)}</td>
          <td class="tiny">${esc(incident.location || '—')}</td>
          <td><span class="badge ${SEVERITY_BADGE[incident.severity]}">${esc(incident.severity)}</span></td>
          <td class="tiny">${esc(incident.assignee ?? 'Unassigned')}</td>
          <td><span class="badge ${STATUS_BADGE[incident.status]}">${esc(incident.status)}</span></td>
          <td class="tiny muted nowrap">${fmtRelative(incident.createdAt)}</td>
          <td><div class="table__actions">
            ${incident.status === 'open'
              ? `<button class="btn btn--primary btn--xs" data-act="acknowledged" data-id="${incident.id}">Acknowledge</button>` : ''}
            ${incident.status === 'acknowledged'
              ? `<button class="btn btn--primary btn--xs" data-act="resolved" data-id="${incident.id}">Resolve</button>` : ''}
            ${incident.status === 'resolved'
              ? `<span class="tiny muted">${fmtDate(incident.resolvedAt)}</span>` : ''}
          </div></td>
        </tr>`).join('')}</tbody>
      </table>`;

      pagEl.innerHTML = meta.totalPages > 1 ? `<div class="pagination">
        <span>Showing ${(meta.page - 1) * meta.limit + 1}–${Math.min(meta.page * meta.limit, meta.total)} of ${meta.total}</span>
        <div class="pagination__pages">
          <button class="pagination__page" data-page="${meta.page - 1}" ${meta.page === 1 ? 'disabled' : ''}>‹</button>
          <span class="pagination__page is-active">${meta.page}</span>
          <button class="pagination__page" data-page="${meta.page + 1}" ${meta.page === meta.totalPages ? 'disabled' : ''}>›</button>
        </div></div>` : `<div class="pagination"><span>${meta.total} incidents</span></div>`;

      tableEl.querySelectorAll('[data-act]').forEach((button) => {
        button.addEventListener('click', async () => {
          const action = button.dataset.act;
          const ok = await confirmDialog({
            title: action === 'acknowledged' ? 'Acknowledge incident?' : 'Resolve incident?',
            message: action === 'acknowledged'
              ? 'The incident will be assigned to you and marked acknowledged.'
              : 'Mark this incident as fully resolved.',
            confirmLabel: action === 'acknowledged' ? 'Acknowledge' : 'Resolve',
          });
          if (!ok) return;
          try {
            await api.patch(`/admin/incidents/${button.dataset.id}/status`, { status: action });
            toast(`Incident ${action}.`, 'success');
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

  outlet.querySelector('#inc-search').addEventListener('input', debounce((event) => {
    state.q = event.target.value.trim(); state.page = 1; load();
  }, 320));
  outlet.querySelector('#inc-severity').addEventListener('change', (event) => {
    state.severity = event.target.value; state.page = 1; load();
  });
  outlet.querySelector('#inc-status').addEventListener('change', (event) => {
    state.status = event.target.value; state.page = 1; load();
  });
  outlet.querySelector('#export-incidents').addEventListener('click', () => {
    api.download('/admin/reports/export?report=network', 'cics-incidents.csv');
  });

  pagEl.addEventListener('click', (event) => {
    const button = event.target.closest('[data-page]');
    if (!button || button.disabled) return;
    state.page = Number(button.dataset.page);
    load();
  });

  outlet.querySelector('#report-incident').addEventListener('click', () => {
    const modal = openModal({
      title: 'Report incident',
      subtitle: 'Record a new operational issue against a device.',
      body: `<form id="incident-form">
        <div class="field"><label class="field__label">Title</label>
          <input class="input" id="i-title" placeholder="e.g. SW-002 intermittently offline" required /></div>
        <div class="field"><label class="field__label">Description</label>
          <textarea class="textarea" id="i-desc" placeholder="What happened, and what has been observed?"></textarea></div>
        <div class="form-row">
          <div class="field"><label class="field__label">Device</label>
            <select class="select" id="i-device">
              <option value="">No specific device</option>
              ${devices.map((d) => `<option value="${d.id}">${esc(d.hostname)} — ${esc(d.deviceName)}</option>`).join('')}
            </select></div>
          <div class="field"><label class="field__label">Severity</label>
            <select class="select" id="i-severity">
              <option value="critical">Critical</option><option value="high">High</option>
              <option value="medium" selected>Medium</option><option value="low">Low</option>
            </select></div>
        </div>
        <div class="field"><label class="field__label">Location (optional)</label>
          <input class="input" id="i-location" placeholder="CICS Building - Lab 3" /></div>
        <div id="incident-alert"></div>
      </form>`,
      footer: `<button class="btn btn--ghost" data-act="cancel">Cancel</button>
               <button class="btn btn--primary" data-act="save">Report incident</button>`,
    });

    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
    modal.root.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const deviceId = modal.root.querySelector('#i-device').value;
        await api.post('/admin/incidents', {
          title: modal.root.querySelector('#i-title').value.trim(),
          description: modal.root.querySelector('#i-desc').value.trim(),
          deviceId: deviceId ? Number(deviceId) : undefined,
          severity: modal.root.querySelector('#i-severity').value,
          location: modal.root.querySelector('#i-location').value.trim() || undefined,
        });
        toast('Incident reported.', 'success');
        modal.close();
        load();
      } catch (err) {
        modal.root.querySelector('#incident-alert').innerHTML =
          `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`;
        button.disabled = false;
      }
    });
  });

  load();
}
