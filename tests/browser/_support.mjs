/**
 * Shared paths and defaults for the browser suites.
 *
 * The suites used to sit in the project root, so they could say `'shots/foo.png'`
 * or `'data/cics-connect.db'` and those resolved relative to whatever directory
 * the shell happened to be in. They now live in `tests/browser/`, which broke
 * every one of those paths. Resolving from the project root here means a suite
 * behaves the same whether it is run from the root, from `tests/`, or from
 * anywhere else.
 */
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Same value, used where "the project root" reads better than "root". */
export const PROJECT_ROOT = ROOT;

/** Absolute path to a file inside the project, e.g. `projectPath('data', 'x.db')`. */
export function projectPath(...parts) {
  return join(ROOT, ...parts);
}

/** Where screenshots land. Created on demand so a fresh clone does not fail. */
export const SHOTS = projectPath('shots');
mkdirSync(SHOTS, { recursive: true });

/** Absolute path to a screenshot file. */
export function shot(name) {
  return join(SHOTS, name);
}

/** Base URL of the running server. Override with BASE_URL to target another port. */
export const BASE = process.env.BASE_URL || 'http://localhost:3000';

/** Absolute path to the SQLite database the suites inspect directly. */
export const DB_PATH = process.env.DB_PATH || projectPath('data', 'cics-connect.db');
