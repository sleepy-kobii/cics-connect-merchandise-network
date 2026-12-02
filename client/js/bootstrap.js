import { route, initRouter, refreshSession } from './router.js';
import { auth } from './api.js';

import { loginPage, setupPage, registerPage, forgotPasswordPage, accountPage } from './pages/auth.js';
import { changePasswordPage } from './pages/change-password.js';
import { homePage } from './pages/home.js';
import { catalogPage } from './pages/catalog.js';
import { productPage } from './pages/product.js';
import { cartPage } from './pages/cart.js';
import { orderListPage, orderTrackingPage } from './pages/orders.js';
import { organizationsPage } from './pages/organizations.js';

import { adminDashboardPage } from './pages/admin/dashboard.js';
import { adminMerchandisePage, adminInventoryPage } from './pages/admin/merchandise.js';
import { adminOrdersPage } from './pages/admin/orders.js';
import { adminPickupPage } from './pages/admin/pickup.js';
import { adminOrganizationsPage } from './pages/admin/organizations.js';
import { adminUsersPage } from './pages/admin/users.js';
import { adminReportsPage } from './pages/admin/reports.js';
import { adminSettingsPage } from './pages/admin/settings.js';
import { adminMonitoringPage } from './pages/admin/monitoring.js';
import { adminDevicesPage } from './pages/admin/devices.js';
import { adminDeviceDetailPage } from './pages/admin/deviceDetail.js';
import { adminIpAddressesPage } from './pages/admin/ipAddresses.js';
import { adminTopologyPage } from './pages/admin/topology.js';
import { adminIncidentsPage } from './pages/admin/incidents.js';
import { adminVlansPage } from './pages/admin/vlans.js';
import { adminActivityPage } from './pages/admin/activity.js';

/* ------------------------------------------------------------ public/auth */
const SUPER = (path, handler, opts) => route(path, handler, { ...opts, requiresSuperAdmin: true });
route('/setup', setupPage, { guestOnly: true, title: 'Initial setup' });
route('/login', loginPage, { guestOnly: true, title: 'Sign in' });
route('/register', registerPage, { guestOnly: true, title: 'Create account' });
route('/forgot-password', forgotPasswordPage, { guestOnly: true, title: 'Reset password' });

/* ---------------------------------------------------------------- student */
route('/', homePage, { requiresAuth: true, title: 'Home' });
route('/catalog', catalogPage, { requiresAuth: true, title: 'Catalog' });
route('/product/:slug', productPage, { requiresAuth: true, title: 'Product' });
route('/cart', cartPage, { requiresAuth: true, title: 'Cart & checkout' });
route('/orders', orderListPage, { requiresAuth: true, title: 'My orders' });
route('/orders/:code', orderTrackingPage, { requiresAuth: true, title: 'Order tracking' });
route('/organizations', organizationsPage, { requiresAuth: true, title: 'Organizations' });
route('/account', accountPage, { requiresAuth: true, title: 'Account' });
route('/change-password', changePasswordPage, { requiresAuth: true, title: 'Change password' });

/* ------------------------------------------------------------------ admin */
route('/admin', adminDashboardPage, { requiresAdmin: true, title: 'Dashboard' });
route('/admin/merchandise', adminMerchandisePage, { requiresAdmin: true, title: 'Merchandise' });
route('/admin/orders', adminOrdersPage, { requiresAdmin: true, title: 'Orders' });
route('/admin/pickup', adminPickupPage, { requiresAdmin: true, title: 'Pickup locations' });
route('/admin/inventory', adminInventoryPage, { requiresAdmin: true, title: 'Inventory' });
route('/admin/organizations', adminOrganizationsPage, { requiresSuperAdmin: true, title: 'Organizations' });
route('/admin/users', adminUsersPage, { requiresSuperAdmin: true, title: 'Users' });
route('/admin/reports', adminReportsPage, { requiresAdmin: true, title: 'Reports & analytics' });
route('/admin/settings', adminSettingsPage, { requiresAdmin: true, title: 'Settings' });
SUPER('/admin/network/monitoring', adminMonitoringPage, { requiresAdmin: true, title: 'Network monitoring' });
SUPER('/admin/network/devices', adminDevicesPage, { requiresAdmin: true, title: 'Network devices' });
SUPER('/admin/network/devices/:id', adminDeviceDetailPage, { requiresAdmin: true, title: 'Device details' });
SUPER('/admin/network/ip-addresses', adminIpAddressesPage, { requiresAdmin: true, title: 'IP addresses' });
SUPER('/admin/network/topology', adminTopologyPage, { requiresAdmin: true, title: 'Network topology' });
SUPER('/admin/network/incidents', adminIncidentsPage, { requiresAdmin: true, title: 'Network incidents' });
SUPER('/admin/network/vlans', adminVlansPage, { requiresAdmin: true, title: 'VLANs' });
SUPER('/admin/activity', adminActivityPage, { requiresAdmin: true, title: 'Activity log' });

export async function initiateRouter() {
  const outlet = document.querySelector('#app');

  // Refresh the cached identity so a role change on the server is reflected
  // before the first guarded navigation happens.
  if (auth.token) {
    const user = await refreshSession();
    if (!user) auth.clear();
  }

  initRouter(outlet);
}
