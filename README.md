# Hotel Premium — AI receptionist and booking demo

One Replit app holds the reservation database, the booking service, the REST API, the public website and the admin dashboard. n8n (chat and voice tools) and ElevenLabs call this app's API, and nothing else writes reservations.

- [API_CONTRACT.md](API_CONTRACT.md): every endpoint, with request and response examples
- [PLAN.md](PLAN.md): architecture, decisions D1–D8, risks and stages

## Status

| Stage | State |
|---|---|
| 0 Contract + plan | done |
| 1 Schema, booking service, API, smoke test | **done, tested locally**. Waiting for the Replit publish. |
| 2 Website | **done, tested locally** in the browser on desktop and mobile. The smoke test now has 15 checks. |
| 3 WF-B chat | **workflow and prompt ready.** Tool requests tested against the local API. Import into n8n with [n8n/README.md](n8n/README.md). Not yet run in a real n8n. |
| 4 WF-A + ElevenLabs | **workflow, voice prompt and tool configs ready.** The requests ElevenLabs will send were replayed locally through a simulated WF-A and straight to the API (Plan B), and the widget embed was checked in the browser. Set up with [n8n/README.md](n8n/README.md#wf-a-voice-tools) and [elevenlabs/README.md](elevenlabs/README.md). Not yet run in a real n8n or ElevenLabs. |
| 5 Admin | **done, tested locally** in the browser, including a voice booking appearing by itself within 10 s (details under Stage 5 below). The Excel prop opens cleanly in Excel. |
| 6 P1 | next: create a booking by clicking an empty cell, change a booking, edit the hotel info, Excel sync (WF-C) |

## Code map

```
server/index.js        Express app, error handling, static files
server/db.js           pool + idempotent schema at startup (tables, indexes, constraints only)
server/booking.js      ALL booking logic: availability, create, cancel, modify
server/validate.js     server-side validation rules
server/seed.js         demo seed + reset (reads DEMO_CHECK_IN / DEMO_CHECK_OUT)
server/reports.js      admin stats, calendar, lists, export, hotel info
server/auth.js         service keys (source = which key) + admin session cookie
server/routes/*.js     public, tools (n8n/ElevenLabs), admin
public/index.html      website (plain HTML/CSS/JS, no build step); js/site.js, css/site.css
public/admin.html      reception dashboard at /admin: login, stats, calendar, details, cancel, reset; js/admin.js, css/admin.css
public/img/            neutral SVG illustrations (replace with royalty-free photos if you like)
scripts/smoke.js       automated booking tests against any URL
scripts/local.js       local Postgres + app for laptop testing
scripts/build-integrations.js  generates n8n/*.json and elevenlabs/tools/*.json (npm run build:integrations)
scripts/check-n8n.js   checks a workflow file and replays its requests to the API (npm run check:n8n)
scripts/check-voice.js plays ElevenLabs: sends the tool requests through n8n or to the API (npm run check:voice)
scripts/samples.js     sample tool arguments shared by the two check scripts
scripts/build-excel-prop.js  generates demo/manual-calendar-before.xlsx (npm run build:excel-prop)
demo/                  manual-calendar-before.xlsx: the "before" spreadsheet for demo step 1 (a prop, connected to nothing)
prompts/               AI agent system prompts (chat, voice)
n8n/                   importable workflows WF-B and WF-A + setup guide (n8n/README.md)
elevenlabs/            voice agent setup guide + the 3 webhook tool definitions (elevenlabs/README.md)
```

---

## Stage 1: put it on Replit (Member 3, about 30–45 min)

**1. Push this folder to a new GitHub repository.** The repo can be private. From this folder:

```powershell
git remote add origin https://github.com/<you>/hotel-premium.git
```
```powershell
git push -u origin main
```

**2. Import it into Replit.** Use **Create App → Import from GitHub** and pick the repo. Replit reads `.replit`, so the Run command is `npm start` on port 5000.

**3. Add PostgreSQL.** Open the **Database** tool in the workspace and create a PostgreSQL database. Replit sets `DATABASE_URL` automatically.

**4. Add the secrets.** Generate random values with:
```powershell
npm run gen-secrets
```
Put each of these in **Secrets**:
- `ADMIN_PASSWORD`, `SESSION_SECRET`
- `SERVICE_KEY_CHAT`, `SERVICE_KEY_VOICE`, `EXPORT_KEY`
- `DEMO_CHECK_IN`, `DEMO_CHECK_OUT` (YYYY-MM-DD)

Leave `PUBLIC_CHAT_URL` and `ELEVENLABS_AGENT_ID` for later stages. Keep the generated values somewhere safe for the team, such as a shared password manager, never in git. `N8N_VOICE_WEBHOOK_SECRET` is used in stage 4, in n8n and ElevenLabs only.

**5. Press Run, then open `/api/health`** on the workspace preview. Check these values:
- `db: "ok"`
- `overlap_guard.room_nights_unique: true`
- `overlap_guard.exclusion_constraint`: `true` if `btree_gist` works on the development database. Either value is fine (decision D1).

**6. Publish as a Reserved VM.** Click **Publish** and choose **Reserved VM** (always on), not Autoscale. Then:
- Set the run command to `npm start`, and the build command to `npm install` if Replit asks for one.
- Let Replit create the **production database**. It is separate from the development database.
- **Check that every secret from step 4 is present in the deployment's settings.** They may not copy over automatically.
- Note the price shown in the Publish dialog.

**7. Check production.** Open `https://<app-name>.replit.app/api/health`. You need:
- `"environment": "production"`
- `"ok": true`
- every `config` value `true`, except `public_chat_url` and `elevenlabs_agent_id`

**8. Run the smoke test against the published URL.** From the **Replit Shell** (the workspace secrets are already environment variables there):
```bash
npm run smoke -- https://<app-name>.replit.app
```
Or from a laptop in PowerShell:
```powershell
$env:ADMIN_PASSWORD="<value>"; $env:SERVICE_KEY_CHAT="<value>"; npm run smoke -- https://<app-name>.replit.app
```
Expect 15/15 passed, or 14/14 while the demo dates are not set yet, because the seed check is then skipped. The test **resets the demo data at the start and at the end**, so never run it during the live demo.

**9. Look at the seed.** After the smoke test, `POST /api/availability` for the demo range must show:
- Double Standard Balcony: `rooms_left: 1`
- Double Standard and Double Business Economy: rooms free

The smoke test checks this automatically when the demo dates are set.

### If something fails

| Symptom | Fix |
|---|---|
| `/api/health` → `db_error: DATABASE_URL is not set` | Add PostgreSQL (step 3). For the published app, make sure the production database exists. |
| Smoke says `environment is "development"` | You used the workspace preview URL. Use the `*.replit.app` URL. |
| `config.*: false` on the published app | That secret is missing from the deployment's settings. Add it, then republish. |
| `UNAUTHORIZED` from the smoke test | `ADMIN_PASSWORD` or `SERVICE_KEY_CHAT` in your shell doesn't match the deployment's values. |
| Health shows `demo_range.in_future: false` | Set `DEMO_CHECK_IN` and `DEMO_CHECK_OUT` in the deployment, republish, then reset from the admin dashboard or run the smoke test. |
| First request after a while is slow | It's on Autoscale, not Reserved VM. Switch, or `curl /api/health` before the demo. |
| SSL or certificate error connecting to the database | Send us the `db_error` text from `/api/health`. |

---

## Stage 2: test the website (Member 3, about 15 min)

Open `https://<app-name>.replit.app` on a laptop **and** a phone, and run these checks:

1. Search the demo dates with 2 guests. Double Standard Balcony shows **Last room left**.
2. Book that balcony room with the demo guest. The confirmation shows an `HP-xxxx` number and a room number. Press **Done**, and the balcony now shows **Fully booked**.
3. Open the booking form for another room type and enter a broken email (`ana@`). A red message appears and nothing is booked.
4. **Room taken while the form was open:**
   - Open the booking form for a type with 1 room left.
   - In a second tab, book that same room.
   - Submit the first form. It says the room was just booked and shows what is still free.
5. Reset the demo data afterwards with the smoke test, or with the admin Reset button from stage 5.

The "Chat with us" button appears once `PUBLIC_CHAT_URL` is set (stage 3), and the voice widget once `ELEVENLABS_AGENT_ID` is set (stage 4). Both are set in the deployment secrets, and you republish afterwards.

**Pre-opened demo tab:** `https://<app-name>.replit.app/?check_in=YYYY-MM-DD&check_out=YYYY-MM-DD&guests=2` fills in the dates and runs the search on load. Use it as a backup if typing dates on stage is risky.

---

## Stage 3: customer chat in n8n (Member 4, about 20 min)

Follow [n8n/README.md](n8n/README.md). In short:
1. Create a Header Auth credential with `X-Service-Key` = `SERVICE_KEY_CHAT`.
2. Import `n8n/WF-B-chat.json`.
3. Set `base_url` in the Config node, select the credentials, and pick the AI model.
4. Run the 8 chat tests in the editor.
5. Publish, then put the production chat URL in the Replit deployment secret `PUBLIC_CHAT_URL` and republish.

Check the workflow's tool requests against the published app from a laptop:
```powershell
$env:SERVICE_KEY_CHAT="<value>"; npm run check:n8n -- n8n/WF-B-chat.json https://<app-name>.replit.app
```

---

## Stage 4: voice receptionist (Member 1 + Member 2, about 45 min)

**Member 1: n8n WF-A.** Follow [n8n/README.md → WF-A](n8n/README.md#wf-a-voice-tools). In short:
1. Create two Header Auth credentials:
   - `X-Webhook-Secret` = `N8N_VOICE_WEBHOOK_SECRET` (from `npm run gen-secrets`)
   - `X-Service-Key` = `SERVICE_KEY_VOICE`
2. Import `n8n/WF-A-voice-tools.json`, set `base_url` in Config, and select the credentials.
3. Publish. Hand the **production** webhook base URL to Member 2: `https://<instance>.app.n8n.cloud/webhook/hotel-premium`.
4. Test it from a laptop:
```powershell
$env:N8N_VOICE_WEBHOOK_SECRET="<value>"; npm run check:voice -- https://<instance>.app.n8n.cloud/webhook/hotel-premium
```

**Member 2: ElevenLabs agent.** Follow [elevenlabs/README.md](elevenlabs/README.md). In short:
1. Create the agent: first message, the prompt from `prompts/voice-agent-system-prompt.md`, time zone **Europe/Skopje**. Set the call settings: max duration 600 s, `end_call` system tool on, `transfer_to_number` off.
2. Create the webhook secret, then add the four webhook tools (including `cancel_reservation`). Each uses the production URL, a 20 s timeout and the `X-Webhook-Secret` header, with `conversation_id` = `system__conversation_id`.
3. Make the agent public, and add `<app-name>.replit.app` to its allowlist.
4. Put the agent ID in the Replit deployment secret `ELEVENLABS_AGENT_ID`, then republish. The voice button appears on the website.
5. Run the test calls, using dates at least 60 days away for bookings. Prepare **Plan B**: the tools pointed straight at `https://<app-name>.replit.app/api/tools/<endpoint>` with the `X-Service-Key` header.

---

## Stage 5: reception dashboard (Member 3, about 15 min)

Nothing to set up: the dashboard is part of the app. Pull the new code into Replit and **republish**. Then:

1. Open `https://<app-name>.replit.app/admin` and sign in with the deployment's `ADMIN_PASSWORD`.
2. Check the top row: 12 rooms, plus today's available, occupied, arrivals and departures.
3. Click **Demo dates**. The calendar jumps to the demo week. On the demo nights, Double Standard Balcony (rooms 101–103) has exactly one room free.
4. **Live bookings.** Keep the dashboard open in one tab and book on the website in another. Within about 10 seconds the booking appears by itself, marked **NEW**, with a notice in the corner. Do the same with a chat booking and a voice booking. Colours: Website blue, AI chat purple, AI voice green, Reception brown.
5. **Details and cancel.** Click a booking to see the guest, stay, price and notes. **Cancel reservation…** asks for confirmation and an optional reason. After cancelling, the block disappears, and a search for the same dates on the website shows the room free again. The record is kept as Cancelled.
6. **Reset demo data** (top right, behind a confirmation) reloads the seed. Then run the smoke test (stage 1, step 8). Never reset during the live demo.

**For the demo:**
- Open `https://<app-name>.replit.app/admin?from=<DEMO_CHECK_IN>` and sign in beforehand. It opens at the demo week, and the sign-in lasts 12 hours.
- The dashboard refreshes every 10 seconds, and straight away when you switch back to its tab.
- A green dot means live. If the app restarts, the header says "Can't reach the server". The dashboard keeps the last data on screen and recovers by itself.

**Excel prop for demo step 1.** `demo/manual-calendar-before.xlsx` imitates the hand-kept room plan:
- weekly sections, coloured cells and typed guest names;
- the balcony room 103 double-booked on the demo nights, in red;
- an unconfirmed hold in room 105;
- a cancelled booking in room 106 that is still coloured;
- a colour legend that contradicts itself.

It is connected to nothing. Once the demo dates are fixed, regenerate it so its dates match:
```powershell
$env:DEMO_CHECK_IN="YYYY-MM-DD"; $env:DEMO_CHECK_OUT="YYYY-MM-DD"; npm run build:excel-prop
```

**Not in stage 5 (P1, stage 6):** creating a booking by clicking an empty cell, changing a booking, and editing the hotel info. The API for all three already exists and is covered by the smoke test.

| Symptom | Fix |
|---|---|
| "Admin login is not configured" | `ADMIN_PASSWORD` or `SESSION_SECRET` is missing from the **deployment** secrets. Add it, then republish. |
| "Wrong password" | Use the deployment's `ADMIN_PASSWORD`. It can differ from the workspace one. |
| "Your session has ended" | The 12-hour sign-in expired, or `SESSION_SECRET` changed. Sign in again. |
| `/admin` shows "Cannot GET" or 404 | The deployment is older than stage 5. Republish. |
| A new booking doesn't show up | The calendar shows another fortnight. Click **Demo dates** or **This week**. |
| A banner about the demo dates at the top | Set `DEMO_CHECK_IN` / `DEMO_CHECK_OUT` in the deployment secrets, republish, then reset. |

---

## Local testing (laptop, no Docker)

```powershell
npm install
```
Fresh local database, app on port 5055, smoke test, then stop:
```powershell
npm run test:local
```
Persistent local app on http://localhost:5000 (admin password `local-admin`, chat key `local-chat-key`, voice key `local-voice-key`):
```powershell
npm run dev:local
```

`scripts/local.js` holds throwaway local-only credentials. The demo range defaults to today+14 → today+16 unless `DEMO_CHECK_IN` and `DEMO_CHECK_OUT` are set. To test the guard without the exclusion constraint, set `HP_SKIP_EXCLUSION_CONSTRAINT=1` before `npm run test:local`.
