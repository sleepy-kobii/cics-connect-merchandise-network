
import { validateEnv } from '../server/config/env.js';
import { initDatabase } from '../server/db/index.js';
import { buildApp } from '../server/app.js';

// Validate production environment variables.
validateEnv();

// Build the Express application.
const app = buildApp();

// Initialize the database once per function instance.
let databaseReady;

export default async function handler(req, res) {
  databaseReady ??= initDatabase();

  await databaseReady;

  return app(req, res);
}
