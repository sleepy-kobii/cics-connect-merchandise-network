import { api, auth } from '../../api.js';
import {
  esc, fmtDate, iconSvg, errorBlock, emptyState, toast, openModal,
  confirmDialog, debounce, initials,
} from '../../dom.js';
import { adminLayout, wireLayoutEvents, roleLabel } from '../../layouts.js';

const ROLE_BADGE = {
  student: 'badge--blue',
  admin: 'badge--amber',
  super_admin: 'badge--red',
};

export async function adminUsersPage({ outlet }) {
  const state = {
    q: '',
    role: '',
    org: '',
    status: '',
    page: 1,
    sort: 'id',
    dir: 'asc',
  };
  const SORTS = [
    { key: 'name', label: 'User' }, { key: 'email', label: 'Email' }, { key: 'role', label: 'Role' },
    { key: 'created', label: 'Created' }, { key: 'lastLogin', label: 'Last login' },
  ];
  const sortArrow = (key) => (state.sort === key ? (state.dir === 'asc' ? ' ↑' : ' ↓') : '');
  /** 12-char temporary password: upper, lower, digit and symbol guaranteed, no ambiguous glyphs. */
  function generatePassword() {
    const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789', '!@#$%&*'];
    const rnd = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n;
    const chars = sets.map((set) => set[rnd(set.length)]);
    const all = sets.join('');
    while (chars.length < 12) chars.push(all[rnd(all.length)]);
    for (let i = chars.length - 1; i > 0; i -= 1) {
      const j = rnd(i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join('');
  }

  outlet.innerHTML = await adminLayout(`
    <div class="page-head">
      <div class="page-head__text">
        <h1>User management</h1>
        <p class="page-head__sub">Manage accounts, roles, organizations, and account status across CICS Connect.</p>
      </div>
      <div class="page-head__actions">
        <button class="btn btn--ghost" id="add-org-admin">${iconSvg('org')} Create organization admin</button>
        <button class="btn btn--primary" id="add-user">${iconSvg('plus')} Add user</button>
      </div>
    </div>

    <div class="kpi-grid" id="user-kpis">
      ${'<div class="skeleton skeleton--kpi"></div>'.repeat(5)}
    </div>

    <div class="filter-bar">
      <div class="search-input">
        <span class="search-input__icon">${iconSvg('search')}</span>
        <input class="input" id="user-search" placeholder="Search name, email, or user ID" />
      </div>
      <select class="select" id="user-role">
        <option value="">All roles</option>
        <option value="student">Students</option>
        <option value="admin">Administrators</option>
        <option value="super_admin">Super admins</option>
      </select>
      <select class="select" id="user-org"><option value="">All organizations</option></select>
      <select class="select" id="user-status">
        <option value="">All statuses</option>
        <option value="active">Active</option>
        <option value="suspended">Suspended</option>
      </select>
    </div>

    <div class="card">
      <div class="table-wrap" id="users-table">
        <div class="loading-block"><div class="spinner"></div><span>Loading users…</span></div>
      </div>
      <div id="users-pagination"></div>
    </div>
  `, 'Users');
  wireLayoutEvents(outlet, { isAdmin: true });

  let orgs = [];
  try {
    orgs = await api.get('/admin/organizations');
    outlet.querySelector('#user-org').insertAdjacentHTML('beforeend',
      orgs.map((o) => `<option value="${esc(o.code)}">${esc(o.code)}${o.status === 'inactive' ? ' (inactive)' : ''}</option>`).join(''));
  } catch { /* non-fatal */ }

  const tableEl = outlet.querySelector('#users-table');
  const pagEl = outlet.querySelector('#users-pagination');

  async function load() {
    tableEl.innerHTML = `<div class="loading-block"><div class="spinner"></div><span>Loading…</span></div>`;
    const query = new URLSearchParams({ page: state.page, limit: 15 });
    if (state.q) query.set('q', state.q);
    if (state.role) query.set('role', state.role);
    if (state.org) query.set('org', state.org);
    if (state.status) query.set('status', state.status);
    query.set('sort', state.sort);
    query.set('dir', state.dir);

    try {
      const { data, meta } = await api.get(`/admin/users?${query}`);
      const stats = data.stats;

      outlet.querySelector('#user-kpis').innerHTML = `
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Total users</span>
          <span class="kpi__icon">${iconSvg('users')}</span></div>
          <div class="kpi__value">${stats.total}</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Students</span>
          <span class="kpi__icon kpi__icon--green">${iconSvg('users')}</span></div>
          <div class="kpi__value">${stats.students ?? 0}</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Admins</span>
          <span class="kpi__icon kpi__icon--purple">${iconSvg('org')}</span></div>
          <div class="kpi__value">${stats.admins ?? 0}</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Super admins</span>
          <span class="kpi__icon kpi__icon--amber">${iconSvg('shield')}</span></div>
          <div class="kpi__value">${stats.superAdmins ?? 0}</div></div>
        <div class="kpi"><div class="kpi__top"><span class="kpi__label">Suspended</span>
          <span class="kpi__icon kpi__icon--red">${iconSvg('alert')}</span></div>
          <div class="kpi__value">${stats.suspended ?? 0}</div></div>`;

      if (!data.items.length) {
        tableEl.innerHTML = emptyState({ icon: 'users', title: 'No users match', message: 'Try a different filter.' });
        pagEl.innerHTML = '';
        return;
      }

      tableEl.innerHTML = `<table class="table">
        <thead><tr>
          ${SORTS.slice(0, 3).map((c) => `<th><button type="button" class="th-sort" data-sort="${c.key}">${c.label}${sortArrow(c.key)}</button></th>`).join('')}
          <th>Organization</th>
          <th><button type="button" class="th-sort" data-sort="status">Status${sortArrow('status')}</button></th>
          <th><button type="button" class="th-sort" data-sort="lastLogin">Last login${sortArrow('lastLogin')}</button></th>
          <th><button type="button" class="th-sort" data-sort="created">Created${sortArrow('created')}</button></th>
          <th>Actions</th>
        </tr></thead>
        <tbody>
          ${data.items.map((user) => `<tr>
            <td>
              <div style="display:flex;align-items:center;gap:9px">
                <span class="avatar avatar--sm">${esc(initials(user.fullName))}</span>
                <span>
                  <span class="table__strong" style="display:block">${esc(user.fullName)}</span>
                  <span class="tiny muted">${esc(user.userCode)}</span>
                </span>
              </div>
            </td>
            <td class="tiny">${esc(user.email)}</td>
            <td><span class="badge ${ROLE_BADGE[user.role]}">${esc(roleLabel(user.role))}</span></td>
            <td>${esc(user.organization ?? '—')}</td>
            <td><span class="badge ${user.status === 'active' ? 'badge--green' : 'badge--red'}">${esc(user.status)}</span></td>
            <td class="tiny muted nowrap">${user.lastLoginAt ? fmtDate(user.lastLoginAt) : 'Never'}</td>
            <td class="tiny muted nowrap" title="${esc(user.createdAt ?? '')}">${user.createdAt ? fmtDate(user.createdAt) : '—'}${user.mustChangePassword ? '<br><span class="badge badge--amber">Temporary password</span>' : ''}</td>
            <td><div class="table__actions">
              ${user.role !== 'super_admin'
                ? `<button class="btn btn--ghost btn--xs" data-role="${user.id}">${iconSvg('edit')} Edit</button>`
                : '<span class="tiny muted">Protected</span>'}
              ${user.role !== 'super_admin'
                ? `<button class="btn btn--ghost btn--xs" data-reset="${user.id}">Reset password</button>`
                : ''}
              ${user.role !== 'super_admin' && user.id !== auth.user?.id
                ? `<button class="btn ${user.status === 'active' ? 'btn--danger' : 'btn--ghost'} btn--xs"
                     data-status="${user.id}" data-current="${user.status}">
                     ${user.status === 'active' ? 'Suspend' : 'Reactivate'}</button>`
                : ''}
            </div></td>
          </tr>`).join('')}
        </tbody>
      </table>`;

      pagEl.innerHTML = meta.totalPages > 1 ? `<div class="pagination">
        <span>Showing ${(meta.page - 1) * meta.limit + 1}–${Math.min(meta.page * meta.limit, meta.total)} of ${meta.total}</span>
        <div class="pagination__pages">
          <button class="pagination__page" data-page="${meta.page - 1}" ${meta.page === 1 ? 'disabled' : ''}>‹</button>
          <span class="pagination__page is-active">${meta.page}</span>
          <button class="pagination__page" data-page="${meta.page + 1}" ${meta.page === meta.totalPages ? 'disabled' : ''}>›</button>
        </div></div>` : '';

      wireRowActions(data.items, load);
    } catch (err) {
      tableEl.innerHTML = errorBlock(err.message);
    }
  }

  function wireRowActions(users, reload) {
    tableEl.querySelectorAll('[data-role]').forEach((button) => {
      button.addEventListener('click', () => {
        const user = users.find((u) => u.id === Number(button.dataset.role));
        openRoleModal(user, reload);
      });
    });

    tableEl.querySelectorAll('[data-reset]').forEach((button) => {
      button.addEventListener('click', () => {
        const user = users.find((u) => u.id === Number(button.dataset.reset));
        openResetPasswordModal(user, reload);
      });
    });

    tableEl.querySelectorAll('[data-status]').forEach((button) => {
      button.addEventListener('click', async () => {
        const isActive = button.dataset.current === 'active';
        const ok = await confirmDialog({
          title: isActive ? 'Suspend this account?' : 'Reactivate this account?',
          message: isActive
            ? 'The user will be signed out and blocked from logging in until reactivated.'
            : 'The user will be able to log in again.',
          confirmLabel: isActive ? 'Suspend' : 'Reactivate',
          danger: isActive,
        });
        if (!ok) return;
        try {
          await api.patch(`/admin/users/${button.dataset.status}`, {
            status: isActive ? 'suspended' : 'active',
          });
          toast(isActive ? 'Account suspended.' : 'Account reactivated.', 'success');
          reload();
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
  }

  // Password recovery for a locked-out user. This is the tool behind the
  // "ask CICS staff" instruction on the sign-in screen: with no mail transport
  // there is no self-service reset, so staff need a real one.
  function openResetPasswordModal(user, reload) {
    const modal = openModal({
      title: `Reset password — ${user.fullName}`,
      subtitle: 'The user is signed out everywhere and must use the new password.',
      body: `<form id="reset-form">
        <div class="field"><label class="field__label" for="rp-new">New password</label>
          <input class="input" id="rp-new" type="password" minlength="8" required
                 autocomplete="new-password" />
          <span class="field__hint">At least 8 characters. Share it with them in person.</span></div>
        <div class="field"><label class="field__label" for="rp-confirm">Confirm new password</label>
          <input class="input" id="rp-confirm" type="password" minlength="8" required
                 autocomplete="new-password" /></div>
        <div id="reset-alert"></div>
      </form>`,
      footer: `<button class="btn btn--ghost" data-act="cancel">Cancel</button>
               <button class="btn btn--primary" data-act="save">Reset password</button>`,
    });

    const alertEl = modal.root.querySelector('#reset-alert');
    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
    modal.root.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const next = modal.root.querySelector('#rp-new').value;
      const confirm = modal.root.querySelector('#rp-confirm').value;

      if (next.length < 8) {
        alertEl.innerHTML = `<div class="alert alert--error">${iconSvg('alert')}<span>Use at least 8 characters.</span></div>`;
        return;
      }
      if (next !== confirm) {
        alertEl.innerHTML = `<div class="alert alert--error">${iconSvg('alert')}<span>The two passwords do not match.</span></div>`;
        return;
      }

      button.disabled = true;
      try {
        await api.post(`/admin/users/${user.id}/reset-password`, { newPassword: next });
        toast('Password reset. They must sign in again.', 'success');
        modal.close();
        reload();
      } catch (err) {
        alertEl.innerHTML = `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`;
        button.disabled = false;
      }
    });
  }

  function openRoleModal(user, reload) {
    const modal = openModal({
      title: `Edit user — ${user.fullName}`,
      subtitle: 'Profile, role, organization, and account status are enforced by the API.',
      body: `<form id="role-form">
        <div class="form-row">
          <div class="field"><label class="field__label">First name</label>
            <input class="input" id="r-first" value="${esc(user.firstName)}" required /></div>
          <div class="field"><label class="field__label">Last name</label>
            <input class="input" id="r-last" value="${esc(user.lastName)}" required /></div>
        </div>
        <div class="field"><label class="field__label">Email</label>
          <input class="input" id="r-email" type="email" value="${esc(user.email)}" required /></div>
        <div class="field"><label class="field__label">Student / employee ID</label>
          <input class="input" id="r-school" value="${esc(user.studentId ?? '')}" /></div>
        <div class="form-row">
          <div class="field"><label class="field__label">Role</label>
            <select class="select" id="r-role">
              <option value="student" ${user.role === 'student' ? 'selected' : ''}>Student</option>
              <option value="admin" ${user.role === 'admin' ? 'selected' : ''}>CICS admin</option>
            </select></div>
          <div class="field"><label class="field__label">Account status</label>
            <select class="select" id="r-status">
              <option value="active" ${user.status === 'active' ? 'selected' : ''}>Active</option>
              <option value="suspended" ${user.status === 'suspended' ? 'selected' : ''}>Suspended</option>
            </select></div>
        </div>
        <div class="field"><label class="field__label">Organization</label>
          <select class="select" id="r-org">
            <option value="">None</option>
            ${orgs.map((o) => `<option value="${o.id}" ${user.organizationId === o.id ? 'selected' : ''}>
              ${esc(o.code)}</option>`).join('')}
          </select>
          <span class="field__hint">Optional. Restricts this administrator to one organization.</span></div>
        <div id="role-alert"></div>
      </form>`,
      footer: `<button class="btn btn--ghost" data-act="cancel">Cancel</button>
               <button class="btn btn--primary" data-act="save">Save changes</button>`,
    });

    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
    modal.root.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const orgId = modal.root.querySelector('#r-org').value;
        await api.patch(`/admin/users/${user.id}`, {
          firstName: modal.root.querySelector('#r-first').value.trim(),
          lastName: modal.root.querySelector('#r-last').value.trim(),
          email: modal.root.querySelector('#r-email').value.trim(),
          studentId: modal.root.querySelector('#r-school').value.trim() || null,
          role: modal.root.querySelector('#r-role').value,
          organizationId: orgId ? Number(orgId) : null,
          status: modal.root.querySelector('#r-status').value,
        });
        toast('User updated.', 'success');
        modal.close();
        reload();
      } catch (err) {
        modal.root.querySelector('#role-alert').innerHTML =
          `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`;
        button.disabled = false;
      }
    });
  }

  outlet.querySelector('#user-search').addEventListener('input', debounce((event) => {
    state.q = event.target.value.trim(); state.page = 1; load();
  }, 320));
  for (const [id, key] of [['#user-role', 'role'], ['#user-org', 'org'], ['#user-status', 'status']]) {
    outlet.querySelector(id).addEventListener('change', (event) => {
      state[key] = event.target.value; state.page = 1; load();
    });
  }

  pagEl.addEventListener('click', (event) => {
    const button = event.target.closest('[data-page]');
    if (!button || button.disabled) return;
    state.page = Number(button.dataset.page);
    load();
  });

  tableEl.addEventListener('click', (event) => {
    const header = event.target.closest('[data-sort]');
    if (!header) return;
    const key = header.dataset.sort;
    if (state.sort === key) state.dir = state.dir === 'asc' ? 'desc' : 'asc';
    else { state.sort = key; state.dir = 'asc'; }
    state.page = 1;
    load();
  });

  function openCreateUser({ organizationAdmin = false } = {}) {
    const modal = openModal({
      title: organizationAdmin ? 'Create organization admin' : 'Add user',
      subtitle: organizationAdmin
        ? 'Assign this administrator to one organization. Access is enforced by the API.'
        : 'The account can sign in immediately with the password you set.',
      body: `<form id="new-user">
        <div class="form-row">
          <div class="field"><label class="field__label">First name</label>
            <input class="input" id="u-first" required /></div>
          <div class="field"><label class="field__label">Last name</label>
            <input class="input" id="u-last" required /></div>
        </div>
        <div class="field"><label class="field__label">Email</label>
          <input class="input" id="u-email" type="email" required /></div>
        <div class="field"><label class="field__label">Temporary password</label>
          <div style="display:flex;gap:8px">
            <input class="input" id="u-pass" type="password" minlength="8"
                   placeholder="At least 8 characters" autocomplete="new-password" required style="flex:1" />
            <button type="button" class="btn btn--ghost" id="u-pass-toggle" aria-label="Show password" aria-pressed="false">Show</button>
            <button type="button" class="btn btn--ghost" id="u-pass-generate">Generate</button>
          </div>
          <span class="field__hint">At least 8 characters. The user must set their own password at first sign-in.</span></div>
        <div class="form-row">
          <div class="field"><label class="field__label">Role</label>
            <select class="select" id="u-role">
              ${organizationAdmin
                ? '<option value="admin" selected>CICS admin</option>'
                : '<option value="student">Student</option><option value="admin">CICS admin</option>'}
            </select></div>
          <div class="field"><label class="field__label">Organization</label>
            <select class="select" id="u-org">
              <option value="">${organizationAdmin ? 'Select an organization' : 'None'}</option>
              ${orgs.map((o) => `<option value="${esc(o.code)}" ${o.status === 'inactive' ? 'disabled' : ''}>${esc(o.code)} — ${esc(o.name)}${o.status === 'inactive' ? ' (inactive)' : ''}</option>`).join('')}
            </select></div>
        </div>
        <div class="form-row">
          <div class="field"><label class="field__label">Student / employee ID (optional)</label>
            <input class="input" id="u-school" placeholder="2023-00000" /></div>
          <div class="field"><label class="field__label">Account status</label>
            <select class="select" id="u-status"><option value="active">Active</option><option value="suspended">Suspended</option></select></div>
        </div>
        <div id="user-alert"></div>
      </form>`,
      footer: `<button class="btn btn--ghost" data-act="cancel">Cancel</button>
               <button class="btn btn--primary" data-act="save">${organizationAdmin ? 'Create organization admin' : 'Create user'}</button>`,
    });

    const passInput = modal.root.querySelector('#u-pass');
    const passToggle = modal.root.querySelector('#u-pass-toggle');
    passToggle.addEventListener('click', () => {
      const show = passInput.type === 'password';
      passInput.type = show ? 'text' : 'password';
      passToggle.textContent = show ? 'Hide' : 'Show';
      passToggle.setAttribute('aria-pressed', String(show));
      passInput.focus();
    });
    modal.root.querySelector('#u-pass-generate').addEventListener('click', () => {
      passInput.value = generatePassword();
      passInput.type = 'text';
      passToggle.textContent = 'Hide';
      passToggle.setAttribute('aria-pressed', 'true');
      toast('Temporary password generated — copy it for the user.', 'info');
    });
    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
    modal.root.querySelector('[data-act="save"]').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const orgCode = modal.root.querySelector('#u-org').value;
      if (organizationAdmin && !orgCode) {
        modal.root.querySelector('#user-alert').innerHTML =
          `<div class="alert alert--error">${iconSvg('alert')}<span>Select an organization for this administrator.</span></div>`;
        return;
      }
      button.disabled = true;
      try {
        await api.post('/admin/users', {
          firstName: modal.root.querySelector('#u-first').value.trim(),
          lastName: modal.root.querySelector('#u-last').value.trim(),
          email: modal.root.querySelector('#u-email').value.trim(),
          password: modal.root.querySelector('#u-pass').value,
          role: modal.root.querySelector('#u-role').value,
          organizationCode: orgCode || undefined,
          studentId: modal.root.querySelector('#u-school').value.trim() || undefined,
          status: modal.root.querySelector('#u-status').value,
        });
        toast('User created.', 'success');
        modal.close();
        load();
      } catch (err) {
        modal.root.querySelector('#user-alert').innerHTML =
          `<div class="alert alert--error">${iconSvg('alert')}<span>${esc(err.message)}</span></div>`;
        button.disabled = false;
      }
    });
  }

  outlet.querySelector('#add-user').addEventListener('click', () => openCreateUser());
  outlet.querySelector('#add-org-admin').addEventListener('click', () => openCreateUser({ organizationAdmin: true }));

  load();
}
