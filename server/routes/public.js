// Public endpoints used by the website (no auth). Never return other guests' data here.

import { asyncRouter } from '../async-router.js';
import { pool, state, refreshGuardState } from '../db.js';
import { ROOM_TYPES } from '../catalog.js';
import { todayISO, HOTEL_TZ } from '../dates.js';
import { configStatus } from '../auth.js';
import { getDemoRange } from '../seed.js';
import { getHotelInfo } from '../reports.js';
import { computeAvailability, createReservation, toPublicView } from '../booking.js';
import { requireFields, parseRoomType, parseStay, parseGuests, checkCapacity, parseNewReservation, parseUuid } from '../validate.js';
import { dbUnavailable } from '../errors.js';

const VERSION = '1.0.0';
const startedAt = Date.now();
export const router = asyncRouter();

router.get('/health', async (req, res) => {
  let db = 'error';
  let roomsActive = 0;
  if (state.ready) {
    try {
      await refreshGuardState();
      roomsActive = (await pool.query('SELECT count(*)::int AS n FROM rooms WHERE active')).rows[0].n;
      db = 'ok';
    } catch (err) {
      state.lastError = err.message;
    }
  }
  const guard = state.roomNightsGuard || state.exclusionConstraint;
  const ok = db === 'ok' && guard;
  const demo = getDemoRange();
  res.status(ok ? 200 : 503).json({
    ok,
    environment: process.env.REPLIT_DEPLOYMENT === '1' ? 'production' : 'development',
    db,
    ...(db === 'ok' ? {} : { db_error: String(state.lastError || 'database not ready').slice(0, 200) }),
    overlap_guard: {
      room_nights_unique: state.roomNightsGuard,
      exclusion_constraint: state.exclusionConstraint,
      btree_gist: state.btreeGist,
    },
    rooms_active: roomsActive,
    today: todayISO(),
    timezone: HOTEL_TZ,
    demo_range: { check_in: demo.check_in, check_out: demo.check_out, in_future: demo.in_future },
    config: configStatus(),
    version: VERSION,
    uptime_seconds: Math.round((Date.now() - startedAt) / 1000),
  });
});

// Demo defaults for the hero buttons, so they work without extra secrets. Both are public
// links (the n8n hosted chat and ElevenLabs' public "talk to" page), not credentials.
// PUBLIC_CHAT_URL / ELEVENLABS_AGENT_ID override them.
const DEMO_CHAT_URL = 'https://ervinhaxhija.app.n8n.cloud/webhook/7d756394-4ca3-4a98-89a8-e04d096011c1/chat';
const DEMO_AGENT_ID = 'agent_6401m93v4r9seyfs5cfrbpm82dsw';

// Public, non-secret settings for the website (chat link, voice widget, hotel "today").
router.get('/site-config', (req, res) => {
  const agentId = process.env.ELEVENLABS_AGENT_ID || DEMO_AGENT_ID;
  res.json({
    ok: true,
    today: todayISO(),
    chat_url: process.env.PUBLIC_CHAT_URL || DEMO_CHAT_URL,
    voice_url: `https://elevenlabs.io/app/talk-to?agent_id=${encodeURIComponent(agentId)}`,
    elevenlabs_agent_id: process.env.ELEVENLABS_AGENT_ID || null,
  });
});

// Everything below needs the database.
router.use((req, res, next) => (state.ready ? next() : next(dbUnavailable())));

router.get('/room-types', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT room_type, count(*)::int AS total_rooms, min(price_per_night)::int AS price_per_night
     FROM rooms WHERE active GROUP BY room_type`,
  );
  const byType = new Map(rows.map((r) => [r.room_type, r]));
  res.json({
    ok: true,
    currency: 'EUR',
    room_types: ROOM_TYPES.map((t) => ({
      room_type: t.code,
      name: t.name,
      max_guests: t.max_guests,
      price_per_night: byType.get(t.code)?.price_per_night ?? t.price_per_night,
      total_rooms: byType.get(t.code)?.total_rooms ?? 0,
      description: t.description,
      image_url: t.image_url,
    })),
  });
});

router.get('/hotel-info', async (req, res) => {
  res.json({ ok: true, hotel_info: await getHotelInfo() });
});

/** Shared by the website and the AI tool endpoint. */
export async function availabilityFromBody(body) {
  requireFields(body, ['check_in', 'check_out']);
  const roomType = parseRoomType(body.room_type, { allowAny: true });
  const today = todayISO();
  const stay = parseStay(body.check_in, body.check_out, { today });
  const guests = parseGuests(body.number_of_guests, 1);
  checkCapacity(guests, roomType);
  return computeAvailability({ ...stay, guests, roomType, today });
}

router.post('/availability', async (req, res) => {
  res.json(await availabilityFromBody(req.body || {}));
});

router.post('/reservations', async (req, res) => {
  const body = req.body || {};
  const input = parseNewReservation(body, { extraRequired: ['idempotency_key'] });
  const key = parseUuid(body.idempotency_key);
  const { reservation, replay } = await createReservation(input, { source: 'WEBSITE', idempotencyKey: `WEBSITE:${key}` });
  res.status(replay ? 200 : 201).json({ ok: true, idempotent_replay: replay, reservation: toPublicView(reservation) });
});
