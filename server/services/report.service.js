import { db } from '../db/index.js';
import { money } from './helpers.js';


/** Merchandise analytics tab. Aggregates come straight from the order tables. */
export async function merchandiseReport({ organizationId = null } = {}) {
  const orgParams = [];
  const orgScope = organizationId === null || organizationId === undefined
    ? ''
    : (orgParams.push(Number(organizationId)), ' WHERE o.id = ?');
  const salesByOrg = (await db().all(`
    SELECT o.code, o.accent_color AS accentColor, COUNT(ord.id) AS orders,
           COALESCE(SUM(ord.total),0) AS revenue
    FROM organizations o
    LEFT JOIN orders ord ON ord.organization_id = o.id AND ord.status != 'cancelled'
    ${orgScope}
    GROUP BY o.id ORDER BY revenue DESC
  `, orgParams)).map((r) => ({ code: r.code, accentColor: r.accentColor, orders: r.orders, revenue: money(r.revenue) }));

  const monthParams = [];
  const monthScope = organizationId === null || organizationId === undefined
    ? ''
    : (monthParams.push(Number(organizationId)), ' AND organization_id = ?');
  monthParams.push(7);
  const ordersPerMonth = (await db().all(`
    SELECT substr(placed_at,1,7) AS month, COUNT(*) AS orders
    FROM orders WHERE status != 'cancelled'${monthScope}
    GROUP BY month ORDER BY month DESC LIMIT ?
  `, monthParams)).reverse().map((r) => ({
    label: new Date(`${r.month}-01T00:00:00Z`).toLocaleString('en-US', { month: 'short' }),
    value: r.orders,
  }));

  const sellerParams = [];
  const sellerScope = organizationId === null || organizationId === undefined
    ? ''
    : (sellerParams.push(Number(organizationId)), ' AND o.organization_id = ?');
  sellerParams.push(5);
  const bestSellers = (await db().all(`
    SELECT oi.product_name AS name, SUM(oi.quantity) AS units, SUM(oi.line_total) AS revenue
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id AND o.status != 'cancelled'
    WHERE 1=1${sellerScope}
    GROUP BY oi.product_name ORDER BY units DESC LIMIT ?
  `, sellerParams)).map((r) => ({ name: r.name, units: r.units, revenue: money(r.revenue) }));

  const inventoryParams = [];
  const inventoryScope = organizationId === null || organizationId === undefined
    ? ''
    : (inventoryParams.push(Number(organizationId)), ' AND p.organization_id = ?');
  const inventory = await db().get(`
    SELECT
      SUM(CASE WHEN s.stock = 0 THEN 1 ELSE 0 END) AS outOfStock,
      SUM(CASE WHEN s.stock > 0 AND s.stock <= 10 THEN 1 ELSE 0 END) AS lowStock,
      SUM(CASE WHEN s.stock > 10 THEN 1 ELSE 0 END) AS healthy,
      COALESCE(SUM(s.stock),0) AS totalUnits
    FROM (SELECT p.id, COALESCE(SUM(v.stock_qty),0) AS stock FROM products p
          LEFT JOIN product_variants v ON v.product_id = p.id WHERE p.status='active'${inventoryScope} GROUP BY p.id) s
  `, inventoryParams);

  return { salesByOrg, ordersPerMonth, bestSellers, inventory };
}

