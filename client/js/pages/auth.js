import { api, auth } from '../api.js';
import { esc, iconSvg, toast } from '../dom.js';
import { navigate } from '../router.js';
import { studentLayout, adminLayout, wireLayoutEvents, roleLabel } from '../layouts.js';

const ORGS = ['INTESS', 'ACCESS', 'JPCS', 'SC'];

function authShell(formMarkup, { title, subtitle }) {
  return `
  <div class="auth-shell">
    <aside class="auth-aside">
      <div class="brand brand--inverse">
        <span class="brand__mark">CC</span>
        <span class="brand__text">
          <span class="brand__name">CICS Connect</span>
          <span class="brand__tag">Merchandise + Network</span>
        </span>
      </div>
      <div class="auth-aside__mid">
        <span class="auth-aside__eyebrow">● One platform for CICS</span>
        <h1>One connected campus.<br>Every order, device,<br>and decision.</h1>
        <p class="auth-aside__sub">One platform for CICS merchandise ordering and network management.</p>
        <div class="auth-aside__orgs">
          ${ORGS.map((o) => `<span class="auth-aside__org">${o}</span>`).join('')}
        </div>
      </div>
      <div class="auth-aside__foot">Secure access · Developed for the IT 314 Final Project</div>
    </aside>
    <main class="auth-main">
      <div class="auth-card">
        <h2>${esc(title)}</h2>
        <p class="auth-card__sub">${esc(subtitle)}</p>
        ${formMarkup}
      </div>
    </main>
  </div>`;
}

function fieldError(fields, key) {
  return fields?.[key] ? `<span class="field__error">${esc(fields[key])}</span>` : '';
}

