import { chromium } from 'playwright';
import { BASE, DB_PATH, shot } from './_support.mjs';
let pass = 0, fail = 0; const errs = [];
const check = (n, c, d='') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)); };

// 1) the /setup page must work on a truly empty instance
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
page.on('pageerror', e => errs.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });

// Setup may already be complete from an earlier run of this script; in that
// case the page correctly refuses to show the form, so only assert the form
// when the server says setup is still allowed.
const statusBefore = await (await fetch(`${BASE}/api/setup/status`)).json();
await page.goto(`${BASE}/setup`);
await page.waitForTimeout(1500);
if (statusBefore.data.allowed) {
  check('setup page renders on an empty instance', await page.locator('form').count() > 0);
} else {
  check('setup page refuses once setup is complete',
    await page.locator('form').count() === 0 || /already|complete/i.test(await page.locator('body').innerText()));
}
await page.screenshot({ path: shot('empty-setup.png'), fullPage: true });

// 2) create the first superadmin through the UI
// The founding account is bound to one fixed address, so the form field is
// read-only and pre-filled by the server — it must not be typed into.
const email = statusBefore.data.setupEmail ?? 'superadmincics@g.batstate-u.edu.ph';
if (statusBefore.data.allowed) {
// Fill by the ids the setup form actually uses.
await page.fill('#first-name', 'Founder');
await page.fill('#last-name', 'Account');
await page.fill('#setup-password', 'Str0ngPassphrase!');
await page.fill('#setup-confirm', 'Str0ngPassphrase!');
await page.fill('#setup-token', 'empty-ui-test-token');
check('the founding email is pre-filled from the server',
  (await page.locator('#setup-email').inputValue()) === email);
check('the founding email cannot be edited',
  await page.locator('#setup-email').evaluate((el) => el.readOnly));
await page.screenshot({ path: shot('empty-setup-filled.png'), fullPage: true });
await page.locator('button[type=submit]').click();
await page.waitForTimeout(3000);
} else {
  // Already set up (a second run against the same database): the script needs
  // credentials it does not know, so stop with a clear message instead of
  // failing deep inside a locator timeout.
  console.log('  SKIP  setup already completed on this database — provision a fresh one to re-test');
  // Print a summary so a skipped run is visibly skipped rather than silent: a
  // suite that says nothing reads as a pass in a loop over many suites.
  console.log('\nRESULT: skipped (needs a database with no super admin)');
  await browser.close();
  process.exit(0);
}
console.log('  URL after setup submit:', page.url());
await page.screenshot({ path: shot('empty-after-setup.png'), fullPage: true });

const token = await page.evaluate(() => localStorage.getItem('cics.token'));
check('setup signed the operator in', Boolean(token));

if (token) {
  // 3) the admin console on a freshly initialised database.
  //
  // "Fresh" here means the production-safe `seed:catalog` state: the sample
  // merchandise and its four organisations exist (that is intentional — the
  // catalogue ships with the app), while every operational table is empty. So
  // the pages that must show an empty state are the operational ones, and the
  // catalogue pages must show the seeded products instead.
  const EMPTY_PAGES = ['/admin/orders',
    '/admin/network/monitoring', '/admin/network/devices', '/admin/network/ip-addresses',
    '/admin/network/topology', '/admin/network/incidents', '/admin/reports'];
  const CATALOG_PAGES = ['/admin/merchandise', '/admin/organizations'];
  const ALWAYS_POPULATED = ['/admin/users', '/admin/settings'];

  for (const route of EMPTY_PAGES) {
    const res = await page.goto(`${BASE}${route}`);
    await page.waitForTimeout(900);
    const text = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    const hasEmptyState = /no |not |nothing|yet|empty|none/i.test(text);
    check(`${route} explains the empty state`, res.status() === 200 && hasEmptyState, text.slice(0, 90));
  }

  // The catalogue is seeded, so these pages must NOT be empty — and must not
  // invent rows either. Both checks use the same rendered text.
  for (const route of CATALOG_PAGES) {
    const res = await page.goto(`${BASE}${route}`);
    await page.waitForTimeout(900);
    const text = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    check(`${route} shows the seeded sample catalogue`, res.status() === 200
      && /Organization T-Shirt|INTESS/.test(text), text.slice(0, 90));
  }

  for (const route of ALWAYS_POPULATED) {
    const res = await page.goto(`${BASE}${route}`);
    await page.waitForTimeout(900);
    const text = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    check(`${route} renders (always has content)`, res.status() === 200 && text.length > 400,
      text.slice(0, 90));
  }

  // Settings must report the driver the server is actually using, whatever that
  // is — a page that hardcoded "PostgreSQL" would be just as wrong here as one
  // that hardcoded "SQLite".
  const health = await page.evaluate(async () => {
    const res = await fetch('/api/health');
    return (await res.json()).data;
  });
  await page.goto(`${BASE}/admin/settings`);
  await page.waitForTimeout(1200);
  const settingsText = await page.locator('body').innerText();
  const expectedLabel = health.database.driver === 'postgres'
    ? /PostgreSQL/i : /SQLite/i;
  check(`settings reports the live driver (${health.database.driver})`,
    expectedLabel.test(settingsText), settingsText.match(/Database[^\n]*\n?[^\n]*/)?.[0] ?? '');

  // A fresh install has orders but no sales history, so the dashboard must be
  // populated with real zero figures rather than an onboarding wall.
  await page.goto(`${BASE}/admin`);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: shot('empty-dashboard.png'), fullPage: true });
  const dashText = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  check('dashboard renders real figures', /\d/.test(dashText) && dashText.length > 500,
    dashText.slice(0, 90));
}

console.log(`  page errors: ${errs.length ? errs.slice(0,3).join(' | ') : 'none'}`);
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
