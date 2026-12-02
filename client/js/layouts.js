import { auth, api } from './api.js';
import { esc, iconSvg, initials, h, fmtRelative, toast } from './dom.js';
import { navigate } from './router.js';

const STUDENT_LINKS = [
  { href: '/', label: 'Home', match: (p) => p === '/' },
  { href: '/catalog', label: 'Catalog', match: (p) => p.startsWith('/catalog') || p.startsWith('/product') },
  { href: '/orders', label: 'My Orders', match: (p) => p.startsWith('/orders') },
  { href: '/organizations', label: 'Organizations', match: (p) => p.startsWith('/organizations') },
];

const ADMIN_LINKS = [
  { href: '/admin', label: 'Dashboard', icon: 'grid', match: (p) => p === '/admin' },
  { href: '/admin/merchandise', label: 'Merchandise', icon: 'tag', match: (p) => p.startsWith('/admin/merchandise') },
  { href: '/admin/orders', label: 'Orders', icon: 'receipt', match: (p) => p.startsWith('/admin/orders') },
  { href: '/admin/pickup', label: 'Pickup locations', icon: 'pin', match: (p) => p.startsWith('/admin/pickup') },
  { href: '/admin/inventory', label: 'Inventory', icon: 'box', match: (p) => p.startsWith('/admin/inventory') },
  { href: '/admin/organizations', label: 'Organizations', icon: 'org', superOnly: true, match: (p) => p.startsWith('/admin/organizations') },
  { href: '/admin/network/monitoring', superOnly: true, label: 'Network Monitoring', icon: 'activity', match: (p) => p === '/admin/network/monitoring' },
  { href: '/admin/network/devices', superOnly: true, label: 'Network Devices', icon: 'router', match: (p) => p.startsWith('/admin/network/devices') },
  { href: '/admin/network/ip-addresses', superOnly: true, label: 'IP Addresses', icon: 'globe', match: (p) => p.startsWith('/admin/network/ip-addresses') },
  { href: '/admin/network/vlans', superOnly: true, label: 'VLANs', icon: 'network', match: (p) => p.startsWith('/admin/network/vlans') },
  { href: '/admin/network/topology', superOnly: true, label: 'Network Topology', icon: 'network', match: (p) => p.startsWith('/admin/network/topology') },
  { href: '/admin/network/incidents', superOnly: true, label: 'Network Incidents', icon: 'alert', match: (p) => p.startsWith('/admin/network/incidents'), badge: true },
  { href: '/admin/reports', label: 'Reports & Analytics', icon: 'chart', match: (p) => p.startsWith('/admin/reports') },
  { href: '/admin/users', label: 'Users', icon: 'users', match: (p) => p.startsWith('/admin/users'), superOnly: true },
  { href: '/admin/activity', label: 'Activity log', icon: 'clock', match: (p) => p.startsWith('/admin/activity'), superOnly: true },
  { href: '/admin/settings', label: 'Settings', icon: 'settings', match: (p) => p.startsWith('/admin/settings') },
];

export function brandMarkup(inverse = false) {
  return `<a class="brand ${inverse ? 'brand--inverse' : ''}" href="/" data-link>
    <span class="brand__mark">CC</span>
    <span class="brand__text">
      <span class="brand__name">CICS Connect</span>
      <span class="brand__tag">Merchandise + Network</span>
    </span>
  </a>`;
}

/* --------------------------------------------------------------- student */
export function studentLayout(contentMarkup) {
  const user = auth.user;
  const path = location.pathname.replace(/\/$/, '') || '/';

  return `
  <div class="app-shell">
    <header class="topnav">
      <div class="topnav__inner">
        ${brandMarkup()}
        <nav class="topnav__links">
          ${STUDENT_LINKS.map((l) => `<a class="topnav__link ${l.match(path) ? 'is-active' : ''}"
            href="${l.href}" data-link>${l.label}</a>`).join('')}
        </nav>
        <div class="topnav__actions">
          <a class="icon-btn" href="/catalog" data-link aria-label="Search merchandise">
            ${iconSvg('search')}
          </a>
          <div class="dropdown" id="notif-dropdown">
            <button class="icon-btn" id="notif-toggle" aria-label="Notifications" aria-haspopup="true">
              ${iconSvg('bell')}
              <span class="icon-btn__badge hidden" id="notif-badge">0</span>
            </button>
          </div>
          <a class="icon-btn" href="/cart" data-link aria-label="Shopping cart" id="cart-link">
            ${iconSvg('cart')}
            <span class="icon-btn__badge hidden" id="cart-badge">0</span>
          </a>
          <div class="dropdown" id="user-dropdown">
            <button class="user-chip" id="user-toggle" aria-haspopup="true"
              style="background:none;border:0;padding:0;text-align:left">
              <span class="avatar">${esc(initials(user?.fullName))}</span>
              <span>
                <span class="user-chip__name">${esc(user?.fullName ?? 'Guest')}</span>
                <span class="user-chip__role">${esc(roleLabel(user?.role))}</span>
              </span>
            </button>
          </div>
        </div>
      </div>
    </header>
    <main id="page">${contentMarkup}</main>
    <footer class="footer">
      <div class="footer__inner">
        <span>© ${new Date().getFullYear()} CICS Connect — College of Information and Computing Sciences</span>
        <span>Merchandise ordering and network management · IT 314 Final Project</span>
      </div>
    </footer>
  </div>`;
}

