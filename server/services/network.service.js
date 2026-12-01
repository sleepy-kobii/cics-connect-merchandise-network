import { db } from '../db/index.js';
import { ApiError } from '../utils/ApiError.js';
import { likeTerm } from '../utils/validate.js';
import { logActivity } from './activity.service.js';

/** Latest-metric thresholds for the derived "warning" state (stored data only). */
export const METRIC_WARNING = { cpuPct: 85, memoryPct: 85 };


const STATUSES = ['online', 'offline', 'maintenance'];

export async function deviceSummary() {
  const counts = { online: 0, offline: 0, maintenance: 0 };
  for (const r of await db().all('SELECT status, COUNT(*) AS n FROM devices GROUP BY status', [])) counts[r.status] = r.n;
  const total = counts.online + counts.offline + counts.maintenance;
  const avgUptime = (await db().get('SELECT COALESCE(AVG(uptime_pct), 0) AS v FROM devices', [])).v;
  const openIncidents = (await db().get("SELECT COUNT(*) AS n FROM network_incidents WHERE status != 'resolved'", [])).n;
  return {
    total, online: counts.online, offline: counts.offline, maintenance: counts.maintenance,
    uptimePct: Math.round(avgUptime * 10) / 10,
    openIncidents,
    health: counts.offline === 0 && counts.maintenance === 0 ? 'healthy'
      : counts.offline > 0 ? 'degraded' : 'operational_with_exceptions',
  };
}

