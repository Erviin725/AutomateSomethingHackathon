// Read-only queries for the admin dashboard and the Excel export.

import { pool } from './db.js';
import { SOURCES, roomTypeName } from './catalog.js';
import { addDays, diffDays, isValidISO, mondayOf, monthShort, todayISO, weekdayShort } from './dates.js';
import { badRequest } from './errors.js';
import { toAdminView } from './booking.js';

const SELECT_RESERVATION = `
  SELECT r.*, rm.room_number, rm.room_type
  FROM reservations r JOIN rooms rm ON rm.room_id = r.room_id`;

function zeroBySource() {
  return Object.fromEntries(SOURCES.map((s) => [s, 0]));
}

export async function getStats() {
  const today = todayISO();
  const q = (sql, params = []) => pool.query(sql, params).then((r) => r.rows);
  const [[{ total_rooms: totalRooms }], [{ occupied }], [{ arrivals }], [{ departures }], [{ upcoming_count: upcomingCount }],
    bySourceRows, createdTodayRows, upcoming] = await Promise.all([
    q('SELECT count(*)::int AS total_rooms FROM rooms WHERE active'),
    q(`SELECT count(DISTINCT room_id)::int AS occupied FROM reservations
       WHERE status = 'CONFIRMED' AND check_in <= $1 AND check_out > $1`, [today]),
    q("SELECT count(*)::int AS arrivals FROM reservations WHERE status = 'CONFIRMED' AND check_in = $1", [today]),
    q("SELECT count(*)::int AS departures FROM reservations WHERE status = 'CONFIRMED' AND check_out = $1", [today]),
    q("SELECT count(*)::int AS upcoming_count FROM reservations WHERE status = 'CONFIRMED' AND check_in >= $1", [today]),
    q("SELECT source, count(*)::int AS n FROM reservations WHERE status = 'CONFIRMED' GROUP BY source"),
    q(`SELECT source, count(*)::int AS n FROM reservations
       WHERE status = 'CONFIRMED' AND (created_at AT TIME ZONE 'Europe/Skopje')::date = $1 GROUP BY source`, [today]),
    q(`${SELECT_RESERVATION} WHERE r.status = 'CONFIRMED' AND r.check_in >= $1
       ORDER BY r.check_in, rm.room_number LIMIT 10`, [today]),
  ]);
  const bySource = zeroBySource();
  for (const r of bySourceRows) bySource[r.source] = r.n;
  const createdToday = zeroBySource();
  for (const r of createdTodayRows) createdToday[r.source] = r.n;
  return {
    ok: true,
    today,
    total_rooms: totalRooms,
    occupied_today: occupied,
    available_today: totalRooms - occupied,
    arrivals_today: arrivals,
    departures_today: departures,
    upcoming_count: upcomingCount,
    by_source: bySource,
    created_today_by_source: createdToday,
    upcoming: upcoming.map(toAdminView),
  };
}

export async function getCalendar(fromRaw, toRaw) {
  const today = todayISO();
  const from = fromRaw ? String(fromRaw) : mondayOf(today);
  if (!isValidISO(from)) throw badRequest('INVALID_DATES', '"from" must be a YYYY-MM-DD date.', { field: 'from' });
  const to = toRaw ? String(toRaw) : addDays(from, 14);
  if (!isValidISO(to)) throw badRequest('INVALID_DATES', '"to" must be a YYYY-MM-DD date.', { field: 'to' });
  const span = diffDays(from, to);
  if (span < 1 || span > 62) throw badRequest('INVALID_DATES', '"to" must be 1 to 62 days after "from".', { field: 'to' });

  const days = [];
  for (let d = from; d < to; d = addDays(d, 1)) {
    days.push({ date: d, weekday: weekdayShort(d), day: Number(d.slice(8, 10)), month: monthShort(d) });
  }
  const [rooms, reservations] = await Promise.all([
    pool.query('SELECT room_id, room_number, room_type, max_guests, price_per_night FROM rooms WHERE active ORDER BY room_number')
      .then((r) => r.rows),
    pool.query(`${SELECT_RESERVATION} WHERE r.status = 'CONFIRMED' AND r.check_in < $2 AND r.check_out > $1
                ORDER BY rm.room_number, r.check_in`, [from, to]).then((r) => r.rows),
  ]);
  return {
    ok: true,
    from,
    to,
    today,
    days,
    rooms: rooms.map((r) => ({ ...r, room_type_name: roomTypeName(r.room_type) })),
    reservations: reservations.map((r) => ({
      reservation_id: r.reservation_id,
      room_id: r.room_id,
      room_number: r.room_number,
      guest_name: r.guest_name,
      check_in: r.check_in,
      check_out: r.check_out,
      nights: r.number_of_nights,
      number_of_guests: r.number_of_guests,
      source: r.source,
      status: r.status,
      total_price: r.total_price,
    })),
  };
}

