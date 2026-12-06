// Automated smoke test for the critical booking rules (spec §17, starred items).
//
//   npm run smoke -- https://<app-name>.replit.app
//
// Needs ADMIN_PASSWORD and SERVICE_KEY_CHAT in the environment (EXPORT_KEY optional).
// It RESETS the demo data at the start and at the end, and books only in a date window
// ~330 days ahead. Never run it during the live demo.
//
// Flags: --allow-dev  accept a development server (used by npm run test:local)

const args = process.argv.slice(2);
const BASE = (args.find((a) => !a.startsWith('--')) || '').replace(/\/+$/, '');
const ALLOW_DEV = args.includes('--allow-dev');
const { ADMIN_PASSWORD, SERVICE_KEY_CHAT, EXPORT_KEY } = process.env;

if (!BASE || !/^https?:\/\//.test(BASE)) {
  console.error('Usage: npm run smoke -- https://<app-name>.replit.app');
  process.exit(2);
}
if (!ADMIN_PASSWORD || !SERVICE_KEY_CHAT) {
  console.error('Set ADMIN_PASSWORD and SERVICE_KEY_CHAT in the environment first.');
  process.exit(2);
}

// ------------------------------------------------------------------ tiny harness

let cookie = null;
const results = [];
const warnings = [];

async function call(method, path, { body, admin = false, key, rawBody } = {}) {
  const headers = {};
  if (body !== undefined || rawBody !== undefined) headers['Content-Type'] = 'application/json';
  if (admin && cookie) headers.Cookie = cookie;
  if (key) headers['X-Service-Key'] = key;
  const started = Date.now();
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 200) }; }
  return { status: res.status, json, ms: Date.now() - started, res };
}

function expect(condition, message, detail) {
  if (!condition) {
    const err = new Error(message);
    err.detail = detail;
    throw err;
  }
}

function expectError(r, status, code, label) {
  expect(r.status === status && r.json.ok === false && r.json.error_code === code,
    `${label}: expected HTTP ${status} ${code}, got HTTP ${r.status} ${r.json.error_code || ''}`, r.json);
}

async function test(name, fn) {
  const started = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - started });
    console.log(`PASS  ${name} (${Date.now() - started} ms)`);
  } catch (err) {
    results.push({ name, ok: false, ms: Date.now() - started, error: err.message });
    console.log(`FAIL  ${name}: ${err.message}`);
    if (err.detail) console.log(`      ${JSON.stringify(err.detail).slice(0, 600)}`);
  }
}

const addDays = (iso, n) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) + n * 86400000).toISOString().slice(0, 10);
};
const uuid = () => crypto.randomUUID();
const RUN = Date.now().toString(36);
let guestNo = 0;
const guest = (label) => {
  guestNo += 1;
  return {
    guest_name: `Smoke ${label} ${guestNo}`,
    guest_email: `smoke.${RUN}.${guestNo}@example.com`,
    guest_phone: `+389 70 000 ${String(100 + guestNo).slice(-3)}`,
  };
};

async function login() {
  const r = await call('POST', '/api/admin/login', { body: { password: ADMIN_PASSWORD } });
  expect(r.status === 200 && r.json.ok, `admin login failed (HTTP ${r.status})`, r.json);
  const setCookies = typeof r.res.headers.getSetCookie === 'function' ? r.res.headers.getSetCookie() : [r.res.headers.get('set-cookie')];
  const c = setCookies.find((s) => s && s.startsWith('hp_admin='));
  expect(c, 'login did not set the hp_admin cookie');
  cookie = c.split(';')[0];
}

async function reset() {
  const r = await call('POST', '/api/admin/reset', { admin: true, body: { confirm: 'RESET' } });
  expect(r.status === 200 && r.json.ok, `reset failed (HTTP ${r.status})`, r.json);
  for (const w of r.json.warnings || []) warnings.push(`reset: ${w}`);
  return r.json;
}