/** Network analytics tab. Telemetry is simulated (see README), not live SNMP. */
export async function networkReport() {
  const deviceUptime = (await db().all(`
    SELECT hostname, ROUND(uptime_pct::numeric, 1) AS uptime FROM devices ORDER BY uptime_pct DESC LIMIT 8
  `, [])).map((r) => ({ label: r.hostname, value: r.uptime }));

  const utilization = (await db().all(`
    SELECT substr(m.recorded_at,1,13) AS bucket, ROUND(AVG(m.throughput_mbps)::numeric) AS avg_mbps
    FROM device_metrics m GROUP BY bucket ORDER BY bucket DESC LIMIT 7
  `, [])).reverse().map((r) => ({ label: `${r.bucket.slice(11, 13)}:00`, value: r.avg_mbps }));

  const incidentsBySeverity = await db().all(`
    SELECT severity AS label, COUNT(*) AS value FROM network_incidents GROUP BY severity
  `, []);

  const incidentBreakdown = await db().all(`
    SELECT status, COUNT(*) AS n FROM network_incidents GROUP BY status
  `, []);

  return { deviceUptime, utilization, incidentsBySeverity, incidentBreakdown };
}

/** Orders tab of the reports page. */
export async function ordersReport({ organizationId = null } = {}) {
  const totalParams = [];
  const totalScope = organizationId === null || organizationId === undefined
    ? ''
    : (totalParams.push(Number(organizationId)), ' AND organization_id = ?');
  const totals = await db().get(`
    SELECT COUNT(*) AS orders, COALESCE(SUM(total),0) AS revenue,
           COALESCE(AVG(total),0) AS average
    FROM orders WHERE status != 'cancelled'${totalScope}
  `, totalParams);
  const statusParams = [];
  const statusScope = organizationId === null || organizationId === undefined
    ? ''
    : (statusParams.push(Number(organizationId)), ' WHERE organization_id = ?');
  const byStatus = await db().all(`SELECT status, COUNT(*) AS n FROM orders${statusScope} GROUP BY status`, statusParams);
  const orgParams = [];
  const orgScope = organizationId === null || organizationId === undefined
    ? ''
    : (orgParams.push(Number(organizationId)), ' WHERE o.id = ?');
  const byOrg = await db().all(`
    SELECT o.code, COUNT(ord.id) AS orders, COALESCE(SUM(ord.total),0) AS revenue
    FROM organizations o LEFT JOIN orders ord ON ord.organization_id = o.id AND ord.status != 'cancelled'
    ${orgScope}
    GROUP BY o.id ORDER BY revenue DESC
  `, orgParams);
  return {
    totals: { orders: totals.orders, revenue: money(totals.revenue), average: money(Math.round(totals.average)) },
    byStatus: byStatus.map((r) => ({ label: r.status, value: r.n })),
    byOrg: byOrg.map((r) => ({ code: r.code, orders: r.orders, revenue: money(r.revenue) })),
  };
}

/** CSV export used by the "Export CSV" button. */
export async function exportCsv(report, options = {}) {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [];

  if (report === 'merchandise') {
    const data = await merchandiseReport(options);
    rows.push(['Organization', 'Orders', 'Revenue']);
    for (const r of data.salesByOrg) rows.push([r.code, r.orders, r.revenue.toFixed(2)]);
    rows.push([]);
    rows.push(['Product', 'Units Sold', 'Revenue']);
    for (const b of data.bestSellers) rows.push([b.name, b.units, b.revenue.toFixed(2)]);
  } else if (report === 'network') {
    const data = await networkReport();
    rows.push(['Device', 'Uptime %']);
    for (const d of data.deviceUptime) rows.push([d.label, d.value]);
    rows.push([]);
    rows.push(['Severity', 'Incidents']);
    for (const i of data.incidentsBySeverity) rows.push([i.label, i.value]);
  } else {
    const data = await ordersReport(options);
    rows.push(['Metric', 'Value']);
    rows.push(['Total Orders', data.totals.orders]);
    rows.push(['Total Revenue', data.totals.revenue.toFixed(2)]);
    rows.push(['Average Order Value', data.totals.average.toFixed(2)]);
    rows.push([]);
    rows.push(['Organization', 'Orders', 'Revenue']);
    for (const o of data.byOrg) rows.push([o.code, o.orders, o.revenue.toFixed(2)]);
  }

  return rows.map((r) => r.map(esc).join(',')).join('\r\n');
}