export async function listDevices({ q, type, status, location, page = 1, limit = 20 }) {
  const where = [];
  const params = [];
  if (q) { where.push('(d.hostname ILIKE ? ESCAPE \'\\\' OR d.device_name ILIKE ? ESCAPE \'\\\' OR d.mac_address ILIKE ? ESCAPE \'\\\')'); params.push(likeTerm(q), likeTerm(q), likeTerm(q)); }
  if (type) { where.push('d.device_type = ?'); params.push(type); }
  if (status) { where.push('d.status = ?'); params.push(status); }
  if (location) { where.push('d.location ILIKE ? ESCAPE \'\\\''); params.push(likeTerm(location)); }

  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = (await db().get(`SELECT COUNT(*) AS n FROM devices d ${clause}`, [...params])).n;
  const rows = await db().all(`
    SELECT d.*, v.vlan_id AS vlan_number, ip.ip_address
    FROM devices d
    LEFT JOIN vlans v ON v.id = d.vlan_id
    LEFT JOIN ip_addresses ip ON ip.device_id = d.id
    ${clause}
    ORDER BY d.hostname
    LIMIT ? OFFSET ?
  `, [...params, limit, (page - 1) * limit]);

  return {
    items: rows.map(mapDevice),
    meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

function mapDevice(r) {
  return {
    id: r.id, hostname: r.hostname, deviceName: r.device_name, deviceType: r.device_type,
    model: r.model, serialNumber: r.serial_number, macAddress: r.mac_address,
    ipAddress: r.ip_address ?? null, vlanId: r.vlan_number ?? null,
    location: r.location, status: r.status, uptimePct: r.uptime_pct, lastCheckedAt: r.last_checked_at,
  };
}

export async function getDevice(id) {
  const row = await db().get(`
    SELECT d.*, v.vlan_id AS vlan_number, ip.ip_address
    FROM devices d
    LEFT JOIN vlans v ON v.id = d.vlan_id
    LEFT JOIN ip_addresses ip ON ip.device_id = d.id
    WHERE d.id = ?
  `, [id]);
  if (!row) throw ApiError.notFound('Device not found.');

  const metrics = await db().all(`
    SELECT cpu_pct, memory_pct, throughput_mbps, latency_ms, recorded_at
    FROM device_metrics WHERE device_id = ? ORDER BY recorded_at ASC
  `, [id]);

  const latest = metrics.at(-1) ?? { cpu_pct: 0, memory_pct: 0, throughput_mbps: 0, latency_ms: 0 };

  const maintenance = await db().all(`
    SELECT activity, technician, notes, performed_at FROM device_maintenance
    WHERE device_id = ? ORDER BY performed_at DESC
  `, [id]);

  const incidents = await db().all(`
    SELECT incident_code AS code, title, severity, status, created_at FROM network_incidents
    WHERE device_id = ? ORDER BY created_at DESC
  `, [id]);

  return {
    ...mapDevice(row),
    telemetry: {
      cpuPct: Math.round(latest.cpu_pct), memoryPct: Math.round(latest.memory_pct),
      throughputMbps: Math.round(latest.throughput_mbps), latencyMs: Math.round(latest.latency_ms),
      series: metrics.map((m) => ({ label: m.recorded_at.slice(5, 10), value: Math.round(m.throughput_mbps) })),
    },
    maintenance, incidents,
  };
}

/**
 * Resolves a VLAN *number* (10, 20, 30 …) to the vlans row. `null`/'' means
 * "no VLAN"; an unknown number is a validation error rather than a silent null,
 * so a typo cannot quietly detach a device from its network.
 */
async function resolveVlan(vlanNumber, field = 'vlanId') {
  if (vlanNumber === null || vlanNumber === undefined || vlanNumber === '' || Number.isNaN(Number(vlanNumber))) return null;
  const vlan = await db().get('SELECT id, vlan_id FROM vlans WHERE vlan_id = ?', [Number(vlanNumber)]);
  if (!vlan) throw ApiError.unprocessable(`VLAN ${vlanNumber} does not exist.`, { [field]: 'Choose a VLAN from the list or add it first.' });
  return vlan;
}

export async function createDevice(payload, actor = null) {
  const vlan = await resolveVlan(payload.vlanId);
  const info = await db().run(`
    INSERT INTO devices (hostname, device_name, device_type, model, serial_number, mac_address,
                         vlan_id, location, status, uptime_pct)
    VALUES (?,?,?,?,?,?,?,?,?,100)
  `, [payload.hostname, payload.deviceName, payload.deviceType, payload.model ?? '', payload.serialNumber ?? '', payload.macAddress ?? '', vlan?.id ?? null, payload.location ?? '', payload.status ?? 'online']);
  const id = Number(info.lastInsertRowid);
  await logActivity(actor, 'device.create', 'device', id, { hostname: payload.hostname, deviceType: payload.deviceType, vlan: payload.vlanId ?? null });
  return getDevice(id);
}

export async function updateDevice(id, payload, actor = null) {
  const existing = await db().get('SELECT * FROM devices WHERE id = ?', [id]);
  if (!existing) throw ApiError.notFound('Device not found.');

  // VLAN: an omitted key keeps the stored VLAN; an explicit null/'' clears it;
  // a number must resolve. Previously an omitted key wiped the assignment.
  const hasVlanKey = Object.prototype.hasOwnProperty.call(payload, 'vlanId');
  let vlanRowId = existing.vlan_id;
  if (hasVlanKey) {
    const vlan = await resolveVlan(payload.vlanId);
    vlanRowId = vlan ? vlan.id : null;
  }

  await db().run(`
    UPDATE devices SET hostname = COALESCE(?, hostname), device_name = COALESCE(?, device_name),
           device_type = COALESCE(?, device_type), model = COALESCE(?, model),
           serial_number = COALESCE(?, serial_number), mac_address = COALESCE(?, mac_address),
           vlan_id = ?, location = COALESCE(?, location), status = COALESCE(?, status),
           last_checked_at = datetime('now')
    WHERE id = ?
  `, [payload.hostname ?? null, payload.deviceName ?? null, payload.deviceType ?? null, payload.model ?? null, payload.serialNumber ?? null, payload.macAddress ?? null, vlanRowId, payload.location ?? null, payload.status ?? null, id]);
  const changed = Object.fromEntries(Object.entries(payload).filter(([k]) => payload[k] !== undefined));
  await logActivity(actor, 'device.update', 'device', id, changed);
  return getDevice(id);
}

export async function deleteDevice(id, actor = null) {
  const row = await db().get('SELECT hostname FROM devices WHERE id = ?', [id]);
  const res = await db().run('DELETE FROM devices WHERE id = ?', [id]);
  if (res.changes === 0) throw ApiError.notFound('Device not found.');
  await logActivity(actor, 'device.delete', 'device', id, { hostname: row?.hostname ?? null });
}

export async function setDeviceStatus(id, status, technician, actor = null) {
  const device = await db().get('SELECT id, hostname, status FROM devices WHERE id = ?', [id]);
  if (!device) throw ApiError.notFound('Device not found.');
  await logActivity(actor, 'device.status', 'device', id, { from: device.status, to: status });
  await db().run("UPDATE devices SET status = ?, last_checked_at = datetime('now') WHERE id = ?", [status, id]);
  if (status === 'maintenance') {
    await db().run('INSERT INTO device_maintenance (device_id, activity, technician, notes) VALUES (?,?,?,?)', [id, 'Marked under maintenance', technician ?? 'System', 'Status changed to maintenance']);
  }
  return getDevice(id);
}

export async function getTrafficSeries() {
  // Hourly aggregate of throughput across devices for the "Traffic and utilization" chart.
  return (await db().all(`
    SELECT substr(recorded_at, 1, 13) AS bucket,
           ROUND(SUM(throughput_mbps)::numeric) AS total,
           ROUND(AVG(latency_ms)::numeric) AS latency
    FROM device_metrics
    GROUP BY bucket ORDER BY bucket DESC LIMIT 8
  `, [])).reverse().map((r) => ({ label: r.bucket.slice(11, 13) + ':00', value: r.total, latency: r.latency }));
}

/**
 * Alerts are derived from stored state only: offline devices (critical),
 * maintenance (medium) and the latest stored metric sample crossing the
 * CPU/memory warning thresholds (high). No probing is performed.
 */
export async function listAlerts({ includeMetricWarnings = true } = {}) {
  const offline = await db().all("SELECT id, hostname, device_name, location FROM devices WHERE status = 'offline'", []);
  const maintenance = await db().all("SELECT id, hostname, device_name, location FROM devices WHERE status = 'maintenance'", []);
  const alerts = [
    ...offline.map((d) => ({ kind: 'status', severity: 'critical', title: `${d.hostname} offline`, detail: d.location, device: d.hostname, deviceId: d.id, location: d.location })),
    ...maintenance.map((d) => ({ kind: 'status', severity: 'medium', title: `${d.hostname} under maintenance`, detail: d.location, device: d.hostname, deviceId: d.id, location: d.location })),
  ];
  if (includeMetricWarnings) alerts.push(...(await metricWarnings()).map((w) => ({ kind: 'metric', ...w })));
  const rank = { critical: 0, high: 1, medium: 2, low: 3 };
  return alerts.sort((a, b) => (rank[a.severity] ?? 9) - (rank[b.severity] ?? 9));
}

/** Devices whose most recent stored CPU or memory sample exceeds the thresholds. */
export async function metricWarnings() {
  const latest = await db().all(`
    SELECT m.device_id, m.cpu_pct, m.memory_pct, m.recorded_at, d.hostname, d.location
    FROM device_metrics m
    JOIN devices d ON d.id = m.device_id
    WHERE m.id IN (SELECT MAX(id) FROM device_metrics GROUP BY device_id)
  `, []);
  return latest
    .filter((m) => m.cpu_pct >= METRIC_WARNING.cpuPct || m.memory_pct >= METRIC_WARNING.memoryPct)
    .map((m) => {
      const reasons = [];
      if (m.cpu_pct >= METRIC_WARNING.cpuPct) reasons.push(`CPU ${Math.round(m.cpu_pct)}%`);
      if (m.memory_pct >= METRIC_WARNING.memoryPct) reasons.push(`memory ${Math.round(m.memory_pct)}%`);
      return {
        severity: 'high', deviceId: m.device_id, device: m.hostname, location: m.location,
        title: `${m.hostname}: ${reasons.join(' and ')}`, detail: `Latest stored sample (${m.recorded_at}) above the ${METRIC_WARNING.cpuPct}% threshold`,
      };
    });
}

export async function listIncidents({ q, severity, status, page = 1, limit = 20 }) {
  const where = [];
  const params = [];
  if (q) { where.push('(i.incident_code ILIKE ? ESCAPE \'\\\' OR i.title ILIKE ? ESCAPE \'\\\')'); params.push(likeTerm(q), likeTerm(q)); }
  if (severity) { where.push('i.severity = ?'); params.push(severity); }
  if (status) { where.push('i.status = ?'); params.push(status); }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const total = (await db().get(`SELECT COUNT(*) AS n FROM network_incidents i ${clause}`, [...params])).n;
  const rows = await db().all(`
    SELECT i.*, d.hostname, u.first_name, u.last_name
    FROM network_incidents i
    LEFT JOIN devices d ON d.id = i.device_id
    LEFT JOIN users u ON u.id = i.assignee_id
    ${clause}
    ORDER BY i.created_at DESC, i.id DESC LIMIT ? OFFSET ?
  `, [...params, limit, (page - 1) * limit]);

  const stats = await db().get(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN severity='critical' AND status!='resolved' THEN 1 ELSE 0 END) AS critical,
      SUM(CASE WHEN status='resolved' THEN 1 ELSE 0 END) AS resolved,
      SUM(CASE WHEN status='acknowledged' THEN 1 ELSE 0 END) AS acknowledged
    FROM network_incidents
  `, []);

  return {
    items: rows.map((r) => ({
      id: r.id, code: r.incident_code, title: r.title, device: r.hostname ?? '—', deviceId: r.device_id,
      location: r.location, severity: r.severity, status: r.status, description: r.description,
      assignee: r.first_name ? `${r.first_name} ${r.last_name}` : null, assigneeId: r.assignee_id,
      resolutionNotes: r.resolution_notes || null,
      createdAt: r.created_at, acknowledgedAt: r.acknowledged_at, resolvedAt: r.resolved_at,
    })),
    stats,
    meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

async function recordIncidentEvent(t, incidentId, eventType, { note = '', actorId = null } = {}) {
  await t.run('INSERT INTO incident_events (incident_id, event_type, note, actor_id) VALUES (?,?,?,?)',
    [incidentId, eventType, String(note ?? '').slice(0, 1000), actorId ?? null]);
}

export async function createIncident(payload, actorId) {
  // Codes are seeded out of order (newest first), so derive the next number
  // from the maximum existing sequence rather than the last inserted row.
  const maxCode = (await db().get(`
    SELECT MAX(CAST(SUBSTR(incident_code, 5) AS INTEGER)) AS n FROM network_incidents
  `, [])).n ?? 0;
  const code = `INC-${String(maxCode + 1).padStart(3, '0')}`;
  const device = payload.deviceId ? await db().get('SELECT id, location FROM devices WHERE id = ?', [payload.deviceId]) : null;
  const id = await db().tx(async (t) => {
    const info = await t.run(`
      INSERT INTO network_incidents (incident_code, title, description, device_id, location, severity, status, assignee_id)
      VALUES (?,?,?,?,?,?,'open',?)
    `, [code, payload.title, payload.description ?? '', device?.id ?? null, payload.location ?? device?.location ?? '', payload.severity, null]);
    const newId = Number(info.id ?? info.lastInsertRowid);
    await recordIncidentEvent(t, newId, 'created', { note: `Reported by ${payload.source === 'alert' ? 'monitoring alert' : 'an administrator'}`, actorId });
    return newId;
  });
  await logActivity(actorId, 'incident.create', 'incident', id, { code, severity: payload.severity, deviceId: device?.id ?? null });
  return { id, code };
}

/** One incident with its full timeline (newest last). */
export async function getIncident(id) {
  const r = await db().get(`
    SELECT i.*, d.hostname, d.location AS device_location, u.first_name, u.last_name
    FROM network_incidents i
    LEFT JOIN devices d ON d.id = i.device_id
    LEFT JOIN users u ON u.id = i.assignee_id
    WHERE i.id = ?
  `, [id]);
  if (!r) throw ApiError.notFound('Incident not found.');
  const events = await db().all(`
    SELECT e.id, e.event_type, e.note, e.created_at, a.first_name, a.last_name
    FROM incident_events e LEFT JOIN users a ON a.id = e.actor_id
    WHERE e.incident_id = ? ORDER BY e.id
  `, [id]);
  return {
    id: r.id, code: r.incident_code, title: r.title, description: r.description,
    deviceId: r.device_id, device: r.hostname ?? null, location: r.location,
    severity: r.severity, status: r.status,
    assignee: r.first_name ? `${r.first_name} ${r.last_name}` : null, assigneeId: r.assignee_id,
    resolutionNotes: r.resolution_notes || null,
    createdAt: r.created_at, acknowledgedAt: r.acknowledged_at, resolvedAt: r.resolved_at,
    events: events.map((e) => ({
      id: e.id, type: e.event_type, note: e.note, at: e.created_at,
      actor: e.first_name ? `${e.first_name} ${e.last_name}` : null,
    })),
  };
}

const ALLOWED_INCIDENT_TRANSITIONS = {
  open: ['acknowledged', 'resolved'],
  acknowledged: ['resolved'],
  resolved: [],
};

/**
 * Edits the details of an incident that is still open or acknowledged. Each
 * changed field is listed in a timeline 'note' event; a resolved incident is
 * immutable apart from being read.
 */
export async function updateIncident(id, payload, actor = null) {
  const row = await db().get('SELECT * FROM network_incidents WHERE id = ?', [id]);
  if (!row) throw ApiError.notFound('Incident not found.');
  if (row.status === 'resolved') throw ApiError.conflict('Resolved incidents can no longer be edited.');
  const changes = {};
  const next = { title: row.title, description: row.description, device_id: row.device_id, location: row.location, severity: row.severity, assignee_id: row.assignee_id };
  if (payload.title !== undefined && payload.title.trim() && payload.title !== row.title) { next.title = payload.title.trim(); changes.title = next.title; }
  if (payload.description !== undefined && payload.description !== row.description) { next.description = payload.description ?? ''; changes.description = true; }
  if (payload.deviceId !== undefined && payload.deviceId !== row.device_id) {
    const device = payload.deviceId ? await db().get('SELECT id, hostname FROM devices WHERE id = ?', [payload.deviceId]) : null;
    if (payload.deviceId && !device) throw ApiError.unprocessable('Device not found.', { deviceId: 'Unknown device.' });
    next.device_id = device?.id ?? null; changes.device = device?.hostname ?? null;
  }
  if (payload.location !== undefined && payload.location !== row.location) { next.location = payload.location ?? ''; changes.location = next.location; }
  if (payload.severity !== undefined && payload.severity !== row.severity) { next.severity = payload.severity; changes.severity = payload.severity; }
  if (payload.assigneeId !== undefined && payload.assigneeId !== row.assignee_id) {
    if (payload.assigneeId) {
      const tech = await db().get("SELECT id FROM users WHERE id = ? AND role IN ('admin','super_admin') AND status = 'active'", [payload.assigneeId]);
      if (!tech) throw ApiError.unprocessable('Choose an active administrator as technician.', { assigneeId: 'Unknown technician.' });
      next.assignee_id = tech.id;
    } else {
      next.assignee_id = null;
    }
  }
  await db().tx(async (t) => {
    await t.run(`UPDATE network_incidents SET title = ?, description = ?, device_id = ?, location = ?, severity = ?, assignee_id = ? WHERE id = ?`,
      [next.title, next.description, next.device_id, next.location, next.severity, next.assignee_id, id]);
    if (Object.keys(changes).length) {
      await recordIncidentEvent(t, id, 'note', { note: `Details updated: ${Object.keys(changes).join(', ')}`, actorId: actor?.id ?? actor ?? null });
    }
    if (next.assignee_id !== row.assignee_id) {
      await recordIncidentEvent(t, id, 'assignee_changed', { note: next.assignee_id ? `Assigned to user #${next.assignee_id}` : 'Assignee cleared', actorId: actor?.id ?? actor ?? null });
    }
  });
  if (Object.keys(changes).length || next.assignee_id !== row.assignee_id) {
    await logActivity(actor, 'incident.update', 'incident', id, { code: row.incident_code, ...changes });
  }
  return getIncident(id);
}

