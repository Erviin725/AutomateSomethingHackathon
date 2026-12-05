# Hotel Premium — Architecture, Decisions and Build Plan

`API_CONTRACT.md` is the single interface everyone builds against. This file covers how the system fits together, the open decisions, the risks and the order of work.

## 1. Architecture (confirmed, as in spec §5)

```
Website ─┐
Admin ───┼──> Replit app: booking service + REST API + PostgreSQL   (single source of truth)
         │          ^                       ^
n8n WF-B chat agent ┘ (HTTP tools,          │
                       SERVICE_KEY_CHAT)    │
ElevenLabs widget ──> n8n WF-A webhooks ────┘ (SERVICE_KEY_VOICE)
n8n WF-C Excel sync (P1) ──> GET /api/admin/export (EXPORT_KEY) ──> Excel Online
```

**Stack**
- Runtime: Node.js 20+, Express 4 and `pg`.
- Front end: plain HTML, CSS and JS, served by the same app. There is no build step and no framework.
- Smoke test: plain Node using the built-in `fetch`, with no extra dependencies.

That is two runtime dependencies in total. It is the setup least likely to break on Replit.

**Repository layout (planned)**
```
hotel-premium/
  API_CONTRACT.md  PLAN.md  .env.example
  server/        index.js, db.js (schema + seed), booking.js (all booking logic), routes/*.js
  public/        index.html (website), admin.html, css/, js/, img/
  scripts/       smoke.js, local.js, build-integrations.js (generates n8n/ + elevenlabs/tools/), check-n8n.js, check-voice.js
  n8n/           WF-A-voice-tools.json, WF-B-chat.json, WF-C-excel-sync.json, README.md (setup + credentials)
  elevenlabs/    README.md (agent setup, Plan B), tools/*.json (the 3 webhook tools)
  prompts/       chat-agent-system-prompt.md, voice-agent-system-prompt.md
  demo/          DEMO_SCRIPT.md, CHECKLIST.md, TROUBLESHOOTING.md, manual-calendar-before.xlsx
```

## 2. Decisions I made inside the spec (please confirm)

| # | Decision | Why |
|---|---|---|
| D1 | **The code always relies on the overlap guard `room_nights (room_id, night) UNIQUE`. When `btree_gist` works, the server also adds the exclusion constraint.** `/api/health` reports both. | Since Dec 2025, Replit dev databases run on Replit's own "Helium" Postgres, while production databases run on Neon. `btree_gist` support on Helium isn't documented. With this setup the same code runs on both, the first hour has no either/or decision, and the smoke test checks the code path production actually uses. |
| D2 | **Chat and voice use two service keys** (`SERVICE_KEY_CHAT` sets `AI_CHAT`, `SERVICE_KEY_VOICE` sets `AI_VOICE`). | Both agents share the `/api/tools/*` endpoints, and the spec says the source comes from the credential, not the client. |
| D3 | **The server derives the AI idempotency key** from `conversation_id` plus room type, dates, email and `room_sequence`. n8n passes the `sessionId` as `conversation_id`. | n8n stays mapping-only, and ElevenLabs can call Replit directly (fallback) with identical behavior. This is a small change from "derived by n8n". |
| D4 | **`room_sequence` tool parameter** (default 1). | Without it, a guest booking two rooms of the same type for the same dates in one conversation would get the first booking replayed instead of a second room. |
| D5 | **`npm run smoke` resets demo data before and after its tests.** It books in a window 300+ days out and needs `ADMIN_PASSWORD`. | Running it on the production database would otherwise leave test bookings that break the "exactly one balcony room left" setup. Never run it mid-demo. |
| D6 | **The demo range lives in the env vars `DEMO_CHECK_IN`/`DEMO_CHECK_OUT`**, which reset reads. | If the dates need to move, change the env and press Reset. No code change is needed. |
| D7 | **The project lives in `hotel-premium/` with its own git repo.** It is excluded from the BrightProgressAI Vercel upload. | It keeps the hotel project apart from the website. You can move the folder anywhere. |
| D8 | **Room numbers are shown to guests** in confirmations. | It ties the website and AI confirmations to the admin calendar during the demo. |

## 3. Still missing (spec §0 is blank)

Blocking stage 1 → needed before I write code:
1. **Demo date range** (check-in / check-out). The seed depends on it. Today is 2026-12-05.
2. **Hackathon dates**, so I can confirm the demo range is still in the future on demo day.
3. **GitHub repo** for the Replit import. This session runs on your Windows laptop. The `gh` CLI isn't installed, so either you push or you tell me to.
4. **Local Postgres for testing before Replit.** There's no Docker or `psql` on this laptop. My suggestion is to add the dev-only dependency `embedded-postgres`, which downloads a local Postgres binary (about 30 MB) for `npm run test:local`. Otherwise I test only against Replit after you publish.

Blocking later stages:
5. **n8n version** and **AI model** (n8n credits or your own key plus provider), and whether one AI Agent call has been tested. (Stage 3) *Update: WF-B was built against n8n 3.4.4, the current stable release, with Claude Opus 5.5 as a placeholder model that can be changed in one dropdown. Both still need your confirmation.*
6. **A reference n8n export from your instance**: one throwaway workflow with *Chat Trigger, AI Agent, your chat model, Simple Memory, HTTP Request Tool, Webhook, Respond to Webhook, Schedule Trigger, Microsoft Excel 365*, exported to `n8n/reference-export.json`. Copying exact `type`/`typeVersion` values from it is the surest way to get importable JSON. (Stages 3–4)
7. **ElevenLabs**: a working test agent, plus the agent timezone set to `Europe/Skopje`. (Stage 4)
8. **Microsoft account type** and whether a test n8n Microsoft credential connected. (Stage 6, P1)
9. Whether you want to give me an **n8n API key**. Without one you import the JSON by hand, which is fine.

