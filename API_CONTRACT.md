# Hotel Premium — API Contract v1.3

The Replit app is the only code that reads or writes reservations. The website, the admin dashboard, n8n (chat, voice tools, Excel sync) and ElevenLabs all build against this file. To change it, get the team to agree, bump the version and commit the change before you write any code against it.

Changelog:
- v1.1 — `GET /api/health` adds `config`, which shows which secrets are set (booleans only, never values), and `db_error`, present only when the database is down. Both are additive.
- v1.2 — New `GET /api/site-config` (public website settings). Room `image_url` values now point to `.svg` placeholders.
- v1.3 — On availability calls only, `room_type` values such as `"any"`, `"all"` or `"no preference"` now mean no preference, the same as leaving it empty. Additive. Creating a reservation still needs a real room type.

---

## 0. Basics

| Item | Rule |
|---|---|
| Base URL | The **published** app `https://<app-name>.replit.app`, called `BASE` below. Never use the workspace preview URL. |
| Format | JSON in and out. Send `Content-Type: application/json`. Request bodies are capped at 10 KB. |
| Dates | `YYYY-MM-DD`. A stay covers the check-in night but not the check-out night: 18 → 20 Dec is 2 nights, and a room that empties on the 20th can be booked from the 20th. |
| "Today" | Calculated in **Europe/Skopje**. Every availability response returns it as `today`. |
| Money | Whole EUR integers. `currency` is always `"EUR"`. Totals are `nights × price_per_night`, calculated by the server. |
| Weekdays | Always come from the server (`*_weekday` and `*_display`). Clients and AI agents never calculate them. |
| Source | The server sets it from the endpoint and key used: `WEBSITE`, `AI_CHAT`, `AI_VOICE` or `ADMIN`. If a body contains `source`, the server ignores it. |

### Room types

| Code | Name | Rooms | Max guests | EUR / night |
|---|---|---|---:|---:|
| `DOUBLE_STANDARD_BALCONY` | Double Standard Balcony | 101, 102, 103 | 2 | 75 |
| `DOUBLE_STANDARD` | Double Standard | 104, 105, 106 | 2 | 65 |
| `DOUBLE_BUSINESS_ECONOMY` | Double Business Economy | 201, 202, 203 | 2 | 55 |
| `SINGLE_BUSINESS_ECONOMY` | Single Business Economy | 204, 205, 206 | 1 | 40 |

### Lenient input (all endpoints that take these fields)

AI agents make small format mistakes, so the server normalizes the following inputs instead of rejecting them:

- **`room_type`**: accepts the code or the name. Case, spaces, `-`, `_` and a trailing word "room" are ignored, so `"double standard balcony room"` becomes `DOUBLE_STANDARD_BALCONY`. Only exact matches count. There is no fuzzy guessing. On availability calls, `"any"`, `"all"`, `"none"`, `"either"`, `"no preference"`, `"n/a"` and similar mean no preference, like an empty value. On create calls they return `INVALID_ROOM_TYPE`.
- **Dates**: `YYYY-MM-DD` is accepted. A full ISO timestamp is cut to its date part. `MM-DD` without a year means the next future occurrence: `check_in` becomes the first such date ≥ today and `check_out` the first one after `check_in`. Every response returns the normalized dates, and the agent reads those back to the guest.
- **`number_of_guests`**: accepts an integer or a numeric string (`"2"`).
- **`guest_email`**: trimmed, internal spaces removed and lowercased before validation.
- **`guest_phone`**: after removing spaces, `-`, `.`, `(` and `)` it must match `^\+?\d{6,15}$`. It is stored as the guest typed it, trimmed.

---

## 1. Response conventions

Success: `{ "ok": true, ... }`

Error: `{ "ok": false, "error_code": "...", "message": "Human-readable sentence an AI can say to the guest", ... }`

| Family | Business / validation error | Bad key or session | Real failure |
|---|---|---|---|
| Public `/api/*` | 400, 404, or 409 for `NO_AVAILABILITY` | — | 500 / 503 |
| Tools `/api/tools/*` | **200** with `ok:false`, so the agent receives a message to relay | 401 | 500 / 503 |
| Admin `/api/admin/*` | 400, 404 or 409 | 401 | 500 / 503 |

### Error codes