/**
 * Moves an incident along open -> acknowledged -> resolved.
 * `options`: { actorId, assigneeId (explicit technician), notes (free text,
 * stored as the resolution notes when resolving) }.
 */
export async function updateIncidentStatus(id, status, { actorId = null, assigneeId = null, notes = '' } = {}) {
  const row = await db().get('SELECT * FROM network_incidents WHERE id = ?', [id]);
  if (!row) throw ApiError.notFound('Incident not found.');
  if (!ALLOWED_INCIDENT_TRANSITIONS[row.status]?.includes(status)) {
    throw ApiError.conflict(`Cannot move incident from "${row.status}" to "${status}".`);
  }
  // Acknowledging assigns the incident to the acting admin unless a technician
  // was chosen explicitly; resolving keeps the current assignee.
  let nextAssignee = row.assignee_id;
  if (assigneeId) {
    const tech = await db().get("SELECT id FROM users WHERE id = ? AND role IN ('admin','super_admin') AND status = 'active'", [assigneeId]);
    if (!tech) throw ApiError.unprocessable('Choose an active administrator as technician.', { assigneeId: 'Unknown technician.' });
    nextAssignee = tech.id;
  } else if (status === 'acknowledged' && actorId) {
    nextAssignee = actorId;
  }
  // Resolution notes are optional; when given on resolve they are stored on
  // the incident and repeated in the timeline.
  const noteText = String(notes ?? '').trim().slice(0, 1000);
  const ts = new Date().toISOString().slice(0, 19).replace('T', ' ');
  await db().tx(async (t) => {
    await t.run(`UPDATE network_incidents SET status = ?, assignee_id = ?,
                  resolution_notes = CASE WHEN ? = 'resolved' THEN ? ELSE resolution_notes END,
                  acknowledged_at = CASE WHEN ? = 'acknowledged' THEN ? ELSE acknowledged_at END,
                  resolved_at = CASE WHEN ? = 'resolved' THEN ? ELSE resolved_at END
                  WHERE id = ?`, [status, nextAssignee, status, noteText, status, ts, status, ts, id]);
    if (nextAssignee !== row.assignee_id) {
      await recordIncidentEvent(t, id, 'assignee_changed', { note: `Assigned to user #${nextAssignee}`, actorId });
    }
    await recordIncidentEvent(t, id, status, { note: noteText, actorId });
  });
  await logActivity(actorId, `incident.${status}`, 'incident', id, { code: row.incident_code, from: row.status, assigneeId: nextAssignee });
  return { id, status, assigneeId: nextAssignee };
}

