import { api } from '../api.js';
import { esc, iconSvg, toast } from '../dom.js';
import { refreshSession, navigate } from '../router.js';

/**
 * Forced password change.
 *
 * Shown automatically after sign-in while `user.mustChangePassword` is true
 * (accounts an administrator created or reset). The router keeps the user here
 * until the password has been changed; the server clears the flag in the same
 * update that stores the new hash.
 */
export function changePasswordPage({ outlet }) {
  const next = (new URLSearchParams(location.search).get('next') || '/').replace(/^\/change-password/, '') || '/';
  outlet.innerHTML = `
    <div class="container page" style="max-width:480px">
      <div class="card">
        <div class="card__head"><div>
          <div class="card__title">${iconSvg('shield')} Set your own password</div>
          <div class="card__sub">This account is using a temporary password. Choose a new one to continue.</div>
        </div></div>
        <form class="card__body" id="force-password-form" novalidate>
          <div class="field">
            <label class="field__label" for="fp-current">Temporary password</label>
            <input class="input" id="fp-current" type="password" autocomplete="current-password" required />
          </div>
          <div class="field">
            <label class="field__label" for="fp-new">New password</label>
            <input class="input" id="fp-new" type="password" autocomplete="new-password" minlength="8" required />
            <span class="field__hint">At least 8 characters. Avoid reusing the temporary password.</span>
          </div>
          <div class="field">
            <label class="field__label" for="fp-confirm">Confirm new password</label>
            <input class="input" id="fp-confirm" type="password" autocomplete="new-password" minlength="8" required />
          </div>
          <div id="fp-alert"></div>
          <button class="btn btn--primary btn--block" id="fp-save" type="submit">Update password and continue</button>
        </form>
      </div>
    </div>`;

  const form = outlet.querySelector('#force-password-form');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const alertEl = outlet.querySelector('#fp-alert');
    const current = outlet.querySelector('#fp-current').value;
    const next1 = outlet.querySelector('#fp-new').value;
    const confirm = outlet.querySelector('#fp-confirm').value;
    alertEl.innerHTML = '';
    if (next1.length < 8) {
      alertEl.innerHTML = `<div class="alert alert--error">${iconSvg('alert')}<span>The new password must be at least 8 characters.</span></div>`;
      return;
    }
    if (next1 !== confirm) {
      alertEl.innerHTML = `<div class="alert alert--error">${iconSvg('alert')}<span>The two new passwords do not match.</span></div>`;
      return;
    }
    if (next1 === current) {
      alertEl.innerHTML = `<div class="alert alert--error">${iconSvg('alert')}<span>Choose a password different from the temporary one.</span></div>`;
      return;
    }
    const button = outlet.querySelector('#fp-save');
    button.disabled = true;
    try {
      await api.post('/auth/change-password', { currentPassword: current, newPassword: next1 });
      const user = await refreshSession();
      toast('Password updated.', 'success');
      if (user?.mustChangePassword) {
        alertEl.innerHTML = `<div class="alert alert--error">${iconSvg('alert')}<span>The server still reports a temporary password. Please sign in again.</span></div>`;
        button.disabled = false;
        return;
      }
      navigate(next, { replace: true });
    } catch (err) {
      alertEl.innerHTML = `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`;
      button.disabled = false;
    }
  });
}