export function loginPage({ outlet }) {
  outlet.innerHTML = authShell(`
    <div class="role-switch" data-role-switch role="tablist" aria-label="Account type">
      <span class="role-switch__thumb" data-role-thumb aria-hidden="true"></span>
      <button type="button" class="role-switch__option" data-role-tab="super_admin" role="tab"
              aria-selected="false" tabindex="-1">
        ${iconSvg('shield', '', 14)}<span>Superadmin</span>
      </button>
      <button type="button" class="role-switch__option" data-role-tab="admin" role="tab"
              aria-selected="false" tabindex="-1">
        ${iconSvg('building', '', 14)}<span>Admin</span>
      </button>
      <button type="button" class="role-switch__option is-active" data-role-tab="student" role="tab"
              aria-selected="true" tabindex="0">
        ${iconSvg('graduation', '', 14)}<span>Student</span>
      </button>
    </div>
    <p class="role-tabs__hint" data-role-hint>Sign in with your CICS student account.</p>

    <form id="login-form" novalidate>
      <div class="field">
        <label class="field__label" for="identifier" data-identifier-label>Email or Student ID</label>
        <input class="input" id="identifier" name="identifier" type="text" autocomplete="username"
               placeholder="you@cics.edu.ph or 2023-00000" required />
        <span class="field__error hidden" data-error="identifier"></span>
      </div>
      <div class="field">
        <label class="field__label" for="password">Password</label>
        <div style="position:relative">
          <input class="input" id="password" name="password" type="password"
                 autocomplete="current-password" placeholder="••••••••" required style="padding-right:44px" />
          <button type="button" id="toggle-password" aria-label="Show password"
            style="position:absolute;right:6px;top:50%;transform:translateY(-50%);background:none;border:0;padding:6px;color:var(--text-400)">
            ${iconSvg('eye')}
          </button>
        </div>
        <span class="field__error hidden" data-error="password"></span>
      </div>
      <div class="auth-remember">
        <label class="checkbox"><input type="checkbox" name="remember" checked /> Remember me</label>
        <a href="/forgot-password" data-link style="font-size:12px;font-weight:600">Forgot password?</a>
      </div>
      <div id="login-alert"></div>
      <button class="btn btn--primary btn--block" type="submit" id="login-submit">Log in</button>
      <p class="auth-card__foot" id="register-foot">New to CICS Connect? <a href="/register" data-link>Create a student account</a></p>
      <p class="auth-card__legal">Secure access · By signing in you agree to the CICS acceptable use policy.</p>
    </form>
  `, {
    title: 'Welcome back',
    subtitle: 'Sign in to CICS Connect.',
  });

  const form = outlet.querySelector('#login-form');
  const alertBox = outlet.querySelector('#login-alert');
  const hint = outlet.querySelector('[data-role-hint]');
  const identifierLabel = outlet.querySelector('[data-identifier-label]');
  const registerFoot = outlet.querySelector('#register-foot');

  // The selected tab is the *expected* account type. It is sent to the server
  // as `expectedRole`, and the server — not this page — rejects a credentials /
  // portal mismatch with 403 ROLE_MISMATCH, so a direct API call cannot bypass
  // the separation by skipping the UI.
  // Login descriptions, exactly as specified.
  const ROLE_COPY = {
    super_admin: {
      hint: 'Sign in to the system administration portal.',
      label: 'Superadmin email',
      placeholder: 'owner@cics.edu.ph',
      showRegister: false,
    },
    admin: {
      hint: 'Sign in to the merchandise management portal.',
      label: 'Admin email',
      placeholder: 'name@cics.edu.ph',
      showRegister: false,
    },
    student: {
      hint: 'Sign in with your CICS student account.',
      label: 'Email or Student ID',
      placeholder: 'you@cics.edu.ph or 2023-00000',
      showRegister: true,
    },
  };

  // ---- Role segmented control -------------------------------------------
  // Selecting a portal determines the expected account role (student / admin /
  // super_admin). The tab also changes the wording; access is enforced server-side.
  const switchEl = outlet.querySelector('[data-role-switch]');
  const thumb = outlet.querySelector('[data-role-thumb]');
  const tabs = [...outlet.querySelectorAll('[data-role-tab]')];
  let activeRole = 'student';

  // The active thumb is positioned from the measured geometry of the selected
  // option, so it stays exact at any width and with any label length. CSS
  // transitions it; we only supply the numbers.
  function moveThumb(tab) {
    if (!tab || !thumb) return;
    // Measure against the padding box. The thumb is positioned inside the
    // border, so using the border box shifts it 1px left of the cell centre and
    // makes the insets read 6/4 instead of 6/6.
    const inner = switchEl.getBoundingClientRect();
    const border = switchEl.clientLeft || 0;
    const trackLeft = inner.left + border;
    const trackWidth = inner.width - border * 2;

    const box = tab.getBoundingClientRect();
    // 0 while the card is still laying out (display:none, fonts loading).
    if (!box.width) return;
    // The reference pill sits inset inside its cell rather than filling it:
    // ~6% of the track width each side, floored so it keeps its shape.
    const inset = Math.min(5, Math.max(2, trackWidth * 0.06));
    thumb.style.width = `${box.width - inset * 2}px`;
    thumb.style.transform = `translateX(${box.left - trackLeft + inset}px)`;
    thumb.style.opacity = '1';
  }

  function selectRole(role, { focus = false } = {}) {
    const tab = tabs.find((t) => t.dataset.roleTab === role);
    if (!tab) return;
    activeRole = role;
    tabs.forEach((t) => {
      const on = t === tab;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-selected', String(on));
      // Roving tabindex: one stop in the tab order, arrows move within.
      t.tabIndex = on ? 0 : -1;
    });
    moveThumb(tab);
    if (focus) tab.focus();

    const copy = ROLE_COPY[role];
    hint.textContent = copy.hint;
    identifierLabel.textContent = copy.label;
    outlet.querySelector('#identifier').placeholder = copy.placeholder;
    registerFoot.classList.toggle('hidden', !copy.showRegister);
    alertBox.innerHTML = '';
  }

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => selectRole(tab.dataset.roleTab));
  });

  // Arrow keys move between options, Home/End jump to the ends — the keyboard
  // behaviour a tablist is expected to have.
  switchEl.addEventListener('keydown', (event) => {
    const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const current = tabs.findIndex((t) => t.dataset.roleTab === activeRole);
    let next = current;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (current - 1 + tabs.length) % tabs.length;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (current + 1) % tabs.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = tabs.length - 1;
    selectRole(tabs[next].dataset.roleTab, { focus: true });
  });

  // Position once laid out, and re-measure when the card changes width or the
  // webfont finishes loading (either moves the labels and shifts the thumb).
  const initialTab = tabs.find((t) => t.dataset.roleTab === activeRole);
  requestAnimationFrame(() => moveThumb(initialTab));
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => moveThumb(tabs.find((t) => t.dataset.roleTab === activeRole)))
      .observe(switchEl);
  }
  if (document.fonts?.ready) {
    document.fonts.ready.then(() => moveThumb(tabs.find((t) => t.dataset.roleTab === activeRole)));
  }

  outlet.querySelector('#toggle-password').addEventListener('click', (event) => {
    const input = outlet.querySelector('#password');
    input.type = input.type === 'password' ? 'text' : 'password';
    event.currentTarget.setAttribute('aria-label', input.type === 'password' ? 'Show password' : 'Hide password');
  });

  // If the deployment has no super admin yet, point the owner at /setup.
  api.get('/setup/status').then((status) => {
    if (!status.allowed) return;
    alertBox.innerHTML = `
      <div class="alert alert--info" style="margin-bottom:14px">
        ${iconSvg('alert')}
        <span>This deployment has no administrator yet.
          <a href="/setup" data-link style="font-weight:700;text-decoration:underline">Complete initial setup</a>.</span>
      </div>`;
  }).catch(() => { /* status is advisory; never block login on it */ });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    alertBox.innerHTML = '';
    const submit = outlet.querySelector('#login-submit');
    submit.disabled = true;
    submit.textContent = 'Signing in…';

    try {
      const result = await api.post('/auth/login', {
        identifier: form.identifier.value.trim(),
        password: form.password.value,
        expectedRole: activeRole,
      });

      // The server has already verified that the account's role matches the
      // selected portal (otherwise this line was never reached), so the role
      // below is authoritative and the redirect follows it.
      auth.token = result.token;
      auth.setUser(result.user);
      toast(`Welcome back, ${result.user.firstName}!`, 'success');

      const next = new URLSearchParams(location.search).get('next');
      const home = ['admin', 'super_admin'].includes(result.user.role) ? '/admin' : '/';
      // A temporary password (account created or reset by an administrator)
      // must be replaced before anything else; the router enforces this too.
      if (result.user.mustChangePassword) navigate(`/change-password?next=${encodeURIComponent(next || home)}`);
      else if (next) navigate(next);
      else navigate(home);
    } catch (err) {
      // A role mismatch is a clear, actionable message from the server (403
      // ROLE_MISMATCH): it names the right portal for the account.
      const cls = err.code === 'ROLE_MISMATCH' ? 'alert--warn' : 'alert--error';
      alertBox.innerHTML = `<div class="alert ${cls}">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`;
      submit.disabled = false;
      submit.textContent = 'Log in';
    }
  });
}


