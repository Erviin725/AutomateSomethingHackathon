// The booking service: the ONLY code that reads or writes reservations.
// Every write runs in a transaction; the room_nights primary key (plus the exclusion
// constraint when available) makes overlapping CONFIRMED stays on one room impossible.

import crypto from 'node:crypto';
import { pool, withTransaction, CONSTRAINTS } from './db.js';
import { ROOM_TYPES, roomTypeName } from './catalog.js';
import { addDays, diffDays, displayDate, weekdayName, todayISO, parseDateInput } from './dates.js';
import { badRequest, conflict, notFound } from './errors.js';
import { LIMITS, parseStay, parseGuests, checkCapacity, parseContact, parseRoomType, parseNotes, isBlank } from './validate.js';

export const PAYMENT_TEXT = 'Payment at reception on arrival. No online payment is taken.';

// ---------------------------------------------------------------- read helpers

export async function loadRooms(client = pool) {
  const { rows } = await client.query(
    'SELECT room_id, room_number, room_type, max_guests, price_per_night FROM rooms WHERE active ORDER BY room_number',
  );
  return rows;
}

/** Map room_id → [[check_in, check_out], ...] of CONFIRMED stays overlapping [from, to). */
async function loadBusy(client, from, to) {
  const { rows } = await client.query(
    `SELECT room_id, check_in, check_out FROM reservations
     WHERE status = 'CONFIRMED' AND check_in < $2 AND check_out > $1`,
    [from, to],
  );
  const busy = new Map();
  for (const r of rows) {
    if (!busy.has(r.room_id)) busy.set(r.room_id, []);
    busy.get(r.room_id).push([r.check_in, r.check_out]);
  }
  return busy;
}

function isFree(busy, roomId, checkIn, checkOut) {
  // ISO date strings compare correctly as strings. Conflict: a.in < b.out AND a.out > b.in
  return !(busy.get(roomId) || []).some(([ci, co]) => ci < checkOut && co > checkIn);
}

const SELECT_RESERVATION = `
  SELECT r.*, rm.room_number, rm.room_type
  FROM reservations r JOIN rooms rm ON rm.room_id = r.room_id`;

function spokenId(id) {
  return id.replace(/[^A-Z0-9]/gi, '').split('').join(', ');
}

export function toPublicView(row) {
  return {
    reservation_id: row.reservation_id,
    reservation_id_spoken: spokenId(row.reservation_id),
    status: row.status,
    room_type: row.room_type,
    room_type_name: roomTypeName(row.room_type),
    room_number: row.room_number,
    check_in: row.check_in,
    check_in_weekday: weekdayName(row.check_in),
    check_in_display: displayDate(row.check_in),
    check_out: row.check_out,
    check_out_weekday: weekdayName(row.check_out),
    check_out_display: displayDate(row.check_out),
    nights: row.number_of_nights,
    number_of_guests: row.number_of_guests,
    price_per_night: row.price_per_night,
    total_price: row.total_price,
    currency: 'EUR',
    payment: PAYMENT_TEXT,
    guest_name: row.guest_name,
    guest_email: row.guest_email,
    guest_phone: row.guest_phone,
    source: row.source,
    created_at: row.created_at,
  };
}

export function toAdminView(row) {
  return { ...toPublicView(row), room_id: row.room_id, notes: row.notes, updated_at: row.updated_at };
}

export async function getReservationRow(id, client = pool) {
  const { rows } = await client.query(`${SELECT_RESERVATION} WHERE r.reservation_id = $1`, [id]);
  return rows[0] || null;
}

async function findIdByIdempotencyKey(key, client = pool) {
  const { rows } = await client.query('SELECT reservation_id FROM reservations WHERE idempotency_key = $1', [key]);
  return rows[0]?.reservation_id || null;
}

// ---------------------------------------------------------------- availability

