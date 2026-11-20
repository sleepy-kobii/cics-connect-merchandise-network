import { db } from '../db/index.js';
import { ApiError } from '../utils/ApiError.js';
import { likeTerm } from '../utils/validate.js';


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
  if (q) { where.push('(d.hostname LIKE ? ESCAPE \'\\\' OR d.device_name LIKE ? ESCAPE \'\\\' OR d.mac_address LIKE ? ESCAPE \'\\\')'); params.push(likeTerm(q), likeTerm(q), likeTerm(q)); }
  if (type) { where.push('d.device_type = ?'); params.push(type); }
  if (status) { where.push('d.status = ?'); params.push(status); }
  if (location) { where.push('d.location LIKE ? ESCAPE \'\\\''); params.push(likeTerm(location)); }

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

export async function createDevice(payload) {
  const vlan = payload.vlanId
    ? await db().get('SELECT id FROM vlans WHERE vlan_id = ?', [payload.vlanId])
    : null;
  const info = await db().run(`
    INSERT INTO devices (hostname, device_name, device_type, model, serial_number, mac_address,
                         vlan_id, location, status, uptime_pct)
    VALUES (?,?,?,?,?,?,?,?,?,100)
  `, [payload.hostname, payload.deviceName, payload.deviceType, payload.model ?? '', payload.serialNumber ?? '', payload.macAddress ?? '', vlan?.id ?? null, payload.location ?? '', payload.status ?? 'online']);
  return getDevice(Number(info.lastInsertRowid));
}

export async function updateDevice(id, payload) {
  const existing = await db().get('SELECT id FROM devices WHERE id = ?', [id]);
  if (!existing) throw ApiError.notFound('Device not found.');
  const vlan = payload.vlanId ? await db().get('SELECT id FROM vlans WHERE vlan_id = ?', [payload.vlanId]) : null;

  await db().run(`
    UPDATE devices SET hostname = COALESCE(?, hostname), device_name = COALESCE(?, device_name),
           device_type = COALESCE(?, device_type), model = COALESCE(?, model),
           serial_number = COALESCE(?, serial_number), mac_address = COALESCE(?, mac_address),
           vlan_id = ?, location = COALESCE(?, location), status = COALESCE(?, status),
           last_checked_at = datetime('now')
    WHERE id = ?
  `, [payload.hostname ?? null, payload.deviceName ?? null, payload.deviceType ?? null, payload.model ?? null, payload.serialNumber ?? null, payload.macAddress ?? null, vlan ? vlan.id : null, payload.location ?? null, payload.status ?? null, id]);
  return getDevice(id);
}

export async function deleteDevice(id) {
  const res = await db().run('DELETE FROM devices WHERE id = ?', [id]);
  if (res.changes === 0) throw ApiError.notFound('Device not found.');
}

export async function setDeviceStatus(id, status, technician) {
  const device = await db().get('SELECT id, hostname FROM devices WHERE id = ?', [id]);
  if (!device) throw ApiError.notFound('Device not found.');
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

export async function listAlerts() {
  const offline = await db().all("SELECT hostname, device_name, location FROM devices WHERE status = 'offline'", []);
  const maintenance = await db().all("SELECT hostname, device_name, location FROM devices WHERE status = 'maintenance'", []);
  const alerts = [
    ...offline.map((d) => ({ severity: 'critical', title: `${d.hostname} offline`, detail: d.location, device: d.hostname })),
    ...maintenance.map((d) => ({ severity: 'medium', title: `${d.hostname} under maintenance`, detail: d.location, device: d.hostname })),
  ];
  return alerts.slice(0, 5);
}

export async function listIncidents({ q, severity, status, page = 1, limit = 20 }) {
  const where = [];
  const params = [];
  if (q) { where.push('(i.incident_code LIKE ? ESCAPE \'\\\' OR i.title LIKE ? ESCAPE \'\\\')'); params.push(likeTerm(q), likeTerm(q)); }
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
      id: r.id, code: r.incident_code, title: r.title, device: r.hostname ?? '—',
      location: r.location, severity: r.severity, status: r.status,
      assignee: r.first_name ? `${r.first_name} ${r.last_name}` : null,
      createdAt: r.created_at, acknowledgedAt: r.acknowledged_at, resolvedAt: r.resolved_at,
    })),
    stats,
    meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  };
}

export async function createIncident(payload, actorId) {
  // Codes are seeded out of order (newest first), so derive the next number
  // from the maximum existing sequence rather than the last inserted row.
  const maxCode = (await db().get(`
    SELECT MAX(CAST(SUBSTR(incident_code, 5) AS INTEGER)) AS n FROM network_incidents
  `, [])).n ?? 0;
  const code = `INC-${String(maxCode + 1).padStart(3, '0')}`;
  const device = payload.deviceId ? await db().get('SELECT id, location FROM devices WHERE id = ?', [payload.deviceId]) : null;
  const info = await db().run(`
    INSERT INTO network_incidents (incident_code, title, description, device_id, location, severity, status, assignee_id)
    VALUES (?,?,?,?,?,?,'open',?)
  `, [code, payload.title, payload.description ?? '', device?.id ?? null, payload.location ?? device?.location ?? '', payload.severity, actorId ?? null]);
  return { id: Number(info.lastInsertRowid), code };
}

const ALLOWED_INCIDENT_TRANSITIONS = {
  open: ['acknowledged', 'resolved'],
  acknowledged: ['resolved'],
  resolved: [],
};

export async function updateIncidentStatus(id, status, assigneeId) {
  const row = await db().get('SELECT * FROM network_incidents WHERE id = ?', [id]);
  if (!row) throw ApiError.notFound('Incident not found.');
  if (!ALLOWED_INCIDENT_TRANSITIONS[row.status]?.includes(status)) {
    throw ApiError.conflict(`Cannot move incident from "${row.status}" to "${status}".`);
  }
  const ts = new Date().toISOString().slice(0, 19).replace('T', ' ');
  await db().run(`UPDATE network_incidents SET status = ?, assignee_id = COALESCE(?, assignee_id),
                acknowledged_at = CASE WHEN ? = 'acknowledged' THEN ? ELSE acknowledged_at END,
                resolved_at = CASE WHEN ? = 'resolved' THEN ? ELSE resolved_at END
                WHERE id = ?`, [status, assigneeId ?? null, status, ts, status, ts, id]);
  return { id, status };
}

export async function listIpAddresses({ q, vlanId, status, page = 1, limit = 20 }) {
  const where = [];
  const params = [];
  if (q) { where.push('(ip.ip_address LIKE ? ESCAPE \'\\\' OR ip.mac_address LIKE ? ESCAPE \'\\\' OR d.hostname LIKE ? ESCAPE \'\\\')'); params.push(likeTerm(q), likeTerm(q), likeTerm(q)); }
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

export async function getTopology() {
  const devices = await db().all(`
    SELECT d.id, d.hostname, d.device_name, d.device_type, d.status, d.location
    FROM devices d ORDER BY d.id
  `, []);
  const links = await db().all('SELECT parent_device_id, child_device_id FROM network_links', []);
  return {
    nodes: devices.map((d) => ({
      id: d.id, hostname: d.hostname, label: d.device_name, type: d.device_type,
      status: d.status, location: d.location,
    })),
    links: links.map((l) => ({ parent: l.parent_device_id, child: l.child_device_id })),
  };
}

export async function deviceTypeBreakdown() {
  const rows = await db().all('SELECT device_type AS type, COUNT(*) AS count FROM devices GROUP BY device_type ORDER BY count DESC', []);
  return rows.map((r) => ({ type: r.type, count: r.count }));
}