/**
 * One-time superadmin setup.
 *
 * Reachable only while the database has no super admin — the server enforces
 * that, this page just reflects it. The setup token is typed here and sent in
 * the request body, never placed in the URL, so it does not end up in browser
 * history or server access logs.
 */
export function setupPage({ outlet }) {
  outlet.innerHTML = authShell(`
    <div id="setup-state" class="setup-state">
      <div class="spinner" aria-hidden="true"></div>
      <p>Checking deployment status…</p>
    </div>
    <form id="setup-form" class="hidden" novalidate>
      <div class="alert alert--info" style="margin-bottom:16px">
        ${iconSvg('alert')}
        <span>This creates the <strong>first and only</strong> super administrator.
          Setup is permanently disabled afterwards.</span>
      </div>

      <div class="field-row">
        <div class="field">
          <label class="field__label" for="first-name">First name</label>
          <input class="input" id="first-name" name="firstName" type="text" autocomplete="given-name" required />
          <span class="field__error hidden" data-error="firstName"></span>
        </div>
        <div class="field">
          <label class="field__label" for="last-name">Last name</label>
          <input class="input" id="last-name" name="lastName" type="text" autocomplete="family-name" required />
          <span class="field__error hidden" data-error="lastName"></span>
        </div>
      </div>

      <div class="field">
        <label class="field__label" for="setup-email">Email address</label>
        <input class="input" id="setup-email" name="email" type="email" autocomplete="email"
               readonly aria-describedby="setup-email-hint" required />
        <span class="field__hint" id="setup-email-hint">
          Fixed for the founding account and cannot be changed.
        </span>
        <span class="field__error hidden" data-error="email"></span>
      </div>

      <div class="field">
        <label class="field__label" for="setup-password">Password</label>
        <input class="input" id="setup-password" name="password" type="password"
               autocomplete="new-password" placeholder="At least 12 characters" required />
        <span class="field__hint">Minimum 12 characters. Stored as a bcrypt hash.</span>
        <span class="field__error hidden" data-error="password"></span>
      </div>

      <div class="field">
        <label class="field__label" for="setup-confirm">Confirm password</label>
        <input class="input" id="setup-confirm" name="confirm" type="password"
               autocomplete="new-password" placeholder="Re-type the password" required />
        <span class="field__error hidden" data-error="confirm"></span>
      </div>

      <div class="field">
        <label class="field__label" for="setup-token">Setup token</label>
        <input class="input" id="setup-token" name="token" type="password"
               autocomplete="off" placeholder="SETUP_TOKEN from your environment" required />
        <span class="field__hint">The value of <code>SETUP_TOKEN</code> configured on the server.</span>
        <span class="field__error hidden" data-error="token"></span>
      </div>

      <div id="setup-alert"></div>
      <button class="btn btn--primary btn--block" type="submit" id="setup-submit">
        Create super administrator
      </button>
    </form>
  `, {
    title: 'Initial setup',
    subtitle: 'Create the first administrator account for this deployment.',
  });

  const form = outlet.querySelector('#setup-form');
  const stateBox = outlet.querySelector('#setup-state');
  const alertBox = outlet.querySelector('#setup-alert');
  const submit = outlet.querySelector('#setup-submit');

  function showBlocked(message) {
    form.classList.add('hidden');
    stateBox.classList.remove('hidden');
    stateBox.innerHTML = `
      <div class="alert alert--warn">${iconSvg('alert')}<span>${esc(message)}</span></div>
      <p style="margin-top:14px"><a href="/login" data-link style="font-weight:600">Go to sign in</a></p>`;
  }

  api.get('/setup/status').then((status) => {
    if (!status.allowed) {
      showBlocked('Setup has already been completed for this deployment. Sign in with your administrator account.');
      return;
    }
    if (!status.tokenRequired) {
      showBlocked('Initial setup is disabled: the server has no SETUP_TOKEN configured. Set it in your environment, redeploy, then return here.');
      return;
    }
    // The founding account has one fixed address; the server enforces it, and
    // the form just makes that visible instead of inviting a doomed edit.
    if (status.setupEmail) {
      form.email.value = status.setupEmail;
    }

    stateBox.classList.add('hidden');
    form.classList.remove('hidden');
  }).catch((err) => showBlocked(err.message || 'Could not reach the server.'));

  function setFieldError(name, message) {
    const holder = outlet.querySelector(`[data-error="${name}"]`);
    if (!holder) return;
    holder.textContent = message ?? '';
    holder.classList.toggle('hidden', !message);
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    alertBox.innerHTML = '';
    ['firstName', 'lastName', 'email', 'password', 'confirm', 'token'].forEach((n) => setFieldError(n, ''));

    const payload = {
      firstName: form.firstName.value.trim(),
      lastName: form.lastName.value.trim(),
      email: form.email.value.trim(),
      password: form.password.value,
      token: form.token.value,
    };

    if (payload.password !== form.confirm.value) {
      setFieldError('confirm', 'Passwords do not match.');
      return;
    }
    if (payload.password.length < 12) {
      setFieldError('password', 'Must be at least 12 characters.');
      return;
    }

    submit.disabled = true;
    submit.textContent = 'Creating account…';

    try {
      const result = await api.post('/setup/superadmin', payload);
      auth.token = result.token;
      auth.setUser(result.user);
      toast('Super administrator created. Welcome to CICS Connect.', 'success');
      navigate('/admin');
    } catch (err) {
      if (err.fields) {
        for (const [key, message] of Object.entries(err.fields)) setFieldError(key, message);
      }
      if (err.code === 'CONFLICT') {
        showBlocked('Setup has already been completed for this deployment.');
        return;
      }
      alertBox.innerHTML = `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`;
      submit.disabled = false;
      submit.textContent = 'Create super administrator';
    }
  });
}

