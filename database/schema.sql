-- ============================================================================
-- CICS Connect — Schema (SQLite dialect, portable to MySQL/MariaDB)
-- Money is stored as INTEGER centavos (e.g. P350.00 -> 35000) to avoid
-- floating-point rounding errors. Format on output only.
-- Timestamps are stored as ISO-8601 UTC text.
-- ============================================================================

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- People & organizations
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS organizations (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  code          TEXT    NOT NULL UNIQUE,           -- INTESS, ACCESS, JPCS, SC
  name          TEXT    NOT NULL,
  description   TEXT    NOT NULL DEFAULT '',
  category      TEXT    NOT NULL DEFAULT 'Student Organization',
  accent_color  TEXT    NOT NULL DEFAULT '#2563EB',
  status        TEXT    NOT NULL DEFAULT 'active'
                CHECK (status IN ('active', 'inactive')),
  created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  user_code        TEXT    NOT NULL UNIQUE,        -- USR-0001 (shown in admin UI)
  student_id       TEXT    UNIQUE,                 -- 2023-10426, null for staff-only
  first_name       TEXT    NOT NULL,
  last_name        TEXT    NOT NULL,
  email            TEXT    NOT NULL UNIQUE,
  password_hash    TEXT    NOT NULL,
  role             TEXT    NOT NULL DEFAULT 'student'
                   CHECK (role IN ('student', 'admin', 'super_admin')),
  organization_id  INTEGER REFERENCES organizations(id) ON DELETE SET NULL,
  status           TEXT    NOT NULL DEFAULT 'active'
                   CHECK (status IN ('active', 'suspended')),
  mobile_number    TEXT,
  last_login_at    TEXT,
  -- Set when an administrator creates/resets the account with a temporary
  -- password; cleared on the user's first successful password change.
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0, 1)),
  created_at       TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_users_role   ON users(role);
CREATE INDEX IF NOT EXISTS idx_users_org    ON users(organization_id);
CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);

CREATE TABLE IF NOT EXISTS sessions (
  token       TEXT    PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  expires_at  TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- ---------------------------------------------------------------------------
-- Merchandise
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS products (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  organization_id  INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name             TEXT    NOT NULL,
  slug             TEXT    NOT NULL UNIQUE,
  description      TEXT    NOT NULL DEFAULT '',
  category         TEXT    NOT NULL DEFAULT 'Apparel',
  base_price       INTEGER NOT NULL CHECK (base_price >= 0),   -- centavos
  image_url        TEXT    NOT NULL DEFAULT '',                -- primary image
  status           TEXT    NOT NULL DEFAULT 'active'
                   CHECK (status IN ('active', 'archived')),
  created_at       TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_products_org      ON products(organization_id);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);
CREATE INDEX IF NOT EXISTS idx_products_status   ON products(status);

CREATE TABLE IF NOT EXISTS product_variants (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id          INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  size                TEXT    NOT NULL DEFAULT 'One Size',
  color               TEXT    NOT NULL DEFAULT 'Default',
  -- Option type / value as entered by the administrator (Size, Color, Material,
  -- Custom). NULL on rows created before these columns existed; such rows are
  -- described by `size`/`color`. New rows always populate both.
  option_type         TEXT    CHECK (option_type IS NULL OR option_type IN ('size', 'color', 'material', 'custom')),
  option_value        TEXT,
  sku                 TEXT    NOT NULL UNIQUE,
  stock_qty           INTEGER NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),
  low_stock_threshold INTEGER NOT NULL DEFAULT 10 CHECK (low_stock_threshold >= 0)
);

CREATE INDEX IF NOT EXISTS idx_variants_product ON product_variants(product_id);

CREATE TABLE IF NOT EXISTS product_images (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id  INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  image_url   TEXT    NOT NULL,
  sort_order  INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_images_product ON product_images(product_id);

-- ---------------------------------------------------------------------------
-- Ordering
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pickup_locations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL,
  building    TEXT    NOT NULL DEFAULT '',
  room        TEXT    NOT NULL DEFAULT '',
  open_hours  TEXT    NOT NULL DEFAULT '',
  instructions TEXT   NOT NULL DEFAULT '',          -- shown on the checkout card
  time_slots  TEXT,                                  -- JSON ["09:00-10:00", ...]; NULL = no slot booking
  lead_days   INTEGER NOT NULL DEFAULT 0 CHECK (lead_days >= 0),      -- earliest pickup: today + N
  max_advance_days INTEGER NOT NULL DEFAULT 14 CHECK (max_advance_days >= 1),
  slot_capacity INTEGER NOT NULL DEFAULT 0 CHECK (slot_capacity >= 0), -- 0 = unlimited per slot
  status      TEXT    NOT NULL DEFAULT 'active'
              CHECK (status IN ('active', 'inactive'))
);

