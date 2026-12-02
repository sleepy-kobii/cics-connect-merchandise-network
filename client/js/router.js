import { auth, api } from './api.js';

/*
 * Minimal history-API router.
 *
 * Security note: these guards are a UX convenience only. Every route's data is
 * fetched from endpoints that enforce the same rules server-side, so bypassing
 * the client cannot expose admin data.
 */

const routes = [];
let outlet = null;
let currentCleanup = null;

export function route(pattern, handler, options = {}) {
  const keys = [];
  const regex = new RegExp(
    `^${pattern
      .replace(/\/$/, '')
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/:(\w+)/g, (_, key) => { keys.push(key); return '([^/]+)'; })}/?$`,
  );
  routes.push({ regex, keys, handler, ...options });
}

export function navigate(path, { replace = false } = {}) {
  if (replace) history.replaceState(null, '', path);
  else history.pushState(null, '', path);
  render();
}

export function initRouter(outletEl) {
  outlet = outletEl;
  window.addEventListener('popstate', render);

  document.addEventListener('click', (event) => {
    const link = event.target.closest('a[data-link]');
    if (!link) return;
    // Let modified clicks (new tab, download) behave normally.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    navigate(link.getAttribute('href'));
  });

  render();
}


async function render() {
  const path = location.pathname.replace(/\/$/, '') || '/';

  if (currentCleanup) { currentCleanup(); currentCleanup = null; }
  outlet.innerHTML = '';

  const match = routes
    .map((r) => ({ r, m: path.match(r.regex) }))
    .find(({ m }) => m);

  if (!match) {
    navigate('/', { replace: true });
    return;
  }

  const { r, m } = match;
  const params = Object.fromEntries(r.keys.map((key, i) => [key, decodeURIComponent(m[i + 1])]));

  // Route guards
  if (r.requiresAuth && !auth.token) {
    navigate(`/login?next=${encodeURIComponent(path)}`, { replace: true });
    return;
  }
  // Client-side guards are UX only; the server enforces every permission.
  if (r.requiresSuperAdmin && auth.user?.role !== 'super_admin') {
    navigate('/', { replace: true });
    return;
  }
  if (r.requiresAdmin && !['admin', 'super_admin'].includes(auth.user?.role)) {
    navigate('/', { replace: true });
    return;
  }
  if (r.guestOnly && auth.token) {
    navigate(auth.user?.role === 'student' ? '/' : '/admin', { replace: true });
    return;
  }
  // Accounts created or reset by an administrator carry a temporary password
  // until the owner changes it; every other page is held back until then.
  if (auth.user?.mustChangePassword && r.requiresAuth && path !== '/change-password') {
    navigate(`/change-password?next=${encodeURIComponent(path + location.search)}`, { replace: true });
    return;
  }

  window.scrollTo(0, 0);
  try {
    const cleanup = await r.handler({ params, outlet, path });
    if (typeof cleanup === 'function') currentCleanup = cleanup;
  } catch (err) {
    console.error('Route render failed:', err);
    outlet.innerHTML = `<div class="container" style="padding:48px 24px">
      <div class="alert alert--error">Something went wrong loading this page: ${err.message}</div>
      <a class="btn btn--ghost" href="/" data-link>Back to home</a></div>`;
  }
  document.title = r.title ? `${r.title} · CICS Connect` : 'CICS Connect';
}

/** Refreshes the cached user (role changes take effect on next navigation). */
export async function refreshSession() {
  if (!auth.token) return null;
  try {
    const user = await api.get('/auth/me');
    auth.setUser(user);
    return user;
  } catch {
    return null;
  }
}
