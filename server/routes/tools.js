// Tool endpoints for n8n (chat, WF-B) and ElevenLabs via n8n (voice, WF-A).
// Same body shape from both. Business errors are returned as HTTP 200 + ok:false
// (done in the error handler in index.js) so the agent gets a message it can relay.

import crypto from 'node:crypto';
import { asyncRouter } from '../async-router.js';
import { requireServiceKey } from '../auth.js';
import { HOTEL_INFO_KEYWORDS } from '../hotel-info.js';
import { getHotelInfo } from '../reports.js';
import { createReservation, toPublicView } from '../booking.js';
import { parseNewReservation } from '../validate.js';
import { badRequest } from '../errors.js';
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