function typeSummaries(rooms, busy, checkIn, checkOut, nights, guests) {
  return ROOM_TYPES.map((type) => {
    const typeRooms = rooms.filter((r) => r.room_type === type.code);
    const roomsLeft = typeRooms.filter((r) => isFree(busy, r.room_id, checkIn, checkOut)).length;
    const price = typeRooms[0]?.price_per_night ?? type.price_per_night;
    const fits = guests <= type.max_guests;
    const available = roomsLeft > 0 && fits;
    let reason = null;
    if (!fits) reason = 'TOO_MANY_GUESTS';
    else if (roomsLeft === 0) reason = 'FULLY_BOOKED';
    return {
      room_type: type.code,
      name: type.name,
      max_guests: type.max_guests,
      price_per_night: price,
      rooms_left: roomsLeft,
      fits_guests: fits,
      available,
      unavailable_reason: reason,
      nights,
      total_price: nights * price,
    };
  });
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function buildSummary(a) {
  const head = `For ${a.check_in_display} to ${a.check_out_display} (${plural(a.nights, 'night')}, ${plural(a.number_of_guests, 'guest')}): `;
  const parts = [];
  const req = a.requested_room_type ? a.room_types.find((t) => t.room_type === a.requested_room_type) : null;
  const list = (types) => types.map((t) => `${t.name} (${plural(t.rooms_left, 'room')} left, EUR ${t.total_price} total)`).join(', ');
  if (req) {
    if (req.available) {
      parts.push(`${req.name} is available: ${plural(req.rooms_left, 'room')} left, EUR ${req.total_price} total (EUR ${req.price_per_night} per night).`);
      if (a.alternatives.other_room_types.length) parts.push(`Other available room types: ${list(a.alternatives.other_room_types)}.`);
    } else {
      parts.push(`${req.name} is fully booked.`);
      if (a.alternatives.other_room_types.length) parts.push(`Available instead: ${list(a.alternatives.other_room_types)}.`);
      else parts.push('No other room type is available for these dates.');
    }
  } else {
    const avail = a.room_types.filter((t) => t.available);
    if (avail.length) parts.push(`Available: ${list(avail)}.`);
    else parts.push('No room type is available for these dates.');
  }
  if (a.alternatives.nearby_dates.length) {
    parts.push(`Nearby dates with availability: ${a.alternatives.nearby_dates
      .map((n) => `${n.check_in_display} to ${n.check_out_display} (${n.name}, EUR ${n.total_price} total)`)
      .join('; ')}.`);
  }
  return head + parts.join(' ');
}

/** Inputs must already be validated (see validate.js). */
export async function computeAvailability({ checkIn, checkOut, nights, guests, roomType = null, today = todayISO() }) {
  const rooms = await loadRooms();
  const busy = await loadBusy(pool, addDays(checkIn, -7), addDays(checkOut, 7));
  const types = typeSummaries(rooms, busy, checkIn, checkOut, nights, guests);
  const requested = roomType ? types.find((t) => t.room_type === roomType) : null;

  let others = types.filter((t) => t.available && t.room_type !== roomType);
  if (requested) {
    others.sort((x, y) => Math.abs(x.price_per_night - requested.price_per_night) - Math.abs(y.price_per_night - requested.price_per_night)
      || y.price_per_night - x.price_per_night);
  } else {
    others.sort((x, y) => y.price_per_night - x.price_per_night);
  }
  others = others.map((t) => ({ room_type: t.room_type, name: t.name, rooms_left: t.rooms_left, max_guests: t.max_guests, total_price: t.total_price }));

  const nearby = [];
  const needNearby = requested ? !requested.available : !types.some((t) => t.available);
  if (needNearby) {
    for (let step = 1; step <= 7 && nearby.length < 3; step += 1) {
      for (const shift of [step, -step]) {
        if (nearby.length >= 3) break;
        const ci = addDays(checkIn, shift);
        const co = addDays(checkOut, shift);
        if (ci < today || diffDays(today, ci) > LIMITS.maxDaysAhead) continue;
        const windowTypes = typeSummaries(rooms, busy, ci, co, nights, guests)
          .filter((t) => t.available && (!roomType || t.room_type === roomType))
          .sort((x, y) => y.price_per_night - x.price_per_night);
        const pick = windowTypes[0];
        if (!pick) continue;
        nearby.push({
          check_in: ci,
          check_in_display: displayDate(ci),
          check_out: co,
          check_out_display: displayDate(co),
          nights,
          room_type: pick.room_type,
          name: pick.name,
          rooms_left: pick.rooms_left,
          total_price: pick.total_price,
        });
      }
    }
  }

  const result = {
    ok: true,
    today,
    check_in: checkIn,
    check_in_weekday: weekdayName(checkIn),
    check_in_display: displayDate(checkIn),
    check_out: checkOut,
    check_out_weekday: weekdayName(checkOut),
    check_out_display: displayDate(checkOut),
    nights,
    number_of_guests: guests,
    currency: 'EUR',
    requested_room_type: roomType,
    requested_room_type_available: requested ? requested.available : null,
    room_types: types,
    alternatives: { other_room_types: others, nearby_dates: nearby },
  };
  result.summary = buildSummary(result);
  return result;
}

// ---------------------------------------------------------------- writes

function newReservationId() {
  return `HP-${crypto.randomInt(2000, 10000)}`;
}

function isOverlapError(err) {
  return (err.code === '23505' && err.constraint === CONSTRAINTS.roomNightsPk)
    || (err.code === '23P01');
}

async function insertNights(client, roomId, reservationId, checkIn, checkOut) {
  await client.query(
    `INSERT INTO room_nights (room_id, night, reservation_id)
     SELECT $1, d::date, $2 FROM generate_series($3::date, $4::date - 1, interval '1 day') AS d`,
    [roomId, reservationId, checkIn, checkOut],
  );
}

/** Low-level insert used by create and by the seed. Caller owns the transaction. */
export async function insertReservationRow(client, r) {
  await client.query(
    `INSERT INTO reservations (reservation_id, room_id, guest_name, guest_email, guest_phone, check_in, check_out,
       number_of_guests, number_of_nights, price_per_night, total_price, status, source, idempotency_key, notes,
       created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'CONFIRMED',$12,$13,$14, COALESCE($15::timestamptz, now()), COALESCE($15::timestamptz, now()))`,
    [r.id, r.room.room_id, r.guestName, r.guestEmail, r.guestPhone, r.checkIn, r.checkOut, r.guests, r.nights,
      r.room.price_per_night, r.nights * r.room.price_per_night, r.source, r.idempotencyKey, r.notes || '', r.createdAt || null],
  );
  await insertNights(client, r.room.room_id, r.id, r.checkIn, r.checkOut);
}

/** One room, own transaction. Returns {status: 'ok'|'replay'|'conflict', id}. */
async function tryRoom(room, data) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const id = newReservationId();
    try {
      await withTransaction((client) => insertReservationRow(client, { ...data, id, room }));
      return { status: 'ok', id };
    } catch (err) {
      if (err.code === '23505' && err.constraint === CONSTRAINTS.reservationPk) continue; // ID taken, new ID
      if (err.code === '23505' && err.constraint === CONSTRAINTS.idempotency) {
        const existing = await findIdByIdempotencyKey(data.idempotencyKey);
        if (existing) return { status: 'replay', id: existing };
      }
      if (isOverlapError(err)) return { status: 'conflict' };
      if (err.code === '40P01' && attempt < 2) continue; // deadlock: retry
      throw err;
    }
  }
  throw new Error('Could not generate a unique reservation ID.');
}

