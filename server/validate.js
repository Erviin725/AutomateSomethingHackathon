// Server-side validation for every booking path (website, AI tools, admin).
// Order follows API_CONTRACT.md §1:
// MISSING_FIELD → INVALID_ROOM_TYPE → INVALID_DATES → PAST_DATE → TOO_FAR_AHEAD →
// STAY_TOO_LONG → CAPACITY_EXCEEDED → INVALID_FIELD.

import { normalizeRoomType, ROOM_TYPES, ROOM_TYPE_BY_CODE, MAX_GUESTS_ANY_TYPE } from './catalog.js';
import { parseDateInput, todayISO, addDays, diffDays, displayDate } from './dates.js';
import { badRequest } from './errors.js';

export const LIMITS = { maxNights: 30, maxDaysAhead: 365, notesMax: 500 };

const FIELD_LABELS = {
  room_type: 'room type',
  check_in: 'check-in date',
  check_out: 'check-out date',
  number_of_guests: 'number of guests',
  guest_name: 'full name',
  guest_email: 'email address',
  guest_phone: 'phone number',
  conversation_id: 'conversation ID',
  idempotency_key: 'idempotency key',
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isBlank(v) {
  return v === undefined || v === null || String(v).trim() === '';
}

export function requireFields(body, fields) {
  const missing = fields.filter((f) => isBlank(body[f]));
  if (missing.length > 0) {
    throw badRequest('MISSING_FIELD', `Please provide: ${missing.map((f) => FIELD_LABELS[f] || f).join(', ')}.`, { fields: missing });
  }
}

// Words an AI agent may send instead of leaving room_type empty. Accepted only where the type is optional.
const NO_PREFERENCE = new Set(['any', 'all', 'none', 'either', 'nopreference', 'anyroom', 'allrooms', 'anytype', 'alltypes',
  'anyroomtype', 'allroomtypes', 'null', 'undefined', 'na']);

/**
 * Returns a room type code, null when blank, or throws INVALID_ROOM_TYPE.
 * `allowAny` (availability only) also maps "any", "all", "no preference" and similar to null.
 */
export function parseRoomType(value, { allowAny = false } = {}) {
  if (isBlank(value)) return null;
  if (allowAny && NO_PREFERENCE.has(String(value).toLowerCase().replace(/[^a-z]/g, ''))) return null;
  const code = normalizeRoomType(value);
  if (!code) {
    throw badRequest(
      'INVALID_ROOM_TYPE',
      `"${String(value).slice(0, 60)}" is not one of our room types. Our room types are: ${ROOM_TYPES.map((t) => t.name).join(', ')}.`,
      { valid_room_types: ROOM_TYPES.map((t) => ({ room_type: t.code, name: t.name })) },
    );
  }
  return code;
}

/**
 * Validates a stay. `enforceCheckInRules` is false only when an admin edits a reservation
 * without changing its check-in (so an in-house guest can be extended).
 */
export function parseStay(checkInRaw, checkOutRaw, { today = todayISO(), enforceCheckInRules = true } = {}) {
  const checkIn = parseDateInput(checkInRaw, { notBefore: today });
  if (!checkIn) {
    throw badRequest('INVALID_DATES', `The check-in date "${String(checkInRaw).slice(0, 40)}" is not a valid date. Please use the format YYYY-MM-DD.`, { field: 'check_in' });
  }
  const checkOut = parseDateInput(checkOutRaw, { after: checkIn });
  if (!checkOut) {
    throw badRequest('INVALID_DATES', `The check-out date "${String(checkOutRaw).slice(0, 40)}" is not a valid date. Please use the format YYYY-MM-DD.`, { field: 'check_out' });
  }
  if (checkOut <= checkIn) {
    throw badRequest('INVALID_DATES', `The check-out date (${displayDate(checkOut)}) must be after the check-in date (${displayDate(checkIn)}).`, { field: 'check_out' });
  }
  if (enforceCheckInRules && checkIn < today) {
    throw badRequest('PAST_DATE', `The check-in date ${displayDate(checkIn)} is in the past. Today is ${displayDate(today)}.`, { field: 'check_in', today });
  }
  if (enforceCheckInRules && diffDays(today, checkIn) > LIMITS.maxDaysAhead) {
    throw badRequest('TOO_FAR_AHEAD', `Bookings can be made at most ${LIMITS.maxDaysAhead} days ahead, so the latest possible check-in is ${displayDate(addDays(today, LIMITS.maxDaysAhead))}.`, { field: 'check_in', today });
  }
  const nights = diffDays(checkIn, checkOut);
  if (nights > LIMITS.maxNights) {
    throw badRequest('STAY_TOO_LONG', `The maximum stay is ${LIMITS.maxNights} nights; this request is ${nights} nights.`, { nights });
  }
  return { checkIn, checkOut, nights };
}

/** Parses the guest count; blank → defaultValue. */
export function parseGuests(value, defaultValue = 1) {
  if (isBlank(value)) return defaultValue;
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isInteger(n) || n < 1) {
    throw badRequest('INVALID_FIELD', 'The number of guests must be a whole number of at least 1.', { field: 'number_of_guests' });
  }
  return n;
}

