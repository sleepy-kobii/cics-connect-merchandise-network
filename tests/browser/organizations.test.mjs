/**
 * Organization management — browser regression (Super Admin).
 *
 * Walks the real UI: list + search/filter, details dialog, the guarded delete
 * dialog in both of its states (blocked: records must be kept → deactivate is
 * offered; safe: empty organization → permanent delete), the create dialog,
 * and a narrow-viewport pass. Assertions are on visible UI state; API calls
 * reuse the browser session's token so the one-session-per-account rule is
 * not tripped. Nothing here touches production; run against a seeded local
 * server (SQLite or PostgreSQL).
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { BASE, PROJECT_ROOT } from './_support.mjs';

const OUT = join(PROJECT_ROOT, 'tests', 'screenshots');
mkdirSync(OUT, { recursive: true });
const PW = 'CicsConnect2024!';
const SEED_SUPER = 'ana.delacruz@cics.edu.ph';
const HISTORICAL_CODE = 'INTESS'; // seeded organization with members, products and orders

let pass = 0, fail = 0;
const defects = []; // page errors / unexpected console errors only
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => defects.push(`PAGEERROR: ${e.message}`));
const EXPECTED = [/status of 409/]; // the refused DELETE (if the UI ever issues one) is the assertion itself
page.on('console', (m) => {
  if (m.type() !== 'error') return;
  const text = m.text();
  if (EXPECTED.some((re) => re.test(text))) return;
  defects.push(`CONSOLE: ${text.slice(0, 160)}`);
});

async function login(email, role) {
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.evaluate(() => localStorage.clear()).catch(() => {});
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  if (role !== 'student') await page.click(`[data-role-tab="${role}"]`);
  await page.fill('#identifier', email);
  await page.fill('#password', PW);
  await Promise.all([
    page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 }),
    page.click('#login-submit'),
  ]);
}

const token = () => page.evaluate(() => {
  const key = Object.keys(localStorage).find((k) => /token/i.test(k));
  return key ? localStorage.getItem(key) : null;
});
async function api(path, { method = 'GET', body } = {}) {
  const t = await token();
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(t ? { Authorization: `Bearer ${t}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

const suffix = Date.now().toString().slice(-5);
const NEW_CODE = `BR${suffix}`;
const NEW_NAME = `Browser Test Organization ${suffix}`;

await login(SEED_SUPER, 'super_admin');
check('super admin signs in through the Superadmin portal', page.url().includes('/admin'), page.url());

/* ------------------------------------------------------------ list + filters */
await page.goto(`${BASE}/admin/organizations`, { waitUntil: 'networkidle' });
await page.waitForSelector('[data-org-card]', { timeout: 15000 });
const cards = await page.locator('[data-org-card]').count();
check('organization cards render', cards >= 4, `${cards} cards`);
check('search and status/category filters are present', await page.locator('#org-search').count() === 1
  && await page.locator('#org-status').count() === 1 && await page.locator('#org-category').count() === 1);
check('every card offers View, Edit, Catalog and Delete', await page.locator('[data-view]').count() === cards
  && await page.locator('[data-edit]').count() === cards && await page.locator('[data-delete]').count() === cards);

await page.fill('#org-search', HISTORICAL_CODE);
await page.waitForTimeout(300);
const afterSearch = await page.locator('[data-org-card]').count();
check('search narrows the list to the matching organization', afterSearch === 1, `${afterSearch}`);
check('result counter reflects the filter', /1 of \d+ shown/.test(await page.locator('.filter-bar').innerText()));
await page.fill('#org-search', '');
await page.selectOption('#org-status', 'inactive');
await page.waitForTimeout(300);
const inactiveCards = await page.locator('[data-org-card]').count();
const inactiveBadges = await page.locator('[data-org-card] .badge--gray').count();
check('status filter shows only inactive organizations', inactiveCards === inactiveBadges, `${inactiveCards} cards / ${inactiveBadges} inactive badges`);
await page.selectOption('#org-status', '');
const categories = await page.locator('#org-category option').count();
await page.selectOption('#org-category', { index: 1 });
await page.waitForTimeout(300);
const catCards = await page.locator('[data-org-card]').count();
check('category filter narrows or keeps the list', categories >= 2 && catCards >= 1 && catCards <= cards, `${catCards}`);
await page.selectOption('#org-category', '');
await page.waitForTimeout(300);
check('clearing the filters restores the full list', await page.locator('[data-org-card]').count() === cards);
await page.screenshot({ path: join(OUT, 'org-list.png'), fullPage: true });