/**
 * Creates a reservation. `input` comes from validate.parseNewReservation.
 * Returns { reservation: row, replay: boolean } or throws ApiError (409 NO_AVAILABILITY).
 */
export async function createReservation(input, { source, idempotencyKey, roomNumber = null, notes = '', today = todayISO() }) {
  const existingId = await findIdByIdempotencyKey(idempotencyKey);
  if (existingId) return { reservation: await getReservationRow(existingId), replay: true };

  const rooms = await loadRooms();
  let roomType = input.roomType;
  let candidates;
  if (roomNumber) {
    const room = rooms.find((r) => r.room_number === String(roomNumber).trim());
    if (!room) throw badRequest('INVALID_FIELD', `Room ${String(roomNumber).slice(0, 10)} does not exist.`, { field: 'room_number' });
    roomType = room.room_type;
    checkCapacity(input.guests, roomType);
    candidates = [room];
  } else {
    candidates = rooms.filter((r) => r.room_type === roomType);
  }

  const busy = await loadBusy(pool, input.checkIn, input.checkOut);
  const data = { ...input, source, idempotencyKey, notes };
  for (const room of candidates.filter((r) => isFree(busy, r.room_id, input.checkIn, input.checkOut))) {
    const result = await tryRoom(room, data);
    if (result.status === 'ok' || result.status === 'replay') {
      return { reservation: await getReservationRow(result.id), replay: result.status === 'replay' };
    }
  }

  const availability = await computeAvailability({ ...input, roomType, today });
  const message = roomNumber
    ? `Room ${roomNumber} is not free for the whole stay from ${displayDate(input.checkIn)} to ${displayDate(input.checkOut)}.`
    : `The reservation has NOT been made: no ${roomTypeName(roomType)} room is free for the whole stay from ${displayDate(input.checkIn)} to ${displayDate(input.checkOut)}.`;
  throw conflict('NO_AVAILABILITY', message, { availability });
}