/* ----------------------------------------------------------------- admin */
export async function adminLayout(contentMarkup, activeTitle = '') {
  const user = auth.user;

  // Live incident badge from the real backend, not a hardcoded number.
  let openIncidents = 0;
  try {
    const summary = await api.get('/admin/network/summary');
    openIncidents = summary.openIncidents ?? 0;
  } catch { /* badge is non-critical */ }

  // Network management and account administration are superadmin-only.
  const links = ADMIN_LINKS.filter((l) => !l.superOnly || user?.role === 'super_admin');

  return `
  <div class="admin-shell">
    <aside class="sidebar" id="sidebar">
      <div class="sidebar__head">
        ${brandMarkup(true)}
        <div class="sidebar__workspace">
          <div class="sidebar__workspace-label">Workspace</div>
          <div class="sidebar__workspace-name">CICS Operations</div>
        </div>
      </div>
      <nav class="sidebar__nav">
        ${links.map((l) => `
          <a class="sidebar__link ${l.match(location.pathname.replace(/\/$/, '') || '/') ? 'is-active' : ''}"
             href="${l.href}" data-link>
            ${iconSvg(l.icon, 'sidebar__icon')}
            <span>${l.label}</span>
            ${l.badge && openIncidents > 0 ? `<span class="sidebar__badge">${openIncidents}</span>` : ''}
          </a>`).join('')}
      </nav>
      <div class="sidebar__foot">
        <a class="sidebar__link" href="/catalog" data-link title="Open the storefront (catalog and cart)">
          ${iconSvg('store', 'sidebar__icon')}
          <span>Storefront</span>
        </a>
        <a class="sidebar__link" href="/orders" data-link title="Orders placed by this account">
          ${iconSvg('receipt', 'sidebar__icon')}
          <span>My Orders</span>
        </a>
        <a class="sidebar__link" href="/account" data-link title="Profile and password">
          ${iconSvg('users', 'sidebar__icon')}
          <span>Account</span>
        </a>
        <div class="sidebar__user">
          <span class="avatar">${esc(initials(user?.fullName))}</span>
          <span style="min-width:0">
            <span class="sidebar__user-name" style="display:block">${esc(user?.fullName ?? '')}</span>
            <span class="sidebar__user-role">${esc(roleLabel(user?.role))}</span>
          </span>
          <button class="link-btn" id="logout-btn" title="Sign out"
            style="margin-left:auto;color:rgba(255,255,255,0.55)">${iconSvg('logout')}</button>
        </div>
      </div>
    </aside>
    <div class="sidebar-backdrop" id="sidebar-backdrop"></div>
    <div class="admin-main">
      <div class="admin-topbar">
        <button class="icon-btn mobile-only" id="sidebar-toggle" aria-label="Open navigation">${iconSvg('menu')}</button>
        <div>
          <div class="tiny muted" style="letter-spacing:.06em;text-transform:uppercase">CICS Connect</div>
          <div class="admin-topbar__title strong" style="color:var(--text-900)">${esc(activeTitle)}</div>
        </div>
        <div class="admin-topbar__spacer"></div>
        <div class="dropdown" id="user-dropdown">
          <button class="user-chip" id="user-toggle" aria-haspopup="true"
            style="background:none;border:0;padding:0;text-align:left">
            <span class="avatar">${esc(initials(user?.fullName))}</span>
            <span>
              <span class="user-chip__name">${esc(user?.fullName ?? '')}</span>
              <span class="user-chip__role">${esc(roleLabel(user?.role))}</span>
            </span>
          </button>
        </div>
      </div>
      <div class="admin-body">${contentMarkup}</div>
    </div>
  </div>`;
}

