import { chromium } from 'playwright';
const BASE = process.env.BASE_URL || 'http://localhost:3000';
let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n} ${d}`)); };
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [];
page.on('pageerror', e => errs.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
await page.waitForTimeout(500);

const geo = () => page.evaluate(() => {
  const sw = document.querySelector('[data-role-switch]');
  const thumb = document.querySelector('[data-role-thumb]');
  const sr = sw.getBoundingClientRect(), tr = thumb.getBoundingClientRect();
  const act = document.querySelector('[data-role-tab].is-active');
  const ar = act.getBoundingClientRect();
  // The reference pill is inset inside its cell, not cell-sized, so the
  // invariant is "centred and symmetric", not "same box as the cell".
  const insetL = tr.left - ar.left;
  const insetR = ar.right - tr.right;
  return {
    active: act.dataset.roleTab,
    thumbLeft: +(tr.left - sr.left).toFixed(1), thumbW: +tr.width.toFixed(1),
    actLeft: +(ar.left - sr.left).toFixed(1), actW: +ar.width.toFixed(1),
    cellCentre: +((ar.left - sr.left) + ar.width / 2).toFixed(2),
    pillCentre: +((tr.left - sr.left) + tr.width / 2).toFixed(2),
    insetL: +insetL.toFixed(2), insetR: +insetR.toFixed(2),
    label: act.querySelector('span').textContent.trim(),
    hint: document.querySelector('[data-role-hint]').textContent.trim(),
    identifierLabel: document.querySelector('[data-identifier-label]').textContent.trim(),
    thumbBg: getComputedStyle(thumb).backgroundColor,
    activeColor: getComputedStyle(act).color,
    inactiveColor: getComputedStyle(document.querySelector('[data-role-tab]:not(.is-active)')).color,
    registerVisible: !document.querySelector('#register-foot').classList.contains('hidden'),
  };
});

// ---- initial state
let s = await geo();
check('default role is Student', s.active === 'student', s.active);
check('Student hint matches spec', s.hint === 'Sign in with your CICS student account.', s.hint);
check('thumb starts centred on the active option',
  Math.abs(s.cellCentre - s.pillCentre) < 1, `${s.pillCentre} vs ${s.cellCentre}`);

// ---- click through every role
const EXPECT = {
  super_admin: { label: 'Superadmin', hint: 'Sign in to the system administration portal.' },
  admin:       { label: 'Admin',      hint: 'Sign in to the merchandise management portal.' },
  student:     { label: 'Student',    hint: 'Sign in with your CICS student account.' },
};
for (const [role, exp] of Object.entries(EXPECT)) {
  await page.click(`[data-role-tab="${role}"]`);
  await page.waitForTimeout(320);   // let the transition settle
  s = await geo();
  check(`${exp.label}: becomes active`, s.active === role, s.active);
  check(`${exp.label}: hint updates`, s.hint === exp.hint, s.hint);
  check(`${exp.label}: thumb follows`, Math.abs(s.cellCentre - s.pillCentre) < 1,
    `${s.pillCentre} vs ${s.cellCentre}`);
  // Inset equally on both sides — a 1px error here reads as a lopsided pill.
  check(`${exp.label}: pill is symmetric inside its cell`,
    Math.abs(s.insetL - s.insetR) < 1, `${s.insetL} / ${s.insetR}`);
  check(`${exp.label}: pill is narrower than its cell (reference inset)`,
    s.thumbW < s.actW - 4, `${s.thumbW} vs ${s.actW}`);
  check(`${exp.label}: aria-selected correct`,
    await page.getAttribute(`[data-role-tab="${role}"]`, 'aria-selected') === 'true');
}

// ---- visual tokens
s = await geo();
check('active thumb is the CICS blue', s.thumbBg === 'rgb(37, 99, 235)', s.thumbBg);
check('active text is white', s.activeColor === 'rgb(255, 255, 255)', s.activeColor);
check('inactive text matches the reference ink', s.inactiveColor === 'rgb(102, 111, 124)', s.inactiveColor);
check('register link visible only for Student', s.registerVisible === true);

// ---- keyboard
await page.focus('[data-role-tab].is-active');
await page.keyboard.press('ArrowLeft');
await page.waitForTimeout(320);
s = await geo();
check('ArrowLeft moves to Admin', s.active === 'admin', s.active);
check('focus follows the selection', await page.evaluate(() => document.activeElement?.dataset?.roleTab) === 'admin');
await page.keyboard.press('Home');
await page.waitForTimeout(320);
check('Home jumps to the first option', (await geo()).active === 'super_admin');
await page.keyboard.press('End');
await page.waitForTimeout(320);
check('End jumps to the last option', (await geo()).active === 'student');
check('exactly one tab is in the tab order',
  await page.evaluate(() => [...document.querySelectorAll('[data-role-tab]')].filter(t => t.tabIndex === 0).length) === 1);

// ---- focus ring is visible on the control itself
// :focus-visible only matches after keyboard interaction, so drive it with the
// keyboard rather than element.focus(), and target the tab, not whatever Tab
// happens to land on next.
await page.keyboard.press('End');            // back onto the Student tab
await page.waitForTimeout(120);
const ring = await page.evaluate(() => {
  const el = document.activeElement;
  const cs = getComputedStyle(el);
  return { tag: el.tagName, role: el.dataset?.roleTab, outlineWidth: cs.outlineWidth,
           outlineStyle: cs.outlineStyle, offset: cs.outlineOffset };
});
check('focus lands on the active role tab', ring.role === 'student', JSON.stringify(ring));
check('keyboard focus gets a visible outline',
  ring.outlineStyle !== 'none' && parseFloat(ring.outlineWidth) >= 2, JSON.stringify(ring));

console.log(`  page errors: ${errs.length ? errs.join(' | ') : 'none'}`);
check('no console/page errors', errs.length === 0, errs[0]);
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
