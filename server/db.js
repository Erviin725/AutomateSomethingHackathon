// Database pool and idempotent schema. Everything here is plain tables, indexes and
// constraints (no functions, triggers or domains), because Replit does not copy those
// from the development database to the production database.

import pg from 'pg';
import { ROOM_TYPES } from './catalog.js';
import { HOTEL_INFO_SEED } from './hotel-info.js';

// Keep DATE columns as 'YYYY-MM-DD' strings instead of JS Dates (avoids timezone shifts).
pg.types.setTypeParser(1082, (v) => v);

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  connectionTimeoutMillis: 8000,
  idleTimeoutMillis: 30000,
  statement_timeout: 8000,
});

pool.on('error', (err) => {
  // An idle client died (e.g. the database restarted). The pool replaces it.
  console.error('[db] idle client error:', err.message);
});

export const state = {
  ready: false,
  lastError: null,
  btreeGist: false,
  exclusionConstraint: false,
  roomNightsGuard: false,
};

export const CONSTRAINTS = {
  roomNightsPk: 'room_nights_pk',
  exclusion: 'reservations_no_overlap',
  idempotency: 'reservations_idem_uq',
  reservationPk: 'reservations_pk',
};

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS rooms (
  room_id          SERIAL PRIMARY KEY,
  room_number      TEXT NOT NULL UNIQUE,
  room_type        TEXT NOT NULL,
  max_guests       INT  NOT NULL CHECK (max_guests > 0),
  price_per_night  INT  NOT NULL CHECK (price_per_night >= 0),
  active           BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS reservations (
  reservation_id    TEXT NOT NULL,
  room_id           INT  NOT NULL REFERENCES rooms(room_id),
  guest_name        TEXT NOT NULL,
  guest_email       TEXT NOT NULL,
  guest_phone       TEXT NOT NULL,
  check_in          DATE NOT NULL,
  check_out         DATE NOT NULL,
  number_of_guests  INT  NOT NULL CHECK (number_of_guests > 0),
  number_of_nights  INT  NOT NULL CHECK (number_of_nights > 0),
  price_per_night   INT  NOT NULL,
  total_price       INT  NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('CONFIRMED', 'CANCELLED')),
  source            TEXT NOT NULL CHECK (source IN ('WEBSITE', 'AI_CHAT', 'AI_VOICE', 'ADMIN')),
  idempotency_key   TEXT NOT NULL,
  notes             TEXT NOT NULL DEFAULT '',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ${CONSTRAINTS.reservationPk} PRIMARY KEY (reservation_id),
  CONSTRAINT ${CONSTRAINTS.idempotency} UNIQUE (idempotency_key),
  CONSTRAINT reservations_dates_ck CHECK (check_out > check_in)
);

CREATE INDEX IF NOT EXISTS reservations_room_dates_idx
  ON reservations (room_id, check_in, check_out) WHERE status = 'CONFIRMED';
CREATE INDEX IF NOT EXISTS reservations_check_in_idx ON reservations (check_in);

-- Overlap guard (decision D1): one row per occupied room-night. The primary key makes a
-- double booking impossible, even for requests that arrive at the same moment.
CREATE TABLE IF NOT EXISTS room_nights (
  room_id         INT  NOT NULL REFERENCES rooms(room_id),
  night           DATE NOT NULL,
  reservation_id  TEXT NOT NULL REFERENCES reservations(reservation_id) ON DELETE CASCADE,
  CONSTRAINT ${CONSTRAINTS.roomNightsPk} PRIMARY KEY (room_id, night)
);
CREATE INDEX IF NOT EXISTS room_nights_reservation_idx ON room_nights (reservation_id);