| `error_code` | When | Extra fields |
|---|---|---|
| `MISSING_FIELD` | One or more required fields are empty. All of them are reported at once. | `fields: ["guest_email", ...]` |
| `INVALID_FIELD` | Bad email, phone, guest count, name or notes format | `field` |
| `INVALID_DATES` | A date can't be parsed, or `check_out` ≤ `check_in` | `field` |
| `PAST_DATE` | `check_in` is before today (Europe/Skopje) | `today` |
| `TOO_FAR_AHEAD` | `check_in` is more than 365 days after today | `today` |
| `STAY_TOO_LONG` | More than 30 nights | `nights` |
| `INVALID_ROOM_TYPE` | Unknown room type | `valid_room_types` |
| `CAPACITY_EXCEEDED` | `number_of_guests` is over the room type's max, or over 2 when no type is given | `max_guests` |
| `NO_AVAILABILITY` | No room of that type is free for the whole stay | `availability` (the full object from §3, including alternatives) |
| `NOT_FOUND` | Unknown reservation ID | — |
| `INVALID_STATUS` | Modifying a cancelled reservation | `status` |
| `UNAUTHORIZED` | Missing or wrong service key or admin session | — |
| `INTERNAL_ERROR` | Unexpected server error (500) | — |
| `DB_UNAVAILABLE` | The database can't be reached (503) | — |

Validation runs in this order, and only the first failing step is returned, except that `MISSING_FIELD` lists every missing field:
`MISSING_FIELD` → `INVALID_ROOM_TYPE` → `INVALID_DATES` → `PAST_DATE` → `TOO_FAR_AHEAD` → `STAY_TOO_LONG` → `CAPACITY_EXCEEDED` → `INVALID_FIELD` → availability.

Field rules:
- `guest_name`: 2–100 characters
- `guest_email`: matches `^[^\s@]+@[^\s@]+\.[^\s@]+$` and is at most 254 characters
- `number_of_guests`: an integer from 1 to the type's `max_guests`
- `notes` (admin only): at most 500 characters

---

## 2. Authentication and callers

| Caller | Endpoints | Credential | Source recorded |
|---|---|---|---|
| Website (browser) | `/api/room-types`, `/api/hotel-info`, `/api/availability`, `/api/reservations` | none | `WEBSITE` |
| n8n WF-B (chat agent tools) | `/api/tools/*` | header `X-Service-Key: <SERVICE_KEY_CHAT>` | `AI_CHAT` |
| n8n WF-A (voice tools), or ElevenLabs directly as a fallback | `/api/tools/*` | header `X-Service-Key: <SERVICE_KEY_VOICE>` | `AI_VOICE` |
| n8n WF-C (Excel sync) | `GET /api/admin/export` only | header `X-Service-Key: <EXPORT_KEY>` (read-only) | — |
| Admin dashboard (browser) | `/api/admin/*` | `hp_admin` cookie from `POST /api/admin/login` | `ADMIN` |
| Anyone | `GET /api/health` | none | — |

- The server compares keys in constant time. Each key works only on the endpoints listed for it.
- The admin cookie is `httpOnly`, `Secure` and `SameSite=Lax`, lasts 12 hours and is HMAC-signed with `SESSION_SECRET`. It is stateless, so it survives app restarts.
- The n8n webhook secret that ElevenLabs sends to WF-A (`X-Webhook-Secret`) lives only in n8n and ElevenLabs. The Replit app never sees it.

---

## 3. Shared objects

### 3.1 RoomType

```json
{
  "room_type": "DOUBLE_STANDARD_BALCONY",
  "name": "Double Standard Balcony",
  "max_guests": 2,
  "price_per_night": 75,
  "total_rooms": 3,
  "description": "Double room with a private balcony overlooking the city.",
  "image_url": "/img/rooms/double-standard-balcony.svg"
}
```

### 3.2 Availability

Returned by `POST /api/availability` and `POST /api/tools/check-availability`, and embedded in `NO_AVAILABILITY` errors. **It never contains guest data.**

