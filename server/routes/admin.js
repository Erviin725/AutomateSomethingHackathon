// Admin endpoints (session cookie). No AI here: plain forms and buttons on the dashboard.

import { asyncRouter } from '../async-router.js';
import { state } from '../db.js';
import { checkAdminPassword, adminConfigured, setAdminCookie, clearAdminCookie, isAdmin, requireAdmin, requireAdminOrExportKey } from '../auth.js';
import { createReservation, cancelReservation, modifyReservation, getReservationRow, toAdminView } from '../booking.js';
import { getStats, getCalendar, listReservations, exportReservations, getHotelInfo, updateHotelInfo } from '../reports.js';
import { resetDemoData } from '../seed.js';
import { parseNewReservation, parseNotes, parseUuid, isBlank } from '../validate.js';
import { badRequest, unauthorized, notFound, dbUnavailable } from '../errors.js';

export const router = asyncRouter();

router.post('/login', async (req, res) => {
  if (!checkAdminPassword(req.body?.password)) {
    await new Promise((r) => setTimeout(r, 500));
    throw unauthorized(adminConfigured() ? 'Wrong password.' : 'Admin login is not configured: set ADMIN_PASSWORD and SESSION_SECRET.');
  }
  setAdminCookie(req, res);
  res.json({ ok: true });
});

router.post('/logout', (req, res) => {
  clearAdminCookie(req, res);
  res.json({ ok: true });
});

router.get('/session', (req, res) => {
  res.json({ ok: true, authenticated: isAdmin(req) });
});

router.use((req, res, next) => (state.ready ? next() : next(dbUnavailable())));

// Export is the only admin route that also accepts the read-only EXPORT_KEY (n8n WF-C).
router.get('/export', requireAdminOrExportKey, async (req, res) => {
  res.json(await exportReservations());
});

router.use(requireAdmin);

router.get('/stats', async (req, res) => {
  res.json(await getStats());
});

router.get('/calendar', async (req, res) => {
  res.json(await getCalendar(req.query.from, req.query.to));
});

router.get('/reservations', async (req, res) => {
  res.json(await listReservations(req.query));
});

router.get('/reservations/:id', async (req, res) => {
  const row = await getReservationRow(req.params.id);
  if (!row) throw notFound(`Reservation ${req.params.id.slice(0, 20)} not found.`);
  res.json({ ok: true, reservation: toAdminView(row) });
});

router.post('/reservations', async (req, res) => {
  const body = req.body || {};
  const roomNumber = isBlank(body.room_number) ? null : String(body.room_number).trim();
  const input = parseNewReservation(body, { extraRequired: ['idempotency_key'], roomTypeRequired: !roomNumber });
  const key = parseUuid(body.idempotency_key);
  const notes = parseNotes(body.notes);
  const { reservation, replay } = await createReservation(input, { source: 'ADMIN', idempotencyKey: `ADMIN:${key}`, roomNumber, notes });
  res.status(replay ? 200 : 201).json({ ok: true, idempotent_replay: replay, reservation: toAdminView(reservation) });
});

router.patch('/reservations/:id', async (req, res) => {
  const { reservation, changedFields } = await modifyReservation(req.params.id, req.body || {});
  res.json({ ok: true, reservation: toAdminView(reservation), changed_fields: changedFields });
});

router.post('/reservations/:id/cancel', async (req, res) => {
  const { alreadyCancelled, reservation } = await cancelReservation(req.params.id, req.body?.reason);
  res.json({ ok: true, already_cancelled: alreadyCancelled, reservation: toAdminView(reservation) });
});

router.post('/reset', async (req, res) => {
  if (req.body?.confirm !== 'RESET') {
    throw badRequest('INVALID_FIELD', 'To reset the demo data, send {"confirm": "RESET"}.', { field: 'confirm' });
  }
  res.json(await resetDemoData({ includeHotelInfo: req.body?.include_hotel_info === true }));
});

router.get('/hotel-info', async (req, res) => {
  res.json({ ok: true, hotel_info: await getHotelInfo() });
});

router.put('/hotel-info', async (req, res) => {
  res.json({ ok: true, hotel_info: await updateHotelInfo(req.body?.items) });
});
