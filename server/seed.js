// Demo seed + reset. All guests are fictional.
//
// For the demo range [DEMO_CHECK_IN, DEMO_CHECK_OUT) the seed leaves exactly:
//   Double Standard Balcony  1 room free  (103 — booked right up to check-in and from check-out)
//   Double Standard          2 rooms free (105, 106)
//   Double Business Economy  2 rooms free (202, 203)
//   Single Business Economy  1 room free  (206)
// Background stays around "today" make the dashboard look like a working hotel. They are
// skipped automatically when they would touch the demo range or another seeded stay.

import { withTransaction } from './db.js';
import { HOTEL_INFO_SEED } from './hotel-info.js';
import { loadRooms, insertReservationRow } from './booking.js';
import { addDays, diffDays, isValidISO, todayISO } from './dates.js';

export function getDemoRange(today = todayISO()) {
  const ci = (process.env.DEMO_CHECK_IN || '').trim();
  const co = (process.env.DEMO_CHECK_OUT || '').trim();
  let problem = null;
  if (!ci || !co) problem = 'DEMO_CHECK_IN / DEMO_CHECK_OUT are not set.';
  else if (!isValidISO(ci) || !isValidISO(co)) problem = 'DEMO_CHECK_IN / DEMO_CHECK_OUT must be YYYY-MM-DD dates.';
  else if (co <= ci) problem = 'DEMO_CHECK_OUT must be after DEMO_CHECK_IN.';
  else if (diffDays(ci, co) > 30) problem = 'The demo range is longer than 30 nights.';
  const configured = !problem;
  const inFuture = configured && ci >= today;
  if (configured && !inFuture) problem = `The demo check-in ${ci} is before today (${today}). Change DEMO_CHECK_IN / DEMO_CHECK_OUT and reset.`;
  return { configured, check_in: ci || null, check_out: co || null, in_future: inFuture, problem };
}

const DEMO_STAYS = [
  // room, check-in offset from A, check-out offset (from A when fromStart, else from B), guest index, guests, source
  { room: '101', ci: ['A', -2], co: ['B', 1], g: 0, n: 2, source: 'WEBSITE' },
  { room: '102', ci: ['A', 0], co: ['B', 2], g: 1, n: 2, source: 'ADMIN' },
  { room: '103', ci: ['A', -3], co: ['A', 0], g: 2, n: 2, source: 'WEBSITE' },
  { room: '103', ci: ['B', 0], co: ['B', 2], g: 3, n: 1, source: 'AI_CHAT' },
  { room: '104', ci: ['A', -1], co: ['B', 1], g: 4, n: 2, source: 'ADMIN' },
  { room: '201', ci: ['A', 0], co: ['B', 0], g: 5, n: 1, source: 'WEBSITE' },
  { room: '204', ci: ['A', -1], co: ['B', 0], g: 6, n: 1, source: 'WEBSITE' },
  { room: '205', ci: ['A', 0], co: ['B', 1], g: 7, n: 1, source: 'AI_VOICE' },
];

const BACKGROUND_STAYS = [
  // room, check-in offset from today, nights, guest index, guests, source
  { room: '105', ci: -2, nights: 4, g: 8, n: 2, source: 'WEBSITE' },
  { room: '106', ci: 0, nights: 3, g: 9, n: 2, source: 'ADMIN' },
  { room: '202', ci: -3, nights: 3, g: 10, n: 1, source: 'WEBSITE' },
  { room: '203', ci: -1, nights: 2, g: 11, n: 2, source: 'AI_CHAT' },
  { room: '206', ci: 1, nights: 3, g: 12, n: 1, source: 'WEBSITE' },
  { room: '101', ci: 2, nights: 3, g: 13, n: 2, source: 'AI_VOICE' },
  { room: '104', ci: 4, nights: 3, g: 14, n: 2, source: 'WEBSITE' },
  { room: '201', ci: -1, nights: 3, g: 15, n: 2, source: 'ADMIN' },
  { room: '102', ci: -1, nights: 2, g: 16, n: 2, source: 'WEBSITE' },
  { room: '204', ci: 5, nights: 3, g: 17, n: 1, source: 'WEBSITE' },
  { room: '103', ci: 6, nights: 2, g: 18, n: 2, source: 'WEBSITE' },
  { room: '202', ci: 8, nights: 4, g: 19, n: 2, source: 'ADMIN' },
];