CREATE TABLE IF NOT EXISTS cart_items (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  variant_id  INTEGER NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
  quantity    INTEGER NOT NULL CHECK (quantity > 0),
  added_at    TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, variant_id)
);

CREATE INDEX IF NOT EXISTS idx_cart_user ON cart_items(user_id);

CREATE TABLE IF NOT EXISTS orders (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code          TEXT    NOT NULL UNIQUE,       -- CC-1024
  user_id             INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  organization_id     INTEGER NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  pickup_location_id  INTEGER NOT NULL REFERENCES pickup_locations(id) ON DELETE RESTRICT,
  pickup_date         TEXT,                                 -- ISO 'YYYY-MM-DD', when the location uses scheduling
  pickup_time_slot    TEXT,                                 -- 'HH:MM-HH:MM' from the location's time_slots
  status              TEXT    NOT NULL DEFAULT 'processing'
                      CHECK (status IN ('processing', 'ready_for_pickup', 'completed', 'cancelled')),
  subtotal            INTEGER NOT NULL DEFAULT 0,
  discount            INTEGER NOT NULL DEFAULT 0,
  delivery_fee        INTEGER NOT NULL DEFAULT 0,
  total               INTEGER NOT NULL DEFAULT 0,
  contact_name        TEXT    NOT NULL DEFAULT '',
  contact_email       TEXT    NOT NULL DEFAULT '',
  contact_mobile      TEXT    NOT NULL DEFAULT '',
  placed_at           TEXT    NOT NULL DEFAULT (datetime('now')),
  completed_at        TEXT
);

CREATE INDEX IF NOT EXISTS idx_orders_user    ON orders(user_id);
CREATE INDEX IF NOT EXISTS idx_orders_status  ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_org     ON orders(organization_id);
CREATE INDEX IF NOT EXISTS idx_orders_placed  ON orders(placed_at);

CREATE TABLE IF NOT EXISTS order_items (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id            INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  variant_id          INTEGER REFERENCES product_variants(id) ON DELETE SET NULL,
  -- Name and price are snapshotted so historical orders never mutate.
  product_name        TEXT    NOT NULL,
  variant_label       TEXT    NOT NULL DEFAULT '',
  unit_price          INTEGER NOT NULL,
  quantity            INTEGER NOT NULL CHECK (quantity > 0),
  line_total          INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);

