/**
 * Password recovery regression.
 *
 * Covers the two real paths and the one that must stay closed:
 *   - a signed-in user changes their own password (verified current password)
 *   - a superadmin resets a locked-out user and that user's old session dies
 *   - a plain admin and a student cannot reset anyone else
 *   - the guest "forgot password" page collects nothing and claims nothing
 *
 * Leave the account's password as it was found so the rest of the suite still
 * works; the fixture password is restored in the cleanup step.
 */
import { chromium } from 'playwright';
import { BASE, shot } from './_support.mjs';

let pass = 0, fail = 0;
const check = (n, c, d = '') => (c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)));

const SEED_PASSWORD = 'CicsConnect2024!';
const TEMP_PASSWORD = 'TempReset2026!';

async function api(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

// Every sign-in must declare the portal it is for (expectedRole). The seeded
// staff accounts are listed here; every other seeded account is a student.
const ROLE_OF = {
  'ana.delacruz@cics.edu.ph': 'super_admin',
  'carlos.mendez@cics.edu.ph': 'admin',
  'marco.alvarez@cics.edu.ph': 'admin',
};
const roleFor = (identifier) => ROLE_OF[identifier] ?? 'student';

const login = (identifier, password = SEED_PASSWORD) =>
  api('/api/auth/login', { method: 'POST', body: { identifier, password, expectedRole: roleFor(identifier) } });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

// 1) The guest page must not simulate sending a link.
await page.goto(`${BASE}/forgot-password`);
await page.waitForTimeout(800);
const forgotText = (await page.locator('.auth-card').innerText()).replace(/\s+/g, ' ');
check('forgot-password page loads', forgotText.length > 80, forgotText.slice(0, 60));
check('says resets are unavailable', /not available/i.test(forgotText));
check('does not offer a reset form', (await page.locator('form input').count()) === 0);
check('points to account & password', /Account & password/i.test(forgotText));
check('points to an administrator', /administrator/i.test(forgotText));
await page.screenshot({ path: shot('pwreset-forgot.png'), fullPage: true });

// 2) Permission gates.
const superToken = (await login('ana.delacruz@cics.edu.ph')).json?.data?.token;
const adminToken = (await login('carlos.mendez@cics.edu.ph')).json?.data?.token;
const studentToken = (await login('jamie.mendoza@cics.edu.ph')).json?.data?.token;
check('superadmin can sign in', Boolean(superToken));

const users = await api('/api/admin/users?q=jamie', { token: superToken });
const target = users.json?.data?.items?.find((u) => u.email === 'jamie.mendoza@cics.edu.ph');
check('found the target user', Boolean(target), JSON.stringify(users.json?.error));

if (target) {
  const resetBody = { newPassword: TEMP_PASSWORD };
  check('student cannot reset anyone',
    (await api(`/api/admin/users/${target.id}/reset-password`, { method: 'POST', body: resetBody, token: studentToken })).status === 403);
  check('admin cannot reset anyone',
    (await api(`/api/admin/users/${target.id}/reset-password`, { method: 'POST', body: resetBody, token: adminToken })).status === 403);
  check('a too-short password is refused',
    (await api(`/api/admin/users/${target.id}/reset-password`, { method: 'POST', body: { newPassword: 'short' }, token: superToken })).status === 422);

  // The student holds a live session before the reset.
  const before = await login('jamie.mendoza@cics.edu.ph');
  check('student session is live before reset', before.status === 200);

  const reset = await api(`/api/admin/users/${target.id}/reset-password`, { method: 'POST', body: resetBody, token: superToken });
  check('superadmin can reset the password', reset.status === 200, JSON.stringify(reset.json?.error));

  const revoked = await api('/api/auth/me', { token: before.json.data.token });
  check('the reset revokes existing sessions', revoked.status === 401, String(revoked.status));
  check('the old password no longer works', (await login('jamie.mendoza@cics.edu.ph')).status === 401);
  check('the new password works', (await login('jamie.mendoza@cics.edu.ph', TEMP_PASSWORD)).status === 200);

  // 3) A user can change their own password, and a wrong current password fails.
  const selfToken = (await login('jamie.mendoza@cics.edu.ph', TEMP_PASSWORD)).json.data.token;
  check('a wrong current password is refused',
    (await api('/api/auth/change-password', { method: 'POST', body: { currentPassword: 'nope', newPassword: 'Xyz2026!' }, token: selfToken })).status === 422);
  check('a user can change their own password',
    (await api('/api/auth/change-password', { method: 'POST', body: { currentPassword: TEMP_PASSWORD, newPassword: SEED_PASSWORD }, token: selfToken })).status === 200);
  check('the account is back to the seed password', (await login('jamie.mendoza@cics.edu.ph')).status === 200);

  // 4) The superadmin account is out of reach of this endpoint.
  const admins = await api('/api/admin/users?q=ana', { token: superToken });
  const superUser = admins.json?.data?.items?.find((u) => u.role === 'super_admin');
  if (superUser) {
    check('a superadmin cannot be reset through this endpoint',
      (await api(`/api/admin/users/${superUser.id}/reset-password`, { method: 'POST', body: { newPassword: 'Hijack2026!' }, token: superToken })).status === 403);
  }
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
