#!/usr/bin/env node
/**
 * Creates the single production administrator account.
 *
 * The production database starts empty by design (no demo users, no sample
 * password). This script provisions exactly one super admin so the deployment
 * is usable after the first migration.
 *
 * Usage (PowerShell):
 *   $env:DATABASE_URL    = "postgresql://..."
 *   $env:ADMIN_EMAIL     = "superadmincics@g.batstate-u.edu.ph"
 *   $env:ADMIN_PASSWORD  = "<at least 12 chars>"
 *   $env:ADMIN_FIRST_NAME = "Ana"      # optional
 *   $env:ADMIN_LAST_NAME  = "Dela Cruz" # optional
 *   npm run create-admin
 *
 * The address is fixed, matching the /setup form: this script is an alternative
 * front door to the same account, not a way around the rule. Refuses to run if
 * any super_admin already exists, so it can never silently overwrite a live one.
 */
import bcrypt from 'bcryptjs';
import { initDatabase, db, closeDatabase } from '../server/db/index.js';
import { config } from '../server/config/env.js';

const MIN_PASSWORD = 12;

function fail(message) {
  console.error(`\n  ERROR  ${message}\n`);
  process.exit(1);
}

async function main() {
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || '';
  const firstName = (process.env.ADMIN_FIRST_NAME || 'CICS').trim();
  const lastName = (process.env.ADMIN_LAST_NAME || 'Administrator').trim();

  if (!email) fail(`ADMIN_EMAIL is required (${config.setupEmail}).`);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('ADMIN_EMAIL is not a valid email address.');
  if (email !== config.setupEmail) {
    fail(`The founding super admin must use ${config.setupEmail}, not ${email}.`);
  }
  if (!password) fail('ADMIN_PASSWORD is required.');
  if (password.length < MIN_PASSWORD) fail(`ADMIN_PASSWORD must be at least ${MIN_PASSWORD} characters.`);

  await initDatabase();

  const existingAdmin = await db().get(
    "SELECT id, email FROM users WHERE role = 'super_admin' LIMIT 1", [],
  );
  if (existingAdmin) {
    await closeDatabase();
    fail(`A super admin already exists (${existingAdmin.email}). Refusing to create another.`);
  }

  const emailTaken = await db().get('SELECT id FROM users WHERE email = ?', [email]);
  if (emailTaken) {
    await closeDatabase();
    fail(`An account with ${email} already exists.`);
  }

  const userCode = await nextUserCode();
  const hash = bcrypt.hashSync(password, 12); // cost 12 for the one privileged account

  const info = await db().run(`
    INSERT INTO users (user_code, student_id, first_name, last_name, email, password_hash,
                       role, organization_id, status, mobile_number)
    VALUES (?, NULL, ?, ?, ?, ?, 'super_admin', NULL, 'active', NULL)
  `, [userCode, firstName, lastName, email, hash]);

  console.log(`\n  Created super admin ${email} (${userCode}, id ${info.id}).`);
  console.log('  Store the password in your password manager — it is not recoverable from the hash.\n');

  await closeDatabase();
}

async function nextUserCode() {
  const row = await db().get(
    "SELECT user_code FROM users WHERE user_code LIKE 'USR-%' ORDER BY id DESC LIMIT 1", [],
  );
  const next = row ? Number(row.user_code.slice(4)) + 1 : 1;
  return `USR-${String(next).padStart(4, '0')}`;
}

main().catch(async (err) => {
  console.error('\n  Failed:', err.message);
  await closeDatabase().catch(() => {});
  process.exitCode = 1;
});