```json
{
  "ok": true,
  "today": "2026-12-05",
  "check_in": "2026-12-18",
  "check_in_weekday": "Friday",
  "check_in_display": "Friday, 18 December 2026",
  "check_out": "2026-12-20",
  "check_out_weekday": "Sunday",
  "check_out_display": "Sunday, 20 December 2026",
  "nights": 2,
  "number_of_guests": 2,
  "currency": "EUR",
  "requested_room_type": "DOUBLE_STANDARD_BALCONY",
  "requested_room_type_available": false,
  "room_types": [
    { "room_type": "DOUBLE_STANDARD_BALCONY", "name": "Double Standard Balcony", "max_guests": 2, "price_per_night": 75,
      "rooms_left": 0, "fits_guests": true, "available": false, "unavailable_reason": "FULLY_BOOKED", "nights": 2, "total_price": 150 },
    { "room_type": "DOUBLE_STANDARD", "name": "Double Standard", "max_guests": 2, "price_per_night": 65,
      "rooms_left": 2, "fits_guests": true, "available": true, "unavailable_reason": null, "nights": 2, "total_price": 130 },
    { "room_type": "DOUBLE_BUSINESS_ECONOMY", "name": "Double Business Economy", "max_guests": 2, "price_per_night": 55,
      "rooms_left": 1, "fits_guests": true, "available": true, "unavailable_reason": null, "nights": 2, "total_price": 110 },
    { "room_type": "SINGLE_BUSINESS_ECONOMY", "name": "Single Business Economy", "max_guests": 1, "price_per_night": 40,
      "rooms_left": 3, "fits_guests": false, "available": false, "unavailable_reason": "TOO_MANY_GUESTS", "nights": 2, "total_price": 80 }
  ],
  "alternatives": {
    "other_room_types": [
      { "room_type": "DOUBLE_STANDARD", "name": "Double Standard", "rooms_left": 2, "max_guests": 2, "total_price": 130 },
      { "room_type": "DOUBLE_BUSINESS_ECONOMY", "name": "Double Business Economy", "rooms_left": 1, "max_guests": 2, "total_price": 110 }
    ],
    "nearby_dates": [
      { "check_in": "2026-12-20", "check_in_display": "Sunday, 20 December 2026",
        "check_out": "2026-12-22", "check_out_display": "Tuesday, 22 December 2026",
        "nights": 2, "room_type": "DOUBLE_STANDARD_BALCONY", "name": "Double Standard Balcony", "rooms_left": 2, "total_price": 150 }
    ]
  },
  "summary": "For Friday, 18 December 2026 to Sunday, 20 December 2026 (2 nights, 2 guests): Double Standard Balcony is fully booked. Available: Double Standard (2 rooms left, EUR 130 total), Double Business Economy (1 room left, EUR 110 total)."
}
```

Rules:
- `room_types` always lists all four types.
  - `rooms_left` counts free rooms for the whole stay. It ignores the guest count.
  - `fits_guests` is `number_of_guests ≤ max_guests`.
  - `available` is `rooms_left > 0 && fits_guests`.
  - `unavailable_reason` is `null`, `"FULLY_BOOKED"` or `"TOO_MANY_GUESTS"`.
- `number_of_guests` is optional on availability calls and defaults to 1. `room_type` is optional too. Without it, `requested_room_type` and `requested_room_type_available` are `null`.
- `alternatives.other_room_types` lists the available types other than the requested one. They are sorted by how close their price is to the requested type, or by price from high to low when no type was requested.
- `alternatives.nearby_dates` stays empty unless the requested type is unavailable, or, when no type was requested, nothing that fits the party is available. In those cases it holds up to 3 windows of the **same length**, shifted up to ±7 days (closest first, never before today), where the requested type (or any fitting type) is free.
- The server builds `summary` from the data with no AI involved. Agents may read it out as written.

### 3.3 Reservation (public and tool view)

```json
{
  "reservation_id": "HP-4821",
  "reservation_id_spoken": "H, P, 4, 8, 2, 1",
  "status": "CONFIRMED",
  "room_type": "DOUBLE_STANDARD",
  "room_type_name": "Double Standard",
  "room_number": "105",
  "check_in": "2026-12-18",
  "check_in_weekday": "Friday",
  "check_in_display": "Friday, 18 December 2026",
  "check_out": "2026-12-20",
  "check_out_weekday": "Sunday",
  "check_out_display": "Sunday, 20 December 2026",
  "nights": 2,
  "number_of_guests": 2,
  "price_per_night": 65,
  "total_price": 130,
  "currency": "EUR",
  "payment": "Payment at reception on arrival. No online payment is taken.",
  "guest_name": "Ana Petrova",
  "guest_email": "ana@example.com",
  "guest_phone": "+389 70 123 456",
  "source": "AI_VOICE",
  "created_at": "2026-12-05T10:12:44.000Z"
}
```