export function roleLabel(role) {
  return { student: 'Student', admin: 'CICS Admin', super_admin: 'Super Admin' }[role] ?? 'User';
}

/* --------------------------------------------------- shared interactions */
let documentListenersWired = false;

export function wireLayoutEvents(root, { isAdmin = false } = {}) {
  // User menu
  const userToggle = root.querySelector('#user-toggle');
  const userDropdown = root.querySelector('#user-dropdown');
  if (userToggle && userDropdown) {
    userToggle.addEventListener('click', (event) => {
      event.stopPropagation();
      const existing = userDropdown.querySelector('.dropdown__menu');
      if (existing) { existing.remove(); return; }
      closeAllMenus();
      openUserMenu(userDropdown, isAdmin);
    });
  }

  // Notification menu (student only)
  const notifToggle = root.querySelector('#notif-toggle');
  const notifDropdown = root.querySelector('#notif-dropdown');
  if (notifToggle && notifDropdown) {
    notifToggle.addEventListener('click', (event) => {
      event.stopPropagation();
      const existing = notifDropdown.querySelector('.dropdown__menu');
      if (existing) { existing.remove(); return; }
      openNotifications(notifDropdown);
    });
  }

  // Close on any outside click. These document-level listeners are registered
  // ONCE per page load, not on every render: `wireLayoutEvents` runs each time a
  // page renders, and re-adding anonymous document listeners there leaked one
  // click handler and one keydown handler per navigation.
  if (!documentListenersWired) {
    documentListenersWired = true;
    document.addEventListener('click', (event) => {
      if (event.target.closest('.dropdown__menu')) return;
      closeAllMenus();
    });
    // Escape closes an open menu and returns focus to the button that opened it,
    // so a keyboard user is never stranded in a panel that has visually gone
    // away. Outside-click alone left Escape doing nothing here.
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      const menu = document.querySelector('.dropdown__menu');
      if (!menu) return;
      const opener = menu.closest('.dropdown')?.querySelector('[aria-haspopup="true"]');
      closeAllMenus();
      opener?.focus();
    });
  }
  root.addEventListener('click', (event) => {
    if (!event.target.closest('.dropdown')) closeAllMenus();
  });

  // Logout
  root.querySelector('#logout-btn')?.addEventListener('click', logout);

  // Mobile sidebar
  const sidebar = root.querySelector('#sidebar');
  const toggle = root.querySelector('#sidebar-toggle');
  const backdrop = root.querySelector('#sidebar-backdrop');
  const closeSidebar = () => {
    sidebar?.classList.remove('is-open');
    backdrop?.classList.remove('is-open');
  };
  toggle?.addEventListener('click', () => {
    sidebar?.classList.toggle('is-open');
    backdrop?.classList.toggle('is-open');
  });
  backdrop?.addEventListener('click', closeSidebar);
  root.querySelectorAll('.sidebar__link').forEach((link) => link.addEventListener('click', closeSidebar));

  if (!isAdmin) refreshCartBadge(root);
  if (!isAdmin) refreshNotificationBadge(root);
}

function closeAllMenus() {
  document.querySelectorAll('.dropdown__menu').forEach((menu) => menu.remove());
}

function openUserMenu(dropdown, isAdmin) {
  // Staff keep a path back to the storefront from EITHER shell: the admin
  // console menu offers Storefront + My Orders, and the storefront menu offers
  // Admin Console. Neither side permanently replaces the other.
  const isStaff = ['admin', 'super_admin'].includes(auth.user?.role);
  const menu = h(`<div class="dropdown__menu">
    <div class="dropdown__head">${esc(auth.user?.email ?? '')}</div>
    ${isAdmin
      ? (isStaff ? '<a class="dropdown__item" href="/" data-link>Storefront</a>' : '')
        + '<a class="dropdown__item" href="/orders" data-link>My Orders</a>'
        + '<a class="dropdown__item" href="/admin/settings" data-link>Settings</a>'
      : '<a class="dropdown__item" href="/orders" data-link>My Orders</a>'
        + (isStaff ? '<a class="dropdown__item" href="/admin" data-link>Admin Console</a>' : '')}
    <a class="dropdown__item" href="/account" data-link>Account & password</a>
    <button class="dropdown__item" id="menu-logout" style="color:var(--red-600)">Sign out</button>
  </div>`);
  menu.querySelector('#menu-logout').addEventListener('click', logout);
  dropdown.appendChild(menu);
}

