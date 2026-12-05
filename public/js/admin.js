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
      days.forEach((d, c) => html.push(`<div class="cal-cell${dayClass(d)}${typeStart}" style="grid-row:${row};grid-column:${c + 2}"></div>`));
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
    const { json } = await api('/api/admin/reset', { method: 'POST', body: { confirm: 'RESET' } });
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
    toast({ title: 'Demo data reset', text: `${plural(json.reservations_seeded, 'reservation')} loaded from the seed.` });
    for (const w of json.warnings || []) toast({ title: 'Check the demo dates', text: w, error: true, ms: 15_000 });
    loadHealth();
    refresh();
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
    $('#details-dialog').addEventListener('close', () => { state.details = null; state.cancelOpen = false; });

    document.addEventListener('click', (event) => {
      const close = event.target.closest('[data-close]');
      if (close) { close.closest('dialog')?.close(); return; }
      const open = event.target.closest('[data-open]');
      if (open) { openDetails(open.dataset.open); return; }
      const row = event.target.closest('tr[data-id]');
      if (row) openDetails(row.dataset.id);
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