- `reservation_id` is `HP-` followed by 4 digits. Digits only, so nothing can be misheard. The server retries internally if a generated ID is already taken.
- `total_price` and `price_per_night` are snapshots taken at booking time.
- The **admin view** adds `room_id`, `notes` and `updated_at`.

### 3.4 Concurrency and idempotency guarantees

- The availability check and the insert run in **one transaction**. A database constraint blocks overlapping CONFIRMED stays on the same room, so it holds even when two requests arrive at once. If N requests race for the last room, exactly one succeeds and the others get `NO_AVAILABILITY`.
- For a requested type, the server tries each candidate room in room-number order. If a room fails with an overlap, it tries the next one. `NO_AVAILABILITY` comes back only when every room of the type has failed.
- Cancelled reservations never block availability.
- **Idempotency**: every create has a key. If the key already exists, the server returns the original reservation in its current state, with `"idempotent_replay": true` and HTTP 200, and creates nothing.

| Source | Key |
|---|---|
| Website | `idempotency_key` in the body: a UUID the page generates when the booking form opens. It is reused on resubmits and **regenerated after a successful booking**. |
| Admin | `idempotency_key` in the body, a UUID generated by the form |
| AI chat / voice | **Derived by the server**: `sha256(source · conversation_id · room_type_code · check_in · check_out · email · room_sequence)`, using the normalized values |

`conversation_id` is the n8n chat `sessionId` (chat) or ElevenLabs `system__conversation_id` (voice). `room_sequence` defaults to 1. The agent sends 2, 3 and so on only when the same guest books **another room of the same type for the same dates** in one conversation. Otherwise that second booking would replay the first.

---

## 4. Health

### `GET /api/health`

```json
{
  "ok": true,
  "environment": "production",
  "db": "ok",
  "overlap_guard": { "room_nights_unique": true, "exclusion_constraint": true, "btree_gist": true },
  "rooms_active": 12,
  "today": "2026-12-05",
  "timezone": "Europe/Skopje",
  "demo_range": { "check_in": "2026-12-18", "check_out": "2026-12-20", "in_future": true },
  "config": {
    "admin_password": true, "session_secret": true, "service_key_chat": true, "service_key_voice": true,
    "export_key": true, "service_keys_distinct": true, "public_chat_url": false, "elevenlabs_agent_id": false
  },
  "version": "1.0.0",
  "uptime_seconds": 5321
}
```
When the database is down, the response also contains `"db_error": "<first 200 characters of the error>"`.

- `environment` is `"production"` when Replit sets `REPLIT_DEPLOYMENT=1`, and `"development"` otherwise.
- `ok` is `false` and the status is **503** if the database is unreachable or **no** overlap guard is present.
- The smoke test fails unless `ok` is `true`, `environment` is `"production"` and an overlap guard is present.

---

## 5. Public endpoints (website)

### `GET /api/site-config`

Public settings the website needs. It has no secrets, works without the database, and returns `null` for unset values.
```json
{ "ok": true, "today": "2026-12-05", "chat_url": "https://<instance>.app.n8n.cloud/webhook/<id>/chat", "elevenlabs_agent_id": "agent_..." }
```
`chat_url` comes from `PUBLIC_CHAT_URL` and `elevenlabs_agent_id` from `ELEVENLABS_AGENT_ID`. `today` is in Europe/Skopje, and the date pickers use it as their earliest date.

### `GET /api/room-types`

```json
{ "ok": true, "currency": "EUR", "room_types": [ /* 4 × RoomType (§3.1) */ ] }
```

### `GET /api/hotel-info`

```json
{
  "ok": true,
  "hotel_info": [
    { "key": "hotel_name", "label": "Hotel name", "value": "Hotel Premium" },
    { "key": "address", "label": "Address", "value": "..." },
    { "key": "check_in_time", "label": "Check-in time", "value": "From 14:00" }
  ]
}
```

Keys, always present and in this order: `hotel_name`, `address`, `check_in_time`, `check_out_time`, `reception_hours`, `contact_information`, `breakfast_hours`, `breakfast_information`, `wifi_information`, `parking_information`, `policy_payment`, `policy_cancellation`, `policy_children`, `policy_pets`, `policy_smoking`. The fictional values are set in the seed (stage 1) and can be edited in the database.