CREATE TABLE IF NOT EXISTS hotel_info (
  key         TEXT PRIMARY KEY,
  label       TEXT NOT NULL,
  value       TEXT NOT NULL,
  sort_order  INT  NOT NULL DEFAULT 0
);
`;

async function ensureExclusionConstraint(client) {
  if (process.env.HP_SKIP_EXCLUSION_CONSTRAINT === '1') {
    console.warn('[db] HP_SKIP_EXCLUSION_CONSTRAINT=1: not creating the exclusion constraint (test mode).');
    return;
  }
  try {
    await client.query('CREATE EXTENSION IF NOT EXISTS btree_gist');
  } catch (err) {
    console.warn(`[db] btree_gist not available (${err.message}). Using the room_nights guard only.`);
    return;
  }
  const { rowCount } = await client.query('SELECT 1 FROM pg_constraint WHERE conname = $1', [CONSTRAINTS.exclusion]);
  if (rowCount > 0) return;
  try {
    await client.query(`
      ALTER TABLE reservations ADD CONSTRAINT ${CONSTRAINTS.exclusion}
      EXCLUDE USING gist (room_id WITH =, daterange(check_in, check_out, '[)') WITH &&)
      WHERE (status = 'CONFIRMED')`);
    console.log('[db] exclusion constraint created.');
  } catch (err) {
    console.warn(`[db] could not create the exclusion constraint (${err.message}). room_nights guard still active.`);
  }
}

export async function refreshGuardState(client = pool) {
  const ext = await client.query("SELECT 1 FROM pg_extension WHERE extname = 'btree_gist'");
  const exc = await client.query('SELECT 1 FROM pg_constraint WHERE conname = $1', [CONSTRAINTS.exclusion]);
  const pk = await client.query('SELECT 1 FROM pg_constraint WHERE conname = $1', [CONSTRAINTS.roomNightsPk]);
  state.btreeGist = ext.rowCount > 0;
  state.exclusionConstraint = exc.rowCount > 0;
  state.roomNightsGuard = pk.rowCount > 0;
}

async function seedStatic(client) {
  for (const type of ROOM_TYPES) {
    for (const roomNumber of type.rooms) {
      // DO NOTHING keeps prices that were edited in the database.
      await client.query(
        `INSERT INTO rooms (room_number, room_type, max_guests, price_per_night)
         VALUES ($1, $2, $3, $4) ON CONFLICT (room_number) DO NOTHING`,
        [roomNumber, type.code, type.max_guests, type.price_per_night],
      );
    }
  }
  for (const [i, item] of HOTEL_INFO_SEED.entries()) {
    await client.query(
      `INSERT INTO hotel_info (key, label, value, sort_order) VALUES ($1, $2, $3, $4)
       ON CONFLICT (key) DO NOTHING`,
      [item.key, item.label, item.value, i],
    );
  }
}

export async function ensureSchema() {
  const client = await pool.connect();
  try {
    await client.query(SCHEMA_SQL);
    await ensureExclusionConstraint(client);
    await seedStatic(client);
    await refreshGuardState(client);
    state.ready = true;
    state.lastError = null;
  } finally {
    client.release();
  }
}

/** Retries until the database is reachable; the HTTP server keeps running meanwhile. */
export async function initDatabaseWithRetry() {
  if (!process.env.DATABASE_URL) {
    state.lastError = 'DATABASE_URL is not set. Add PostgreSQL to the Replit app.';
    console.error(`[db] ${state.lastError}`);
    return;
  }
  for (let attempt = 1; ; attempt += 1) {
    try {
      await ensureSchema();
      console.log(`[db] schema ready (btree_gist=${state.btreeGist}, exclusion=${state.exclusionConstraint}, room_nights=${state.roomNightsGuard}).`);
      return;
    } catch (err) {
      state.lastError = err.message;
      const wait = Math.min(30000, 1000 * 2 ** Math.min(attempt, 5));
      console.error(`[db] init attempt ${attempt} failed: ${err.message}. Retrying in ${wait / 1000}s.`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

/** Runs fn(client) inside BEGIN/COMMIT; rolls back on any error. */
export async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* connection may be gone */ }
    throw err;
  } finally {
    client.release();
  }
}