export async function listReservations(query) {
  const today = todayISO();
  const where = [];
  const params = [];
  const add = (sql, value) => { params.push(value); where.push(sql.replace('?', `$${params.length}`)); };

  const status = String(query.status || 'CONFIRMED').toUpperCase();
  if (!['CONFIRMED', 'CANCELLED', 'ALL'].includes(status)) {
    throw badRequest('INVALID_FIELD', 'status must be CONFIRMED, CANCELLED or ALL.', { field: 'status' });
  }
  if (status !== 'ALL') add('r.status = ?', status);
  if (query.from || query.to) {
    if (query.from) {
      if (!isValidISO(String(query.from))) throw badRequest('INVALID_DATES', '"from" must be YYYY-MM-DD.', { field: 'from' });
      add('r.check_out > ?', String(query.from));
    }
    if (query.to) {
      if (!isValidISO(String(query.to))) throw badRequest('INVALID_DATES', '"to" must be YYYY-MM-DD.', { field: 'to' });
      add('r.check_in < ?', String(query.to));
    }
  } else if (!query.q) {
    add('r.check_out >= ?', today);
  }
  if (query.source) {
    const source = String(query.source).toUpperCase();
    if (!SOURCES.includes(source)) throw badRequest('INVALID_FIELD', `source must be one of ${SOURCES.join(', ')}.`, { field: 'source' });
    add('r.source = ?', source);
  }
  if (query.q) {
    params.push(`%${String(query.q).trim()}%`);
    const p = `$${params.length}`;
    where.push(`(r.guest_name ILIKE ${p} OR r.guest_email ILIKE ${p} OR r.guest_phone ILIKE ${p} OR r.reservation_id ILIKE ${p})`);
  }
  const limit = Math.min(500, Math.max(1, Number.parseInt(query.limit, 10) || 100));
  const sql = `${SELECT_RESERVATION} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
               ORDER BY r.check_in, rm.room_number LIMIT ${limit}`;
  const { rows } = await pool.query(sql, params);
  return { ok: true, reservations: rows.map(toAdminView) };
}

export async function exportReservations() {
  const { rows } = await pool.query(`${SELECT_RESERVATION} ORDER BY r.check_in, rm.room_number, r.reservation_id`);
  return {
    ok: true,
    generated_at: new Date().toISOString(),
    count: rows.length,
    rows: rows.map((r) => ({
      reservation_id: r.reservation_id,
      status: r.status,
      source: r.source,
      room_number: r.room_number,
      room_type_name: roomTypeName(r.room_type),
      guest_name: r.guest_name,
      guest_email: r.guest_email,
      guest_phone: r.guest_phone,
      check_in: r.check_in,
      check_out: r.check_out,
      nights: r.number_of_nights,
      number_of_guests: r.number_of_guests,
      price_per_night: r.price_per_night,
      total_price: r.total_price,
      notes: r.notes,
      created_at: r.created_at,
      updated_at: r.updated_at,
    })),
  };
}

export async function getHotelInfo() {
  const { rows } = await pool.query('SELECT key, label, value FROM hotel_info ORDER BY sort_order, key');
  return rows;
}

export async function updateHotelInfo(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw badRequest('MISSING_FIELD', 'Please provide: items.', { fields: ['items'] });
  }
  const existing = new Set((await getHotelInfo()).map((r) => r.key));
  for (const item of items) {
    if (!item || !existing.has(item.key)) throw badRequest('INVALID_FIELD', `Unknown hotel info key "${String(item?.key).slice(0, 40)}".`, { field: 'items' });
    const value = String(item.value ?? '').trim();
    if (!value || value.length > 1000) throw badRequest('INVALID_FIELD', `The value for "${item.key}" must be 1 to 1000 characters.`, { field: 'items' });
  }
  for (const item of items) {
    await pool.query('UPDATE hotel_info SET value = $2 WHERE key = $1', [item.key, String(item.value).trim()]);
  }
  return getHotelInfo();
}