CREATE TABLE IF NOT EXISTS order_status_history (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id    INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status      TEXT    NOT NULL,
  note        TEXT    NOT NULL DEFAULT '',
  changed_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_history_order ON order_status_history(order_id);

CREATE TABLE IF NOT EXISTS notifications (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type        TEXT    NOT NULL DEFAULT 'info',
  title       TEXT    NOT NULL,
  message     TEXT    NOT NULL DEFAULT '',
  link_url    TEXT,
  is_read     INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read);

-- ---------------------------------------------------------------------------
-- Network
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS vlans (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  vlan_id   INTEGER NOT NULL UNIQUE,          -- 10, 20, 30 ...
  name      TEXT    NOT NULL,
  subnet    TEXT    NOT NULL,
  location  TEXT    NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS devices (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  hostname        TEXT    NOT NULL UNIQUE,     -- SW-002
  device_name     TEXT    NOT NULL,            -- Lab 2 Switch
  device_type     TEXT    NOT NULL
                  CHECK (device_type IN ('router', 'switch', 'access_point', 'firewall', 'server')),
  model           TEXT    NOT NULL DEFAULT '',
  serial_number   TEXT    NOT NULL DEFAULT '',
  mac_address     TEXT    NOT NULL DEFAULT '',
  vlan_id         INTEGER REFERENCES vlans(id) ON DELETE SET NULL,
  location        TEXT    NOT NULL DEFAULT '',
  status          TEXT    NOT NULL DEFAULT 'online'
                  CHECK (status IN ('online', 'offline', 'maintenance')),
  uptime_pct      REAL    NOT NULL DEFAULT 100,
  last_checked_at TEXT    NOT NULL DEFAULT (datetime('now')),
  created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_devices_status ON devices(status);
CREATE INDEX IF NOT EXISTS idx_devices_type   ON devices(device_type);
CREATE INDEX IF NOT EXISTS idx_devices_vlan   ON devices(vlan_id);

CREATE TABLE IF NOT EXISTS device_metrics (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id       INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  cpu_pct         REAL    NOT NULL DEFAULT 0,
  memory_pct      REAL    NOT NULL DEFAULT 0,
  throughput_mbps REAL    NOT NULL DEFAULT 0,
  latency_ms      REAL    NOT NULL DEFAULT 0,
  recorded_at     TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_metrics_device ON device_metrics(device_id, recorded_at);

CREATE TABLE IF NOT EXISTS device_maintenance (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id     INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  activity      TEXT    NOT NULL,
  technician    TEXT    NOT NULL DEFAULT '',
  notes         TEXT    NOT NULL DEFAULT '',
  performed_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_maintenance_device ON device_maintenance(device_id);

-- Self-referencing topology edges: one parent may have many children.
CREATE TABLE IF NOT EXISTS network_links (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_device_id  INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  child_device_id   INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  source            TEXT    NOT NULL DEFAULT 'manual'
                    CHECK (source IN ('manual', 'discovered')),
  UNIQUE (child_device_id)                     -- a device has at most one uplink
);

CREATE TABLE IF NOT EXISTS network_incidents (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_code  TEXT    NOT NULL UNIQUE,      -- INC-031
  title          TEXT    NOT NULL,
  description    TEXT    NOT NULL DEFAULT '',
  device_id      INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  location       TEXT    NOT NULL DEFAULT '',
  severity       TEXT    NOT NULL DEFAULT 'medium'
                 CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  status         TEXT    NOT NULL DEFAULT 'open'
                 CHECK (status IN ('open', 'acknowledged', 'resolved')),
  assignee_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resolution_notes TEXT  NOT NULL DEFAULT '',
  created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
  acknowledged_at TEXT,
  resolved_at    TEXT
);

CREATE INDEX IF NOT EXISTS idx_incidents_status   ON network_incidents(status);
CREATE INDEX IF NOT EXISTS idx_incidents_severity ON network_incidents(severity);
CREATE INDEX IF NOT EXISTS idx_incidents_device   ON network_incidents(device_id);

-- Append-only incident timeline: one row per state change, assignment, or note.
CREATE TABLE IF NOT EXISTS incident_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id  INTEGER NOT NULL REFERENCES network_incidents(id) ON DELETE CASCADE,
  event_type   TEXT    NOT NULL
               CHECK (event_type IN ('created', 'acknowledged', 'resolved', 'note', 'assignee_changed')),
  note         TEXT    NOT NULL DEFAULT '',
  actor_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_incident_events_incident ON incident_events(incident_id);

CREATE TABLE IF NOT EXISTS ip_addresses (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ip_address   TEXT    NOT NULL UNIQUE,
  vlan_id      INTEGER REFERENCES vlans(id) ON DELETE SET NULL,
  device_id    INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  mac_address  TEXT    NOT NULL DEFAULT '',
  location     TEXT    NOT NULL DEFAULT '',
  status       TEXT    NOT NULL DEFAULT 'available'
               CHECK (status IN ('assigned', 'available', 'reserved'))
);

CREATE INDEX IF NOT EXISTS idx_ip_status ON ip_addresses(status);
CREATE INDEX IF NOT EXISTS idx_ip_vlan   ON ip_addresses(vlan_id);

-- ---------------------------------------------------------------------------
-- Audit trail (who changed what, when) — required for admin accountability
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS activity_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action      TEXT    NOT NULL,
  entity      TEXT    NOT NULL,
  entity_id   INTEGER,
  meta_json   TEXT    NOT NULL DEFAULT '{}',
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_logs_created ON activity_logs(created_at);
