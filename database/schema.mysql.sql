-- ============================================================================
-- CICS Connect — MySQL / MariaDB schema
-- ----------------------------------------------------------------------------
-- This is the MySQL-portable mirror of database/schema.sql (SQLite), provided
-- for courses that require an XAMPP/phpMyAdmin submission. The running
-- application uses SQLite via better-sqlite3 so it can start with zero setup;
-- the table structure, keys, and constraints are identical.
--
-- Import with:
--   mysql -u root -p < database/schema.mysql.sql
-- or paste into phpMyAdmin -> Import.
--
-- Conventions (same as the SQLite schema):
--   * Money is INTEGER centavos (P350.00 -> 35000) — never FLOAT.
--   * Timestamps are DATETIME holding UTC.
--   * Enumerations use ENUM, mirrored by CHECK constraints in SQLite.
-- ============================================================================

CREATE DATABASE IF NOT EXISTS cics_connect
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE cics_connect;

SET FOREIGN_KEY_CHECKS = 0;

-- ---------------------------------------------------------------------------
-- People & organizations
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS organizations (
  id            INT UNSIGNED  NOT NULL AUTO_INCREMENT,
  code          VARCHAR(16)   NOT NULL,
  name          VARCHAR(120)  NOT NULL,
  description   TEXT          NOT NULL,
  category      VARCHAR(80)   NOT NULL DEFAULT 'Student Organization',
  accent_color  VARCHAR(20)   NOT NULL DEFAULT '#2563EB',
  status        ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at    DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_organizations_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS users (
  id               INT UNSIGNED  NOT NULL AUTO_INCREMENT,
  user_code        VARCHAR(16)   NOT NULL,          -- USR-0001
  student_id       VARCHAR(20)   NULL,              -- 2023-10426
  first_name       VARCHAR(80)   NOT NULL,
  last_name        VARCHAR(80)   NOT NULL,
  email            VARCHAR(160)  NOT NULL,
  password_hash    VARCHAR(255)  NOT NULL,          -- bcrypt
  role             ENUM('student','admin','super_admin') NOT NULL DEFAULT 'student',
  organization_id  INT UNSIGNED  NULL,
  status           ENUM('active','suspended') NOT NULL DEFAULT 'active',
  mobile_number    VARCHAR(30)   NULL,
  last_login_at    DATETIME      NULL,
  created_at       DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_code     (user_code),
  UNIQUE KEY uq_users_email    (email),
  UNIQUE KEY uq_users_student  (student_id),
  KEY idx_users_role   (role),
  KEY idx_users_org    (organization_id),
  KEY idx_users_status (status),
  CONSTRAINT fk_users_org FOREIGN KEY (organization_id)
    REFERENCES organizations(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS sessions (
  token       CHAR(64)     NOT NULL,                -- 32 random bytes as hex
  user_id     INT UNSIGNED NOT NULL,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at  DATETIME     NOT NULL,
  PRIMARY KEY (token),
  KEY idx_sessions_user (user_id),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id)
    REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------------
-- Merchandise
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS products (
  id               INT UNSIGNED  NOT NULL AUTO_INCREMENT,
  organization_id  INT UNSIGNED  NOT NULL,
  name             VARCHAR(160)  NOT NULL,
  slug             VARCHAR(180)  NOT NULL,
  description      TEXT          NOT NULL,
  category         VARCHAR(80)   NOT NULL DEFAULT 'Apparel',
  base_price       INT UNSIGNED  NOT NULL DEFAULT 0,   -- centavos
  image_url        VARCHAR(255)  NOT NULL DEFAULT '',
  status           ENUM('active','archived') NOT NULL DEFAULT 'active',
  created_at       DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_products_slug (slug),
  KEY idx_products_org      (organization_id),
  KEY idx_products_category (category),
  KEY idx_products_status   (status),
  CONSTRAINT fk_products_org FOREIGN KEY (organization_id)
    REFERENCES organizations(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS product_variants (
  id                  INT UNSIGNED NOT NULL AUTO_INCREMENT,
  product_id          INT UNSIGNED NOT NULL,
  size                VARCHAR(40)  NOT NULL DEFAULT 'One Size',
  color               VARCHAR(40)  NOT NULL DEFAULT 'Default',
  sku                 VARCHAR(80)  NOT NULL,
  stock_qty           INT          NOT NULL DEFAULT 0,
  low_stock_threshold INT          NOT NULL DEFAULT 10,
  PRIMARY KEY (id),
  UNIQUE KEY uq_variants_sku (sku),
  KEY idx_variants_product (product_id),
  CONSTRAINT fk_variants_product FOREIGN KEY (product_id)
    REFERENCES products(id) ON DELETE CASCADE,
  CONSTRAINT chk_variants_stock CHECK (stock_qty >= 0),
  CONSTRAINT chk_variants_low   CHECK (low_stock_threshold >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS product_images (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  product_id  INT UNSIGNED NOT NULL,
  image_url   VARCHAR(255) NOT NULL,
  sort_order  INT          NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY idx_images_product (product_id),
  CONSTRAINT fk_images_product FOREIGN KEY (product_id)
    REFERENCES products(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------------
-- Ordering
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pickup_locations (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name        VARCHAR(120) NOT NULL,
  building    VARCHAR(120) NOT NULL DEFAULT '',
  room        VARCHAR(60)  NOT NULL DEFAULT '',
  open_hours  VARCHAR(120) NOT NULL DEFAULT '',
  status      ENUM('active','inactive') NOT NULL DEFAULT 'active',
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS cart_items (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id     INT UNSIGNED NOT NULL,
  variant_id  INT UNSIGNED NOT NULL,
  quantity    INT          NOT NULL,
  added_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_cart_user_variant (user_id, variant_id),
  KEY idx_cart_user (user_id),
  CONSTRAINT fk_cart_user    FOREIGN KEY (user_id)    REFERENCES users(id)            ON DELETE CASCADE,
  CONSTRAINT fk_cart_variant FOREIGN KEY (variant_id) REFERENCES product_variants(id) ON DELETE CASCADE,
  CONSTRAINT chk_cart_qty CHECK (quantity > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS orders (
  id                  INT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_code          VARCHAR(20)  NOT NULL,        -- CC-1024
  user_id             INT UNSIGNED NOT NULL,
  organization_id     INT UNSIGNED NOT NULL,
  pickup_location_id  INT UNSIGNED NOT NULL,
  status              ENUM('processing','ready_for_pickup','completed','cancelled')
                      NOT NULL DEFAULT 'processing',
  subtotal            INT UNSIGNED NOT NULL DEFAULT 0,
  discount            INT UNSIGNED NOT NULL DEFAULT 0,
  delivery_fee        INT UNSIGNED NOT NULL DEFAULT 0,
  total               INT UNSIGNED NOT NULL DEFAULT 0,
  contact_name        VARCHAR(120) NOT NULL DEFAULT '',
  contact_email       VARCHAR(160) NOT NULL DEFAULT '',
  contact_mobile      VARCHAR(30)  NOT NULL DEFAULT '',
  placed_at           DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at        DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_orders_code (order_code),
  KEY idx_orders_user   (user_id),
  KEY idx_orders_status (status),
  KEY idx_orders_org    (organization_id),
  KEY idx_orders_placed (placed_at),
  CONSTRAINT fk_orders_user     FOREIGN KEY (user_id)            REFERENCES users(id)            ON DELETE RESTRICT,
  CONSTRAINT fk_orders_org      FOREIGN KEY (organization_id)    REFERENCES organizations(id)    ON DELETE RESTRICT,
  CONSTRAINT fk_orders_pickup   FOREIGN KEY (pickup_location_id) REFERENCES pickup_locations(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS order_items (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id       INT UNSIGNED NOT NULL,
  variant_id     INT UNSIGNED NULL,
  -- Name and price are snapshotted so historical orders never mutate.
  product_name   VARCHAR(160) NOT NULL,
  variant_label  VARCHAR(120) NOT NULL DEFAULT '',
  unit_price     INT UNSIGNED NOT NULL,
  quantity       INT          NOT NULL,
  line_total     INT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  KEY idx_order_items_order (order_id),
  CONSTRAINT fk_order_items_order   FOREIGN KEY (order_id)   REFERENCES orders(id)           ON DELETE CASCADE,
  CONSTRAINT fk_order_items_variant FOREIGN KEY (variant_id) REFERENCES product_variants(id) ON DELETE SET NULL,
  CONSTRAINT chk_order_items_qty CHECK (quantity > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS order_status_history (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id    INT UNSIGNED NOT NULL,
  status      VARCHAR(30)  NOT NULL,
  note        VARCHAR(255) NOT NULL DEFAULT '',
  changed_by  INT UNSIGNED NULL,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_history_order (order_id),
  CONSTRAINT fk_history_order FOREIGN KEY (order_id)   REFERENCES orders(id) ON DELETE CASCADE,
  CONSTRAINT fk_history_user  FOREIGN KEY (changed_by) REFERENCES users(id)  ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS notifications (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id     INT UNSIGNED NOT NULL,
  type        VARCHAR(30)  NOT NULL DEFAULT 'info',
  title       VARCHAR(160) NOT NULL,
  message     VARCHAR(500) NOT NULL DEFAULT '',
  link_url    VARCHAR(255) NULL,
  is_read     TINYINT(1)   NOT NULL DEFAULT 0,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_notifications_user (user_id, is_read),
  CONSTRAINT fk_notifications_user FOREIGN KEY (user_id)
    REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT chk_notifications_read CHECK (is_read IN (0,1))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------------
-- Network (data is simulated sample data — see README)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS vlans (
  id        INT UNSIGNED NOT NULL AUTO_INCREMENT,
  vlan_id   INT          NOT NULL,                 -- 10, 20, 30, 40
  name      VARCHAR(80)  NOT NULL,
  subnet    VARCHAR(40)  NOT NULL,
  location  VARCHAR(120) NOT NULL DEFAULT '',
  PRIMARY KEY (id),
  UNIQUE KEY uq_vlans_number (vlan_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS devices (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  hostname        VARCHAR(60)  NOT NULL,
  device_name     VARCHAR(120) NOT NULL,
  device_type     ENUM('router','switch','access_point','firewall','server') NOT NULL,
  model           VARCHAR(80)  NOT NULL DEFAULT '',
  serial_number   VARCHAR(80)  NOT NULL DEFAULT '',
  mac_address     VARCHAR(30)  NOT NULL DEFAULT '',
  vlan_id         INT UNSIGNED NULL,
  location        VARCHAR(120) NOT NULL DEFAULT '',
  status          ENUM('online','offline','maintenance') NOT NULL DEFAULT 'online',
  uptime_pct      DECIMAL(5,2) NOT NULL DEFAULT 100.00,
  last_checked_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_devices_hostname (hostname),
  KEY idx_devices_status (status),
  KEY idx_devices_type   (device_type),
  KEY idx_devices_vlan   (vlan_id),
  CONSTRAINT fk_devices_vlan FOREIGN KEY (vlan_id)
    REFERENCES vlans(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS device_metrics (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  device_id       INT UNSIGNED NOT NULL,
  cpu_pct         DECIMAL(5,2) NOT NULL DEFAULT 0,
  memory_pct      DECIMAL(5,2) NOT NULL DEFAULT 0,
  throughput_mbps DECIMAL(8,2) NOT NULL DEFAULT 0,
  latency_ms      DECIMAL(6,2) NOT NULL DEFAULT 0,
  recorded_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_metrics_device (device_id, recorded_at),
  CONSTRAINT fk_metrics_device FOREIGN KEY (device_id)
    REFERENCES devices(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS device_maintenance (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  device_id    INT UNSIGNED NOT NULL,
  activity     VARCHAR(160) NOT NULL,
  technician   VARCHAR(120) NOT NULL DEFAULT '',
  notes        TEXT         NOT NULL,
  performed_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_maintenance_device (device_id),
  CONSTRAINT fk_maintenance_device FOREIGN KEY (device_id)
    REFERENCES devices(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Self-referencing topology edges: one parent may have many children.
-- UNIQUE(child) enforces that a device has at most one uplink.
CREATE TABLE IF NOT EXISTS network_links (
  id               INT UNSIGNED NOT NULL AUTO_INCREMENT,
  parent_device_id INT UNSIGNED NOT NULL,
  child_device_id  INT UNSIGNED NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_links_child (child_device_id),
  CONSTRAINT fk_links_parent FOREIGN KEY (parent_device_id) REFERENCES devices(id) ON DELETE CASCADE,
  CONSTRAINT fk_links_child  FOREIGN KEY (child_device_id)  REFERENCES devices(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS network_incidents (
  id               INT UNSIGNED NOT NULL AUTO_INCREMENT,
  incident_code    VARCHAR(20)  NOT NULL,          -- INC-031
  title            VARCHAR(180) NOT NULL,
  description      TEXT         NOT NULL,
  device_id        INT UNSIGNED NULL,
  location         VARCHAR(120) NOT NULL DEFAULT '',
  severity         ENUM('critical','high','medium','low') NOT NULL DEFAULT 'medium',
  status           ENUM('open','acknowledged','resolved') NOT NULL DEFAULT 'open',
  assignee_id      INT UNSIGNED NULL,
  created_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  acknowledged_at  DATETIME     NULL,
  resolved_at      DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_incidents_code (incident_code),
  KEY idx_incidents_status   (status),
  KEY idx_incidents_severity (severity),
  KEY idx_incidents_device   (device_id),
  CONSTRAINT fk_incidents_device   FOREIGN KEY (device_id)   REFERENCES devices(id) ON DELETE SET NULL,
  CONSTRAINT fk_incidents_assignee FOREIGN KEY (assignee_id) REFERENCES users(id)   ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ip_addresses (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  ip_address  VARCHAR(45)  NOT NULL,
  vlan_id     INT UNSIGNED NULL,
  device_id   INT UNSIGNED NULL,
  mac_address VARCHAR(30)  NOT NULL DEFAULT '',
  location    VARCHAR(120) NOT NULL DEFAULT '',
  status      ENUM('assigned','available','reserved') NOT NULL DEFAULT 'available',
  PRIMARY KEY (id),
  UNIQUE KEY uq_ip_address (ip_address),
  KEY idx_ip_status (status),
  KEY idx_ip_vlan   (vlan_id),
  CONSTRAINT fk_ip_vlan   FOREIGN KEY (vlan_id)   REFERENCES vlans(id)   ON DELETE SET NULL,
  CONSTRAINT fk_ip_device FOREIGN KEY (device_id) REFERENCES devices(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------------
-- Audit trail (who changed what, when) — admin accountability
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS activity_logs (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id     INT UNSIGNED NULL,
  action      VARCHAR(60)  NOT NULL,
  entity      VARCHAR(60)  NOT NULL,
  entity_id   INT UNSIGNED NULL,
  meta_json   JSON         NULL,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_logs_created (created_at),
  CONSTRAINT fk_logs_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

SET FOREIGN_KEY_CHECKS = 1;

-- ============================================================================
-- Sample data lives in database/seed.js so passwords are bcrypt-hashed by the
-- application rather than stored as plaintext in SQL. To load sample data into
-- MySQL, run the Node seeder against a MySQL driver, or import a dump produced
-- from the SQLite build. See README.md -> "Database".
-- ============================================================================