const GUESTS = [
  ['Marko Nikolovski', '+389 70 555 101'], ['Elena Stojanova', '+389 71 555 102'], ['Lukas Becker', '+49 151 5550 1003'],
  ['Sara Jovanovska', '+389 72 555 104'], ['Ivan Petrov', '+359 88 555 1005'], ['Tomas Novak', '+420 601 555 106'],
  ['Jana Kostova', '+389 75 555 107'], ['Daniel Ristov', '+389 76 555 108'], ['Ana Trajkovska', '+389 70 555 109'],
  ['Petar Dimitrov', '+389 71 555 110'], ['Maja Ilievska', '+389 72 555 111'], ['Emma Fischer', '+43 660 555 1112'],
  ['Nikola Georgiev', '+389 75 555 113'], ['Laura Rossi', '+39 333 555 1114'], ['Stefan Markovski', '+389 76 555 115'],
  ['Ivana Popova', '+389 77 555 116'], ['Aleksandar Trajkov', '+389 78 555 117'], ['Mia Schneider', '+49 160 5550 118'],
  ['Bojan Angelov', '+389 70 555 119'], ['Katerina Spasovska', '+389 71 555 120'],
];

function emailFor(name) {
  return `${name.toLowerCase().replace(/[^a-z]+/g, '.')}@example.com`;
}

function overlaps(a, b) {
  return a.checkIn < b.checkOut && a.checkOut > b.checkIn;
}

export function buildSeedPlan(today, demo) {
  const plan = [];
  if (demo.configured) {
    const A = demo.check_in;
    const B = demo.check_out;
    const at = ([base, off]) => addDays(base === 'A' ? A : B, off);
    for (const s of DEMO_STAYS) plan.push({ ...s, checkIn: at(s.ci), checkOut: at(s.co), kind: 'demo' });
  }
  for (const s of BACKGROUND_STAYS) {
    const stay = { ...s, checkIn: addDays(today, s.ci), checkOut: addDays(today, s.ci + s.nights), kind: 'background' };
    const touchesDemo = demo.configured && overlaps(stay, { checkIn: demo.check_in, checkOut: demo.check_out });
    const clashes = plan.some((p) => p.room === stay.room && overlaps(p, stay));
    if (!touchesDemo && !clashes) plan.push(stay);
  }
  return plan.map((p, i) => {
    const [name, phone] = GUESTS[p.g % GUESTS.length];
    // Seed bookings look like they were made in the past, so "created today" stats only show live bookings.
    const createdDate = [addDays(p.checkIn, -10), addDays(today, -1)].sort()[0];
    return {
      id: `HP-${1001 + i}`,
      roomNumber: p.room,
      guestName: name,
      guestEmail: emailFor(name),
      guestPhone: phone,
      checkIn: p.checkIn,
      checkOut: p.checkOut,
      nights: diffDays(p.checkIn, p.checkOut),
      guests: p.n,
      source: p.source,
      idempotencyKey: `SEED:${1001 + i}`,
      notes: p.kind === 'demo' ? 'Demo seed' : '',
      createdAt: `${createdDate}T09:${String(10 + (i % 50)).padStart(2, '0')}:00Z`,
    };
  });
}

export async function resetDemoData({ includeHotelInfo = false } = {}) {
  const today = todayISO();
  const demo = getDemoRange(today);
  const warnings = [];
  if (demo.problem) warnings.push(demo.problem);
  const plan = buildSeedPlan(today, demo);

  await withTransaction(async (client) => {
    await client.query('DELETE FROM room_nights');
    await client.query('DELETE FROM reservations');
    if (includeHotelInfo) {
      for (const [i, item] of HOTEL_INFO_SEED.entries()) {
        await client.query(
          `INSERT INTO hotel_info (key, label, value, sort_order) VALUES ($1, $2, $3, $4)
           ON CONFLICT (key) DO UPDATE SET label = EXCLUDED.label, value = EXCLUDED.value, sort_order = EXCLUDED.sort_order`,
          [item.key, item.label, item.value, i],
        );
      }
    }
    const rooms = new Map((await loadRooms(client)).map((r) => [r.room_number, r]));
    for (const p of plan) {
      const room = rooms.get(p.roomNumber);
      if (!room) throw new Error(`Seed room ${p.roomNumber} is missing or inactive.`);
      await insertReservationRow(client, { ...p, room });
    }
  });

  return {
    ok: true,
    reservations_seeded: plan.length,
    demo_range: { check_in: demo.check_in, check_out: demo.check_out, in_future: demo.in_future },
    warnings,
  };
}
