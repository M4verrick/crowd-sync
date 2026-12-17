# Crowd Sync: agent notes

Prototype crowd-dispersal app. Started August 2024 as a team hackathon project; extended in 2026. Do not rewrite git history.

## Layout
- `server/`: FastAPI + PostgreSQL. `app/planner.py` and `app/simulation.py` are pure functions; keep them free of I/O.
- `app/`: Expo app (web, iOS, Android). Three screens chosen in `App.js`; no navigation library.
- `docs/WALKTHROUGH.md`: how it works and why. Update it when behaviour changes.

## Commands
- Run: `cp .env.example .env && docker compose up -d --build` (API 127.0.0.1:8095, web 127.0.0.1:8096, compose project `crowdsync`).
- API tests: `docker compose run --rm api pytest`
- End-to-end: `cd app && npm run test:e2e` (stack must be running; resets demo data; uses installed Chrome).
- Simulation numbers: `docker compose run --rm api python -m app.simulation`

## Rules
- Keep the "prototype, not a certified safety system" wording in the app banner and README.
- Evacuation actions (dispersal start, next wave, stop, exit open/close, messages) need `confirm: true` in the API and a confirmation dialog in the UI.
- Never store raw GPS. Location only after redemption, with consent, during the event; keep the retention purge.
- Simulation output must stay labelled as simulated; report only numbers from an actual run.
- Instructions must not rely on colour alone (symbol + words).
- Design tokens: `app/src/theme.js`; design notes in `docs/WALKTHROUGH.md` ("Design"). Check UI changes with screenshots at phone (390 px) and desktop (1360 px) widths.
- Config goes in the git-ignored `.env`; `.env.example` holds demo values only.
