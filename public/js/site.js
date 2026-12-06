// Hotel Premium — public website. Talks only to this app's own API (same origin).
// All booking rules live on the server; this page just displays and submits.
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const VOICE_WIDGET_SRC = 'https://unpkg.com/@elevenlabs/convai-widget-embed';
  // n8n's chat widget (pinned), talking to the WF-B chat trigger at config.chat_url.
  const CHAT_WIDGET_JS = 'https://cdn.jsdelivr.net/npm/@n8n/chat@2.4.2/dist/chat.bundle.es.js';
  const CHAT_WIDGET_CSS = 'https://cdn.jsdelivr.net/npm/@n8n/chat@2.4.2/dist/style.css';

  const state = {
    today: null,
    roomTypes: new Map(),
    info: {},
    lastSearch: null,
    availability: null,
    selected: null,
    idempotencyKey: null,
    submitting: false,
    confirmed: false,
  };

  // ------------------------------------------------------------ helpers

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const euro = (n) => `€${n}`;
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const firstSentence = (text) => (String(text || '').match(/^.*?[.!?](\s|$)/) || [text])[0].trim();

  function addDays(iso, n) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d) + n * 86400000).toISOString().slice(0, 10);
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

  async function api(path, { method = 'GET', body } = {}) {
    try {
      const res = await fetch(path, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
      let json = null;
      try { json = await res.json(); } catch { /* not JSON */ }
      return { status: res.status, json: json || { ok: false, error_code: 'BAD_RESPONSE', message: 'Unexpected response from the hotel server.' } };
    } catch {
      return { status: 0, json: { ok: false, error_code: 'NETWORK', message: 'Could not reach the hotel server. Please check your connection and try again.' } };
    }
  }

  const ICONS = {
    coffee: '<path d="M18 8h1a4 4 0 0 1 0 8h-1"/><path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8z"/><path d="M6 2v3M10 2v3M14 2v3"/>',
    wifi: '<path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><path d="M12 20h.01"/>',
    car: '<path d="M5 17H3v-5l2-5h14l2 5v5h-2"/><path d="M3 12h18"/><circle cx="7.5" cy="17" r="2"/><circle cx="16.5" cy="17" r="2"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m11.5 11.5 9-9M16 7l3 3M19 4l2 2"/>',
    card: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>',
    users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    bed: '<path d="M2 20v-8a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v8"/><path d="M2 17h20M6 10V7a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3"/>',
  };
  const icon = (name) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

  // ------------------------------------------------------------ static sections

  function renderRooms() {
    $('#room-grid').innerHTML = [...state.roomTypes.values()].map((t) => `
      <article class="room-card">
        <img src="${esc(t.image_url)}" alt="Illustration of a ${esc(t.name)} room" width="640" height="400" loading="lazy">
        <div class="room-card-body">
          <h3>${esc(t.name)}</h3>
          <p>${esc(t.description)}</p>
          <div class="room-card-foot">
            <span>${icon(t.max_guests === 1 ? 'user' : 'users')} Up to ${plural(t.max_guests, 'guest')}</span>
            <span><strong>${euro(t.price_per_night)}</strong> / night</span>
          </div>
        </div>
      </article>`).join('');
  }

  function infoValue(key) {
    return state.info[key]?.value || '';
  }

  function renderFacilities() {
    const cards = [
      { icon: 'coffee', key: 'breakfast_information', text: `${firstSentence(infoValue('breakfast_information'))} ${infoValue('breakfast_hours')}` },
      { icon: 'wifi', key: 'wifi_information', text: firstSentence(infoValue('wifi_information')) },
      { icon: 'car', key: 'parking_information', text: infoValue('parking_information') },
      { icon: 'clock', key: 'reception_hours', text: infoValue('reception_hours') },
      { icon: 'key', title: 'Check-in and check-out', text: `Check-in: ${firstSentence(infoValue('check_in_time'))} Check-out: ${firstSentence(infoValue('check_out_time'))}` },
      { icon: 'card', key: 'policy_payment', text: infoValue('policy_payment') },
    ].filter((c) => c.text.trim());
    $('#facility-grid').innerHTML = cards.map((c) => `
      <div class="facility">
        ${icon(c.icon)}
        <h3>${esc(c.title || state.info[c.key]?.label)}</h3>
        <p>${esc(c.text)}</p>
      </div>`).join('');

    const policies = ['policy_cancellation', 'policy_children', 'policy_pets', 'policy_smoking'].filter((k) => state.info[k]);
    $('#policy-list').innerHTML = policies.map((k) => `<dt>${esc(state.info[k].label)}</dt><dd>${esc(state.info[k].value)}</dd>`).join('');
  }

  function renderContact() {
    const rows = ['address', 'contact_information', 'reception_hours'].filter((k) => state.info[k]);
    $('#contact-list').innerHTML = rows.map((k) => `<dt>${esc(state.info[k].label)}</dt><dd>${esc(state.info[k].value)}</dd>`).join('');
  }

  // Embedded chat: a chat bubble at the bottom right. The "Chat" buttons open it. If the widget
  // can't load, they keep working as links to the hosted chat page in a new tab.
  let chatReady = false;

  async function setupChatWidget(chatUrl) {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = CHAT_WIDGET_CSS;
    document.head.appendChild(css);
    const { createChat } = await import(CHAT_WIDGET_JS);
    createChat({
      webhookUrl: chatUrl,
      mode: 'window',
      loadPreviousSession: false,
      showWelcomeScreen: false,
      defaultLanguage: 'en',
      initialMessages: [
        'Welcome to Hotel Premium in Skopje! 👋',
        'I can check room availability, answer questions about the hotel, book a room, or cancel a booking. How can I help?',
      ],
      i18n: {
        en: {
          title: 'Hotel Premium',
          subtitle: 'AI receptionist · demonstration hotel, fictional data',
          footer: '',
          getStarted: 'New conversation',
          inputPlaceholder: 'Type your message…',
        },
      },
    });
    chatReady = true;
  }

  function openChat() {
    if (!chatReady) return false;
    const win = document.querySelector('.chat-window-wrapper .chat-window');
    if (!win || win.style.display === 'none' || win.offsetParent === null) {
      const toggle = document.querySelector('.chat-window-toggle');
      if (!toggle) return false;
      toggle.click();
    }
    setTimeout(() => document.querySelector('.chat-window-wrapper textarea')?.focus(), 150);
    return true;
  }

  function setupChannels(config) {
    let any = false;
    if (config.chat_url) {
      for (const a of $$('[data-chat-link]')) {
        a.href = config.chat_url;
        a.hidden = false;
        a.addEventListener('click', (e) => { if (openChat()) e.preventDefault(); });
      }
      setupChatWidget(config.chat_url).catch((err) => console.warn('Chat widget unavailable, using the chat page link.', err));
      any = true;
    }
    if (config.voice_url) {
      for (const a of $$('[data-voice-link]')) { a.href = config.voice_url; a.hidden = false; }
    }
    $('[data-hero-actions]').hidden = !(config.chat_url || config.voice_url);
    if (config.elevenlabs_agent_id) {
      const widget = document.createElement('elevenlabs-convai');
      widget.setAttribute('agent-id', config.elevenlabs_agent_id);
      document.body.appendChild(widget);
      const script = document.createElement('script');
      script.src = VOICE_WIDGET_SRC;
      script.async = true;
      document.body.appendChild(script);
      $('[data-voice-hint]').hidden = false;
      any = true;
    }
    $('#assistant').hidden = !any;
  }

  // ------------------------------------------------------------ search

  const checkIn = $('#check-in');
  const checkOut = $('#check-out');
  const guests = $('#guests');

  function syncCheckOutMin() {
    if (!checkIn.value) return;
    checkOut.min = addDays(checkIn.value, 1);
    if (!checkOut.value || checkOut.value <= checkIn.value) checkOut.value = addDays(checkIn.value, 1);
  }

  function setupSearchForm() {
    checkIn.min = state.today;
    checkIn.max = addDays(state.today, 365);
    const params = new URLSearchParams(window.location.search);
    checkIn.value = params.get('check_in') || addDays(state.today, 1);
    checkOut.value = params.get('check_out') || addDays(checkIn.value, 2);
    if (['1', '2'].includes(params.get('guests'))) guests.value = params.get('guests');
    syncCheckOutMin();
    checkIn.addEventListener('change', syncCheckOutMin);
    $('#search').addEventListener('submit', (e) => {
      e.preventDefault();
      runSearch({ check_in: checkIn.value, check_out: checkOut.value, number_of_guests: Number(guests.value) }, { scroll: true });
    });
    if (params.get('check_in') && params.get('check_out')) $('#search').requestSubmit();
  }

  function showResultsAlert(message, isError = false) {
    const el = $('#results-alert');
    el.textContent = message || '';
    el.hidden = !message;
    el.classList.toggle('alert-error', isError);
  }

  async function runSearch(search, { scroll = false, notice = null } = {}) {
    if (!search.check_in || !search.check_out) {
      $('#results').hidden = false;
      showResultsAlert('Please choose a check-in and a check-out date.', true);
      return;
    }
    state.lastSearch = search;
    const btn = $('.btn-search');
    btn.disabled = true;
    btn.textContent = 'Searching…';
    const { json } = await api('/api/availability', { method: 'POST', body: search });
    btn.disabled = false;
    btn.textContent = 'Search availability';
    $('#results').hidden = false;
    if (!json.ok) {
      state.availability = null;
      $('#results-list').innerHTML = '';
      $('#results-dates').textContent = '';
      $('#nearby').hidden = true;
      showResultsAlert(json.message, true);
    } else {
      renderResults(json, notice);
    }
    if (scroll) $('#results').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function badgeFor(t) {
    if (t.available) {
      return t.rooms_left === 1
        ? '<span class="badge badge-last">Last room left</span>'
        : `<span class="badge badge-ok">${plural(t.rooms_left, 'room')} left</span>`;
    }
    if (t.unavailable_reason === 'TOO_MANY_GUESTS') return `<span class="badge badge-no">For ${plural(t.max_guests, 'guest')} only</span>`;
    return '<span class="badge badge-no">Fully booked</span>';
  }

  function renderResults(av, notice) {
    state.availability = av;
    // Keep the searched dates in the form (the server may have normalized them).
    checkIn.value = av.check_in;
    checkOut.value = av.check_out;
    guests.value = String(av.number_of_guests);
    syncCheckOutMin();

    const anyAvailable = av.room_types.some((t) => t.available);
    $('#results h2').textContent = anyAvailable ? 'Available rooms' : 'No rooms available for these dates';
    $('#results-dates').textContent = `${av.check_in_display} → ${av.check_out_display} · ${plural(av.nights, 'night')} · ${plural(av.number_of_guests, 'guest')}`;
    showResultsAlert(notice);

    const sorted = [...av.room_types].sort((a, b) => Number(b.available) - Number(a.available));
    $('#results-list').innerHTML = sorted.map((t) => {
      const meta = state.roomTypes.get(t.room_type) || {};
      return `
        <article class="result-card ${t.available ? '' : 'unavailable'}">
          <img src="${esc(meta.image_url)}" alt="" width="640" height="400">
          <div>
            <h3>${esc(t.name)}</h3>
            <div class="result-meta">
              <span>${icon(t.max_guests === 1 ? 'user' : 'users')} Up to ${plural(t.max_guests, 'guest')}</span>
              <span>${icon('bed')} ${esc(meta.description || '')}</span>
            </div>
            ${badgeFor(t)}
          </div>
          <div class="result-price">
            <div>
              <div class="total">${euro(t.total_price)}</div>
              <div class="per-night">${euro(t.price_per_night)} × ${plural(t.nights, 'night')}</div>
            </div>
            ${t.available ? `<button class="btn btn-primary" type="button" data-book="${esc(t.room_type)}">Book this room</button>` : ''}
          </div>
        </article>`;
    }).join('');

    const nearby = av.alternatives?.nearby_dates || [];
    $('#nearby').hidden = nearby.length === 0;
    $('#nearby-list').innerHTML = nearby.map((n, i) => `
      <button class="btn btn-ghost" type="button" data-nearby="${i}">
        ${esc(n.check_in_display)} → ${esc(n.check_out_display)} · ${esc(n.name)} · ${euro(n.total_price)}
      </button>`).join('');
  }

  $('#results-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-book]');
    if (btn) openBooking(btn.dataset.book);
  });

  $('#nearby-list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-nearby]');
    if (!btn) return;
    const n = state.availability.alternatives.nearby_dates[Number(btn.dataset.nearby)];
    runSearch({ check_in: n.check_in, check_out: n.check_out, number_of_guests: state.availability.number_of_guests }, { scroll: true });
  });

  // ------------------------------------------------------------ booking

  const dialog = $('#booking-dialog');
  const form = $('#booking-form');
  const submitBtn = $('#booking-submit');

  function summaryRow(label, value, cls = '') {
    return `<div class="summary-row ${cls}"><span>${esc(label)}</span><span>${esc(value)}</span></div>`;
  }

  function openBooking(roomType) {
    const av = state.availability;
    const t = av.room_types.find((x) => x.room_type === roomType);
    state.selected = { av, t };
    state.idempotencyKey = uuid(); // one key per opened form; reused if the guest presses Confirm again
    state.confirmed = false;
    $('#booking-view').hidden = false;
    $('#confirmation-view').hidden = true;
    $('#booking-error').hidden = true;
    for (const input of $$('input', form)) input.removeAttribute('aria-invalid');
    $('#booking-summary').innerHTML = `
      <strong>${esc(t.name)}</strong>
      ${summaryRow('Check-in', av.check_in_display)}
      ${summaryRow('Check-out', av.check_out_display)}
      ${summaryRow('Guests', plural(av.number_of_guests, 'guest'))}
      ${summaryRow('Price', `${euro(t.price_per_night)} × ${plural(t.nights, 'night')}`)}
      ${summaryRow('Total', euro(t.total_price), 'summary-total')}`;
    dialog.showModal();
    $('#guest-name').focus();
  }

  function showBookingError(message, field) {
    const el = $('#booking-error');
    el.textContent = message;
    el.hidden = false;
    if (field) {
      const input = form.querySelector(`[name="${field}"]`);
      if (input) { input.setAttribute('aria-invalid', 'true'); input.focus(); }
    }
  }

  form.addEventListener('input', (e) => e.target.removeAttribute('aria-invalid'));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.submitting) return;
    $('#booking-error').hidden = true;
    const values = Object.fromEntries(new FormData(form).entries());
    const missing = ['guest_name', 'guest_email', 'guest_phone'].filter((k) => !String(values[k] || '').trim());
    if (missing.length) {
      for (const k of missing) form.querySelector(`[name="${k}"]`).setAttribute('aria-invalid', 'true');
      showBookingError('Please fill in your full name, email and phone number.', missing[0]);
      return;
    }

    const { av, t } = state.selected;
    state.submitting = true;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Booking…';
    const { status, json } = await api('/api/reservations', {
      method: 'POST',
      body: {
        idempotency_key: state.idempotencyKey,
        room_type: t.room_type,
        check_in: av.check_in,
        check_out: av.check_out,
        number_of_guests: av.number_of_guests,
        guest_name: values.guest_name,
        guest_email: values.guest_email,
        guest_phone: values.guest_phone,
      },
    });
    state.submitting = false;
    submitBtn.disabled = false;
    submitBtn.textContent = 'Confirm booking';

    if (json.ok) {
      showConfirmation(json.reservation);
      return;
    }
    if (json.error_code === 'NO_AVAILABILITY' && json.availability) {
      dialog.close();
      renderResults(json.availability, `Sorry, the ${t.name} room was just booked by someone else, so your reservation was not made. Here is what is still available for your dates.`);
      $('#results').scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if (status === 0 || status >= 500) {
      showBookingError('We could not confirm your booking because of a connection problem. Please press "Confirm booking" again. You will not be booked twice.');
      return;
    }
    showBookingError(json.message || 'The booking could not be completed.', json.field);
  });

  function showConfirmation(r) {
    state.confirmed = true;
    state.idempotencyKey = null; // a new booking gets a new key
    $('#booking-view').hidden = true;
    $('#confirmation-view').hidden = false;
    $('#confirm-id').textContent = r.reservation_id;
    const rows = [
      ['Room', `${r.room_type_name}, room ${r.room_number}`],
      ['Check-in', r.check_in_display],
      ['Check-out', r.check_out_display],
      ['Guests', plural(r.number_of_guests, 'guest')],
      ['Total', `${euro(r.total_price)} for ${plural(r.nights, 'night')}`],
      ['Name', r.guest_name],
      ['Email', r.guest_email],
    ];
    $('#confirm-details').innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
    $('#confirmation-view .btn').focus();
  }

  for (const btn of $$('[data-close]', dialog)) btn.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (state.confirmed) {
      state.confirmed = false;
      form.reset();
      if (state.lastSearch) runSearch(state.lastSearch); // show the updated rooms-left numbers
    }
  });

  // ------------------------------------------------------------ start

  async function init() {
    const [cfg, types, info] = await Promise.all([api('/api/site-config'), api('/api/room-types'), api('/api/hotel-info')]);
    const config = cfg.json.ok ? cfg.json : {};
    state.today = config.today || skopjeToday();
    setupChannels(config);
    if (types.json.ok) {
      state.roomTypes = new Map(types.json.room_types.map((t) => [t.room_type, t]));
      renderRooms();
    }
    if (info.json.ok) {
      state.info = Object.fromEntries(info.json.hotel_info.map((i) => [i.key, i]));
      renderFacilities();
      renderContact();
    }
    setupSearchForm();
  }

  init();
})();
