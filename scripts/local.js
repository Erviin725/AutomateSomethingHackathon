// Local Postgres + app for testing on a laptop (no Docker needed).
//
//   npm run test:local   fresh database → start app → run the smoke test → stop
//   npm run dev:local    persistent database → start app on http://localhost:5000 and keep running
//
// Uses throwaway local-only credentials (below). Never use these on Replit.
// Set HP_SKIP_EXCLUSION_CONSTRAINT=1 to test the room_nights-only guard (no btree_gist).

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import pgLib from 'pg';
import { todayISO, addDays } from '../server/dates.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.argv[2] === 'test' ? 'test' : 'dev';
// Separate clusters so `test:local` can run while `dev:local` is up.
const dataDir = path.join(root, '.pg-local', mode === 'test' ? 'test-data' : 'data');
const PG_PORT = mode === 'test' ? 54330 : 54329;
const APP_PORT = mode === 'test' ? 5055 : Number(process.env.PORT) || 5000;
const skipExclusion = process.env.HP_SKIP_EXCLUSION_CONSTRAINT === '1';
const dbName = mode === 'test' ? `hotel_test_${skipExclusion ? 'nogist' : 'full'}` : 'hotel_dev';

const LOCAL_ENV = {
  ADMIN_PASSWORD: 'local-admin',
  SESSION_SECRET: 'local-session-secret-not-for-production',
  SERVICE_KEY_CHAT: 'local-chat-key',
  SERVICE_KEY_VOICE: 'local-voice-key',
  EXPORT_KEY: 'local-export-key',
  DEMO_CHECK_IN: process.env.DEMO_CHECK_IN || addDays(todayISO(), 14),
  DEMO_CHECK_OUT: process.env.DEMO_CHECK_OUT || addDays(todayISO(), 16),
};

const pg = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: 'postgres',
  password: 'postgres',
  port: PG_PORT,
  persistent: true,
  onLog: () => {},
});

async function startDatabase() {
  fs.mkdirSync(path.dirname(dataDir), { recursive: true });
  if (!fs.existsSync(path.join(dataDir, 'PG_VERSION'))) {
    console.log('[local] initialising local Postgres (first run only)...');
    await pg.initialise();
  }
  await pg.start();
  const admin = new pgLib.Client({ connectionString: `postgres://postgres:postgres@localhost:${PG_PORT}/postgres` });
  await admin.connect();
  try {
    if (mode === 'test') await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (rowCount === 0) await admin.query(`CREATE DATABASE ${dbName}`);
  } finally {
    await admin.end();
  }
}

function startApp() {
  const env = {
    ...process.env,
    ...LOCAL_ENV,
    DATABASE_URL: `postgres://postgres:postgres@localhost:${PG_PORT}/${dbName}`,
    PORT: String(APP_PORT),
  };
  delete env.REPLIT_DEPLOYMENT;
  const logFile = path.join(root, '.pg-local', `app-${mode}.log`);
  const child = spawn(process.execPath, [path.join(root, 'server', 'index.js')], {
    cwd: root,
    env,
    stdio: mode === 'test' ? ['ignore', fs.openSync(logFile, 'w'), fs.openSync(logFile, 'a')] : 'inherit',
  });
  return { child, logFile };
}

async function waitForHealth(base) {
  for (let i = 0; i < 60; i += 1) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('app did not become healthy within 30 s');
}

async function main() {
  await startDatabase();
  const base = `http://localhost:${APP_PORT}`;
  const { child, logFile } = startApp();
  const stopAll = async () => {
    if (child.exitCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await exited;
    }
    await pg.stop().catch(() => {});
  };
  process.on('SIGINT', () => stopAll().then(() => process.exit(0)));

  try {
    await waitForHealth(base);
  } catch (err) {
    console.error(`[local] ${err.message}. App log: ${logFile}`);
    await stopAll();
    process.exit(1);
  }

  if (mode === 'dev') {
    child.on('exit', async (code) => {
      console.error(`[local] app exited (code ${code}). Stopping local Postgres.`);
      await pg.stop().catch(() => {});
      process.exit(code || 1);
    });
    console.log(`\n[local] App:    ${base}`);
    console.log(`[local] Admin password: ${LOCAL_ENV.ADMIN_PASSWORD}   Chat key: ${LOCAL_ENV.SERVICE_KEY_CHAT}`);
    console.log(`[local] Demo range: ${LOCAL_ENV.DEMO_CHECK_IN} → ${LOCAL_ENV.DEMO_CHECK_OUT}. Ctrl+C to stop.\n`);
    return;
  }

  const smoke = spawn(process.execPath, [path.join(root, 'scripts', 'smoke.js'), base, '--allow-dev'], {
    cwd: root,
    env: { ...process.env, ...LOCAL_ENV },
    stdio: 'inherit',
  });
  const code = await new Promise((resolve) => smoke.on('exit', resolve));
  console.log(`[local] app log: ${logFile}`);
  await stopAll();
  process.exitCode = code ?? 1; // embedded-postgres hooks process.exit, so set exitCode too
  process.exit(code ?? 1);
}

main().catch(async (err) => {
  console.error('[local] failed:', err?.message || err || `unknown error (is another local Postgres already using port ${PG_PORT}?)`);
  await pg.stop().catch(() => {});
  process.exitCode = 1;
  process.exit(1);
});
