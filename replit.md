# Hotel Premium on Replit

## Run
- Existing stack: Node.js 20, Express, PostgreSQL, and static HTML/CSS/JavaScript. No frontend build is needed.
- Use the **Run** button / **Start application** workflow (`npm start`).
- The server listens on `0.0.0.0:5000` and serves the website and API from the same origin.
- Dependencies are pinned in `package-lock.json`; retain the existing versions and structure.

## Configuration
- The workspace database is supplied through the managed `DATABASE_URL`. The server initializes its existing schema and static room/hotel catalog.
- `SESSION_SECRET` is already configured.
- Set `ADMIN_PASSWORD`, `SERVICE_KEY_CHAT`, `SERVICE_KEY_VOICE`, and `EXPORT_KEY` using Replit Secrets. Use distinct, random service/export keys. Never commit credentials.
- Optional demo dates: `DEMO_CHECK_IN` and `DEMO_CHECK_OUT` in `YYYY-MM-DD` format. Choose future dates; demo reservations are inserted only by the explicit reset operation, not ordinary startup.
- Optional later integrations: `PUBLIC_CHAT_URL` and `ELEVENLABS_AGENT_ID`. The related website controls stay hidden until configured.
- Restart the workflow after changing configuration.

## Verification
- `GET /api/health` reports database health, 12 active rooms, overlap protection, and configuration booleans without revealing secrets.
- After configuring the admin password and chat service key, run `npm run smoke -- https://$REPLIT_DEV_DOMAIN --allow-dev` in the Shell.
- **Warning:** the smoke test resets all reservations at the beginning and end. Use it only on a disposable demo database, never against real guest data or during a live demo.
- The reception dashboard is at `/admin` (log in with `ADMIN_PASSWORD`).

## Publishing
- Workspace setup does not publish the app.
- Before publishing, review the existing schema-at-startup behavior in `server/db.js` against Replit's managed publish-time schema migration rules. Do not add new production startup migrations.
- Production credentials, demo dates, and external chat/voice integrations need a separate configuration review.