export function registerPage({ outlet }) {
  outlet.innerHTML = authShell(`
    <form id="register-form" novalidate>
      <div class="form-row">
        <div class="field">
          <label class="field__label" for="firstName">First name</label>
          <input class="input" id="firstName" name="firstName" required />
          <span class="field__error hidden" data-error="firstName"></span>
        </div>
        <div class="field">
          <label class="field__label" for="lastName">Last name</label>
          <input class="input" id="lastName" name="lastName" required />
          <span class="field__error hidden" data-error="lastName"></span>
        </div>
      </div>
      <div class="field">
        <label class="field__label" for="studentId">Student ID</label>
        <input class="input" id="studentId" name="studentId" placeholder="2023-00000" required />
        <span class="field__error hidden" data-error="studentId"></span>
      </div>
      <div class="field">
        <label class="field__label" for="email">CICS email</label>
        <input class="input" id="email" name="email" type="email" placeholder="you@cics.edu.ph" required />
        <span class="field__error hidden" data-error="email"></span>
      </div>
      <div class="form-row">
        <div class="field">
          <label class="field__label" for="password">Password</label>
          <input class="input" id="password" name="password" type="password" minlength="8" required />
          <span class="field__error hidden" data-error="password"></span>
        </div>
        <div class="field">
          <label class="field__label" for="mobile">Mobile number</label>
          <input class="input" id="mobile" name="mobileNumber" placeholder="+63 917 000 0000" />
        </div>
      </div>
      <div id="register-alert"></div>
      <button class="btn btn--primary btn--block" type="submit" id="register-submit">Create account</button>
      <p class="auth-card__foot">Already registered? <a href="/login" data-link>Log in</a></p>
      <p class="auth-card__legal">Accounts are created as <strong>Student</strong>. Organization and
        administrator roles are assigned by CICS staff.</p>
    </form>
  `, { title: 'Create your account', subtitle: 'Register with your CICS student details.' });

  const form = outlet.querySelector('#register-form');
  const alertBox = outlet.querySelector('#register-alert');

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    alertBox.innerHTML = '';
    outlet.querySelectorAll('[data-error]').forEach((el) => el.classList.add('hidden'));

    const submit = outlet.querySelector('#register-submit');
    submit.disabled = true;
    submit.textContent = 'Creating account…';

    try {
      await api.post('/auth/register', {
        firstName: form.firstName.value.trim(),
        lastName: form.lastName.value.trim(),
        studentId: form.studentId.value.trim(),
        email: form.email.value.trim(),
        password: form.password.value,
        mobileNumber: form.mobileNumber.value.trim() || undefined,
      });
      toast('Account created. You can sign in now.', 'success');
      navigate('/login');
    } catch (err) {
      if (err.fields) {
        for (const [key, message] of Object.entries(err.fields)) {
          const el = outlet.querySelector(`[data-error="${key}"]`);
          if (el) { el.textContent = message; el.classList.remove('hidden'); }
        }
      }
      alertBox.innerHTML = `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`;
    } finally {
      submit.disabled = false;
      submit.textContent = 'Create account';
    }
  });
}

