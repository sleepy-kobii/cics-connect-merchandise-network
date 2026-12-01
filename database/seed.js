// Seeds the database with the DEVELOPMENT DEMO DATASET.
//
//   npm run seed           demo dataset for local development
//   npm run reset          demo dataset, deleting the SQLite file first
//   npm run seed:catalog   production-safe catalogue only → database/seed-catalog.js
//
// This programme is never run against production: it TRUNCATEs/DELETEs every
// table and installs fake students, administrators, orders and network records.
// The merchandise-only install for a new production database lives in its own
// file, database/seed-catalog.js, which is additive and never deletes anything.
//
// Nothing here runs automatically on boot, so a deployed instance starts with
// whatever `seed:catalog` installed and the first account is created at /setup.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { initDatabase, db, closeDatabase } from '../server/db/index.js';
import { config } from '../server/config/env.js';
import { insertOrganizations, insertProducts } from './catalog.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const FRESH = process.argv.includes('--fresh');
const FORCE = process.argv.includes('--force');

// `--catalog-only` used to be implemented here, a few lines above the TRUNCATE
// that wipes the database for the demo dataset. It now forwards to the
// dedicated, additive catalogue programme so the production path has no code
// in common with this one.
if (process.argv.includes('--catalog-only')) {
  const forwarded = process.argv.slice(2).filter((a) => a !== '--catalog-only');
  const result = spawnSync(process.execPath, [join(ROOT, 'database', 'seed-catalog.js'), ...forwarded], {
    cwd: ROOT,
    stdio: 'inherit',
    env: process.env,
  });
  process.exit(result.status ?? 1);
}

// Refuse to touch production data by accident.
if (config.isProduction && !FORCE) {
  console.error('Refusing to seed: NODE_ENV=production. Re-run with --force if this is intentional.');
  process.exit(1);
}

// Only a file-backed database can be deleted on disk. Postgres is cleaned by
// the TRUNCATE at the top of the transaction below.
//
// The path comes from `config.dbPath`, never from a hardcoded literal: `--fresh`
// used to delete `data/cics-connect.db` while the driver honoured `DB_PATH`, so
// pointing DB_PATH at a scratch file still destroyed the development database.
if (FRESH && !config.databaseUrl) {
  for (const suffix of ['', '-wal', '-shm']) {
    rmSync(`${config.dbPath}${suffix}`, { force: true });
  }
}
if (!config.databaseUrl) mkdirSync(dirname(config.dbPath), { recursive: true });

await initDatabase();

const existing = await db().get('SELECT COUNT(*) AS n FROM users', []);
if (existing.n > 0 && !FORCE && !FRESH) {
  console.log(`Database already seeded (${existing.n} users). Use --fresh or --force to reseed.`);
  await closeDatabase();
  process.exit(0);
}

const now = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
const daysAgo = (d) => new Date(Date.now() - d * 86400000).toISOString().slice(0, 19).replace('T', ' ');
const hoursAgo = (h) => new Date(Date.now() - h * 3600000).toISOString().slice(0, 19).replace('T', ' ');

// Password for every demo account; configured only for local development.
const DEMO_PASSWORD = config.seedPassword;
const hash = bcrypt.hashSync(DEMO_PASSWORD, 10);

