// Tool endpoints for n8n (chat, WF-B) and ElevenLabs via n8n (voice, WF-A).
// Same body shape from both. Business errors are returned as HTTP 200 + ok:false
// (done in the error handler in index.js) so the agent gets a message it can relay.

import crypto from 'node:crypto';
import { asyncRouter } from '../async-router.js';
import { requireServiceKey } from '../auth.js';
import { HOTEL_INFO_KEYWORDS } from '../hotel-info.js';
import { getHotelInfo } from '../reports.js';
import { createReservation, cancelReservation, getReservationRow, toPublicView } from '../booking.js';
import { parseNewReservation, requireFields } from '../validate.js';
import { badRequest, notFound, conflict } from '../errors.js';
import { todayISO, diffDays, HOTEL_TZ } from '../dates.js';
import { availabilityFromBody } from './public.js';

export const router = asyncRouter();
router.use(requireServiceKey);

router.post('/check-availability', async (req, res) => {
  res.json(await availabilityFromBody(req.body || {}));
});

function matchTopic(topic, items) {
  const words = String(topic || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
  if (words.length === 0) return [];
  return items.filter((item) => {
    const keywords = HOTEL_INFO_KEYWORDS[item.key] || [];
    return words.some((w) => keywords.some((k) => w === k || (w.length >= 4 && (w.startsWith(k) || k.startsWith(w)))));
  });
}

router.post('/hotel-info', async (req, res) => {
  const topic = String(req.body?.topic ?? '').trim().slice(0, 200);
  const items = await getHotelInfo();
  const contact = items.find((i) => i.key === 'contact_information')?.value || '';
  const hours = items.find((i) => i.key === 'reception_hours')?.value || '';
  res.json({
    ok: true,
    topic,
    matched: matchTopic(topic, items),
    hotel_info: items,
    reception_contact: `${hours} ${contact}`.trim(),
    instruction: "Answer only from these items. If the answer is not here, say you don't have that information and give the reception contact.",
  });
});

router.post('/create-reservation', async (req, res) => {
  const body = req.body || {};
  const input = parseNewReservation(body, { extraRequired: ['conversation_id'] });
  let sequence = 1;
  if (body.room_sequence !== undefined && body.room_sequence !== null && String(body.room_sequence).trim() !== '') {
    sequence = Number(body.room_sequence);
    if (!Number.isInteger(sequence) || sequence < 1 || sequence > 20) {
      throw badRequest('INVALID_FIELD', 'room_sequence must be a whole number from 1 to 20.', { field: 'room_sequence' });
    }
  }
  // Decision D3: the server derives the idempotency key from normalized values.
  const material = [req.serviceSource, String(body.conversation_id).trim(), input.roomType, input.checkIn,
    input.checkOut, input.guestEmail, sequence].join('|');
  const key = `${req.serviceSource}:${crypto.createHash('sha256').update(material).digest('hex')}`;

  const { reservation, replay } = await createReservation(input, { source: req.serviceSource, idempotencyKey: key });
  const view = toPublicView(reservation);
  res.json({
    ok: true,
    idempotent_replay: replay,
    reservation: view,
    summary: `Reservation ${view.reservation_id} is ${view.status === 'CONFIRMED' ? 'confirmed' : view.status.toLowerCase()}: `
      + `${view.room_type_name}, room ${view.room_number}, ${view.check_in_display} to ${view.check_out_display}, `
      + `${view.nights} night${view.nights === 1 ? '' : 's'}, ${view.number_of_guests} guest${view.number_of_guests === 1 ? '' : 's'}, `
      + `EUR ${view.total_price} total, payable at reception.`,
  });
});

// ---------------------------------------------------------------- cancellation
// The guest proves the booking is theirs with the reservation ID AND the booking email.
// A wrong ID and a wrong email get the same answer, so nothing leaks about other guests.
// Two steps: without confirm=true it only returns what would be cancelled (and any late charge).

const CHECK_IN_HOUR = 14; // hotel_info check_in_time: "From 14:00"
const nowFormatter = new Intl.DateTimeFormat('en-GB', { timeZone: HOTEL_TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Hours from now (hotel time) until check-in at 14:00 on the arrival day. */
function hoursUntilCheckIn(checkIn) {
  const [h, m] = nowFormatter.format(new Date()).split(':').map(Number);
  return diffDays(todayISO(), checkIn) * 24 + CHECK_IN_HOUR - (h + m / 60);
}

/** Accepts "HP-1002", "hp 1002", "1002" and spoken forms like "H P 1 0 0 2". */
function parseReservationId(value) {
  const digits = String(value ?? '').replace(/[^0-9]/g, '');
  return digits.length >= 1 && digits.length <= 8 ? `HP-${digits}` : null;
}

function cancelView(row) {
  const v = toPublicView(row);
  return {
    reservation_id: v.reservation_id, reservation_id_spoken: v.reservation_id_spoken, status: v.status,
    guest_name: v.guest_name, room_type_name: v.room_type_name, check_in: v.check_in, check_in_display: v.check_in_display,
    check_out: v.check_out, check_out_display: v.check_out_display, nights: v.nights, number_of_guests: v.number_of_guests,
    price_per_night: v.price_per_night, total_price: v.total_price, currency: 'EUR',
  };
}

router.post('/cancel-reservation', async (req, res) => {
  const body = req.body || {};
  requireFields(body, ['conversation_id', 'reservation_id', 'guest_email']);
  const id = parseReservationId(body.reservation_id);
  const email = String(body.guest_email).trim().replace(/\s+/g, '').toLowerCase();
  const confirm = body.confirm === true || String(body.confirm).trim().toLowerCase() === 'true';

  const row = id ? await getReservationRow(id) : null;
  if (!row || String(row.guest_email).toLowerCase() !== email) {
    throw notFound('No booking was found with that reservation number and email address. Please check both and try again. Nothing was cancelled.');
  }
  const view = cancelView(row);
  if (row.status === 'CANCELLED') {
    return res.json({ ok: true, cancelled: true, already_cancelled: true, reservation: view,
      summary: `Reservation ${row.reservation_id} was already cancelled. Nothing else was changed.` });
  }
  if (row.check_in < todayISO()) {
    const items = await getHotelInfo();
    const contact = items.find((i) => i.key === 'contact_information')?.value || '';
    throw conflict('CANNOT_CANCEL', `This stay started on ${view.check_in_display}, so it can't be cancelled here. Nothing was cancelled. Please contact reception. ${contact}`.trim());
  }

  const late = hoursUntilCheckIn(row.check_in) < 24;
  const charge = late ? row.price_per_night : 0;
  const chargeText = late
    ? `This is less than 24 hours before arrival, so under the hotel's policy one night (EUR ${charge}) is charged, payable at reception.`
    : 'Cancellation is free (more than 24 hours before arrival).';
  const stay = `${view.room_type_name}, ${view.check_in_display} to ${view.check_out_display}, guest ${view.guest_name}`;

  if (!confirm) {
    return res.json({ ok: true, cancelled: false, needs_confirmation: true, late_cancellation: late, cancellation_charge: charge,
      currency: 'EUR', reservation: view,
      summary: `Found reservation ${row.reservation_id}: ${stay}. NOT cancelled yet. ${chargeText} Ask the guest to confirm, then call again with confirm=true.` });
  }

  const channel = req.serviceSource === 'AI_VOICE' ? 'voice' : 'chat';
  const reason = `by the guest via the AI ${channel} receptionist${late ? `; late cancellation, one night (EUR ${charge}) charged per policy` : ''}`;
  const { alreadyCancelled, reservation } = await cancelReservation(row.reservation_id, reason);
  res.json({ ok: true, cancelled: true, already_cancelled: alreadyCancelled, late_cancellation: late, cancellation_charge: charge,
    currency: 'EUR', reservation: cancelView(reservation),
    summary: `Reservation ${row.reservation_id} is cancelled: ${stay}. ${chargeText}` });
});