### `POST /api/availability`

Request:
```json
{ "check_in": "2026-12-18", "check_out": "2026-12-20", "number_of_guests": 2, "room_type": "DOUBLE_STANDARD_BALCONY" }
```
- 200 returns the Availability object (§3.2).
- 400 returns a validation error.

### `POST /api/reservations`

Request:
```json
{
  "idempotency_key": "6f1c2a0e-6a43-4d61-9d0b-8a1d3c9b7e21",
  "room_type": "DOUBLE_STANDARD_BALCONY",
  "check_in": "2026-12-18",
  "check_out": "2026-12-20",
  "number_of_guests": 2,
  "guest_name": "Ana Petrova",
  "guest_email": "ana@example.com",
  "guest_phone": "+389 70 123 456"
}
```
`idempotency_key` is required and must be a UUID. A missing key gives `MISSING_FIELD`.

**201 Created**, or **200** on a replay:
```json
{ "ok": true, "idempotent_replay": false, "reservation": { /* Reservation (§3.3), "source": "WEBSITE" */ } }
```

**409**, when the room was taken in the meantime:
```json
{
  "ok": false,
  "error_code": "NO_AVAILABILITY",
  "message": "Sorry, the last Double Standard Balcony room for these dates was just booked. Other rooms are still available.",
  "availability": { /* Availability (§3.2) for the same dates and guests */ }
}
```

**400** for a validation error, for example:
```json
{ "ok": false, "error_code": "MISSING_FIELD", "fields": ["guest_phone"], "message": "Please provide: phone number." }
```

---

## 6. Tool endpoints (n8n and ElevenLabs)

All tool endpoints are `POST` with a flat JSON body and the `X-Service-Key` header. ElevenLabs and n8n send **the same body shape**. WF-A forwards the body unchanged, so ElevenLabs can point straight at these URLs if n8n fails. Business outcomes always return **HTTP 200**. Check `ok`.

`conversation_id` is accepted on every tool and logged. On `create-reservation` it is required.

### `POST /api/tools/check-availability`

Request:
```json
{ "conversation_id": "conv_01jx...", "check_in": "2026-12-18", "check_out": "2026-12-20", "number_of_guests": 2, "room_type": "Double Standard Balcony" }
```
Returns the Availability object (§3.2). Errors come back as 200 with `ok:false`:
```json
{ "ok": false, "error_code": "PAST_DATE", "today": "2026-12-05", "message": "The check-in date 2026-12-01 is in the past. Today is Saturday, 5 December 2026." }
```

### `POST /api/tools/hotel-info`

Request (`topic` is optional; leave it empty for everything):
```json
{ "conversation_id": "conv_01jx...", "topic": "breakfast" }
```
Response:
```json
{
  "ok": true,
  "topic": "breakfast",
  "matched": [
    { "key": "breakfast_hours", "label": "Breakfast hours", "value": "07:00–10:30 every day" },
    { "key": "breakfast_information", "label": "Breakfast", "value": "..." }
  ],
  "hotel_info": [ /* all items, same shape as GET /api/hotel-info */ ],
  "reception_contact": "Reception, open 24 hours: +389 2 555 0100, reception@hotelpremium.example",
  "instruction": "Answer only from these items. If the answer is not here, say you don't have that information and give the reception contact."
}
```
`matched` comes from keyword matching on key and label. It may be empty, and `hotel_info` always carries every item.

### `POST /api/tools/create-reservation`

Request:
```json
{
  "conversation_id": "conv_01jx...",
  "room_type": "Double Standard",
  "check_in": "2026-12-18",
  "check_out": "2026-12-20",
  "number_of_guests": 2,
  "guest_name": "Ana Petrova",
  "guest_email": "ana@example.com",
  "guest_phone": "+389 70 123 456",
  "room_sequence": 1
}
```
Required: `conversation_id`, `room_type`, `check_in`, `check_out`, `number_of_guests`, `guest_name`, `guest_email`, `guest_phone`. Optional: `room_sequence`, which defaults to 1.