await db().tx(async (t) => {
  if (config.databaseUrl) {
    // Postgres: TRUNCATE ... RESTART IDENTITY so a re-seed yields the same ids
    // as a brand-new database (plain DELETE FROM left the identity sequences
    // climbing, and ids are what the fixtures and tests key on).
    await t.exec(`
      TRUNCATE TABLE activity_logs, incident_events, network_incidents, network_links,
        device_maintenance, device_metrics, ip_addresses, devices, vlans,
        notifications, order_status_history, order_items, orders, cart_items,
        pickup_locations, product_images, product_variants, products,
        sessions, users, organizations
      RESTART IDENTITY CASCADE
    `);
  } else {
    await t.exec(`
      DELETE FROM activity_logs; DELETE FROM incident_events; DELETE FROM network_incidents; DELETE FROM network_links;
      DELETE FROM device_maintenance; DELETE FROM device_metrics; DELETE FROM ip_addresses;
      DELETE FROM devices; DELETE FROM vlans;
      DELETE FROM notifications; DELETE FROM order_status_history; DELETE FROM order_items;
      DELETE FROM orders; DELETE FROM cart_items; DELETE FROM pickup_locations;
      DELETE FROM product_images; DELETE FROM product_variants; DELETE FROM products;
      DELETE FROM sessions; DELETE FROM users; DELETE FROM organizations;
    `);
    // Reset AUTOINCREMENT counters the same way (the table exists once any row
    // was ever inserted; ignore the error on a database where it never did).
    try { await t.exec('DELETE FROM sqlite_sequence'); } catch { /* no sequence table yet */ }
  }

  // ---- Organisations ------------------------------------------------------
  // Shared with the catalog-only production seed; see database/catalog.js.
  // Organisations come first because demo users belong to them.
  const org = await insertOrganizations(t);

  // ---- Users --------------------------------------------------------------
  const userStmt = `INSERT INTO users (user_code, student_id, first_name, last_name, email, password_hash,
                        role, organization_id, status, mobile_number, last_login_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  const users = [
    ['USR-0001', '2023-10426', 'Jamie', 'Mendoza', 'jamie.mendoza@cics.edu.ph', 'student', null, 'active', '+63 917 555 0142'],
    ['USR-0002', '2022-10931', 'Ariel', 'Santiago', 'ariel.santiago@cics.edu.ph', 'student', null, 'active', '+63 917 555 0188'],
    ['USR-0003', '2021-20344', 'Bianca', 'Reyes', 'bianca.reyes@cics.edu.ph', 'student', null, 'active', '+63 917 555 0231'],
    ['USR-0004', '2023-11008', 'Diego', 'Feliciano', 'diego.feliciano@cics.edu.ph', 'student', null, 'active', '+63 917 555 0342'],
    ['USR-0005', '2022-11577', 'Ella', 'Villanueva', 'ella.villanueva@cics.edu.ph', 'student', null, 'active', '+63 917 555 0455'],
    ['USR-0006', '2021-30129', 'Ferdinand', 'Cruz', 'ferdinand.cruz@cics.edu.ph', 'student', null, 'suspended', '+63 917 555 0517'],
    ['USR-0007', '2023-10882', 'Grace', 'Lim', 'grace.lim@cics.edu.ph', 'student', null, 'active', '+63 917 555 0628'],
    ['USR-0008', '2022-12045', 'Marco', 'Alvarez', 'marco.alvarez@cics.edu.ph', 'admin', org.INTESS, 'active', '+63 917 555 0701'],
    ['USR-0009', '2022-12190', 'Kim', 'Bautista', 'kim.bautista@cics.edu.ph', 'admin', org.ACCESS, 'active', '+63 917 555 0719'],
    ['USR-0010', '2021-13077', 'Rafael', 'Cruz', 'rafael.cruz@cics.edu.ph', 'admin', org.JPCS, 'active', '+63 917 555 0830'],
    ['USR-0011', '2021-13120', 'Anne', 'Reyes', 'anne.reyes@cics.edu.ph', 'admin', org.SC, 'active', '+63 917 555 0944'],
    ['USR-0012', null, 'Ana', 'Dela Cruz', 'ana.delacruz@cics.edu.ph', 'super_admin', null, 'active', '+63 917 555 1001'],
    ['USR-0013', null, 'Carlos', 'Mendez', 'carlos.mendez@cics.edu.ph', 'admin', null, 'active', '+63 917 555 1002'],
    ['USR-0014', null, 'Ma. Teresa', 'Garcia', 'teresa.garcia@cics.edu.ph', 'admin', null, 'active', '+63 917 555 1003'],
    ['USR-0015', null, 'Rafael', 'Dizon', 'rafael.dizon@cics.edu.ph', 'admin', null, 'active', '+63 917 555 1004'],
    ['USR-0016', null, 'Mikaela', 'Santos', 'mikaela.santos@cics.edu.ph', 'admin', null, 'suspended', '+63 917 555 1005'],
    ['USR-0017', null, 'Leodegario', 'Bautista', 'leo.bautista@cics.edu.ph', 'admin', null, 'active', '+63 917 555 1006'],
  ];
  const userIndex = {};
  for (const [code, sid, first, last, email, role, orgId, status, mobile] of users) {
    await t.run(userStmt, [code, sid, first, last, email, hash, role, orgId, status, mobile,
      daysAgo(Math.floor(Math.random() * 20))]);
    userIndex[email] = ((await t.get('SELECT id FROM users WHERE email = ?', [email]))).id;
  }

  // ---- Merchandise --------------------------------------------------------
  const { productIds } = await insertProducts(t, org);

  // ---- Pickup locations ---------------------------------------------------
  await t.run('INSERT INTO pickup_locations (name, building, room, open_hours) VALUES (?,?,?,?)', ['JPCS Office', 'CICS Building', 'Room 204', 'Mon-Fri, 8:00 AM - 5:00 PM']);
  await t.run('INSERT INTO pickup_locations (name, building, room, open_hours) VALUES (?,?,?,?)', ['CICS Student Hub', 'CICS Building', 'Ground Floor', 'Mon-Sat, 8:00 AM - 6:00 PM']);

  // ---- VLANs --------------------------------------------------------------
  const vlanStmt = 'INSERT INTO vlans (vlan_id, name, subnet, location) VALUES (?,?,?,?)';
  await t.run(vlanStmt, [10, 'Admin', '192.168.10.0/24', 'CICS Building - Admin']);
  await t.run(vlanStmt, [20, 'Faculty', '192.168.20.0/24', 'CICS Building - Faculty']);
  await t.run(vlanStmt, [30, 'Student', '192.168.30.0/24', 'CICS Building - Student']);
  await t.run(vlanStmt, [40, 'Labs', '192.168.40.0/24', 'CICS Building - Laboratories']);
  const vlan = Object.fromEntries((await t.all('SELECT id, vlan_id FROM vlans', [])).map((v) => [v.vlan_id, v.id]));

  // ---- Devices ------------------------------------------------------------
  const deviceStmt = `INSERT INTO devices (hostname, device_name, device_type, model, serial_number,
                          mac_address, vlan_id, location, status, uptime_pct, last_checked_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`;
  const devices = [
    ['RT-001', 'Core Router', 'router', 'Cisco ISR 4331', 'FGL2345X0A1', '00:1A:2B:3C:4D:01', 10, 'CICS Building - Server Room', 'online', 99.8],
    ['FW-001', 'Perimeter Firewall', 'firewall', 'Fortinet FG-60F', 'FGT60FTK20001', '00:1A:2B:3C:4D:02', 10, 'CICS Building - Server Room', 'online', 99.9],
    ['SW-001', 'Core Switch', 'switch', 'Cisco Catalyst 2960', 'FOC1234Y5B2', '00:1A:2B:3C:4D:03', 10, 'CICS Building - Server Room', 'online', 99.6],
    ['SW-002', 'Lab 2 Switch', 'switch', 'Cisco Catalyst 2960', 'FOC1234Y5B3', '00:1A:2B:3C:4D:04', 40, 'CICS Building - Lab 3', 'offline', 86.3],
    ['SW-003', 'Admin Switch', 'switch', 'Cisco Catalyst 9200', 'FOC1234Y5B4', '00:1A:2B:3C:4D:05', 10, 'CICS Building - Room 201', 'online', 99.4],
    ['AP-002', 'Lab 2 Access Point', 'access_point', 'Ubiquiti U6-LR', 'UBNTU6L2002', '00:1A:2B:3C:4D:06', 40, 'CICS Building - Lab 3', 'maintenance', 91.1],
    ['AP-003', 'Library Access Point', 'access_point', 'Ubiquiti U6-LR', 'UBNTU6L2003', '00:1A:2B:3C:4D:07', 30, 'CICS Building - Library', 'online', 99.2],
    ['SW-004', 'Library Switch', 'switch', 'Cisco Catalyst 2960', 'FOC1234Y5B5', '00:1A:2B:3C:4D:08', 30, 'CICS Building - Library', 'online', 99.7],
    ['AP-001', 'Student Hub Access Point', 'access_point', 'Ubiquiti U6-LR', 'UBNTU6L2001', '00:1A:2B:3C:4D:09', 30, 'CICS Building - Student Hub', 'online', 99.5],
    ['SRV-001', 'CICS File Server', 'server', 'Dell PowerEdge R740', 'DELLR740X01', '00:1A:2B:3C:4D:0A', 10, 'CICS Building - Server Room', 'online', 99.9],
    ['SRV-002', 'Registry Server', 'server', 'Dell PowerEdge R740', 'DELLR740X02', '00:1A:2B:3C:4D:0B', 10, 'CICS Building - Server Room', 'online', 99.0],
    ['SW-005', 'Faculty Switch', 'switch', 'Cisco Catalyst 2960', 'FOC1234Y5B6', '00:1A:2B:3C:4D:0C', 20, 'CICS Building - Faculty Room', 'online', 99.3],
    ['FW-002', 'Backup Firewall', 'firewall', 'Fortinet FG-40F', 'FGT40FTK20002', '00:1A:2B:3C:4D:0D', 10, 'CICS Building - Server Room', 'maintenance', 97.8],
    ['SRV-003', 'Print Server', 'server', 'HP ProLiant ML30', 'HPM L30X003', '00:1A:2B:3C:4D:0E', 30, 'CICS Building - Print Room', 'offline', 72.4],
    ['RT-002', 'Second Floor Router', 'router', 'Cisco ISR 1111', 'FGL2345X0A2', '00:1A:2B:3C:4D:0F', 20, 'CICS Building - Second Floor', 'online', 99.1],
  ];
  const devIdx = {};
  for (const [host, name, type, model, serial, mac, vlanId, location, status, uptime] of devices) {
    await t.run(deviceStmt, [host, name, type, model, serial, mac, vlan[vlanId], location, status, uptime, daysAgo(0)]);
    devIdx[host] = (await t.get('SELECT id FROM devices WHERE hostname = ?', [host])).id;
  }

  // ---- Topology edges -----------------------------------------------------
  const linkStmt = 'INSERT INTO network_links (parent_device_id, child_device_id) VALUES (?,?)';
  await t.run(linkStmt, [devIdx['RT-001'], devIdx['FW-001']]);
  await t.run(linkStmt, [devIdx['FW-001'], devIdx['SW-001']]);
  await t.run(linkStmt, [devIdx['SW-001'], devIdx['SW-002']]);
  await t.run(linkStmt, [devIdx['SW-001'], devIdx['SW-003']]);
  await t.run(linkStmt, [devIdx['SW-001'], devIdx['SW-004']]);
  await t.run(linkStmt, [devIdx['SW-001'], devIdx['SW-005']]);
  await t.run(linkStmt, [devIdx['SW-002'], devIdx['AP-002']]);
  await t.run(linkStmt, [devIdx['SW-003'], devIdx['SRV-001']]);
  await t.run(linkStmt, [devIdx['SW-003'], devIdx['SRV-002']]);
  await t.run(linkStmt, [devIdx['SW-004'], devIdx['AP-003']]);
  await t.run(linkStmt, [devIdx['SW-005'], devIdx['RT-002']]);
  // Backup firewall hangs off the core switch; the Student Hub access point and
  // the print server have their own uplinks so no device is left unlinked.
  await t.run(linkStmt, [devIdx['SW-001'], devIdx['FW-002']]);
  await t.run(linkStmt, [devIdx['SW-004'], devIdx['AP-001']]);
  await t.run(linkStmt, [devIdx['SW-002'], devIdx['SRV-003']]);

  // ---- IP addresses -------------------------------------------------------
  const ipStmt = 'INSERT INTO ip_addresses (ip_address, vlan_id, device_id, mac_address, location, status) VALUES (?,?,?,?,?,?)';
  const subnets = { 10: '192.168.10', 20: '192.168.20', 30: '192.168.30', 40: '192.168.40' };
  let assigned = 0;
  // Preload each device's VLAN and MAC once; querying inside the host loop
  // was both quadratic and impossible to await.
  const deviceInfo = new Map();
  for (const row of await t.all('SELECT id, hostname, vlan_id, mac_address, location FROM devices', [])) {
    deviceInfo.set(row.id, row);
    deviceInfo.set(row.hostname, row);
  }
  const deviceIds = Object.values(devIdx);
  const hosts = Object.keys(devIdx);

  for (const [vlanId, prefix] of Object.entries(subnets)) {
    for (let host = 1; host <= 63; host++) {
      const ip = `${prefix}.${host + 1}`;
      const deviceIndex = host <= 15
        ? hosts.findIndex((h) => deviceInfo.get(devIdx[h])?.vlan_id === vlan[Number(vlanId)])
        : -1;
      const device = deviceIndex >= 0 ? deviceIds[deviceIndex] : null;
      let status = 'available';
      let devId = null;
      let mac = '';
      let location = '';
      if (device && assigned < 187) {
        status = 'assigned';
        devId = device;
        mac = deviceInfo.get(device)?.mac_address ?? '';
        location = deviceInfo.get(device)?.location ?? '';
        assigned++;
      } else if (host % 20 === 0 && assigned < 187) {
        status = 'assigned';
        mac = `00:1A:2B:3C:5E:${String(host).padStart(2, '0')}`;
        location = 'CICS Building - Student';
        assigned++;
      } else if (host === 63) {
        status = 'reserved';
      }
      await t.run(ipStmt, [ip, vlan[Number(vlanId)], devId, mac, location, status]);
    }
  }

  // ---- Incidents ----------------------------------------------------------
  const incidentStmt = `INSERT INTO network_incidents (incident_code, title, description, device_id, location,
                                    severity, status, assignee_id, created_at, acknowledged_at, resolved_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`;
  const incidents = [
    ['INC-038', 'SW-002 offline', 'Lab 2 Switch is not responding to ICMP or SNMP probes.', devIdx['SW-002'], 'CICS Building - Lab 3', 'critical', 'open', null, daysAgo(0), null, null],
    ['INC-037', 'AP-002 high latency', 'Access point latency exceeds the 120 ms threshold.', devIdx['AP-002'], 'CICS Building - Lab 3', 'high', 'acknowledged', userIndex['rafael.dizon@cics.edu.ph'], daysAgo(1), daysAgo(1), null],
    ['INC-036', 'Print server unreachable', 'SRV-003 failed a scheduled availability check.', devIdx['SRV-003'], 'CICS Building - Print Room', 'medium', 'acknowledged', userIndex['carlos.mendez@cics.edu.ph'], daysAgo(2), daysAgo(2), null],
    ['INC-035', 'Library AP packet loss', 'Intermittent packet loss reported by students in the library.', devIdx['AP-003'], 'CICS Building - Library', 'medium', 'open', null, daysAgo(3), null, null],
    ['INC-034', 'Firewall rule conflict', 'Overlapping NAT rules caused dropped sessions.', devIdx['FW-002'], 'CICS Building - Server Room', 'low', 'resolved', userIndex['leeogario@cics.edu.ph'] ?? userIndex['leo.bautista@cics.edu.ph'], daysAgo(5), daysAgo(5), daysAgo(4)],
    ['INC-033', 'Switch firmware outdated', 'Firmware below the current baseline on SW-005.', devIdx['SW-005'], 'CICS Building - Faculty Room', 'low', 'resolved', userIndex['rafael.dizon@cics.edu.ph'], daysAgo(7), daysAgo(7), daysAgo(6)],
  ];
  for (const inc of incidents) await t.run(incidentStmt, [...inc]);

  // ---- Maintenance history -----------------------------------------------
  const maintStmt = 'INSERT INTO device_maintenance (device_id, activity, technician, notes, performed_at) VALUES (?,?,?,?,?)';
  await t.run(maintStmt, [devIdx['SW-002'], 'Firmware upgrade', 'R. Dizon', 'Upgraded to IOS 15.2(7)E3', daysAgo(40)]);
  await t.run(maintStmt, [devIdx['SW-002'], 'Port module swap', 'R. Dizon', 'Replaced Gigabit module', daysAgo(18)]);
  await t.run(maintStmt, [devIdx['SW-002'], 'Preventive maintenance', 'M. Garcia', 'Cleaned and reseated cables', daysAgo(6)]);
  await t.run(maintStmt, [devIdx['AP-002'], 'Firmware upgrade', 'C. Mendez', 'Updated to UniFi 6.6.55', daysAgo(22)]);
  await t.run(maintStmt, [devIdx['SRV-003'], 'Disk replacement', 'M. Garcia', 'Replaced failing drive', daysAgo(31)]);

  // ---- Metrics (hourly samples for the last 7 days, every device) --------
  // Hourly buckets matter: the monitoring and report charts aggregate by
  // substr(recorded_at, 1, 13), so one sample per day would collapse every
  // bar into the same hour label.
  const metricStmt = 'INSERT INTO device_metrics (device_id, cpu_pct, memory_pct, throughput_mbps, latency_ms, recorded_at) VALUES (?,?,?,?,?,?)';
  const HOURS = 7 * 24;
  for (const devId of Object.values(devIdx)) {
    for (let h = HOURS; h >= 0; h--) {
      // Business hours carry more traffic than overnight.
      const hourOfDay = new Date(Date.now() - h * 3600000).getUTCHours();
      const busy = hourOfDay >= 8 && hourOfDay <= 20 ? 1 : 0.35;
      await t.run(metricStmt, [
        devId,
        Math.round(10 + Math.random() * 60),
        Math.round(30 + Math.random() * 50),
        Math.round((20 + Math.random() * 300) * busy),
        Math.round(5 + Math.random() * 60),
        hoursAgo(h),
      ]);
    }
  }

  // ---- Orders --------------------------------------------------------------
  const orderStmt = `INSERT INTO orders (order_code, user_id, organization_id, pickup_location_id, status, subtotal,
                         discount, delivery_fee, total, contact_name, contact_email, contact_mobile,
                         placed_at, completed_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;
  const itemStmt = `INSERT INTO order_items (order_id, variant_id, product_name, variant_label, unit_price, quantity, line_total)
     VALUES (?,?,?,?,?,?,?)`;
  const histStmt = 'INSERT INTO order_status_history (order_id, status, note, changed_by, created_at) VALUES (?,?,?,?,?)';

  const studentEmails = ['jamie.mendoza@cics.edu.ph', 'ariel.santiago@cics.edu.ph', 'bianca.reyes@cics.edu.ph',
    'diego.feliciano@cics.edu.ph', 'ella.villanueva@cics.edu.ph', 'grace.lim@cics.edu.ph'];
  const pickupIds = (await t.all('SELECT id FROM pickup_locations', [])).map((r) => r.id);

  // Build historical orders so the dashboard/report aggregates are non-trivial.
  let orderCounter = 1024;
  const statuses = ['completed', 'completed', 'completed', 'ready_for_pickup', 'processing', 'cancelled'];
  for (let i = 0; i < 96; i++) {
    const slug = Object.keys(productIds)[i % Object.keys(productIds).length];
    const product = await t.get('SELECT * FROM products WHERE slug = ?', [slug]);
    const variants = await t.all('SELECT * FROM product_variants WHERE product_id = ?', [product.id]);
    const variant = variants[i % variants.length];
    const qty = 1 + (i % 3);
    const subtotal = product.base_price * qty;
    const discount = i % 9 === 0 ? 5000 : 0;
    const status = statuses[i % statuses.length];
    const placed = daysAgo(Math.floor(i / 3) + 1);
    const code = `CC-${++orderCounter}`;
    const student = userIndex[studentEmails[i % studentEmails.length]];
    await t.run(orderStmt, [
      code, student, product.organization_id, pickupIds[i % pickupIds.length], status,
      subtotal, discount, 0, subtotal - discount,
      'Student', studentEmails[i % studentEmails.length], '+63 917 555 0142',
      placed, status === 'completed' ? placed : null,
    ]);
    const orderId = (await t.get('SELECT id FROM orders WHERE order_code = ?', [code])).id;
    await t.run(itemStmt, [orderId, variant.id, product.name, `${variant.size} / ${variant.color}`, product.base_price, qty, subtotal]);
    await t.run(histStmt, [orderId, 'processing', 'Order placed', student, placed]);
    if (['ready_for_pickup', 'completed'].includes(status)) {
      await t.run(histStmt, [orderId, 'ready_for_pickup', 'Ready for pickup', userIndex['carlos.mendez@cics.edu.ph'], placed]);
    }
    if (status === 'completed') {
      await t.run(histStmt, [orderId, 'completed', 'Picked up at counter', userIndex['carlos.mendez@cics.edu.ph'], placed]);
    }
  }

  // The active order shown on the Figma home screen.
  const activeCode = 'CC-1024';
  const activeOrg = org.JPCS;
  await t.run(orderStmt, [
    activeCode, userIndex['jamie.mendoza@cics.edu.ph'], activeOrg, pickupIds[0], 'processing',
    90000, 0, 0, 90000,
    'Jamie Mendoza', 'jamie.mendoza@cics.edu.ph', '+63 917 555 0142', daysAgo(0), null,
  ]);
  const activeId = (await t.get('SELECT id FROM orders WHERE order_code = ?', [activeCode])).id;
  const hoodie = await t.get("SELECT v.id, v.size, v.color FROM product_variants v JOIN products p ON p.id=v.product_id WHERE p.slug='cics-essential-hoodie' AND v.size='M' AND v.color='Charcoal'", []);
  await t.run(itemStmt, [activeId, hoodie.id, 'CICS Essential Hoodie', 'M / Charcoal', 78000, 1, 78000]);
  await t.run(itemStmt, [activeId, null, 'Official ID Lace', 'One Size / Blue', 12000, 1, 12000]);
  await t.run(histStmt, [activeId, 'processing', 'Being processed by student org', userIndex['carlos.mendez@cics.edu.ph'], daysAgo(0)]);

  // ---- Notifications -----------------------------------------------------
  const notifStmt = 'INSERT INTO notifications (user_id, type, title, message, link_url, is_read, created_at) VALUES (?,?,?,?,?,?,?)';
  await t.run(notifStmt, [userIndex['jamie.mendoza@cics.edu.ph'], 'order', 'Order CC-1024 is being processed', 'JPCS is preparing your order.', '/orders/CC-1024', 0, daysAgo(0)]);
  const readyOrder = await t.get("SELECT order_code FROM orders WHERE user_id = ? AND status = 'ready_for_pickup' ORDER BY id DESC LIMIT 1", [userIndex['jamie.mendoza@cics.edu.ph']]);
  if (readyOrder) {
    await t.run(notifStmt, [userIndex['jamie.mendoza@cics.edu.ph'], 'order', `Order ${readyOrder.order_code} is ready for pickup`,
      'Pick up at the JPCS Office, Room 204.', `/orders/${readyOrder.order_code}`, 0, daysAgo(1)]);
  }
  await t.run(notifStmt, [userIndex['jamie.mendoza@cics.edu.ph'], 'promo', 'New merchandise: CICS Varsity Jacket', 'Limited stock, order early.', '/product/cics-varsity-jacket', 1, daysAgo(3)]);
});

await closeDatabase();
console.log('Database seeded successfully.');
console.log('');
console.log('Development accounts created locally. Use the configured SEED_PASSWORD to sign in; it is never used in production.');
console.log('  Super admin : ana.delacruz@cics.edu.ph');
console.log('  Admin       : carlos.mendez@cics.edu.ph');
console.log('  Admin (INTESS-scoped) : marco.alvarez@cics.edu.ph');
console.log('  Student     : jamie.mendoza@cics.edu.ph    (has an active order)');
