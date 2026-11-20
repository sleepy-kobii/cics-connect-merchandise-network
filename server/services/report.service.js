import { db } from '../db/index.js';
import { money } from './helpers.js';


/** Merchandise analytics tab. Aggregates come straight from the order tables. */
export async function merchandiseReport() {
  const salesByOrg = (await db().all(`
    SELECT o.code, o.accent_color AS accentColor, COUNT(ord.id) AS orders,
           COALESCE(SUM(ord.total),0) AS revenue
    FROM organizations o
    LEFT JOIN orders ord ON ord.organization_id = o.id AND ord.status != 'cancelled'
    GROUP BY o.id ORDER BY revenue DESC
  `, [])).map((r) => ({ code: r.code, accentColor: r.accentColor, orders: r.orders, revenue: money(r.revenue) }));

  const ordersPerMonth = (await db().all(`
    SELECT substr(placed_at,1,7) AS month, COUNT(*) AS orders
    FROM orders WHERE status != 'cancelled'
    GROUP BY month ORDER BY month DESC LIMIT 7
  `, [])).reverse().map((r) => ({
    label: new Date(`${r.month}-01T00:00:00Z`).toLocaleString('en-US', { month: 'short' }),
    value: r.orders,
  }));

  const bestSellers = (await db().all(`
    SELECT oi.product_name AS name, SUM(oi.quantity) AS units, SUM(oi.line_total) AS revenue
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id AND o.status != 'cancelled'
    GROUP BY oi.product_name ORDER BY units DESC LIMIT 5
  `, [])).map((r) => ({ name: r.name, units: r.units, revenue: money(r.revenue) }));

  const inventory = await db().get(`
    SELECT
      SUM(CASE WHEN s.stock = 0 THEN 1 ELSE 0 END) AS outOfStock,
      SUM(CASE WHEN s.stock > 0 AND s.stock <= 10 THEN 1 ELSE 0 END) AS lowStock,
      SUM(CASE WHEN s.stock > 10 THEN 1 ELSE 0 END) AS healthy,
      COALESCE(SUM(s.stock),0) AS totalUnits
    FROM (SELECT p.id, COALESCE(SUM(v.stock_qty),0) AS stock FROM products p
          LEFT JOIN product_variants v ON v.product_id = p.id WHERE p.status='active' GROUP BY p.id) s
  `, []);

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
export async function ordersReport() {
  const totals = await db().get(`
    SELECT COUNT(*) AS orders, COALESCE(SUM(total),0) AS revenue,
           COALESCE(AVG(total),0) AS average
    FROM orders WHERE status != 'cancelled'
  `, []);
  const byStatus = await db().all('SELECT status, COUNT(*) AS n FROM orders GROUP BY status', []);
  const byOrg = await db().all(`
    SELECT o.code, COUNT(ord.id) AS orders, COALESCE(SUM(ord.total),0) AS revenue
    FROM organizations o LEFT JOIN orders ord ON ord.organization_id = o.id AND ord.status != 'cancelled'
    GROUP BY o.id ORDER BY revenue DESC
  `, []);
  return {
    totals: { orders: totals.orders, revenue: money(totals.revenue), average: money(Math.round(totals.average)) },
    byStatus: byStatus.map((r) => ({ label: r.status, value: r.n })),
    byOrg: byOrg.map((r) => ({ code: r.code, orders: r.orders, revenue: money(r.revenue) })),
  };
}

/** CSV export used by the "Export CSV" button. */
export async function exportCsv(report) {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [];

  if (report === 'merchandise') {
    const data = await merchandiseReport();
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
    const data = await ordersReport();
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