/* ------------------------------------------------------------------ details */
const histCard = page.locator('[data-org-card]', { hasText: HISTORICAL_CODE }).first();
await histCard.locator('[data-view]').click();
await page.waitForSelector('.modal .org-identity', { timeout: 10000 });
await page.waitForSelector('.modal .table', { timeout: 10000 });
const detailsText = (await page.locator('.modal').innerText()).replace(/\s+/g, ' ');
check('details dialog shows the organization identity', detailsText.includes('Organization details') && detailsText.includes(HISTORICAL_CODE));
check('details dialog lists members and merchandise', /members \(\d+/i.test(detailsText) && /merchandise \(\d+/i.test(detailsText) && detailsText.includes('@cics.edu.ph'), detailsText.slice(0, 200));
check('details dialog reports deletion as Blocked for an organization with records', /Deletion\s*Blocked/i.test(detailsText));
check('details dialog offers Delete… and Deactivate actions', await page.locator('.modal [data-act="delete"]').count() === 1
  && await page.locator('.modal [data-act="deactivate"]').count() === 1);
await page.waitForTimeout(350); await page.waitForTimeout(350); await page.screenshot({ path: join(OUT, 'org-details.png'), fullPage: true });
await page.click('.modal [data-act="cancel"]');
await page.waitForTimeout(300);
check('details dialog closes', await page.locator('.modal').count() === 0);

/* ------------------------------------------------- delete: BLOCKED state */
await histCard.locator('[data-delete]').click();
await page.waitForSelector('.modal .alert--warn', { timeout: 10000 });
const blockedText = (await page.locator('.modal').innerText()).replace(/\s+/g, ' ');
check('blocked dialog names the organization and code', blockedText.includes(HISTORICAL_CODE) && /cannot be deleted/i.test(blockedText));
check('blocked dialog explains what must be preserved (members, products, orders)',
  /members and organization administrators/i.test(blockedText) && /products/i.test(blockedText) && /orders/i.test(blockedText));
check('blocked dialog offers deactivation and no permanent delete', await page.locator('.modal [data-act="deactivate"]').count() === 1
  && await page.locator('.modal [data-act="confirm"]').count() === 0);
await page.waitForTimeout(350); await page.waitForTimeout(350); await page.screenshot({ path: join(OUT, 'org-delete-blocked.png'), fullPage: true });
await page.click('.modal [data-act="cancel"]');
await page.waitForTimeout(300);
const stillThere = await api('/api/admin/organizations');
check('cancelled blocked delete leaves every organization in place', stillThere.json.data.some((o) => o.code === HISTORICAL_CODE));

/* ------------------------------------------------------ create through UI */
await page.click('#add-org');
await page.waitForSelector('.modal #o-code', { timeout: 5000 });
await page.fill('#o-code', NEW_CODE);
await page.fill('#o-name', NEW_NAME);
await page.fill('#o-desc', 'Created by tests/browser/organizations.test.mjs');
await page.click('.modal [data-act="save"]');
await page.waitForSelector(`[data-org-card="${NEW_NAME}"], [data-org-card]:has-text("${NEW_NAME}")`, { timeout: 10000 }).catch(() => {});
const created = (await api('/api/admin/organizations')).json.data.find((o) => o.code === NEW_CODE);
check('new organization appears after the create dialog', Boolean(created) && created.hasRecords === false, JSON.stringify(created ?? null).slice(0, 120));
await page.screenshot({ path: join(OUT, 'org-created.png'), fullPage: true });

/* ------------------------------------------------------ delete: SAFE state */
if (created) {
  const newCard = page.locator(`[data-org-card="${created.id}"]`);
  await newCard.locator('[data-delete]').click();
  await page.waitForSelector('.modal .alert--info', { timeout: 10000 });
  const safeText = (await page.locator('.modal').innerText()).replace(/\s+/g, ' ');
  check('safe dialog names the organization and code', safeText.includes(NEW_CODE) && safeText.includes(NEW_NAME));
  check('safe dialog states there are no members, products, cart lines or orders', /no members, products, cart lines, or orders/i.test(safeText));
  const confirm = page.locator('.modal [data-act="confirm"]');
  check('safe dialog offers exactly one explicit permanent-delete button', await confirm.count() === 1 && /Delete .* permanently/i.test(await confirm.innerText()));
  await page.waitForTimeout(350); await page.screenshot({ path: join(OUT, 'org-delete-safe.png'), fullPage: true });
  await confirm.click();
  await page.waitForTimeout(900);
  const after = await api('/api/admin/organizations');
  check('confirmed delete removes the organization', !after.json.data.some((o) => o.id === created.id));
  check('dialog closes after the delete', await page.locator('.modal').count() === 0);
  const logs = await api('/api/admin/activity-logs?action=organization.delete&limit=5');
  check('deletion is in the activity log with the administrator', (logs.json?.data ?? []).some((l) => l.entityId === created.id && l.meta?.code === NEW_CODE && /Dela Cruz/i.test(l.actor ?? '')));
}

/* ----------------------------------------------------------- narrow viewport */
await page.setViewportSize({ width: 390, height: 844 });
await page.goto(`${BASE}/admin/organizations`, { waitUntil: 'networkidle' });
await page.waitForSelector('[data-org-card]', { timeout: 15000 });
const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
check('narrow viewport: cards render without horizontal overflow', overflow <= 1, `${overflow}px`);
check('narrow viewport: delete action is reachable on every card', await page.locator('[data-delete]').count() === cards);
await page.screenshot({ path: join(OUT, 'org-mobile.png'), fullPage: true });

await browser.close();

check('no page errors or unexpected console errors', defects.length === 0, defects.join(' | ').slice(0, 300));
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