Success (200):
```json
{
  "ok": true,
  "idempotent_replay": false,
  "reservation": { /* Reservation (§3.3), "source": "AI_VOICE" or "AI_CHAT" */ },
  "summary": "Reservation HP-4821 is confirmed: Double Standard, room 105, Friday, 18 December 2026 to Sunday, 20 December 2026, 2 nights, 2 guests, EUR 130 total, payable at reception."
}
```
No availability (200):
```json
{
  "ok": false,
  "error_code": "NO_AVAILABILITY",
  "message": "The reservation has NOT been made: no Double Standard Balcony room is free for the whole stay.",
  "availability": { /* Availability (§3.2) with alternatives */ }
}
```
Agents may say a booking is confirmed **only** when `ok` is `true` and `reservation.reservation_id` is present.

### `POST /api/tools/cancel-reservation`

Guest self-service cancellation for the chat and voice agents. Two steps: look up first, cancel only with `confirm: true`.

Request:
```json
{ "conversation_id": "conv_01jx...", "reservation_id": "HP-1002", "guest_email": "ana@example.com", "confirm": false }
```
- Required: `conversation_id`, `reservation_id`, `guest_email`. `confirm` is optional (default `false`; `true` or `"true"` cancels).
- `reservation_id` may be spoken loosely: only the digits count, so `"hp 1002"` and `"1002"` both mean `HP-1002`.
- `guest_email` is compared after trimming, removing spaces and lowercasing. It must be the booking's email.
- A wrong ID and a wrong email return the **same** `NOT_FOUND` message, so the endpoint never reveals whether a reservation number exists.
- The `reservation` object in the response is trimmed: ID, status, room type and number, dates, nights, guests, guest name and prices. Never the email or phone.
- Late cancellation: less than 24 hours before 14:00 on the check-in day (Europe/Skopje). Then `late_cancellation` is `true` and `cancellation_charge` is one night's price. No payment is taken; the charge is noted on the reservation for reception.

Look-up, without `confirm` (200):
```json
{ "ok": true, "cancelled": false, "needs_confirmation": true, "late_cancellation": false, "cancellation_charge": 0, "currency": "EUR",
  "reservation": { /* trimmed view */ },
  "summary": "Found reservation HP-1002: Double Standard, ... NOT cancelled yet. Cancellation is free (more than 24 hours before arrival). Ask the guest to confirm, then call again with confirm=true." }
```
Cancelled, with `confirm: true` (200): the same fields with `"cancelled": true` and `"already_cancelled": false`. The status becomes `CANCELLED`, the nights are freed, and the note `Cancelled: by the guest via the AI voice|chat receptionist[; late cancellation, one night (EUR x) charged per policy]` is added. Calling again is safe: an already-cancelled booking returns `ok: true, cancelled: true, already_cancelled: true` and changes nothing.

Errors (200 with `ok: false`):
- `MISSING_FIELD`: a required field is missing.
- `NOT_FOUND`: the ID and email don't match a booking. Nothing was cancelled.
- `CANNOT_CANCEL`: the check-in date is in the past (the stay has started). The message includes the reception contact.

Agents may say a booking is cancelled **only** when `ok` is `true` and `cancelled` is `true`.

### Tool body schemas (JSON Schema, also used for the ElevenLabs tool config)

```json
{
  "check_availability": {
    "type": "object",
    "required": ["check_in", "check_out"],
    "properties": {
      "conversation_id": { "type": "string", "description": "Dynamic variable system__conversation_id (voice) or chat sessionId." },
      "check_in":  { "type": "string", "description": "Arrival date YYYY-MM-DD (or MM-DD if the guest gave no year)." },
      "check_out": { "type": "string", "description": "Departure date YYYY-MM-DD (or MM-DD)." },
      "number_of_guests": { "type": "integer", "description": "Guests in ONE room, 1-2." },
      "room_type": { "type": "string", "description": "Optional. One of: Double Standard Balcony, Double Standard, Double Business Economy, Single Business Economy." }
    }
  },
  "get_hotel_information": {
    "type": "object",
    "properties": {
      "conversation_id": { "type": "string" },
      "topic": { "type": "string", "description": "What the guest asked about, e.g. breakfast, parking, wifi, pets, check-in. Empty for everything." }
    }
  },
  "create_reservation": {
    "type": "object",
    "required": ["conversation_id", "room_type", "check_in", "check_out", "number_of_guests", "guest_name", "guest_email", "guest_phone"],
    "properties": {
      "conversation_id": { "type": "string" },
      "room_type": { "type": "string" },
      "check_in": { "type": "string" },
      "check_out": { "type": "string" },
      "number_of_guests": { "type": "integer" },
      "guest_name": { "type": "string", "description": "Full name as confirmed by the guest." },
      "guest_email": { "type": "string", "description": "Email exactly as spelled back and confirmed." },
      "guest_phone": { "type": "string", "description": "Phone number including country code if given." },
      "room_sequence": { "type": "integer", "description": "1 normally. 2, 3... only when the same guest books another room of the same type for the same dates." }
    }
  }
}
```