async function openNotifications(dropdown) {
  // The panel is its own fixed-size surface: a header that stays put and a
  // scrolling list underneath. Without the inner scroll container the menu grew
  // to twenty items (~1600px) and `overflow: hidden` silently cut off the rest.
  const menu = h(`<div class="dropdown__menu dropdown__menu--notif">
    <div class="notif-panel__head">
      <span class="dropdown__head" style="border:0;padding:0">Notifications</span>
    </div>
    <div class="notif-panel__body"><div class="dropdown__empty">Loading…</div></div>
  </div>`);
  dropdown.appendChild(menu);

  const body = menu.querySelector('.notif-panel__body');
  const head = menu.querySelector('.notif-panel__head');

  try {
    const { data, meta } = await api.get('/notifications');
    head.innerHTML = `
      <span class="dropdown__head" style="border:0;padding:0">Notifications${
        meta?.unread ? ` <span class="notif-panel__count">${meta.unread} new</span>` : ''}</span>
      ${meta?.unread ? '<button class="notif-panel__action" data-mark-all>Mark all read</button>' : ''}`;

    if (!data.length) {
      body.innerHTML = `<div class="notif-panel__empty">
        <span class="notif-panel__empty-icon">${iconSvg('bell')}</span>
        <strong>You're all caught up</strong>
        <span>Order updates and announcements will appear here.</span>
      </div>`;
      return;
    }

    body.innerHTML = data.map((n) => `
      <a class="notif-item ${n.isRead ? '' : 'notif-item--unread'}" href="${esc(n.linkUrl ?? '/orders')}"
         data-link data-notif-id="${n.id}">
        <span class="notif-item__dot" aria-hidden="true"></span>
        <span class="notif-item__content">
          <span class="notif-item__title">${esc(n.title)}</span>
          <span class="notif-item__msg">${esc(n.message)}</span>
          <span class="notif-item__time">${fmtRelative(n.createdAt)}</span>
        </span>
      </a>`).join('');

    body.querySelectorAll('[data-notif-id]').forEach((item) => {
      item.addEventListener('click', () => {
        api.patch(`/notifications/${item.dataset.notifId}/read`).catch(() => {});
        item.classList.remove('notif-item--unread');
        refreshNotificationBadge(document);
      });
    });

    menu.querySelector('[data-mark-all]')?.addEventListener('click', async (event) => {
      event.preventDefault();
      // The document-level closeAllMenus listener tears this menu out of the
      // DOM, so the handler has to read every node it needs *before* awaiting.
      event.stopPropagation();
      const unread = [...body.querySelectorAll('.notif-item--unread')];
      const ids = unread.map((item) => item.dataset.notifId);
      const button = event.currentTarget;
      button.disabled = true;
      // Fire the requests together, then reflect the result in the DOM.
      await Promise.all(ids.map((id) => api.patch(`/notifications/${id}/read`).catch(() => {})));
      unread.forEach((item) => item.classList.remove('notif-item--unread'));
      button.remove();
      menu.querySelector('.notif-panel__count')?.remove();
      refreshNotificationBadge(document);
      toast('All notifications marked as read.', 'success');
    });
  } catch {
    body.innerHTML = '<div class="notif-panel__empty"><strong>Could not load notifications.</strong><span>Check your connection and try again.</span></div>';
  }
}

async function refreshNotificationBadge(root = document) {
  try {
    const { meta } = await api.get('/notifications');
    const badge = root.querySelector('#notif-badge');
    if (!badge) return;
    const unread = Number(meta?.unread ?? 0);
    // Zero unread must *hide* the badge; only updating it when non-zero left a
    // stale count sitting on the bell after "Mark all read".
    if (unread > 0) {
      badge.textContent = unread;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  } catch { /* silent */ }
}

export async function refreshCartBadge(root = document) {
  try {
    const cart = await api.get('/cart');
    const badge = root.querySelector('#cart-badge');
    if (!badge) return;
    if (cart.itemCount > 0) {
      badge.textContent = cart.itemCount;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  } catch { /* silent */ }
}

export async function logout() {
  try { await api.post('/auth/logout'); } catch { /* ignore */ }
  auth.clear();
  toast('Signed out.', 'success');
  navigate('/login');
}
