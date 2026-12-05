// Hotel Premium — reception dashboard. Plain forms and buttons, no AI.
// Talks only to this app's /api/admin/* endpoints (same origin, httpOnly session cookie).
// The calendar and stats are polled every 10 s, so bookings made by the website, chat or voice
// appear without a reload. All booking rules live on the server.
(() => {
  'use strict';

  const POLL_MS = 10_000;
  const DAYS = 14;
  const NEW_HIGHLIGHT_MS = 2 * 60_000;
  const SOURCE_LABELS = { WEBSITE: 'Website', AI_CHAT: 'AI chat', AI_VOICE: 'AI voice', ADMIN: 'Reception' };
  const SOURCES = Object.keys(SOURCE_LABELS);

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const state = {
    active: false, // dashboard visible and signed in
    from: null, // first date shown (always a Monday)
    today: null,
    demo: null, // { check_in, check_out, in_future } from /api/health
    timer: null,
    inFlight: false,
    calendarKey: '',
    statsKey: '',
    seen: null, // { from, ids } of the last calendar response, to spot new bookings
    newIds: new Map(), // reservation_id -> when it first appeared
    suppressNew: false,
    lastUpdated: null,
    details: null, // reservation shown in the details dialog
    cancelOpen: false,
    busy: false,
    rooms: [], // rooms from the last calendar response (number, type, max guests, price)
    form: null, // open create/change form: { mode, reservation, idempotencyKey, initial }
    hotelInfo: [],
  };

  // ------------------------------------------------------------ helpers

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const sourceLabel = (s) => SOURCE_LABELS[s] || s;
  const isISO = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

  const toUTC = (iso) => Date.parse(`${iso}T00:00:00Z`);
  const addDays = (iso, n) => new Date(toUTC(iso) + n * 86_400_000).toISOString().slice(0, 10);
  const diffDays = (a, b) => Math.round((toUTC(b) - toUTC(a)) / 86_400_000);
  function mondayOf(iso) {
    const dow = new Date(toUTC(iso)).getUTCDay(); // 0 = Sunday
    return addDays(iso, dow === 0 ? -6 : 1 - dow);
  }
  function skopjeToday() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Skopje', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }
  function uuid() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    const b = window.crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  const fmtDate = (iso, opts) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...opts }).format(new Date(toUTC(iso)));
  const fmtShort = (iso) => fmtDate(iso, { weekday: 'short', day: 'numeric', month: 'short' }); // Fri 18 Dec
  const fmtLong = (iso) => fmtDate(iso, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }); // Fri 18 Dec 2026
  const fmtStamp = (ts) => (ts ? new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Skopje', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(ts)) : '–');
  const fmtClock = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Skopje', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(d);

  async function api(path, { method = 'GET', body } = {}) {
    let res;
    try {
      res = await fetch(path, {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      return { status: 0, json: { ok: false, error_code: 'NETWORK', message: 'Could not reach the hotel server.' } };
    }
    let json = null;
    try { json = await res.json(); } catch { /* not JSON */ }
    if (res.status === 401 && path !== '/api/admin/login') sessionEnded();
    return { status: res.status, json: json || { ok: false, error_code: 'BAD_RESPONSE', message: `Unexpected response from the server (HTTP ${res.status}).` } };
  }

  function toast({ title, text = '', source = null, error = false, ms = 8000 }) {
    const el = document.createElement('div');
    el.className = `toast${error ? ' toast-error' : ''}${source ? ` src-${source}` : ''}`;
    el.setAttribute('role', error ? 'alert' : 'status');
    el.innerHTML = `<strong>${esc(title)}</strong>${esc(text)}`;
    $('#toasts').append(el);
    setTimeout(() => el.remove(), ms);
  }

  function showAlert(sel, message) {
    const el = $(sel);
    el.textContent = message || '';
    el.hidden = !message;
  }

  // ------------------------------------------------------------ login / session

  function showLogin(message = '') {
    state.active = false;
    stopPolling();
    for (const d of $$('dialog')) if (d.open) d.close();
    $('#dashboard-view').hidden = true;
    $('#login-view').hidden = false;
    document.title = 'Sign in · Hotel Premium reception';
    showAlert('#login-error', message);
    $('#login-password').focus();
  }

  function sessionEnded() {
    if (state.active) showLogin('Your session has ended. Please sign in again.');
  }

  async function onLogin(event) {
    event.preventDefault();
    const input = $('#login-password');
    if (!input.value) {
      showAlert('#login-error', 'Please enter the password.');
      input.focus();
      return;
    }
    const button = $('#login-submit');
    button.disabled = true;
    button.textContent = 'Signing in…';
    const { json } = await api('/api/admin/login', { method: 'POST', body: { password: input.value } });
    button.disabled = false;
    button.textContent = 'Sign in';
    if (json.ok) {
      input.value = '';
      startDashboard();
    } else {
      showAlert('#login-error', json.message || 'Sign-in failed.');
      input.select();
    }
  }

  async function onLogout() {
    await api('/api/admin/logout', { method: 'POST' });
    showLogin();
  }

  // ------------------------------------------------------------ dashboard lifecycle

  function startDashboard() {
    state.active = true;
    state.today = skopjeToday();
    state.calendarKey = '';
    state.statsKey = '';
    state.seen = null;
    if (!state.from) state.from = initialFrom();
    $('#login-view').hidden = true;
    $('#dashboard-view').hidden = false;
    document.title = 'Reception · Hotel Premium';
    syncUrl();
    loadHealth();
    refresh();
    startPolling();
  }

  function startPolling() {
    stopPolling();
    state.timer = setInterval(refresh, POLL_MS);
  }

  function stopPolling() {
    clearInterval(state.timer);
    state.timer = null;
  }

  function initialFrom() {
    const param = new URLSearchParams(location.search).get('from');
    return mondayOf(isISO(param) ? param : skopjeToday());
  }

  function syncUrl() {
    const url = new URL(location.href);
    url.searchParams.set('from', state.from);
    history.replaceState(null, '', url);
  }

  async function loadHealth() {
    const { json } = await api('/api/health');
    const demo = json.demo_range || {};
    state.demo = demo.check_in ? demo : null;
    $('#nav-demo').hidden = !state.demo;
    let warning = '';
    if (!demo.check_in) warning = 'Demo dates are not set. Add DEMO_CHECK_IN and DEMO_CHECK_OUT to the deployment secrets, republish, then reset the demo data.';
    else if (!demo.in_future) warning = `The demo dates (${fmtLong(demo.check_in)} → ${fmtLong(demo.check_out)}) are no longer in the future. Change DEMO_CHECK_IN and DEMO_CHECK_OUT, republish, then reset.`;
    showAlert('#demo-warning', warning);
  }

  async function refresh() {
    if (!state.active || state.inFlight) return;
    state.inFlight = true;
    const from = state.from;
    const to = addDays(from, DAYS);
    const [calendar, stats] = await Promise.all([
      api(`/api/admin/calendar?from=${from}&to=${to}`),
      api('/api/admin/stats'),
    ]);
    state.inFlight = false;
    if (!state.active || calendar.status === 401 || stats.status === 401) return;
    if (from !== state.from) {
      refresh(); // the week changed while loading
      return;
    }
    if (stats.json.ok) renderStats(stats.json);
    if (calendar.json.ok) renderCalendar(calendar.json);
    if (calendar.json.ok && stats.json.ok) {
      state.lastUpdated = new Date();
      setLive(true);
      showAlert('#page-error', '');
    } else {
      setLive(false);
      if (!state.calendarKey) showAlert('#page-error', `Could not load the dashboard: ${(calendar.json.ok ? stats.json : calendar.json).message}`);
    }
  }

  function setLive(ok) {
    const el = $('#live-status');
    el.classList.toggle('is-live', ok);
    el.classList.toggle('is-error', !ok);
    const last = state.lastUpdated ? fmtClock(state.lastUpdated) : null;
    $('#live-text').textContent = ok
      ? `Live · updated ${last}`
      : `Can't reach the server, retrying every 10 s${last ? ` (last update ${last})` : ''}`;
  }

  // ------------------------------------------------------------ stats

  function renderStats(stats) {
    const key = JSON.stringify(stats);
    if (key === state.statsKey) return;
    state.statsKey = key;
    state.today = stats.today;
    for (const el of $$('[data-stat]')) el.textContent = stats[el.dataset.stat] ?? '–';

    const rows = stats.upcoming.map((r) => `
      <tr data-id="${esc(r.reservation_id)}">
        <td>${esc(fmtShort(r.check_in))}</td>
        <td>${esc(r.guest_name)}</td>
        <td>${esc(r.room_number)} <span class="muted">· ${esc(r.room_type_name)}</span></td>
        <td>${r.nights}</td>
        <td><span class="chip src-${esc(r.source)}">${esc(sourceLabel(r.source))}</span></td>
        <td><button type="button" class="link-button" data-open="${esc(r.reservation_id)}">${esc(r.reservation_id)}</button></td>
      </tr>`);
    $('#upcoming-body').innerHTML = rows.join('') || '<tr><td colspan="6" class="muted">No upcoming arrivals.</td></tr>';

    const max = Math.max(1, ...SOURCES.map((s) => stats.by_source[s] || 0));
    $('#source-bars').innerHTML = SOURCES.map((s) => {
      const n = stats.by_source[s] || 0;
      const today = stats.created_today_by_source[s] || 0;
      return `
        <li class="src-${s}">
          <div class="source-bar-head"><span><span class="swatch src-${s}"></span> ${esc(sourceLabel(s))}</span>
            <span><strong>${n}</strong>${today ? `<small>+${today} today</small>` : ''}</span></div>
          <div class="source-bar-track"><div class="source-bar-fill" style="width:${Math.round((n / max) * 100)}%"></div></div>
        </li>`;
    }).join('');
  }

  // ------------------------------------------------------------ calendar

  function trackNewBookings(data) {
    const now = Date.now();
    const ids = new Set(data.reservations.map((r) => r.reservation_id));
    if (state.seen && state.seen.from === data.from && !state.suppressNew) {
      for (const r of data.reservations) {
        if (state.seen.ids.has(r.reservation_id) || state.newIds.has(r.reservation_id)) continue;
        state.newIds.set(r.reservation_id, now);
        toast({
          title: `New booking · ${sourceLabel(r.source)}`,
          text: `${r.reservation_id} · ${r.guest_name} · room ${r.room_number} · ${fmtShort(r.check_in)} → ${fmtShort(r.check_out)}`,
          source: r.source,
          ms: 10_000,
        });
      }
    }
    state.suppressNew = false;
    state.seen = { from: data.from, ids };
    for (const [id, t] of state.newIds) if (now - t > NEW_HIGHLIGHT_MS || !ids.has(id)) state.newIds.delete(id);
  }

  function renderCalendar(data) {
    trackNewBookings(data);
    const key = JSON.stringify([data.from, data.to, data.today, data.rooms, data.reservations, [...state.newIds.keys()]]);
    if (key === state.calendarKey) return;
    state.calendarKey = key;

    const { days } = data;
    const n = days.length;
    state.rooms = data.rooms;
    const occupied = new Set();
    for (const r of data.reservations) {
      for (let d = r.check_in < data.from ? data.from : r.check_in; d < r.check_out && d < data.to; d = addDays(d, 1)) occupied.add(`${r.room_id}|${d}`);
    }
    $('#calendar-range').textContent = n ? `${fmtLong(days[0].date)} – ${fmtLong(days[n - 1].date)}` : '';
    $('#goto-date').value = data.from;

    const dayClass = (d) => `${d.weekday === 'Sat' || d.weekday === 'Sun' ? ' is-weekend' : ''}${d.date === data.today ? ' is-today' : ''}`;
    const html = ['<div class="cal-corner" style="grid-row:1;grid-column:1">Room</div>'];
    days.forEach((d, i) => {
      const showMonth = i === 0 || d.day === 1;
      html.push(`<div class="cal-day${dayClass(d)}" style="grid-row:1;grid-column:${i + 2}"${d.date === data.today ? ' aria-current="date"' : ''}>
        <span class="mo">${showMonth ? esc(d.month) : ''}</span><span class="wd">${esc(d.weekday)}</span><span class="dn">${d.day}</span></div>`);
    });

    const rowOf = new Map();
    let prevType = null;
    data.rooms.forEach((room, i) => {
      const row = i + 2;
      rowOf.set(room.room_id, row);
      const typeStart = prevType !== null && room.room_type !== prevType ? ' type-start' : '';
      prevType = room.room_type;
      html.push(`<div class="cal-room${typeStart}" style="grid-row:${row};grid-column:1"><strong>${esc(room.room_number)}</strong><span>${esc(room.room_type_name)}</span></div>`);
      days.forEach((d, c) => {
        const bookable = d.date >= data.today && !occupied.has(`${room.room_id}|${d.date}`);
        const attrs = bookable ? ` data-room="${esc(room.room_number)}" data-date="${d.date}" title="Room ${esc(room.room_number)}, ${esc(fmtShort(d.date))}: click to book"` : '';
        html.push(`<div class="cal-cell${dayClass(d)}${typeStart}${bookable ? ' is-bookable' : ''}" style="grid-row:${row};grid-column:${c + 2}"${attrs}></div>`);
      });
    });

    for (const r of data.reservations) {
      const row = rowOf.get(r.room_id);
      const start = Math.max(0, diffDays(data.from, r.check_in));
      const end = Math.min(n, diffDays(data.from, r.check_out)); // the check-out day is not coloured
      if (!row || end <= start) continue;
      const classes = [`cal-block src-${r.source}`];
      if (r.check_in < data.from) classes.push('clip-start');
      if (r.check_out > data.to) classes.push('clip-end');
      if (state.newIds.has(r.reservation_id)) classes.push('is-new');
      const label = `${r.reservation_id}: ${r.guest_name}, room ${r.room_number}, ${fmtShort(r.check_in)} to ${fmtShort(r.check_out)}, ${plural(r.nights, 'night')}, ${sourceLabel(r.source)}`;
      html.push(`<button type="button" class="${classes.join(' ')}" style="grid-row:${row};grid-column:${start + 2} / ${end + 2}"
        data-open="${esc(r.reservation_id)}" title="${esc(label)}" aria-label="${esc(label)}">
        <span class="name">${esc(r.guest_name)}</span><span class="meta">${esc(r.reservation_id)} · ${esc(sourceLabel(r.source))}</span></button>`);
    }

    const scroller = $('#calendar');
    const { scrollLeft, scrollTop } = scroller;
    scroller.innerHTML = `<div class="cal-grid" style="--days:${n}">${html.join('')}</div>`;
    scroller.scrollLeft = scrollLeft;
    scroller.scrollTop = scrollTop;
  }

  function goTo(iso) {
    if (!isISO(iso)) return;
    state.from = mondayOf(iso);
    state.calendarKey = '';
    syncUrl();
    $('#calendar-range').textContent = `Loading ${fmtLong(state.from)} – ${fmtLong(addDays(state.from, DAYS - 1))}…`;
    refresh();
  }

  function onNav(event) {
    const button = event.target.closest('[data-nav]');
    if (!button) return;
    const nav = button.dataset.nav;
    if (nav === 'today') goTo(skopjeToday());
    else if (nav === 'demo') { if (state.demo) goTo(state.demo.check_in); }
    else goTo(addDays(state.from, Number(nav)));
  }

  // ------------------------------------------------------------ reservation details + cancel

  async function openDetails(id) {
    state.details = null;
    state.cancelOpen = false;
    $('#details-content').innerHTML = `<h2 id="details-title">${esc(id)}</h2><p class="muted">Loading…</p>`;
    const dialog = $('#details-dialog');
    if (!dialog.open) dialog.showModal();
    const { json } = await api(`/api/admin/reservations/${encodeURIComponent(id)}`);
    if (!dialog.open) return;
    if (!json.ok) {
      $('#details-content').innerHTML = `<h2 id="details-title">${esc(id)}</h2><div class="alert alert-error" role="alert">${esc(json.message)}</div>`;
      return;
    }
    state.details = json.reservation;
    renderDetails();
  }

  function renderDetails({ error = '' } = {}) {
    const r = state.details;
    const statusText = r.status === 'CONFIRMED' ? 'Confirmed' : 'Cancelled';
    let actions = '';
    if (r.status === 'CONFIRMED' && !state.cancelOpen) {
      actions = `<div class="dialog-actions">
        <button class="btn btn-primary" type="button" data-action="change-start">Change…</button>
        <button class="btn btn-outline" type="button" data-action="cancel-start">Cancel reservation…</button>
        <button class="btn btn-ghost" type="button" data-close>Close</button></div>`;
    } else if (r.status === 'CONFIRMED') {
      actions = `<div class="cancel-box">
        <p><strong>Cancel ${esc(r.reservation_id)} for ${esc(r.guest_name)}?</strong></p>
        <p>Room ${esc(r.room_number)} becomes free from ${esc(fmtShort(r.check_in))} to ${esc(fmtShort(r.check_out))} straight away, on the website, in the chat and by voice. The record is kept, marked Cancelled.</p>
        <div class="field"><label for="cancel-reason">Reason (optional, added to the notes)</label>
          <input id="cancel-reason" maxlength="300" placeholder="For example: guest called reception"></div>
        ${error ? `<div class="alert alert-error" role="alert">${esc(error)}</div>` : ''}
        <div class="dialog-actions">
          <button class="btn btn-danger" type="button" data-action="cancel-confirm">Yes, cancel reservation</button>
          <button class="btn btn-outline" type="button" data-action="cancel-back">Keep reservation</button></div></div>`;
    } else {
      actions = '<div class="dialog-actions"><button class="btn btn-outline" type="button" data-close>Close</button></div>';
    }

    $('#details-content').innerHTML = `
      <div class="details-head">
        <h2 id="details-title">${esc(r.reservation_id)}</h2>
        <span class="status-badge status-${esc(r.status)}">${statusText}</span>
        <span class="chip src-${esc(r.source)}">${esc(sourceLabel(r.source))}</span>
      </div>
      <p class="details-section">Guest</p>
      <dl class="details-list">
        <dt>Name</dt><dd>${esc(r.guest_name)}</dd>
        <dt>Email</dt><dd><a href="mailto:${esc(r.guest_email)}">${esc(r.guest_email)}</a></dd>
        <dt>Phone</dt><dd>${esc(r.guest_phone)}</dd>
      </dl>
      <p class="details-section">Stay</p>
      <dl class="details-list">
        <dt>Room</dt><dd>${esc(r.room_number)} · ${esc(r.room_type_name)}</dd>
        <dt>Check-in</dt><dd>${esc(r.check_in_display)}</dd>
        <dt>Check-out</dt><dd>${esc(r.check_out_display)}</dd>
        <dt>Nights</dt><dd>${r.nights}</dd>
        <dt>Guests</dt><dd>${r.number_of_guests}</dd>
        <dt>Price</dt><dd>€${esc(r.price_per_night)} per night · total <strong>€${esc(r.total_price)}</strong>, paid at reception</dd>
      </dl>
      <p class="details-section">Record</p>
      <dl class="details-list">
        <dt>Booked via</dt><dd>${esc(sourceLabel(r.source))}</dd>
        <dt>Created</dt><dd>${esc(fmtStamp(r.created_at))}</dd>
        <dt>Last change</dt><dd>${esc(fmtStamp(r.updated_at))}</dd>
        <dt>Notes</dt><dd class="details-notes">${r.notes ? esc(r.notes) : '<span class="muted">None</span>'}</dd>
      </dl>
      ${actions}`;
  }

  async function onDetailsAction(event) {
    const button = event.target.closest('[data-action]');
    if (!button || !state.details || state.busy) return;
    const action = button.dataset.action;
    if (action === 'change-start') {
      const reservation = state.details;
      $('#details-dialog').close();
      openForm('change', { reservation });
      return;
    }
    if (action === 'cancel-start') {
      state.cancelOpen = true;
      renderDetails();
      $('.cancel-box').scrollIntoView({ block: 'nearest' });
      $('#cancel-reason').focus({ preventScroll: true });
    } else if (action === 'cancel-back') {
      state.cancelOpen = false;
      renderDetails();
    } else if (action === 'cancel-confirm') {
      await cancelReservation(button);
    }
  }

  async function cancelReservation(button) {
    const r = state.details;
    const reason = $('#cancel-reason').value.trim();
    state.busy = true;
    button.disabled = true;
    button.textContent = 'Cancelling…';
    const { json } = await api(`/api/admin/reservations/${encodeURIComponent(r.reservation_id)}/cancel`, {
      method: 'POST',
      body: reason ? { reason } : {},
    });
    state.busy = false;
    if (!json.ok) {
      renderDetails({ error: json.message || 'The reservation was not cancelled.' });
      if (reason) $('#cancel-reason').value = reason;
      return;
    }
    $('#details-dialog').close();
    toast({
      title: json.already_cancelled ? `${r.reservation_id} was already cancelled` : `${r.reservation_id} cancelled`,
      text: `Room ${r.room_number} is free again from ${fmtShort(r.check_in)} to ${fmtShort(r.check_out)}.`,
      source: r.source,
    });
    state.calendarKey = '';
    refresh();
  }

  // ------------------------------------------------------------ reset

  function openReset() {
    showAlert('#reset-error', '');
    $('#reset-hotel-info').checked = false;
    const button = $('#reset-confirm');
    button.disabled = false;
    button.textContent = 'Reset demo data';
    $('#reset-range').textContent = state.demo
      ? `The seed is loaded for the demo dates ${fmtLong(state.demo.check_in)} → ${fmtLong(state.demo.check_out)}, leaving exactly one Double Standard Balcony free.`
      : 'Demo dates are not set, so only the background bookings around today are loaded.';
    $('#reset-dialog').showModal();
  }

  async function onReset(event) {
    event.preventDefault();
    const button = $('#reset-confirm');
    button.disabled = true;
    button.textContent = 'Resetting…';
    const includeHotelInfo = $('#reset-hotel-info').checked;
    const { json } = await api('/api/admin/reset', { method: 'POST', body: { confirm: 'RESET', include_hotel_info: includeHotelInfo } });
    if (!json.ok) {
      button.disabled = false;
      button.textContent = 'Reset demo data';
      showAlert('#reset-error', json.message || 'The reset failed. Nothing was changed.');
      return;
    }
    $('#reset-dialog').close();
    state.newIds.clear();
    state.suppressNew = true;
    state.calendarKey = '';
    toast({ title: 'Demo data reset', text: `${plural(json.reservations_seeded, 'reservation')} loaded from the seed${includeHotelInfo ? ', hotel information restored' : ''}.` });
    for (const w of json.warnings || []) toast({ title: 'Check the demo dates', text: w, error: true, ms: 15_000 });
    loadHealth();
    refresh();
  }

  // ------------------------------------------------------------ new reservation / change reservation

  const FIELD_LABELS = {
    room_number: 'room', check_in: 'check-in', check_out: 'check-out', nights: 'nights', number_of_guests: 'guests',
    price_per_night: 'price per night', total_price: 'total', guest_name: 'name', guest_email: 'email', guest_phone: 'phone', notes: 'notes',
  };
  const roomByNumber = (n) => state.rooms.find((r) => r.room_number === n);

  function openForm(mode, { room = null, date = null, reservation = null } = {}) {
    if (!state.rooms.length) {
      toast({ title: 'Calendar not loaded yet', text: 'Try again in a moment.', error: true });
      return;
    }
    const today = state.today || skopjeToday();
    const checkIn = date || (state.from > today ? state.from : today);
    state.form = {
      mode,
      reservation,
      idempotencyKey: uuid(), // reused if the same form is submitted again, so a retry can't book twice
      initial: mode === 'change'
        ? { room_number: '', check_in: reservation.check_in, check_out: reservation.check_out, number_of_guests: reservation.number_of_guests,
          guest_name: reservation.guest_name, guest_email: reservation.guest_email, guest_phone: reservation.guest_phone, notes: reservation.notes || '' }
        : { room_number: room || state.rooms[0].room_number, check_in: checkIn, check_out: addDays(checkIn, 1), number_of_guests: 1,
          guest_name: '', guest_email: '', guest_phone: '', notes: '' },
    };
    renderResForm();
    const dialog = $('#form-dialog');
    if (!dialog.open) dialog.showModal();
    $(mode === 'create' && room ? '#f-name' : '#f-room').focus();
  }

  function renderResForm() {
    const { mode, reservation: r, initial: v } = state.form;
    const change = mode === 'change';
    let rooms = '';
    let group = null;
    for (const room of state.rooms) {
      if (change && room.room_number === r.room_number) continue;
      if (room.room_type_name !== group) {
        rooms += `${group ? '</optgroup>' : ''}<optgroup label="${esc(room.room_type_name)}">`;
        group = room.room_type_name;
      }
      rooms += `<option value="${esc(room.room_number)}"${room.room_number === v.room_number ? ' selected' : ''}>${esc(room.room_number)} · ${esc(room.room_type_name)} · €${room.price_per_night}/night</option>`;
    }
    rooms += '</optgroup>';
    const keep = change ? `<option value="" selected>Keep room ${esc(r.room_number)} (${esc(r.room_type_name)})</option>` : '';
    const minDate = !change || r.check_in >= (state.today || '') ? ` min="${esc(state.today || '')}"` : '';

    $('#res-form-content').innerHTML = `
      <h2 id="form-title">${change ? `Change ${esc(r.reservation_id)}` : 'New reservation'}</h2>
      <p class="muted form-intro">${change
        ? 'Only the fields you change are sent. New dates or a new room are checked against every other booking.'
        : 'Booked as source <strong>Reception</strong>. The room must be free for every night; the server checks this.'}</p>
      <div class="alert alert-error" id="form-error" role="alert" hidden></div>
      <div class="form-grid">
        <div class="field span-2">
          <label for="f-room">Room</label>
          <select id="f-room" name="room_number">${keep}${rooms}</select>
          ${change ? `<p class="field-hint">If new dates don't fit room ${esc(r.room_number)}, another free ${esc(r.room_type_name)} room is used.</p>` : ''}
        </div>
        <div class="field"><label for="f-check-in">Check-in</label><input type="date" id="f-check-in" name="check_in" value="${esc(v.check_in)}"${minDate} required></div>
        <div class="field"><label for="f-check-out">Check-out</label><input type="date" id="f-check-out" name="check_out" value="${esc(v.check_out)}" required></div>
        <div class="field"><label for="f-guests">Guests</label><select id="f-guests" name="number_of_guests"></select></div>
        <div class="field"><span class="field-label">Price</span><p class="price-preview" id="f-price" aria-live="polite"></p></div>
        <div class="field span-2"><label for="f-name">Full name</label><input id="f-name" name="guest_name" value="${esc(v.guest_name)}" maxlength="100" autocomplete="off" required></div>
        <div class="field"><label for="f-email">Email</label><input type="email" id="f-email" name="guest_email" value="${esc(v.guest_email)}" autocomplete="off" required></div>
        <div class="field"><label for="f-phone">Phone</label><input type="tel" id="f-phone" name="guest_phone" value="${esc(v.guest_phone)}" autocomplete="off" required></div>
        <div class="field span-2"><label for="f-notes">Notes (staff only)</label><textarea id="f-notes" name="notes" maxlength="500" rows="2">${esc(v.notes)}</textarea></div>
      </div>
      <div class="dialog-actions">
        <button class="btn btn-primary" type="submit" id="form-submit">${change ? 'Save changes' : 'Create reservation'}</button>
        <button class="btn btn-outline" type="button" data-close>Close</button>
      </div>`;
    updateFormDerived(v.number_of_guests);
  }

  /** The room the form currently points at (the reservation's own room when "keep" is selected). */
  function formRoom() {
    const chosen = $('#f-room').value;
    if (chosen) return roomByNumber(chosen);
    const r = state.form.reservation;
    return { room_number: r.room_number, room_type_name: r.room_type_name, max_guests: roomByNumber(r.room_number)?.max_guests || 2, price_per_night: r.price_per_night };
  }

  function updateFormDerived(keepGuests) {
    const room = formRoom();
    const guestsSelect = $('#f-guests');
    const wanted = Number(keepGuests ?? guestsSelect.value) || 1;
    guestsSelect.innerHTML = Array.from({ length: room.max_guests }, (_, i) => i + 1)
      .map((g) => `<option value="${g}"${g === Math.min(wanted, room.max_guests) ? ' selected' : ''}>${g}</option>`).join('');

    const ci = $('#f-check-in').value;
    const co = $('#f-check-out').value;
    const price = $('#f-price');
    if (!isISO(ci) || !isISO(co) || co <= ci) {
      price.textContent = 'Check-out must be after check-in';
      return;
    }
    const nights = diffDays(ci, co);
    const r = state.form.reservation;
    const unchanged = r && !$('#f-room').value && ci === r.check_in && co === r.check_out;
    price.textContent = unchanged
      ? `€${r.total_price} for ${plural(r.nights, 'night')} (unchanged)`
      : `${plural(nights, 'night')} × €${room.price_per_night} = €${nights * room.price_per_night}`;
  }

  function onResFormInput(event) {
    if (!state.form) return;
    if (event.target.id === 'f-check-in' && isISO(event.target.value)) {
      const out = $('#f-check-out');
      if (!isISO(out.value) || out.value <= event.target.value) out.value = addDays(event.target.value, 1);
    }
    if (['f-room', 'f-check-in', 'f-check-out'].includes(event.target.id)) updateFormDerived();
    event.target.removeAttribute('aria-invalid');
  }

  function formValues() {
    const val = (id) => $(id).value.trim();
    return {
      room_number: $('#f-room').value,
      check_in: val('#f-check-in'),
      check_out: val('#f-check-out'),
      number_of_guests: Number($('#f-guests').value),
      guest_name: val('#f-name'),
      guest_email: val('#f-email'),
      guest_phone: val('#f-phone'),
      notes: val('#f-notes'),
    };
  }

  function showFormError(json) {
    const el = $('#form-error');
    el.textContent = json.message || 'Something went wrong. Nothing was saved.';
    el.hidden = false;
    const fields = json.fields || (json.field ? [json.field] : []);
    for (const f of fields) $(`#res-form [name="${f}"]`)?.setAttribute('aria-invalid', 'true');
    ($(`#res-form [aria-invalid="true"]`) || el).focus?.();
    el.scrollIntoView({ block: 'nearest' });
  }

  async function onResFormSubmit(event) {
    event.preventDefault();
    if (!state.form || state.busy) return;
    $('#form-error').hidden = true;
    for (const el of $$('#res-form [aria-invalid]')) el.removeAttribute('aria-invalid');
    const { mode, reservation: r, initial } = state.form;
    const values = formValues();

    let request;
    if (mode === 'create') {
      const missing = ['check_in', 'check_out', 'guest_name', 'guest_email', 'guest_phone'].filter((k) => !values[k]);
      if (missing.length) {
        showFormError({ message: `Please fill in: ${missing.map((k) => FIELD_LABELS[k]).join(', ')}.`, fields: missing });
        return;
      }
      request = { path: '/api/admin/reservations', method: 'POST', body: { ...values, idempotency_key: state.form.idempotencyKey } };
    } else {
      const body = {};
      for (const [k, v] of Object.entries(values)) if (String(v) !== String(initial[k])) body[k] = v;
      if (!Object.keys(body).length) {
        showFormError({ message: 'Nothing has changed yet.' });
        return;
      }
      request = { path: `/api/admin/reservations/${encodeURIComponent(r.reservation_id)}`, method: 'PATCH', body };
    }

    const button = $('#form-submit');
    const label = button.textContent;
    state.busy = true;
    button.disabled = true;
    button.textContent = mode === 'create' ? 'Booking…' : 'Saving…';
    const { json } = await api(request.path, { method: request.method, body: request.body });
    state.busy = false;
    button.disabled = false;
    button.textContent = label;
    if (!json.ok) {
      showFormError(json);
      return;
    }

    const saved = json.reservation;
    $('#form-dialog').close();
    state.calendarKey = '';
    if (mode === 'create') {
      state.newIds.set(saved.reservation_id, Date.now()); // highlight it, without a second "new booking" notice
      toast({
        title: json.idempotent_replay ? `${saved.reservation_id} was already booked` : `${saved.reservation_id} booked`,
        text: `${saved.guest_name} · room ${saved.room_number} · ${fmtShort(saved.check_in)} → ${fmtShort(saved.check_out)} · €${saved.total_price}`,
        source: 'ADMIN',
      });
    } else {
      const changed = (json.changed_fields || []).map((f) => FIELD_LABELS[f] || f);
      toast({
        title: `${saved.reservation_id} updated`,
        text: changed.length ? `Changed: ${changed.join(', ')}.` : 'Nothing needed to change.',
        source: saved.source,
      });
      state.details = saved;
      state.cancelOpen = false;
      renderDetails();
      $('#details-dialog').showModal();
    }
    refresh();
  }

  // ------------------------------------------------------------ hotel information

  async function openHotelInfo() {
    showAlert('#info-error', '');
    $('#info-list').innerHTML = '<p class="muted">Loading…</p>';
    $('#info-save').disabled = true;
    $('#info-dialog').showModal();
    const { json } = await api('/api/admin/hotel-info');
    if (!json.ok) {
      showAlert('#info-error', json.message || 'Could not load the hotel information.');
      return;
    }
    state.hotelInfo = json.hotel_info;
    $('#info-list').innerHTML = state.hotelInfo.map((item) => `
      <div class="field">
        <label for="hi-${esc(item.key)}">${esc(item.label)}</label>
        <textarea id="hi-${esc(item.key)}" data-key="${esc(item.key)}" maxlength="1000" rows="${Math.min(6, Math.max(1, Math.ceil(item.value.length / 70)))}">${esc(item.value)}</textarea>
      </div>`).join('');
    $('#info-save').disabled = false;
  }

  async function onInfoSubmit(event) {
    event.preventDefault();
    if (state.busy) return;
    showAlert('#info-error', '');
    const items = [];
    for (const el of $$('#info-list textarea')) {
      el.removeAttribute('aria-invalid');
      const before = state.hotelInfo.find((i) => i.key === el.dataset.key);
      const value = el.value.trim();
      if (!value) {
        el.setAttribute('aria-invalid', 'true');
        showAlert('#info-error', `"${before.label}" can't be empty.`);
        el.focus();
        return;
      }
      if (value !== before.value) items.push({ key: el.dataset.key, value });
    }
    if (!items.length) {
      showAlert('#info-error', 'Nothing has changed yet.');
      return;
    }
    const button = $('#info-save');
    state.busy = true;
    button.disabled = true;
    button.textContent = 'Saving…';
    const { json } = await api('/api/admin/hotel-info', { method: 'PUT', body: { items } });
    state.busy = false;
    button.disabled = false;
    button.textContent = 'Save changes';
    if (!json.ok) {
      showAlert('#info-error', json.message || 'Nothing was saved.');
      return;
    }
    $('#info-dialog').close();
    toast({ title: 'Hotel information saved', text: `${plural(items.length, 'answer')} updated. The website, chat and voice use the new text straight away.` });
  }

  // ------------------------------------------------------------ wiring

  function bind() {
    $('#login-form').addEventListener('submit', onLogin);
    $('#logout').addEventListener('click', onLogout);
    $('.calendar-nav').addEventListener('click', onNav);
    $('#goto-date').addEventListener('change', (e) => goTo(e.target.value));
    $('#details-content').addEventListener('click', onDetailsAction);
    $('#reset-open').addEventListener('click', openReset);
    $('#reset-form').addEventListener('submit', onReset);
    $('#new-reservation').addEventListener('click', () => openForm('create', {}));
    $('#res-form').addEventListener('submit', onResFormSubmit);
    $('#res-form').addEventListener('input', onResFormInput);
    $('#res-form').addEventListener('change', onResFormInput);
    $('#hotel-info-open').addEventListener('click', openHotelInfo);
    $('#info-form').addEventListener('submit', onInfoSubmit);
    $('#form-dialog').addEventListener('close', () => { state.form = null; });
    $('#details-dialog').addEventListener('close', () => { state.details = null; state.cancelOpen = false; });

    document.addEventListener('click', (event) => {
      const close = event.target.closest('[data-close]');
      if (close) { close.closest('dialog')?.close(); return; }
      const open = event.target.closest('[data-open]');
      if (open) { openDetails(open.dataset.open); return; }
      const row = event.target.closest('tr[data-id]');
      if (row) { openDetails(row.dataset.id); return; }
      const cell = event.target.closest('.cal-cell.is-bookable');
      if (cell) openForm('create', { room: cell.dataset.room, date: cell.dataset.date });
    });

    // Background tabs poll slowly; catch up as soon as the dashboard is shown again.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.active) refresh();
    });
  }

  async function init() {
    bind();
    const { status, json } = await api('/api/admin/session');
    if (json.authenticated) startDashboard();
    else showLogin(status === 0 ? 'Could not reach the hotel server. Check the connection and reload.' : '');
  }

  init();
})();