export function forgotPasswordPage({ outlet }) {
  // This deployment has no mail transport, so there is no way to send a reset
  // link. The page used to show an email field and a "Send reset link" button
  // that discarded the address and always answered with the same notice — a
  // form that looks functional but cannot work. It now states the actual
  // recovery routes up front and collects nothing.
  //
  // A guest who can still sign in should change their password from the
  // account page, which is a real endpoint (POST /auth/change-password).
  outlet.innerHTML = authShell(`
    <div id="forgot-alert"></div>
    <div class="alert alert--info" style="margin-bottom:18px">
      ${iconSvg('shield')}<span><strong>Email password resets are not available.</strong><br>
      This deployment has no mail server, so it cannot send a reset link.</span>
    </div>

    <div class="field">
      <span class="field__label">If you can still sign in</span>
      <p class="field__hint" style="margin-top:4px">
        Change your password yourself: sign in, open
        <a href="/account" data-link>Account &amp; password</a>, and enter your current
        password with the new one.
      </p>
    </div>

    <div class="field">
      <span class="field__label">If you are locked out</span>
      <p class="field__hint" style="margin-top:4px">
        An administrator must reset it for you from
        <strong>Users</strong> in the admin console. Bring your student ID to the
        CICS office.
      </p>
    </div>

    <a class="btn btn--primary btn--block" href="/login" data-link>Back to sign in</a>
  `, { title: 'Reset your password', subtitle: 'How to recover access to your account.' });

  // Nothing to submit. The container is kept so the shared auth shell layout
  // and any future notice do not need a special case.
  void outlet.querySelector('#forgot-alert');
}

