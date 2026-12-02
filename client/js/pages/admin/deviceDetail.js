import { api } from '../../api.js';
import {
  esc, fmtDate, fmtRelative, iconSvg, errorBlock, loadingBlock, toast, openModal, confirmDialog,
} from '../../dom.js';
import { adminLayout, wireLayoutEvents } from '../../layouts.js';
import { fetchVlans, vlanOptions } from '../../components/network-options.js';
import { barChart } from '../../charts.js';

const STATUS_BADGE = { online: 'badge--green', offline: 'badge--red', maintenance: 'badge--amber' };

export async function adminDeviceDetailPage({ outlet, params }) {
  outlet.innerHTML = await adminLayout(loadingBlock('Loading device…'), 'Device details');
  wireLayoutEvents(outlet, { isAdmin: true });

  const body = outlet.querySelector('.admin-body');

  async function load() {
    try {
      const device = await api.get(`/admin/devices/${params.id}`);

      body.innerHTML = `
        <div class="page-head">
          <div class="page-head__text">
            <nav class="breadcrumb">
              <a href="/admin/network/devices" data-link>Network devices</a> / <span>${esc(device.hostname)}</span>
            </nav>
            <h1>${esc(device.hostname)} · ${esc(device.deviceName)}</h1>
            <p class="page-head__sub">${esc(device.location)} · VLAN ${device.vlanId ?? '—'} · ${esc(device.ipAddress ?? 'no IP')}</p>
          </div>
          <div class="page-head__actions">
            <button class="btn btn--ghost" id="run-diag">${iconSvg('activity')} Run Diagnostics</button>
            <button class="btn btn--primary" id="edit-device">${iconSvg('edit')} Edit Device</button>
          </div>
        </div>

        ${device.status === 'offline' ? `
          <div class="device-alert">
            ${iconSvg('alert')}
            <div class="device-alert__text">
              <div class="device-alert__title">Device offline</div>
              <div class="device-alert__sub">No response since ${fmtRelative(device.lastCheckedAt)}. Investigate power, cabling, or uplink.</div>
            </div>
            <button class="btn btn--ghost btn--sm" id="mark-maint">Mark Under Maintenance</button>
            <button class="btn btn--danger btn--sm" id="restart">Restart Device</button>
          </div>` : ''}

        <div class="detail-grid">
          <div class="card">
            <div class="card__head"><div class="card__title">Device information</div></div>
            <div class="card__body">
              <div class="info-list">
                <div class="info-row"><span class="info-row__label">Hostname</span><span class="info-row__value">${esc(device.hostname)}</span></div>
                <div class="info-row"><span class="info-row__label">Device type</span><span class="info-row__value">${esc(device.deviceType.replace('_', ' '))}</span></div>
                <div class="info-row"><span class="info-row__label">Model</span><span class="info-row__value">${esc(device.model || '—')}</span></div>
                <div class="info-row"><span class="info-row__label">Serial</span><span class="info-row__value">${esc(device.serialNumber || '—')}</span></div>
                <div class="info-row"><span class="info-row__label">IP address</span><span class="info-row__value">${esc(device.ipAddress ?? '—')}</span></div>
                <div class="info-row"><span class="info-row__label">MAC address</span><span class="info-row__value">${esc(device.macAddress || '—')}</span></div>
                <div class="info-row"><span class="info-row__label">Location</span><span class="info-row__value">${esc(device.location)}</span></div>
                <div class="info-row"><span class="info-row__label">VLAN</span><span class="info-row__value">${device.vlanId ?? '—'}</span></div>
                <div class="info-row"><span class="info-row__label">Status</span>
                  <span class="info-row__value"><span class="badge ${STATUS_BADGE[device.status]}">${esc(device.status)}</span></span></div>
                <div class="info-row"><span class="info-row__label">Uptime</span><span class="info-row__value">${device.uptimePct}%</span></div>
                <div class="info-row"><span class="info-row__label">Last checked</span><span class="info-row__value">${fmtDate(device.lastCheckedAt, { withTime: true })}</span></div>
              </div>
            </div>
          </div>

          <div>
            <div class="card" style="margin-bottom:16px">
              <div class="card__head"><div class="card__title">Performance telemetry</div>
                <span class="card__sub ml-auto">Simulated sample data</span></div>
              <div class="card__body">
                <div class="telemetry-grid">
                  <div class="telemetry"><div class="telemetry__label">CPU</div>
                    <div class="telemetry__value">${device.telemetry.cpuPct}%</div></div>
                  <div class="telemetry"><div class="telemetry__label">Memory</div>
                    <div class="telemetry__value">${device.telemetry.memoryPct}%</div></div>
                  <div class="telemetry"><div class="telemetry__label">Throughput</div>
                    <div class="telemetry__value">${device.telemetry.throughputMbps} <span class="tiny">Mbps</span></div></div>
                  <div class="telemetry"><div class="telemetry__label">Latency</div>
                    <div class="telemetry__value">${device.telemetry.latencyMs} <span class="tiny">ms</span></div></div>
                </div>
                ${device.telemetry.series.length
                  ? barChart(device.telemetry.series.map((s) => ({ label: s.label, value: s.value })), { height: 160 })
                  : '<div class="chart-empty">No telemetry recorded</div>'}
              </div>
            </div>

            <div class="card" style="margin-bottom:16px">
              <div class="card__head"><div class="card__title">Maintenance history</div></div>
              <div class="table-wrap"><table class="table">
                <thead><tr><th>Date</th><th>Activity</th><th>Technician</th><th>Notes</th></tr></thead>
                <tbody>${device.maintenance.length ? device.maintenance.map((m) => `<tr>
                  <td class="tiny nowrap">${fmtDate(m.performed_at ?? m.performedAt)}</td>
                  <td>${esc(m.activity)}</td><td>${esc(m.technician)}</td>
                  <td class="tiny muted">${esc(m.notes)}</td>
                </tr>`).join('') : '<tr><td colspan="4" class="muted center">No maintenance recorded</td></tr>'}</tbody>
              </table></div>
            </div>

            <div class="card">
              <div class="card__head"><div class="card__title">Related incidents</div></div>
              <div class="card__body">
                ${device.incidents.length ? `<div class="alert-list">
                  ${device.incidents.map((i) => `<div class="alert-item alert-item--${
                    i.severity === 'critical' ? 'critical' : i.severity === 'high' ? 'medium' : 'low'}">
                    <span class="alert-item__dot" style="background:${
                      i.severity === 'critical' ? 'var(--red-600)' : i.severity === 'high' ? 'var(--amber-600)' : 'var(--blue-600)'}"></span>
                    <div class="flex-1">
                      <div class="alert-item__title">${esc(i.code)} · ${esc(i.title)}</div>
                      <div class="alert-item__detail">${esc(i.severity)} · ${esc(i.status)} · ${fmtDate(i.created_at ?? i.createdAt)}</div>
                    </div>
                  </div>`).join('')}
                </div>` : '<p class="muted small">No incidents recorded for this device.</p>'}
              </div>
            </div>
          </div>
        </div>`;

      wire(device);
    } catch (err) {
      body.innerHTML = errorBlock(err.message) +
        '<a class="btn btn--ghost" href="/admin/network/devices" data-link>Back to devices</a>';
    }
  }

  function wire(device) {
    body.querySelector('#mark-maint')?.addEventListener('click', async () => {
      try {
        await api.post(`/admin/devices/${device.id}/status`, { status: 'maintenance' });
        toast('Device marked under maintenance.', 'success');
        load();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    body.querySelector('#restart')?.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: `Restart ${device.hostname}?`,
        message: 'The device will be marked online after a simulated restart.',
        confirmLabel: 'Restart',
      });
      if (!ok) return;
      try {
        await api.post(`/admin/devices/${device.id}/status`, { status: 'online' });
        toast('Device restarted and reported online.', 'success');
        load();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    body.querySelector('#run-diag')?.addEventListener('click', () => {
      toast('Running diagnostics…');
      setTimeout(() => {
        // No probing is possible from the browser: this restates the stored status.
        const healthy = device.status === 'online';
        toast(healthy
          ? 'Diagnostics (simulated): stored status is online — no faults recorded.'
          : `Diagnostics (simulated): stored status is ${device.status}. Report an incident to escalate.`,
        healthy ? 'success' : 'error');
      }, 900);
    });

    body.querySelector('#edit-device')?.addEventListener('click', () => {
      const modal = openModal({
        title: `Edit ${device.hostname}`,
        body: `<form id="edit-device-form">
          <div class="form-row">
            <div class="field"><label class="field__label">Device name</label>
              <input class="input" id="ed-name" value="${esc(device.deviceName)}" /></div>
            <div class="field"><label class="field__label">Status</label>
              <select class="select" id="ed-status">
                ${['online', 'offline', 'maintenance'].map((s) =>
                  `<option value="${s}" ${device.status === s ? 'selected' : ''}>${s}</option>`).join('')}
              </select></div>
          </div>
          <div class="form-row">
            <div class="field"><label class="field__label">Model</label>
              <input class="input" id="ed-model" value="${esc(device.model)}" /></div>
            <div class="field"><label class="field__label">Location</label>
              <input class="input" id="ed-location" value="${esc(device.location)}" /></div>
          </div>
          <div class="form-row">
            <div class="field"><label class="field__label">VLAN</label>
              <select class="select" id="ed-vlan"><option value="">Loading…</option></select>
              <span class="field__hint">From the VLAN registry. Leave as "No VLAN" to detach the device.</span></div>
            <div class="field"><label class="field__label">Serial number</label>
              <input class="input" id="ed-serial" value="${esc(device.serialNumber ?? '')}" /></div>
          </div>
          <div id="ed-alert"></div>
        </form>`,
        footer: `<button class="btn btn--ghost" data-act="cancel">Cancel</button>
                 <button class="btn btn--primary" data-act="save">Save changes</button>`,
      });

      // VLAN choices come from the registry; the current assignment is preselected.
      fetchVlans().then((vlans) => {
        const select = modal.root.querySelector('#ed-vlan');
        if (select) select.innerHTML = vlanOptions(vlans, device.vlanId ?? '');
      });
      modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
      modal.root.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          const vlanValue = modal.root.querySelector('#ed-vlan').value;
          await api.patch(`/admin/devices/${device.id}`, {
            deviceName: modal.root.querySelector('#ed-name').value.trim(),
            status: modal.root.querySelector('#ed-status').value,
            model: modal.root.querySelector('#ed-model').value.trim(),
            location: modal.root.querySelector('#ed-location').value.trim(),
            serialNumber: modal.root.querySelector('#ed-serial').value.trim(),
            vlanId: vlanValue === '' ? null : Number(vlanValue),
          });
          toast('Device updated.', 'success');
          modal.close();
          load();
        } catch (err) {
          modal.root.querySelector('#ed-alert').innerHTML =
            `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`;
          button.disabled = false;
        }
      });
    });
  }

  load();
}
