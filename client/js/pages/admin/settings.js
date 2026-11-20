import { api, auth } from '../../api.js';
import { esc, iconSvg, toast } from '../../dom.js';
import { adminLayout, wireLayoutEvents, roleLabel } from '../../layouts.js';
import { navigate } from '../../router.js';

const DRIVER_LABEL = {
  postgres: 'PostgreSQL (Supabase)',
  sqlite: 'SQLite (local development)',
};

export async function adminSettingsPage({ outlet }) {
  // Never hardcode infrastructure facts: a page that says "SQLite" while the
  // deployment is on Postgres misleads whoever is on call. /api/health is public
  // and already reports the live driver.
  let health = null;
  try { health = await api.get('/health'); } catch { /* show "unknown" below */ }
  const driverLabel = DRIVER_LABEL[health?.database?.driver] ?? 'Unavailable';
  const dbReachable = health?.database?.reachable;

  outlet.innerHTML = await adminLayout(`
    <div class="page-head">
      <div class="page-head__text">
        <h1>Settings</h1>
        <p class="page-head__sub">Account security and system information for this deployment.</p>
      </div>
    </div>

    <div class="dash-grid dash-grid--even">
      <div class="card">
        <div class="card__head"><div class="card__title">Your account</div></div>
        <div class="card__body">
          <div class="info-list">
            <div class="info-row"><span class="info-row__label">Name</span>
              <span class="info-row__value">${esc(auth.user?.fullName ?? '')}</span></div>
            <div class="info-row"><span class="info-row__label">Email</span>
              <span class="info-row__value">${esc(auth.user?.email ?? '')}</span></div>
            <div class="info-row"><span class="info-row__label">Role</span>
              <span class="info-row__value">${esc(roleLabel(auth.user?.role))}</span></div>
            <div class="info-row"><span class="info-row__label">User code</span>
              <span class="info-row__value">${esc(auth.user?.userCode ?? '')}</span></div>
            <div class="info-row"><span class="info-row__label">Last login</span>
              <span class="info-row__value">${esc(auth.user?.lastLoginAt ?? '—')}</span></div>
          </div>
          <a class="btn btn--ghost btn--sm" href="/account" data-link style="margin-top:14px">
            ${iconSvg('settings')} Change password
          </a>
        </div>
      </div>

      <div class="card">
        <div class="card__head"><div class="card__title">System information</div></div>
        <div class="card__body">
          <div class="info-list">
            <div class="info-row"><span class="info-row__label">Application</span>
              <span class="info-row__value">CICS Connect 1.0</span></div>
            <div class="info-row"><span class="info-row__label">Module</span>
              <span class="info-row__value">Merchandise + Network</span></div>
            <div class="info-row"><span class="info-row__label">Database</span>
              <span class="info-row__value">${esc(driverLabel)}${
                dbReachable === false ? ' — unreachable' : ''}</span></div>
            <div class="info-row"><span class="info-row__label">Environment</span>
              <span class="info-row__value">${esc(health?.env ?? 'unknown')}</span></div>
            <div class="info-row"><span class="info-row__label">Image storage</span>
              <span class="info-row__value" id="storage-status">Checking…</span></div>
            <div class="info-row"><span class="info-row__label">Currency</span>
              <span class="info-row__value">PHP (₱)</span></div>
          </div>
          <div class="alert alert--info" style="margin-top:14px">
            ${iconSvg('shield')}<span>Passwords are hashed with bcrypt. Sessions are revoked on logout,
            and all role checks are enforced server-side.</span>
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card__head"><div class="card__title">Session</div></div>
      <div class="card__body" style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
        <p class="small muted" style="flex:1;min-width:220px;margin:0">
          Signing out ends this session on the server and clears the stored token on this browser.
        </p>
        <button class="btn btn--danger" id="settings-logout">${iconSvg('logout')} Sign out</button>
      </div>
    </div>
  `, 'Settings');
  wireLayoutEvents(outlet, { isAdmin: true });

  // Fill the storage row from the real limits endpoint (superadmin-only, but
  // this page is reachable by a regular admin too, so failure is non-fatal).
  api.get('/admin/product-images/limits')
    .then((limits) => {
      const el = outlet.querySelector('#storage-status');
      if (!el) return;
      el.textContent = limits.configured
        ? `Supabase Storage · ${limits.formats.join(', ').toUpperCase()} · max ${Math.round(limits.maxBytes / 1024 / 1024)} MB`
        : 'Not configured';
    })
    .catch(() => {
      const el = outlet.querySelector('#storage-status');
      if (el) el.textContent = 'Not configured';
    });

  outlet.querySelector('#settings-logout').addEventListener('click', async () => {
    try { await api.post('/auth/logout'); } catch { /* ignore */ }
    auth.clear();
    toast('Signed out.', 'success');
    navigate('/login');
  });
}