export async function accountPage({ outlet }) {
  const isStaff = ['admin', 'super_admin'].includes(auth.user?.role);
  const content = `
    <div class="container" style="padding:32px 24px 56px;max-width:620px">
      <div class="page-head"><div class="page-head__text">
        <h1>Account &amp; password</h1>
        <p class="page-head__sub">Update the password used to sign in to CICS Connect.</p>
      </div></div>
      <div class="card"><div class="card__body">
        <div class="info-list" style="margin-bottom:18px">
          <div class="info-row"><span class="info-row__label">Name</span><span class="info-row__value">${esc(auth.user?.fullName ?? '')}</span></div>
          <div class="info-row"><span class="info-row__label">Email</span><span class="info-row__value">${esc(auth.user?.email ?? '')}</span></div>
          <div class="info-row"><span class="info-row__label">Role</span><span class="info-row__value">${esc(roleLabel(auth.user?.role))}</span></div>
        </div>
        <form id="pw-form">
          <div class="field">
            <label class="field__label" for="currentPassword">Current password</label>
            <input class="input" id="currentPassword" type="password" required />
          </div>
          <div class="field">
            <label class="field__label" for="newPassword">New password</label>
            <input class="input" id="newPassword" type="password" minlength="8" required />
            <span class="field__hint">At least 8 characters.</span>
          </div>
          <div id="pw-alert"></div>
          <button class="btn btn--primary" type="submit">Update password</button>
        </form>
      </div></div>
    </div>`;
  // Staff keep the administrative shell here, so opening "Account" from the
  // admin console never swaps them into the storefront navigation (and back).
  outlet.innerHTML = isStaff ? await adminLayout(content, 'Account') : studentLayout(content);
  wireLayoutEvents(outlet, { isAdmin: isStaff });

  outlet.querySelector('#pw-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    form.querySelector('button[type="submit"]').disabled = true;
    try {
      await api.post('/auth/change-password', {
        currentPassword: form.currentPassword.value,
        newPassword: form.newPassword.value,
      });
      toast('Password updated.', 'success');
      form.reset();
      outlet.querySelector('#pw-alert').innerHTML = '';
    } catch (err) {
      outlet.querySelector('#pw-alert').innerHTML =
        `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`;
    } finally {
      form.querySelector('button[type="submit"]').disabled = false;
    }
  });
}