export function checkCapacity(guests, roomTypeCode) {
  if (!roomTypeCode) {
    if (guests > MAX_GUESTS_ANY_TYPE) {
      throw badRequest('CAPACITY_EXCEEDED', `Our largest rooms take ${MAX_GUESTS_ANY_TYPE} guests. For ${guests} guests, more than one room is needed, and each room is a separate reservation.`, { max_guests: MAX_GUESTS_ANY_TYPE });
    }
    return;
  }
  const type = ROOM_TYPE_BY_CODE[roomTypeCode];
  if (guests > type.max_guests) {
    const advice = guests <= MAX_GUESTS_ANY_TYPE
      ? `For ${guests} guests, please choose one of our double rooms.`
      : `For ${guests} guests, more than one room is needed, and each room is a separate reservation.`;
    throw badRequest('CAPACITY_EXCEEDED', `${type.name} rooms take at most ${type.max_guests} guest${type.max_guests === 1 ? '' : 's'}. ${advice}`, { max_guests: type.max_guests });
  }
}

export function parseContact({ guest_name: nameRaw, guest_email: emailRaw, guest_phone: phoneRaw }) {
  const guestName = String(nameRaw).trim().replace(/\s+/g, ' ');
  if (guestName.length < 2 || guestName.length > 100) {
    throw badRequest('INVALID_FIELD', 'Please provide the full name (2 to 100 characters).', { field: 'guest_name' });
  }
  const guestEmail = String(emailRaw).trim().replace(/\s+/g, '').toLowerCase();
  if (guestEmail.length > 254 || !EMAIL_RE.test(guestEmail)) {
    throw badRequest('INVALID_FIELD', `The email address "${guestEmail.slice(0, 80)}" does not look valid. Please check the spelling.`, { field: 'guest_email' });
  }
  const guestPhone = String(phoneRaw).trim();
  if (!/^\+?\d{6,15}$/.test(guestPhone.replace(/[\s\-.()]/g, ''))) {
    throw badRequest('INVALID_FIELD', `The phone number "${guestPhone.slice(0, 40)}" does not look valid. Please give 6 to 15 digits, optionally starting with +.`, { field: 'guest_phone' });
  }
  return { guestName, guestEmail, guestPhone };
}

export function parseNotes(value) {
  if (value === undefined || value === null) return '';
  const notes = String(value).trim();
  if (notes.length > LIMITS.notesMax) {
    throw badRequest('INVALID_FIELD', `Notes can be at most ${LIMITS.notesMax} characters.`, { field: 'notes' });
  }
  return notes;
}

export function parseUuid(value, field = 'idempotency_key') {
  const s = String(value).trim();
  if (!UUID_RE.test(s)) throw badRequest('INVALID_FIELD', `${field} must be a UUID.`, { field });
  return s.toLowerCase();
}

/** Full validation for creating a reservation. Returns normalized values. */
export function parseNewReservation(body, { extraRequired = [], today = todayISO(), roomTypeRequired = true } = {}) {
  const base = ['check_in', 'check_out', 'number_of_guests', 'guest_name', 'guest_email', 'guest_phone'];
  requireFields(body, [...extraRequired, ...(roomTypeRequired ? ['room_type'] : []), ...base]);
  const roomType = parseRoomType(body.room_type);
  const stay = parseStay(body.check_in, body.check_out, { today });
  const guests = parseGuests(body.number_of_guests);
  if (roomType) checkCapacity(guests, roomType);
  const contact = parseContact(body);
  return { roomType, ...stay, guests, ...contact };
}
