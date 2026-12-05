# Hotel Premium — AI receptionist and booking demo

One Replit app holds the reservation database, the booking service, the REST API, the public website and the admin dashboard. n8n (chat and voice tools) and ElevenLabs call this app's API, and nothing else writes reservations.

- [API_CONTRACT.md](API_CONTRACT.md): every endpoint, with request and response examples
- [PLAN.md](PLAN.md): architecture, decisions D1–D8, risks and stages

## Status

| Stage | State |
|---|---|
| 0 Contract + plan | done |
| 1 Schema, booking service, API, smoke test | **done, tested locally (14/14 checks)**. Waiting for the Replit publish. |
| 2 Website | next |
| 3 WF-B chat · 4 WF-A + ElevenLabs · 5 Admin · 6 P1 | pending |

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
scripts/smoke.js       automated booking tests against any URL
scripts/local.js       local Postgres + app for laptop testing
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
Expect 14/14 passed, or 13/13 while the demo dates are not set yet, because the seed check is then skipped. The test **resets the demo data at the start and at the end**, so never run it during the live demo.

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

## Local testing (laptop, no Docker)

```powershell
npm install
```
Fresh local database, app on port 5055, smoke test, then stop:
```powershell
npm run test:local
```
Persistent local app on http://localhost:5000 (admin password `local-admin`, chat key `local-chat-key`):
```powershell
npm run dev:local
```

`scripts/local.js` holds throwaway local-only credentials. The demo range defaults to today+14 → today+16 unless `DEMO_CHECK_IN` and `DEMO_CHECK_OUT` are set. To test the guard without the exclusion constraint, set `HP_SKIP_EXCLUSION_CONSTRAINT=1` before `npm run test:local`.