---

## 7. Admin endpoints (dashboard session)

Every `/api/admin/*` route returns `401 UNAUTHORIZED` without a valid `hp_admin` cookie. The exceptions are `login`, `session` (always 200) and `export` (which also accepts `EXPORT_KEY`).

### `POST /api/admin/login`
Request `{ "password": "..." }`.
- 200 returns `{ "ok": true }` and sets `Set-Cookie: hp_admin=...`.
- 401 returns `UNAUTHORIZED`, after a 500 ms delay.

### `POST /api/admin/logout`
Returns 200 `{ "ok": true }` and clears the cookie.

### `GET /api/admin/session`
Returns 200 `{ "ok": true, "authenticated": true }`.

### `GET /api/admin/stats`
```json
{
  "ok": true,
  "today": "2026-12-05",
  "total_rooms": 12,
  "occupied_today": 5,
  "available_today": 7,
  "arrivals_today": 1,
  "departures_today": 2,
  "upcoming_count": 9,
  "by_source": { "WEBSITE": 6, "AI_CHAT": 2, "AI_VOICE": 1, "ADMIN": 4 },
  "created_today_by_source": { "WEBSITE": 1, "AI_CHAT": 0, "AI_VOICE": 1, "ADMIN": 0 },
  "upcoming": [ /* next 10 CONFIRMED reservations with check_in >= today, admin view */ ]
}
```
- Occupied today means a CONFIRMED stay with `check_in ≤ today < check_out`.
- `by_source` counts all CONFIRMED reservations.

### `GET /api/admin/calendar?from=2026-12-14&to=2026-12-28`
`from` is inclusive and `to` exclusive, with a maximum of 62 days. The defaults are `from` = Monday of the current week and `to` = `from` + 14. The dashboard polls this every ~10 s.
```json
{
  "ok": true,
  "from": "2026-12-14",
  "to": "2026-12-28",
  "today": "2026-12-05",
  "days": [ { "date": "2026-12-14", "weekday": "Mon", "day": 14, "month": "Dec" } ],
  "rooms": [
    { "room_id": 1, "room_number": "101", "room_type": "DOUBLE_STANDARD_BALCONY", "room_type_name": "Double Standard Balcony", "max_guests": 2, "price_per_night": 75 }
  ],
  "reservations": [
    { "reservation_id": "HP-4821", "room_id": 1, "room_number": "101", "guest_name": "Marko Nikolovski",
      "check_in": "2026-12-12", "check_out": "2026-12-16", "nights": 4, "number_of_guests": 2,
      "source": "WEBSITE", "status": "CONFIRMED", "total_price": 300 }
  ]
}
```
- The response contains CONFIRMED stays that overlap `[from, to)`.
- The client colors the nights from `check_in` up to the day before `check_out`. It never colors the check-out day.

### `GET /api/admin/reservations?status=CONFIRMED&from=&to=&source=&q=&limit=100`
- `status` is `CONFIRMED`, `CANCELLED` or `ALL`. The default is `CONFIRMED`.
- `from`/`to` filter on stays overlapping the range. With no dates, the list shows stays with `check_out ≥ today`.
- `q` searches name, email, phone and reservation ID.
- Results are sorted by `check_in`.

Returns `{ "ok": true, "reservations": [ /* admin view */ ] }`.

### `GET /api/admin/reservations/:id`
- 200 returns `{ "ok": true, "reservation": { /* admin view */ } }`.
- 404 returns `NOT_FOUND`.

### `POST /api/admin/reservations` (P1)
Takes the same body as `POST /api/reservations`, plus optional `room_number` (target a specific room) and `notes`.
- With `room_number`, only that room is tried. A conflict returns 409 `NO_AVAILABILITY` with the message "Room 104 is not free for the whole stay."
- 201 returns `{ "ok": true, "idempotent_replay": false, "reservation": { /* admin view, source ADMIN */ } }`.