export async function listIpAddresses({ q, vlanId, status, page = 1, limit = 20 }) {
  const where = [];
  const params = [];
  if (q) { where.push('(ip.ip_address ILIKE ? ESCAPE \'\\\' OR ip.mac_address ILIKE ? ESCAPE \'\\\' OR d.hostname ILIKE ? ESCAPE \'\\\')'); params.push(likeTerm(q), likeTerm(q), likeTerm(q)); }
  if (vlanId) { where.push('v.vlan_id = ?'); params.push(vlanId); }
  if (status) { where.push('ip.status = ?'); params.push(status); }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const stats = await db().get(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN status='assigned' THEN 1 ELSE 0 END) AS assigned,
      SUM(CASE WHEN status='available' THEN 1 ELSE 0 END) AS available,
      SUM(CASE WHEN status='reserved' THEN 1 ELSE 0 END) AS reserved
    FROM ip_addresses`, []);

  const total = (await db().get(`SELECT COUNT(*) AS n FROM ip_addresses ip
      LEFT JOIN devices d ON d.id = ip.device_id LEFT JOIN vlans v ON v.id = ip.vlan_id ${clause}`, [...params])).n;

  const rows = await db().all(`
    SELECT ip.*, d.hostname, v.vlan_id AS vlan_number
    FROM ip_addresses ip
    LEFT JOIN devices d ON d.id = ip.device_id
    LEFT JOIN vlans v ON v.id = ip.vlan_id
    ${clause}
    ORDER BY COALESCE(v.vlan_id, 99), LENGTH(ip.ip_address), ip.ip_address LIMIT ? OFFSET ?
  `, [...params, limit, (page - 1) * limit]);

  return {
    stats,
    items: rows.map((r) => ({
      id: r.id, ipAddress: r.ip_address, device: r.hostname ?? null, macAddress: r.mac_address || null,
      vlanId: r.vlan_number ?? null, location: r.location || null, status: r.status,
    })),
    meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

export async function reserveIp({ ipAddress, vlanId, note }) {
  const existing = await db().get('SELECT id FROM ip_addresses WHERE ip_address = ?', [ipAddress]);
  if (existing) throw ApiError.conflict('That IP address is already in the registry.');
  const vlan = vlanId ? await db().get('SELECT id FROM vlans WHERE vlan_id = ?', [vlanId]) : null;
  const info = await db().run('INSERT INTO ip_addresses (ip_address, vlan_id, status, location) VALUES (?,?,?,?)', [ipAddress, vlan?.id ?? null, 'reserved', note ?? 'Reserved']);
  return { id: Number(info.lastInsertRowid) };
}

/* --------------------------------------------------------------------------- */
/* Topology links                                                              */
/* --------------------------------------------------------------------------- */

export async function listLinks() {
  const rows = await db().all(`
    SELECT l.id, l.parent_device_id, l.child_device_id, l.source,
           p.hostname AS parent_hostname, c.hostname AS child_hostname
    FROM network_links l
    JOIN devices p ON p.id = l.parent_device_id
    JOIN devices c ON c.id = l.child_device_id
    ORDER BY p.hostname, c.hostname
  `, []);
  return rows.map((l) => ({
    id: l.id, parent: l.parent_device_id, child: l.child_device_id, source: l.source,
    parentHostname: l.parent_hostname, childHostname: l.child_hostname,
  }));
}

/**
 * Records an uplink child -> parent. `source` is 'manual' when entered by an
 * administrator (the only way today — nothing is discovered). A device has at
 * most one uplink (UNIQUE child), cannot link to itself, and the link must not
 * close a cycle.
 */
export async function createLink({ parentDeviceId, childDeviceId, source = 'manual' }, actor = null) {
  if (!parentDeviceId || !childDeviceId) throw ApiError.unprocessable('Choose both the parent and the child device.', { parentDeviceId: 'Required.', childDeviceId: 'Required.' });
  if (Number(parentDeviceId) === Number(childDeviceId)) {
    throw ApiError.unprocessable('A device cannot be its own uplink.', { childDeviceId: 'Choose a different device.' });
  }
  const parent = await db().get('SELECT id, hostname FROM devices WHERE id = ?', [parentDeviceId]);
  const child = await db().get('SELECT id, hostname FROM devices WHERE id = ?', [childDeviceId]);
  if (!parent) throw ApiError.unprocessable('Parent device not found.', { parentDeviceId: 'Unknown device.' });
  if (!child) throw ApiError.unprocessable('Child device not found.', { childDeviceId: 'Unknown device.' });
  const existing = await db().get('SELECT id, parent_device_id FROM network_links WHERE child_device_id = ?', [child.id]);
  if (existing) {
    throw ApiError.conflict(`${child.hostname} already has an uplink. Remove or change that connection first.`, { childDeviceId: 'Already linked.' });
  }
  // Cycle check: walk up from the proposed parent; reaching the child means a loop.
  let cursor = parent.id;
  for (let hops = 0; hops < 1000; hops += 1) {
    const up = await db().get('SELECT parent_device_id FROM network_links WHERE child_device_id = ?', [cursor]);
    if (!up) break;
    if (up.parent_device_id === child.id) {
      throw ApiError.conflict('That connection would create a loop in the topology.', { childDeviceId: 'Would create a loop.' });
    }
    cursor = up.parent_device_id;
  }
  const info = await db().run(
    "INSERT INTO network_links (parent_device_id, child_device_id, source) VALUES (?,?,?)",
    [parent.id, child.id, source === 'discovered' ? 'discovered' : 'manual'],
  );
  const id = Number(info.id ?? info.lastInsertRowid);
  await logActivity(actor, 'link.create', 'network_link', id, { parent: parent.hostname, child: child.hostname, source });
  return (await listLinks()).find((l) => l.id === id) ?? { id, parent: parent.id, child: child.id, source };
}

/** Repoints a child's uplink to a new parent (same rules as create). */
export async function updateLink(id, { parentDeviceId }, actor = null) {
  const link = await db().get('SELECT * FROM network_links WHERE id = ?', [id]);
  if (!link) throw ApiError.notFound('Link not found.');
  if (!parentDeviceId) throw ApiError.unprocessable('Choose the new parent device.', { parentDeviceId: 'Required.' });
  if (Number(parentDeviceId) === link.child_device_id) {
    throw ApiError.unprocessable('A device cannot be its own uplink.', { parentDeviceId: 'Choose a different device.' });
  }
  const parent = await db().get('SELECT id, hostname FROM devices WHERE id = ?', [parentDeviceId]);
  if (!parent) throw ApiError.unprocessable('Parent device not found.', { parentDeviceId: 'Unknown device.' });
  let cursor = parent.id;
  for (let hops = 0; hops < 1000; hops += 1) {
    const up = await db().get('SELECT parent_device_id FROM network_links WHERE child_device_id = ?', [cursor]);
    if (!up) break;
    if (up.parent_device_id === link.child_device_id) {
      throw ApiError.conflict('That connection would create a loop in the topology.', { parentDeviceId: 'Would create a loop.' });
    }
    cursor = up.parent_device_id;
  }
  await db().run('UPDATE network_links SET parent_device_id = ?, source = ? WHERE id = ?', [parent.id, 'manual', id]);
  await logActivity(actor, 'link.update', 'network_link', id, { childId: link.child_device_id, parent: parent.hostname });
  return (await listLinks()).find((l) => l.id === id) ?? null;
}

export async function deleteLink(id, actor = null) {
  const link = await db().get('SELECT * FROM network_links WHERE id = ?', [id]);
  if (!link) throw ApiError.notFound('Link not found.');
  await db().run('DELETE FROM network_links WHERE id = ?', [id]);
  await logActivity(actor, 'link.delete', 'network_link', id, { parentId: link.parent_device_id, childId: link.child_device_id });
  return { id, removed: true };
}

export async function getTopology() {
  const devices = await db().all(`
    SELECT d.id, d.hostname, d.device_name, d.device_type, d.status, d.location
    FROM devices d ORDER BY d.id
  `, []);
  const links = await db().all('SELECT id, parent_device_id, child_device_id, source FROM network_links', []);
  return {
    nodes: devices.map((d) => ({
      id: d.id, hostname: d.hostname, label: d.device_name, type: d.device_type,
      status: d.status, location: d.location,
    })),
    links: links.map((l) => ({ id: l.id, parent: l.parent_device_id, child: l.child_device_id, source: l.source })),
  };
}

/* --------------------------------------------------------------------------- */
/* IP address registry                                                         */
/* --------------------------------------------------------------------------- */

/**
 * Edits a registry entry: assign to a device (status becomes 'assigned'),
 * release (status 'available', device cleared), reserve, move VLAN, set
 * MAC/location note. Only the keys present in the payload are changed.
 */
export async function updateIpAddress(id, payload, actor = null) {
  const row = await db().get('SELECT * FROM ip_addresses WHERE id = ?', [id]);
  if (!row) throw ApiError.notFound('IP address not found.');
  const next = { vlan_id: row.vlan_id, device_id: row.device_id, mac_address: row.mac_address, location: row.location, status: row.status };
  const changes = {};

  if (Object.prototype.hasOwnProperty.call(payload, 'vlanId')) {
    const vlan = await resolveVlan(payload.vlanId);
    next.vlan_id = vlan?.id ?? null; changes.vlan = payload.vlanId ?? null;
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'macAddress')) {
    next.mac_address = String(payload.macAddress ?? '').trim(); changes.mac = next.mac_address;
  }
  if (Object.prototype.hasOwnProperty.call(payload, 'note') || Object.prototype.hasOwnProperty.call(payload, 'location')) {
    next.location = String(payload.note ?? payload.location ?? '').trim(); changes.location = next.location;
  }
  if (payload.deviceId) {
    const device = await db().get('SELECT id, hostname FROM devices WHERE id = ?', [payload.deviceId]);
    if (!device) throw ApiError.unprocessable('Device not found.', { deviceId: 'Choose a registered device.' });
    const taken = await db().get('SELECT id, ip_address FROM ip_addresses WHERE device_id = ? AND id != ?', [device.id, id]);
    if (taken) throw ApiError.conflict(`${device.hostname} already has ${taken.ip_address} registered. Release that address first.`, { deviceId: 'Device already has an address.' });
    next.device_id = device.id; next.status = 'assigned'; changes.device = device.hostname;
  } else if (Object.prototype.hasOwnProperty.call(payload, 'deviceId') && payload.deviceId === null) {
    next.device_id = null; if (next.status === 'assigned') next.status = 'available'; changes.device = null;
  }
  if (payload.status) {
    if (payload.status === 'assigned' && !next.device_id) {
      throw ApiError.unprocessable('An address is "assigned" only when it is attached to a device.', { status: 'Choose a device or set it to available/reserved.' });
    }
    if (payload.status !== 'assigned') { next.status = payload.status; next.device_id = null; }
    changes.status = next.status;
  }
  await db().run('UPDATE ip_addresses SET vlan_id = ?, device_id = ?, mac_address = ?, location = ?, status = ? WHERE id = ?',
    [next.vlan_id, next.device_id, next.mac_address, next.location, next.status, id]);
  await logActivity(actor, 'ip.update', 'ip_address', id, { ip: row.ip_address, ...changes });
  return { id, ipAddress: row.ip_address, vlanId: next.vlan_id, deviceId: next.device_id, macAddress: next.mac_address, location: next.location, status: next.status };
}

export async function deleteIpAddress(id, actor = null) {
  const row = await db().get('SELECT ip_address FROM ip_addresses WHERE id = ?', [id]);
  if (!row) throw ApiError.notFound('IP address not found.');
  await db().run('DELETE FROM ip_addresses WHERE id = ?', [id]);
  await logActivity(actor, 'ip.delete', 'ip_address', id, { ip: row.ip_address });
  return { id, removed: true };
}

/* --------------------------------------------------------------------------- */
/* VLANs                                                                       */
/* --------------------------------------------------------------------------- */

export async function listVlans() {
  const rows = await db().all(`
    SELECT v.id, v.vlan_id, v.name, v.subnet, v.location,
           (SELECT COUNT(*) FROM devices d WHERE d.vlan_id = v.id) AS device_count,
           (SELECT COUNT(*) FROM ip_addresses ip WHERE ip.vlan_id = v.id) AS ip_count
    FROM vlans v ORDER BY v.vlan_id
  `, []);
  return rows.map((r) => ({
    id: r.id, vlanId: r.vlan_id, name: r.name, subnet: r.subnet, location: r.location,
    deviceCount: r.device_count, ipCount: r.ip_count,
  }));
}

export async function createVlan({ vlanId, name, subnet, location }, actor = null) {
  const number = Number(vlanId);
  if (!Number.isInteger(number) || number < 1 || number > 4094) {
    throw ApiError.unprocessable('VLAN ID must be a whole number between 1 and 4094.', { vlanId: '1–4094.' });
  }
  if (await db().get('SELECT id FROM vlans WHERE vlan_id = ?', [number])) {
    throw ApiError.conflict(`VLAN ${number} already exists.`, { vlanId: 'Already registered.' });
  }
  const info = await db().run('INSERT INTO vlans (vlan_id, name, subnet, location) VALUES (?,?,?,?)',
    [number, String(name).trim(), String(subnet ?? '').trim(), String(location ?? '').trim()]);
  const id = Number(info.id ?? info.lastInsertRowid);
  await logActivity(actor, 'vlan.create', 'vlan', id, { vlanId: number, name });
  return (await listVlans()).find((v) => v.id === id);
}

export async function updateVlan(id, payload, actor = null) {
  const row = await db().get('SELECT * FROM vlans WHERE id = ?', [id]);
  if (!row) throw ApiError.notFound('VLAN not found.');
  let number = row.vlan_id;
  if (payload.vlanId !== undefined) {
    number = Number(payload.vlanId);
    if (!Number.isInteger(number) || number < 1 || number > 4094) {
      throw ApiError.unprocessable('VLAN ID must be a whole number between 1 and 4094.', { vlanId: '1–4094.' });
    }
    if (await db().get('SELECT id FROM vlans WHERE vlan_id = ? AND id != ?', [number, id])) {
      throw ApiError.conflict(`VLAN ${number} already exists.`, { vlanId: 'Already registered.' });
    }
  }
  await db().run(`UPDATE vlans SET vlan_id = ?, name = COALESCE(?, name), subnet = COALESCE(?, subnet), location = COALESCE(?, location) WHERE id = ?`,
    [number, payload.name ?? null, payload.subnet ?? null, payload.location ?? null, id]);
  await logActivity(actor, 'vlan.update', 'vlan', id, { vlanId: number, ...(payload.name ? { name: payload.name } : {}) });
  return (await listVlans()).find((v) => v.id === id);
}

/** VLANs referenced by a device or an address cannot be deleted (detach them first). */
export async function deleteVlan(id, actor = null) {
  const row = await db().get('SELECT * FROM vlans WHERE id = ?', [id]);
  if (!row) throw ApiError.notFound('VLAN not found.');
  const used = await db().get(`SELECT
      (SELECT COUNT(*) FROM devices WHERE vlan_id = ?) + (SELECT COUNT(*) FROM ip_addresses WHERE vlan_id = ?) AS n`, [id, id]);
  if (Number(used.n) > 0) {
    throw ApiError.conflict(`VLAN ${row.vlan_id} is in use by ${used.n} device(s)/address(es). Move them first.`, { vlanId: 'In use.' });
  }
  await db().run('DELETE FROM vlans WHERE id = ?', [id]);
  await logActivity(actor, 'vlan.delete', 'vlan', id, { vlanId: row.vlan_id });
  return { id, removed: true };
}

/* --------------------------------------------------------------------------- */
/* CSV exports (devices, incidents) — real rows, no report aggregation          */
/* --------------------------------------------------------------------------- */

const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
const toCsv = (header, rows) => [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');

export async function devicesCsv() {
  const rows = await db().all(`
    SELECT d.*, v.vlan_id AS vlan_number, ip.ip_address
    FROM devices d
    LEFT JOIN vlans v ON v.id = d.vlan_id
    LEFT JOIN ip_addresses ip ON ip.device_id = d.id
    ORDER BY d.hostname
  `, []);
  return toCsv(
    ['Hostname', 'Device', 'Type', 'Model', 'Serial', 'MAC', 'IP address', 'VLAN', 'Location', 'Status', 'Uptime %', 'Last checked'],
    rows.map((r) => [r.hostname, r.device_name, r.device_type, r.model, r.serial_number, r.mac_address,
      r.ip_address ?? '', r.vlan_number ?? '', r.location, r.status, r.uptime_pct, r.last_checked_at ?? '']),
  );
}

export async function incidentsCsv() {
  const rows = await db().all(`
    SELECT i.*, d.hostname, u.first_name, u.last_name
    FROM network_incidents i
    LEFT JOIN devices d ON d.id = i.device_id
    LEFT JOIN users u ON u.id = i.assignee_id
    ORDER BY i.created_at DESC, i.id DESC
  `, []);
  return toCsv(
    ['Code', 'Title', 'Severity', 'Status', 'Device', 'Location', 'Assignee', 'Created', 'Acknowledged', 'Resolved', 'Resolution notes'],
    rows.map((r) => [r.incident_code, r.title, r.severity, r.status, r.hostname ?? '', r.location,
      r.first_name ? `${r.first_name} ${r.last_name}` : '', r.created_at, r.acknowledged_at ?? '', r.resolved_at ?? '', r.resolution_notes]),
  );
}

export async function deviceTypeBreakdown() {
  const rows = await db().all('SELECT device_type AS type, COUNT(*) AS count FROM devices GROUP BY device_type ORDER BY count DESC', []);
  return rows.map((r) => ({ type: r.type, count: r.count }));
}