const website = (body) => call('POST', '/api/reservations', { body: { idempotency_key: uuid(), ...body } });
const toolCreate = (body) => call('POST', '/api/tools/create-reservation', { key: SERVICE_KEY_CHAT, body });
const availability = (body) => call('POST', '/api/availability', { body });

// ------------------------------------------------------------------ tests

async function main() {
  const t0 = Date.now();
  console.log(`Smoke test against ${BASE}\n`);

  let health;
  await test('health: database up, overlap guard present', async () => {
    const r = await call('GET', '/api/health');
    health = r.json;
    expect(r.status === 200 && r.json.ok === true, `health not ok (HTTP ${r.status})`, r.json);
    expect(r.json.overlap_guard?.room_nights_unique === true, 'room_nights unique guard missing', r.json.overlap_guard);
    if (!r.json.overlap_guard.exclusion_constraint) warnings.push('exclusion constraint not present (btree_gist unavailable?) — room_nights guard is active, which is enough.');
    expect(r.json.rooms_active === 12, `expected 12 active rooms, got ${r.json.rooms_active}`);
    if (r.json.environment !== 'production') {
      expect(ALLOW_DEV, `environment is "${r.json.environment}". Run the smoke test against the PUBLISHED *.replit.app URL.`);
      warnings.push(`environment is ${r.json.environment} (allowed by --allow-dev)`);
    }
    for (const [k, v] of Object.entries(r.json.config || {})) if (!v) warnings.push(`config: ${k} is not set`);
    if (!r.json.demo_range?.in_future) warnings.push('demo range is not set or not in the future (DEMO_CHECK_IN / DEMO_CHECK_OUT)');
  });
  if (!health?.ok) return finish(t0);

  const today = health.today;
  let W = addDays(today, 330);
  const demo = health.demo_range || {};
  if (demo.check_in && demo.check_out && demo.check_in < addDays(W, 25) && demo.check_out > addDays(W, -5)) W = addDays(today, 290);

  await test('website + admin page: pages, scripts, styles, images and site config load', async () => {
    const page = await fetch(`${BASE}/`, { signal: AbortSignal.timeout(20000) });
    const html = await page.text();
    expect(page.status === 200 && html.includes('/js/site.js') && html.includes('id="search"'), `home page wrong (HTTP ${page.status})`);
    const adminPage = await fetch(`${BASE}/admin`, { signal: AbortSignal.timeout(20000) });
    const adminHtml = await adminPage.text();
    expect(adminPage.status === 200 && adminHtml.includes('/js/admin.js') && adminHtml.includes('id="login-form"'), `admin page wrong (HTTP ${adminPage.status})`);
    for (const asset of ['/js/site.js', '/css/site.css', '/js/admin.js', '/css/admin.css', '/img/hero.svg', '/img/rooms/double-standard-balcony.svg']) {
      const r = await fetch(`${BASE}${asset}`, { signal: AbortSignal.timeout(20000) });
      expect(r.status === 200, `${asset} returned HTTP ${r.status}`);
    }
    const cfg = await call('GET', '/api/site-config');
    expect(cfg.json.ok && cfg.json.today === today, 'site-config wrong', cfg.json);
    if (!cfg.json.chat_url) warnings.push('website: "Chat with us" is hidden until PUBLIC_CHAT_URL is set');
    if (!cfg.json.elevenlabs_agent_id) warnings.push('website: voice widget is hidden until ELEVENLABS_AGENT_ID is set');
    const types = await call('GET', '/api/room-types');
    expect(types.json.ok && types.json.room_types.length === 4 && types.json.room_types.every((t) => t.total_rooms === 3), 'room-types wrong', types.json);
  });

  await test('unauthorized: admin and tool endpoints reject missing/wrong credentials', async () => {
    expectError(await call('GET', '/api/admin/stats'), 401, 'UNAUTHORIZED', 'admin stats without session');
    expectError(await call('POST', '/api/admin/reset', { body: { confirm: 'RESET' } }), 401, 'UNAUTHORIZED', 'reset without session');
    expectError(await call('GET', '/api/admin/export'), 401, 'UNAUTHORIZED', 'export without key');
    const body = { check_in: W, check_out: addDays(W, 1) };
    expectError(await call('POST', '/api/tools/check-availability', { body }), 401, 'UNAUTHORIZED', 'tool without key');
    expectError(await call('POST', '/api/tools/check-availability', { body, key: 'wrong-key' }), 401, 'UNAUTHORIZED', 'tool with wrong key');
    expectError(await call('POST', '/api/admin/login', { body: { password: 'definitely-wrong' } }), 401, 'UNAUTHORIZED', 'wrong admin password');
  });

  await test('admin login + reset to seed data', async () => {
    await login();
    const s = await call('GET', '/api/admin/session', { admin: true });
    expect(s.json.authenticated === true, 'session not authenticated after login');
    await reset();
  });
  if (!cookie) return finish(t0);

  if (demo.check_in && demo.in_future) {
    await test('seed: demo range has exactly 1 Balcony room left, Standard + Business Economy free', async () => {
      const r = await availability({ check_in: demo.check_in, check_out: demo.check_out, number_of_guests: 2 });
      const t = Object.fromEntries(r.json.room_types.map((x) => [x.room_type, x]));
      expect(t.DOUBLE_STANDARD_BALCONY.rooms_left === 1, `Balcony rooms_left = ${t.DOUBLE_STANDARD_BALCONY.rooms_left}, expected 1`);
      expect(t.DOUBLE_STANDARD.rooms_left >= 1 && t.DOUBLE_BUSINESS_ECONOMY.rooms_left >= 1, 'Double Standard / Business Economy should have free rooms', r.json.room_types);
    });
  }

  await test('validation: invalid dates, check-out before check-in, past date, too long, too far ahead', async () => {
    expectError(await availability({ check_in: '2026-13-45', check_out: addDays(W, 1) }), 400, 'INVALID_DATES', 'invalid date');
    expectError(await availability({ check_in: addDays(W, 3), check_out: W }), 400, 'INVALID_DATES', 'check-out before check-in');
    expectError(await availability({ check_in: W, check_out: W }), 400, 'INVALID_DATES', 'zero nights');
    expectError(await availability({ check_in: addDays(today, -1), check_out: addDays(today, 1) }), 400, 'PAST_DATE', 'past check-in');
    expectError(await availability({ check_in: addDays(today, 1), check_out: addDays(today, 32) }), 400, 'STAY_TOO_LONG', '31 nights');
    expectError(await availability({ check_in: addDays(today, 400), check_out: addDays(today, 401) }), 400, 'TOO_FAR_AHEAD', '400 days ahead');
    expectError(await availability({ check_in: W, check_out: addDays(W, 1), room_type: 'Presidential Suite' }), 400, 'INVALID_ROOM_TYPE', 'unknown room type');
    const tool = await call('POST', '/api/tools/check-availability', { key: SERVICE_KEY_CHAT, body: { check_in: addDays(today, -2), check_out: today } });
    expect(tool.status === 200 && tool.json.ok === false && tool.json.error_code === 'PAST_DATE', 'tool errors must be HTTP 200 + ok:false', tool.json);
    // AI agents sometimes send "any" instead of leaving room_type empty (API_CONTRACT v1.3).
    const any = await call('POST', '/api/tools/check-availability', { key: SERVICE_KEY_CHAT,
      body: { check_in: W, check_out: addDays(W, 1), number_of_guests: '2', room_type: 'any' } });
    expect(any.status === 200 && any.json.ok === true && any.json.requested_room_type === null, 'room_type "any" should mean no preference', any.json);
  });

  await test('validation: capacity exceeded and missing contact information', async () => {
    expectError(await availability({ check_in: W, check_out: addDays(W, 1), number_of_guests: 3 }), 400, 'CAPACITY_EXCEEDED', '3 guests');
    expectError(await website({ room_type: 'SINGLE_BUSINESS_ECONOMY', check_in: W, check_out: addDays(W, 1), number_of_guests: 2, ...guest('cap') }),
      400, 'CAPACITY_EXCEEDED', 'single room with 2 guests');
    const r = await website({ room_type: 'DOUBLE_STANDARD', check_in: W, check_out: addDays(W, 1), number_of_guests: 2, guest_name: 'No Contact' });
    expectError(r, 400, 'MISSING_FIELD', 'missing email and phone');
    expect(r.json.fields.includes('guest_email') && r.json.fields.includes('guest_phone'), 'fields should list email and phone', r.json);
    expectError(await website({ room_type: 'DOUBLE_STANDARD', check_in: W, check_out: addDays(W, 1), number_of_guests: 1, ...guest('bad'), guest_email: 'not-an-email' }),
      400, 'INVALID_FIELD', 'bad email');
  });

  let websiteRes;
  await test('website reservation succeeds; resubmit with same key returns the same reservation', async () => {
    const key = uuid();
    const body = { idempotency_key: key, room_type: 'DOUBLE_STANDARD', check_in: W, check_out: addDays(W, 2), number_of_guests: 2, ...guest('web') };
    const r = await call('POST', '/api/reservations', { body });
    expect(r.status === 201 && r.json.ok, `expected 201, got ${r.status}`, r.json);
    websiteRes = r.json.reservation;
    expect(/^HP-\d{4}$/.test(websiteRes.reservation_id), `bad reservation_id ${websiteRes.reservation_id}`);
    expect(websiteRes.total_price === 130 && websiteRes.nights === 2 && websiteRes.source === 'WEBSITE', 'price/nights/source wrong', websiteRes);
    expect(websiteRes.check_in_weekday && websiteRes.check_in_display, 'weekday fields missing');
    const again = await call('POST', '/api/reservations', { body });
    expect(again.status === 200 && again.json.idempotent_replay === true && again.json.reservation.reservation_id === websiteRes.reservation_id,
      'replay should return the same reservation', again.json);
  });

  await test('duplicate webhook requests: same conversation + details → one reservation', async () => {
    const g = guest('dup');
    const body = { conversation_id: `smoke-dup-${RUN}`, room_type: 'Double Business Economy', check_in: W, check_out: addDays(W, 2), number_of_guests: 2, ...g };
    const [a, b] = await Promise.all([toolCreate(body), toolCreate(body)]);
    const c = await toolCreate(body);
    for (const r of [a, b, c]) expect(r.status === 200 && r.json.ok, 'duplicate create failed', r.json);
    const ids = new Set([a, b, c].map((r) => r.json.reservation.reservation_id));
    expect(ids.size === 1, `expected one reservation_id, got ${[...ids].join(', ')}`);
    expect(c.json.idempotent_replay === true && a.json.reservation.source === 'AI_CHAT', 'replay flag or source wrong', c.json);
    const list = await call('GET', `/api/admin/reservations?status=ALL&q=${encodeURIComponent(g.guest_email)}`, { admin: true });
    expect(list.json.reservations.length === 1, `expected 1 row for the guest, found ${list.json.reservations.length}`);
    const seq2 = await toolCreate({ ...body, room_sequence: 2 });
    expect(seq2.json.ok && seq2.json.reservation.reservation_id !== a.json.reservation.reservation_id, 'room_sequence 2 should create a second room', seq2.json);
  });

  const B = addDays(W, 4); // Balcony block: [B, B+2)
  const balcony = [];
  await test('fill all 3 Balcony rooms, then the type is unavailable with alternatives', async () => {
    for (let i = 0; i < 3; i += 1) {
      const r = await website({ room_type: 'DOUBLE_STANDARD_BALCONY', check_in: B, check_out: addDays(B, 2), number_of_guests: 2, ...guest('bal') });
      expect(r.status === 201, `balcony booking ${i + 1} failed`, r.json);
      balcony.push(r.json.reservation);
    }
    expect(new Set(balcony.map((x) => x.room_number)).size === 3, 'the 3 bookings must use 3 different rooms', balcony.map((x) => x.room_number));
    const full = await website({ room_type: 'DOUBLE_STANDARD_BALCONY', check_in: B, check_out: addDays(B, 2), number_of_guests: 2, ...guest('bal') });
    expectError(full, 409, 'NO_AVAILABILITY', '4th balcony booking');
    expect(full.json.availability?.alternatives?.other_room_types?.length > 0, 'NO_AVAILABILITY must include alternatives', full.json);
    const a = await call('POST', '/api/tools/check-availability', { key: SERVICE_KEY_CHAT,
      body: { conversation_id: `smoke-alt-${RUN}`, check_in: B.slice(5), check_out: addDays(B, 2).slice(5), number_of_guests: 2, room_type: 'double standard balcony room' } });
    expect(a.json.ok && a.json.check_in === B, 'MM-DD dates / room name should be normalized', a.json);
    expect(a.json.requested_room_type_available === false, 'balcony should be unavailable');
    expect(a.json.alternatives.other_room_types.some((t) => t.room_type === 'DOUBLE_STANDARD'), 'Double Standard should be offered', a.json.alternatives);
    expect(a.json.alternatives.nearby_dates.length > 0, 'nearby dates should be suggested', a.json.alternatives);
    expect(typeof a.json.summary === 'string' && a.json.summary.includes('fully booked'), 'summary should say fully booked', a.json.summary);
    expect(!JSON.stringify(a.json).includes('@'), 'availability must not contain guest data');
  });

  await test('overlapping stay is rejected; back-to-back stays are accepted', async () => {
    expectError(await website({ room_type: 'DOUBLE_STANDARD_BALCONY', check_in: addDays(B, 1), check_out: addDays(B, 3), number_of_guests: 1, ...guest('ovl') }),
      409, 'NO_AVAILABILITY', 'overlapping stay');
    const after = await website({ room_type: 'DOUBLE_STANDARD_BALCONY', check_in: addDays(B, 2), check_out: addDays(B, 4), number_of_guests: 1, ...guest('b2b') });
    expect(after.status === 201, 'stay starting on the check-out day should succeed', after.json);
    const before = await website({ room_type: 'DOUBLE_STANDARD_BALCONY', check_in: addDays(B, -2), check_out: B, number_of_guests: 1, ...guest('b2b') });
    expect(before.status === 201, 'stay ending on the check-in day should succeed', before.json);
  });

  const S = addDays(W, 10); // Single block: [S, S+2)
  const singles = [];
  await test('concurrency: 10 parallel requests for the last room → exactly 1 succeeds', async () => {
    for (let i = 0; i < 2; i += 1) {
      const r = await website({ room_type: 'SINGLE_BUSINESS_ECONOMY', check_in: S, check_out: addDays(S, 2), number_of_guests: 1, ...guest('single') });
      expect(r.status === 201, 'setup booking failed', r.json);
      singles.push(r.json.reservation);
    }
    const attempts = await Promise.all(Array.from({ length: 10 }, (_, i) => toolCreate({
      conversation_id: `smoke-race-${RUN}-${i}`, room_type: 'SINGLE_BUSINESS_ECONOMY', check_in: S, check_out: addDays(S, 2), number_of_guests: 1, ...guest('race'),
    })));
    const wins = attempts.filter((r) => r.json.ok === true);
    const losses = attempts.filter((r) => r.json.ok === false && r.json.error_code === 'NO_AVAILABILITY');
    expect(wins.length === 1 && losses.length === 9, `expected 1 success + 9 NO_AVAILABILITY, got ${wins.length} + ${losses.length}`,
      attempts.map((r) => r.json.error_code || r.json.reservation?.reservation_id));
    singles.push(wins[0].json.reservation);
    const av = await availability({ check_in: S, check_out: addDays(S, 2), room_type: 'SINGLE_BUSINESS_ECONOMY' });
    expect(av.json.room_types.find((t) => t.room_type === 'SINGLE_BUSINESS_ECONOMY').rooms_left === 0, 'singles should now be full');
  });

  await test('cancellation frees the room immediately; cancelling twice is safe', async () => {
    const target = balcony[0];
    const c = await call('POST', `/api/admin/reservations/${target.reservation_id}/cancel`, { admin: true, body: { reason: 'smoke test' } });
    expect(c.status === 200 && c.json.reservation.status === 'CANCELLED' && c.json.already_cancelled === false, 'cancel failed', c.json);
    const av = await availability({ check_in: B, check_out: addDays(B, 2), room_type: 'DOUBLE_STANDARD_BALCONY', number_of_guests: 2 });
    expect(av.json.requested_room_type_available === true && av.json.room_types[0].rooms_left === 1, 'balcony should have 1 room after cancel', av.json.room_types[0]);
    const rebook = await website({ room_type: 'DOUBLE_STANDARD_BALCONY', check_in: B, check_out: addDays(B, 2), number_of_guests: 2, ...guest('rebook') });
    expect(rebook.status === 201 && rebook.json.reservation.room_number === target.room_number, 'rebooking the freed room failed', rebook.json);
    const again = await call('POST', `/api/admin/reservations/${target.reservation_id}/cancel`, { admin: true, body: {} });
    expect(again.status === 200 && again.json.already_cancelled === true, 'second cancel should be a no-op', again.json);
  });

  await test('guest cancel tool: needs ID + matching email, asks first, then cancels; late charge', async () => {
    const toolCancel = (body) => call('POST', '/api/tools/cancel-reservation', { key: SERVICE_KEY_CHAT, body: { conversation_id: `smoke-cancel-${RUN}`, ...body } });
    const g = guest('cancel');
    const made = await toolCreate({ conversation_id: `smoke-cancel-${RUN}`, room_type: 'DOUBLE_STANDARD', check_in: addDays(W, 25), check_out: addDays(W, 27), number_of_guests: 2, ...g });
    expect(made.json.ok, 'setup booking failed', made.json);
    const id = made.json.reservation.reservation_id;
    const wrongEmail = await toolCancel({ reservation_id: id, guest_email: 'someone.else@example.com', confirm: true });
    const wrongId = await toolCancel({ reservation_id: 'HP-999999', guest_email: g.guest_email, confirm: true });
    expectError(wrongEmail, 200, 'NOT_FOUND', 'cancel with the wrong email');
    expectError(wrongId, 200, 'NOT_FOUND', 'cancel with an unknown ID');
    expect(wrongEmail.json.message === wrongId.json.message && !JSON.stringify(wrongEmail.json).includes('Smoke'), 'wrong email must not reveal the booking', wrongEmail.json);
    const preview = await toolCancel({ reservation_id: id.replace('-', ' ').toLowerCase(), guest_email: ` ${g.guest_email.toUpperCase()} ` });
    expect(preview.json.ok && preview.json.cancelled === false && preview.json.needs_confirmation && preview.json.late_cancellation === false
      && preview.json.cancellation_charge === 0, 'preview should find the booking without cancelling it', preview.json);
    const still = await call('GET', `/api/admin/reservations/${id}`, { admin: true });
    expect(still.json.reservation.status === 'CONFIRMED', 'preview must not cancel');
    const done = await toolCancel({ reservation_id: id, guest_email: g.guest_email, confirm: true });
    expect(done.json.ok && done.json.cancelled && done.json.already_cancelled === false && done.json.reservation.status === 'CANCELLED', 'cancel failed', done.json);
    const av = await availability({ check_in: addDays(W, 25), check_out: addDays(W, 27), room_type: 'DOUBLE_STANDARD', number_of_guests: 2 });
    expect(av.json.room_types.find((t) => t.room_type === 'DOUBLE_STANDARD').rooms_left === 3, 'nights should be freed', av.json.room_types);
    const again = await toolCancel({ reservation_id: id, guest_email: g.guest_email, confirm: true });
    expect(again.json.ok && again.json.already_cancelled === true, 'second cancel should be a no-op', again.json);
    let late = null;
    for (const type of ['DOUBLE_BUSINESS_ECONOMY', 'DOUBLE_STANDARD', 'SINGLE_BUSINESS_ECONOMY', 'DOUBLE_STANDARD_BALCONY']) {
      const r = await toolCreate({ conversation_id: `smoke-late-${RUN}`, room_type: type, check_in: today, check_out: addDays(today, 1), number_of_guests: 1, ...g });
      if (r.json.ok) { late = r.json.reservation; break; }
    }
    if (!late) { warnings.push('late-cancellation check skipped: no room free tonight'); return; }
    const lp = await toolCancel({ reservation_id: late.reservation_id, guest_email: g.guest_email });
    expect(lp.json.late_cancellation === true && lp.json.cancellation_charge === late.price_per_night, 'arrival today must be a late cancellation charging one night', lp.json);
    const lc = await toolCancel({ reservation_id: late.reservation_id, guest_email: g.guest_email, confirm: true });
    expect(lc.json.cancelled && lc.json.summary.includes('one night'), 'late cancel failed', lc.json);
  });

  await test('admin modify: extend a stay; moving into an occupied room is rejected', async () => {
    const m = await call('PATCH', `/api/admin/reservations/${websiteRes.reservation_id}`, { admin: true, body: { check_out: addDays(W, 3) } });
    expect(m.status === 200 && m.json.reservation.nights === 3 && m.json.reservation.total_price === 195, 'extend failed', m.json);
    const other = singles.find((x) => x.room_number !== singles[0].room_number);
    const bad = await call('PATCH', `/api/admin/reservations/${singles[0].reservation_id}`, { admin: true, body: { room_number: other.room_number } });
    expectError(bad, 409, 'NO_AVAILABILITY', 'move into occupied room');
    const still = await call('GET', `/api/admin/reservations/${singles[0].reservation_id}`, { admin: true });
    expect(still.json.reservation.room_number === singles[0].room_number, 'failed move must leave the reservation unchanged');
  });

  await test('admin create for a specific room + tool hotel info + calendar, stats, export', async () => {
    const free = await call('POST', '/api/admin/reservations', { admin: true,
      body: { idempotency_key: uuid(), room_number: '206', check_in: addDays(W, 20), check_out: addDays(W, 21), number_of_guests: 1, ...guest('admin'), notes: 'smoke' } });
    expect(free.status === 201 && free.json.reservation.room_number === '206' && free.json.reservation.source === 'ADMIN', 'admin create failed', free.json);
    const info = await call('POST', '/api/tools/hotel-info', { key: SERVICE_KEY_CHAT, body: { topic: 'breakfast' } });
    expect(info.json.ok && info.json.hotel_info.length >= 15 && info.json.matched.some((m) => m.key.startsWith('breakfast')), 'hotel info tool wrong', info.json.matched);
    const cal = await call('GET', `/api/admin/calendar?from=${W}&to=${addDays(W, 14)}`, { admin: true });
    expect(cal.json.ok && cal.json.days.length === 14 && cal.json.rooms.length === 12 && cal.json.reservations.length >= 8, 'calendar wrong', { days: cal.json.days?.length, res: cal.json.reservations?.length });
    const stats = await call('GET', '/api/admin/stats', { admin: true });
    expect(stats.json.ok && stats.json.total_rooms === 12 && stats.json.created_today_by_source.WEBSITE >= 1, 'stats wrong', stats.json);
    const exp = EXPORT_KEY ? await call('GET', '/api/admin/export', { key: EXPORT_KEY }) : await call('GET', '/api/admin/export', { admin: true });
    expect(exp.status === 200 && exp.json.count === exp.json.rows.length && exp.json.rows.length > 0, 'export failed', exp.json);
  });

  return finish(t0);
}

async function finish(t0) {
  if (cookie) {
    try {
      await reset();
      console.log('\nDemo data reset to the seed.');
    } catch (err) {
      console.log(`\nFINAL RESET FAILED: ${err.message} — press Reset in the admin dashboard before the demo!`);
      results.push({ name: 'final reset', ok: false });
    }
  }
  const failed = results.filter((r) => !r.ok);
  for (const w of warnings) console.log(`WARN  ${w}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  if (failed.length) console.log(`FAILED: ${failed.map((f) => f.name).join(' | ')}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error('Smoke test crashed:', err);
  process.exit(1);
});