function appendNote(existing, line) {
  return existing ? `${existing}\n${line}` : line;
}

export async function cancelReservation(id, reason) {
  return withTransaction(async (client) => {
    const { rows } = await client.query(`${SELECT_RESERVATION} WHERE r.reservation_id = $1 FOR UPDATE OF r`, [id]);
    const cur = rows[0];
    if (!cur) throw notFound(`Reservation ${String(id).slice(0, 20)} not found.`);
    if (cur.status === 'CANCELLED') return { alreadyCancelled: true, reservation: cur };
    const note = isBlank(reason) ? cur.notes : appendNote(cur.notes, `Cancelled: ${String(reason).trim().slice(0, 300)}`);
    await client.query(
      "UPDATE reservations SET status = 'CANCELLED', notes = $2, updated_at = now() WHERE reservation_id = $1",
      [id, note],
    );
    await client.query('DELETE FROM room_nights WHERE reservation_id = $1', [id]);
    return { alreadyCancelled: false, reservation: await getReservationRow(id, client) };
  });
}

const COMPARE_FIELDS = ['room_id', 'check_in', 'check_out', 'number_of_guests', 'number_of_nights', 'price_per_night',
  'total_price', 'guest_name', 'guest_email', 'guest_phone', 'notes'];

/** Admin modification. Same transaction + overlap guard as create. */
export async function modifyReservation(id, body, { today = todayISO() } = {}) {
  return withTransaction(async (client) => {
    const { rows } = await client.query(`${SELECT_RESERVATION} WHERE r.reservation_id = $1 FOR UPDATE OF r`, [id]);
    const cur = rows[0];
    if (!cur) throw notFound(`Reservation ${String(id).slice(0, 20)} not found.`);
    if (cur.status !== 'CONFIRMED') {
      throw conflict('INVALID_STATUS', `Reservation ${id} is cancelled and cannot be modified.`, { status: cur.status });
    }
    const has = (k) => !isBlank(body[k]);
    const rooms = await loadRooms(client);

    let targetRoom = null;
    let newType = cur.room_type;
    if (has('room_number')) {
      targetRoom = rooms.find((r) => r.room_number === String(body.room_number).trim());
      if (!targetRoom) throw badRequest('INVALID_FIELD', `Room ${String(body.room_number).slice(0, 10)} does not exist.`, { field: 'room_number' });
      newType = targetRoom.room_type;
    } else if (has('room_type')) {
      newType = parseRoomType(body.room_type);
    }

    const checkInRaw = has('check_in') ? body.check_in : cur.check_in;
    const checkOutRaw = has('check_out') ? body.check_out : cur.check_out;
    // Check-in rules (not in the past, ≤ 365 days ahead) apply only when check-in really changes,
    // so an in-house guest whose check-in is in the past can still be extended.
    const enforce = has('check_in') && parseDateInput(body.check_in, { notBefore: today }) !== cur.check_in;
    const stay = parseStay(checkInRaw, checkOutRaw, { today, enforceCheckInRules: enforce });
    const guests = has('number_of_guests') ? parseGuests(body.number_of_guests) : cur.number_of_guests;
    checkCapacity(guests, newType);
    const contact = parseContact({
      guest_name: has('guest_name') ? body.guest_name : cur.guest_name,
      guest_email: has('guest_email') ? body.guest_email : cur.guest_email,
      guest_phone: has('guest_phone') ? body.guest_phone : cur.guest_phone,
    });
    const notes = body.notes !== undefined ? parseNotes(body.notes) : cur.notes;

    const datesChanged = stay.checkIn !== cur.check_in || stay.checkOut !== cur.check_out;
    const roomChanged = targetRoom && targetRoom.room_id !== cur.room_id;
    const typeChanged = newType !== cur.room_type;

    if (datesChanged || roomChanged || typeChanged) {
      let candidates;
      if (targetRoom) candidates = [targetRoom];
      else if (!typeChanged) {
        const same = rooms.find((r) => r.room_id === cur.room_id);
        candidates = [same, ...rooms.filter((r) => r.room_type === newType && r.room_id !== cur.room_id)].filter(Boolean);
      } else candidates = rooms.filter((r) => r.room_type === newType);

      await client.query('DELETE FROM room_nights WHERE reservation_id = $1', [id]);
      let placed = null;
      for (const room of candidates) {
        await client.query('SAVEPOINT try_room');
        try {
          await client.query(
            `UPDATE reservations SET room_id = $2, check_in = $3, check_out = $4, number_of_nights = $5,
               price_per_night = $6, total_price = $7, updated_at = now()
             WHERE reservation_id = $1`,
            [id, room.room_id, stay.checkIn, stay.checkOut, stay.nights, room.price_per_night, stay.nights * room.price_per_night],
          );
          await insertNights(client, room.room_id, id, stay.checkIn, stay.checkOut);
          await client.query('RELEASE SAVEPOINT try_room');
          placed = room;
          break;
        } catch (err) {
          await client.query('ROLLBACK TO SAVEPOINT try_room');
          if (isOverlapError(err)) continue;
          throw err;
        }
      }
      if (!placed) {
        throw conflict('NO_AVAILABILITY', targetRoom
          ? `Room ${targetRoom.room_number} is not free for the whole stay from ${displayDate(stay.checkIn)} to ${displayDate(stay.checkOut)}.`
          : `No ${roomTypeName(newType)} room is free for the whole stay from ${displayDate(stay.checkIn)} to ${displayDate(stay.checkOut)}.`);
      }
    }

    await client.query(
      `UPDATE reservations SET guest_name = $2, guest_email = $3, guest_phone = $4, number_of_guests = $5, notes = $6,
         updated_at = now() WHERE reservation_id = $1`,
      [id, contact.guestName, contact.guestEmail, contact.guestPhone, guests, notes],
    );
    const updated = await getReservationRow(id, client);
    const changed = COMPARE_FIELDS.filter((f) => String(updated[f]) !== String(cur[f]))
      .map((f) => (f === 'room_id' ? 'room_number' : f === 'number_of_nights' ? 'nights' : f));
    return { reservation: updated, changedFields: changed };
  });
}
