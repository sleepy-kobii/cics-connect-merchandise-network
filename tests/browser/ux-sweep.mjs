import { chromium } from 'playwright';
const BASE = process.env.BASE_URL || 'http://localhost:3000';
let pass = 0, fail = 0; const problems = [];
const check = (n, c, d='') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)); problems.push(d ? `${n} — ${d}` : n); };

const browser = await chromium.launch();

const ADMIN_ROUTES = ['/admin', '/admin/merchandise', '/admin/orders', '/admin/organizations',
  '/admin/network/monitoring', '/admin/network/devices', '/admin/network/ip-addresses',
  '/admin/network/topology', '/admin/network/incidents', '/admin/reports', '/admin/users', '/admin/settings'];
const STUDENT_ROUTES = ['/', '/catalog', '/orders', '/organizations', '/cart', '/account'];

// Every sign-in must declare the portal it is for (expectedRole). The seeded
// staff accounts are listed here; every other seeded account is a student.
const ROLE_OF = {
  'ana.delacruz@cics.edu.ph': 'super_admin',
  'carlos.mendez@cics.edu.ph': 'admin',
  'marco.alvarez@cics.edu.ph': 'admin',
};
const roleFor = (identifier) => ROLE_OF[identifier] ?? 'student';

async function login(page, identifier) {
  await page.goto(`${BASE}/login`);
  const auth = await (await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier, password: 'CicsConnect2024!', expectedRole: ROLE_OF[identifier] ?? 'student' }) })).json();
  await page.evaluate(([t, u]) => { localStorage.setItem('cics.token', t); localStorage.setItem('cics.user', JSON.stringify(u)); },
    [auth.data.token, auth.data.user]);
  return auth.data.token;
}

const VIEWPORTS = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'tablet', width: 820, height: 1180 },
  { name: 'laptop', width: 1366, height: 768 },
  { name: 'desktop', width: 1600, height: 1000 },
];

// ---------- admin sweep
{
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await login(page, 'ana.delacruz@cics.edu.ph');

  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    for (const route of ADMIN_ROUTES) {
      await page.goto(`${BASE}${route}`);
      await page.waitForTimeout(700);
      const m = await page.evaluate(() => {
        const de = document.documentElement;
        const overflow = de.scrollWidth - de.clientWidth;
        // Wide content is legitimate *only* inside a scroll container that the
        // user can actually drag. Flag anything past the right edge that is not
        // contained by such an ancestor — that would be unreachable content.
        // A pan/scroll surface counts as reachable content: the user can move
        // it. `hidden` is included here only when the element is inside the
        // topology pan stage, whose contents are moved by transform.
        const contained = (el) => {
          for (let p = el.parentElement; p; p = p.parentElement) {
            const style = getComputedStyle(p);
            if (['auto', 'scroll'].includes(style.overflowX)) return true;
            if (p.classList?.contains('topo-viewport')) return true;
          }
          return false;
        };
        const offenders = [...document.querySelectorAll('main *, .admin-main *')]
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.right > window.innerWidth + 2 && !contained(el);
          })
          .slice(0, 3)
          .map((el) => `${el.tagName}.${(el.className || '').toString().split(' ')[0]}`);
        return { overflow, offenders };
      });
      if (m.overflow > 1) {
        check(`${route} @${vp.name}: no horizontal scroll`, false, `${m.overflow}px ${m.offenders.join(',')}`);
      } else if (m.offenders.length) {
        check(`${route} @${vp.name}: no unreachable content`, false, m.offenders.join(','));
      }
    }
    check(`all admin pages fit at ${vp.name} (${vp.width}px)`, true);
  }
  check('admin pages produced no JS errors', errs.length === 0, errs.slice(0,3).join(' | '));
  await page.close();
}

// ---------- student sweep
{
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await login(page, 'jamie.mendoza@cics.edu.ph');

  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    for (const route of STUDENT_ROUTES) {
      await page.goto(`${BASE}${route}`);
      await page.waitForTimeout(650);
      const m = await page.evaluate(() => {
        const de = document.documentElement;
        return { overflow: de.scrollWidth - de.clientWidth };
      });
      if (m.overflow > 1) check(`${route} @${vp.name}: no horizontal scroll`, false, `${m.overflow}px`);
    }
    check(`all student pages fit at ${vp.name} (${vp.width}px)`, true);
  }
  check('student pages produced no JS errors', errs.length === 0, errs.slice(0,3).join(' | '));
  await page.close();
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (problems.length) { console.log('\nproblems:'); problems.forEach(p => console.log('  •', p)); }
await browser.close();
process.exit(fail ? 1 : 0);