### `PATCH /api/admin/reservations/:id` (P1)
Every field is optional: `check_in`, `check_out`, `number_of_guests`, `guest_name`, `guest_email`, `guest_phone`, `notes`, `room_number`, `room_type`.
- It uses the same transaction and overlap guard as create. The reservation's own nights don't count as a conflict.
- If dates change and no room is given, the server keeps the same room when it can, then tries other rooms of the same type, and returns 409 `NO_AVAILABILITY` when none is free.
- `room_type` moves the reservation to any free room of that type.
- The `check_in ≥ today` rule applies only when `check_in` itself changes, so an in-house guest can be extended.
- `total_price` is recalculated only when dates, room or room type change. Otherwise the snapshot stays.
- A cancelled reservation can't be modified and returns 409 `INVALID_STATUS`.

Returns 200 `{ "ok": true, "reservation": { /* admin view */ }, "changed_fields": ["check_out", "total_price"] }`.

### `POST /api/admin/reservations/:id/cancel` (P1)
Request `{ "reason": "Guest called reception" }` (optional).
- The status becomes `CANCELLED`, the nights are freed and the row is kept. The reason is appended to `notes`.
- Cancelling twice returns 200 with `"already_cancelled": true`.

Returns 200 `{ "ok": true, "already_cancelled": false, "reservation": { /* admin view */ } }`.

### `GET /api/admin/export` (admin session **or** `X-Service-Key: <EXPORT_KEY>`)
Returns every reservation, including cancelled ones, as flat rows for the Excel upsert keyed by `reservation_id`:
```json
{
  "ok": true,
  "generated_at": "2026-12-05T10:15:00.000Z",
  "count": 17,
  "rows": [
    { "reservation_id": "HP-4821", "status": "CONFIRMED", "source": "AI_VOICE", "room_number": "105",
      "room_type_name": "Double Standard", "guest_name": "Ana Petrova", "guest_email": "ana@example.com",
      "guest_phone": "+389 70 123 456", "check_in": "2026-12-18", "check_out": "2026-12-20", "nights": 2,
      "number_of_guests": 2, "price_per_night": 65, "total_price": 130, "notes": "",
      "created_at": "2026-12-05T10:12:44.000Z", "updated_at": "2026-12-05T10:12:44.000Z" }
  ]
}
```

### `POST /api/admin/reset`
Request `{ "confirm": "RESET", "include_hotel_info": false }`. Without `confirm: "RESET"` the request is rejected with 400 `INVALID_FIELD`.

It deletes all reservations and loads the fictional seed for `DEMO_CHECK_IN` → `DEMO_CHECK_OUT`. After a reset, exactly **one** Double Standard Balcony room is free for the demo range, and Double Standard and Double Business Economy still have free rooms.
```json
{ "ok": true, "reservations_seeded": 14, "demo_range": { "check_in": "2026-12-18", "check_out": "2026-12-20", "in_future": true }, "warnings": [] }
```
If the demo range is no longer in the future, the reset still succeeds and `warnings` explains the problem.

### `GET /api/admin/hotel-info` and `PUT /api/admin/hotel-info` (P1)
`PUT` takes `{ "items": [ { "key": "breakfast_hours", "value": "07:00–11:00" } ] }`. Only existing keys can be updated.

---

## 8. Quick test commands

These work in Git Bash or the Replit Shell.

```bash
BASE=https://<app-name>.replit.app

curl -s $BASE/api/health

curl -s -X POST $BASE/api/availability -H 'Content-Type: application/json' \
  -d '{"check_in":"2026-12-18","check_out":"2026-12-20","number_of_guests":2}'

curl -s -X POST $BASE/api/tools/check-availability -H 'Content-Type: application/json' \
  -H "X-Service-Key: $SERVICE_KEY_CHAT" \
  -d '{"conversation_id":"test-1","check_in":"12-18","check_out":"12-20","number_of_guests":2,"room_type":"double standard balcony"}'
```

`npm run smoke -- $BASE` runs the automated checks against the published URL. It needs `ADMIN_PASSWORD` and `SERVICE_KEY_CHAT` in the environment. It **resets the demo data at the start and at the end**, and does its own bookings in a date window more than 300 days away. **Never run it during the live demo.**