## 4. Risks and things to know

| Risk | What we do |
|---|---|
| **n8n Simple Memory doesn't work in queue mode** (n8n docs), and memory is lost when the instance restarts. Whether your Cloud plan runs queue mode is unknown. | Test it in the first 15 minutes of stage 3: two messages, then ask "what's my name?". The fallback, Postgres Chat Memory, needs a Postgres that n8n Cloud can reach, which means either the Replit dev DB connection string (if Helium accepts outside connections) or a new free Neon project (**a new service, so I'll ask first**). |
| **Replit deployment secrets** may not copy over from the workspace Secrets pane automatically. | The stage 1 checklist sets every secret in the **Deployment's** settings, and `/api/health` confirms them. |
| **`btree_gist` may be missing** on the Helium dev database. | D1 makes this a non-issue. |
| **Reserved VM cost** isn't clearly documented. Core includes monthly credits. | Check the price in the Publish dialog. If Reserved VM isn't possible, use Autoscale plus a warm-up `curl /api/health` in the pre-demo checklist. |
| **Voice in a noisy venue** | Headset mic. The text backup is the n8n chat in a pre-opened tab; it uses the same API, so the booking path is identical. |
| **LLM gets dates or the year wrong** | Today's date goes into both prompts. The server accepts `MM-DD`, returns weekday names and rejects past dates with a message the agent can relay. Agents read back the server's `*_display` dates. |
| **Excel / Microsoft consent** (work/school accounts often block it) | P1 only. Nothing in the booking path waits on Excel. Use a personal account if consent fails. |
| **Platform config takes longer than code** (ElevenLabs tools, n8n credentials, publishing) | Each stage ends with exact click-paths, and nobody waits for code to start the account setup. |

**Is it realistic in 1.5 days?** Yes for all P0 items, because the code is small and the logic lives in one place. The schedule risk is configuration and rehearsal, not code.
- **Cancellation** is about 30 minutes of work and powers demo step 11. I suggest building it with the admin calendar (stage 5) rather than waiting for P1.
- **Admin modification** is the riskiest P1 item. Build it only if stage 5 finishes early.
- **Excel sync** is last.

## 5. Implementation plan

Times are wall-clock hours from start (T). "Me" means Claude Code writing code. "Team" means your clicks and tests.

| Stage | Contents | Me | Team, in parallel | Done when |
|---|---|---|---|---|
| **0 Setup** (T0–1) | This file, contract, `.env.example` | done | Fill §0. M3: create Replit app + PostgreSQL. M1: n8n reference export. M2: ElevenLabs test agent. M4: Microsoft credential test, hotel facts check with our receptionist. | Blockers 1–4 answered |
| **1 Booking core** (T1–3.5) | Schema (idempotent startup SQL), seed + reset, booking service (validate, assign, transaction, idempotency), all public/tool/health/admin-auth routes, `scripts/smoke.js` | ~1.5 h | M3: import from GitHub, set secrets (workspace **and** deployment), publish Reserved VM, run smoke | Smoke green on the `*.replit.app` URL, `/api/health` shows the production guard |
| **2 Website** (T3.5–5.5) | Hero, rooms, search, results with rooms left, booking form with UUID idempotency, confirmation, "Chat with us" link, widget slot | ~1.5 h | M3: test booking flows on phone + laptop | Demo steps 2–4 work |
| **3 WF-B chat** (T3.5–6.5) | WF-B JSON, chat system prompt, credential guide | ~1 h | M4: import, credentials, activate, test memory, run chat test script | Demo steps 5–7 work |
| **4 WF-A + ElevenLabs** (T5–9) | WF-A JSON, voice system prompt, 3 tool configs + schemas, setup guide, widget embed | ~1 h | M1: WF-A import/activate. M2: agent tools, secret, allowlist, timeouts; test 10 calls | Demo step 9 works by voice |
| **5 Admin** (T6–10) | Login, stats, Excel-style calendar (weekly nav, colors, 10 s polling), details panel, reset button, **cancel**, `manual-calendar-before.xlsx` prop | ~2 h | M3/M4: test calendar against AI bookings | Demo steps 1, 10, 11 work |
| **Checkpoint** (end of day 1) | Full demo once, start to finish | — | Everyone | P0 complete |
| **6 P1** (day 2 morning, ≤4 h) | Admin create (click empty cell), modify, hotel-info edit, WF-C Excel sync | ~2.5 h | M4: Excel table + credential, test sync | Only if the checkpoint passed |
| **Freeze** (final ≥3 h) | Bug fixes only | as needed | Reset, smoke, full rehearsal, at least 5 times; pre-demo checklist | Three clean runs in a row |

Every stage ends with:
- a local git commit
- exact manual steps for you
- one command or click-path to test it

## 6. Team split (spec §19)

- **Member 1:** n8n WF-A, plus the connection between n8n and the Replit API (keys, URLs, production webhook URLs, active workflows). Later: WF-C.
- **Member 2:** ElevenLabs agent, including prompt, tools, secrets, allowlist and timeouts. Owns the voice part of the demo and the mic/headset.
- **Member 3:** Replit, covering import, secrets, publishing, database checks, website/admin testing and running the smoke test after every reset.
- **Member 4:** WF-B chat, hotel facts (with our receptionist), integration testing, demo script and rehearsals.
