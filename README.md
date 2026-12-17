# Crowd Sync

> **Prototype. Not a certified safety system.** Do not rely on it to manage a real crowd. In a real emergency, people must follow venue staff and official announcements.

**Project:** started in August 2024 as a team hackathon project. Teammates wrote most of the original commits (see the git history for who did what). It was extended in 2026 with a back end, a dispersal planner, a crowd simulation, a new app screen set and tests.

## What it is

Crowd crushes happen when too many people head for the same place at once. Crowd Sync splits a venue into sectors and tells each sector what to do when organisers need people to leave:

- An attendee redeems their ticket in the app. That ties them to a seating sector.
- Only after redeeming, only if they agree, and only while the event is on, the app shares their position. The server keeps just their latest position inside the venue (in metres, not raw GPS), deletes it after 10 minutes, and deletes everything when the event ends.
- When organisers start a dispersal, each sector gets its own instruction: **Leave now through Gate X**, or **Stay in your sector, you leave in wave N**.
- The planner releases sectors in waves so that no exit is sent more people than it can let through in one wave. If an exit closes, it re-plans and resends instructions at once.
- People outside their sector are alerted (unless they are on their way out).
- Organisers can send their own messages to everyone or one sector. Every action that reaches attendees needs a confirmation step.
- A **simulation** tab plays the same simulated crowd leaving all at once and in planned waves, side by side. It is labelled as simulated everywhere.

The original 2024 pitch (problem statement and feature list) is in the git history: `git show 05f8968:ReadMe`.

## What is in the repo

| Folder | What |
|---|---|
| `server/` | Python FastAPI API, PostgreSQL schema, the planner (`app/planner.py`), the simulation (`app/simulation.py`), tests |
| `app/` | Expo (React Native) app for web, iOS and Android: one attendee screen, one organiser dashboard, end-to-end test |
| `docs/WALKTHROUGH.md` | How it works, main decisions, interview questions |

## Run it

You need Docker. Node 24 is only needed for the end-to-end test or for running the app on a phone.

```sh
cp .env.example .env          # local demo values; edit if you like
docker compose up -d --build  # database, API on 127.0.0.1:8095, web app on 127.0.0.1:8096
```

Open http://127.0.0.1:8096.

- **Attendee:** sign up with any `@example.test` address, then redeem a demo ticket such as `DEMO-N1-001` (sectors are N1, N2, N3, E, S1, S2, S3, W; take a low number, because the demo crowd already holds the last codes of each sector). Turn on "Demo: tap the map" to set a pretend position, since you are not at the fictional venue.
- **Organiser:** log in as `organiser@example.test` with `DEMO_ORGANISER_PASSWORD` from your `.env`.
- API reference: http://127.0.0.1:8095/docs

The demo starts with an invented crowd of about 455 ticket holders, so the dashboard has something to show. They are added only when nobody holds a ticket yet.

The demo event is fictional and moves itself to "started 30 minutes ago, ends in 12 hours" each time the API starts.

Stop it with `docker compose down` (add `-v` to delete the database too).

### On a phone or simulator

```sh
cd app && npm ci
EXPO_PUBLIC_API_URL=http://127.0.0.1:8095 npx expo start
```

The iOS simulator can reach `127.0.0.1`; the Android emulator needs `http://10.0.2.2:8095`. A physical phone needs the API on an address it can reach, which means changing the `127.0.0.1` port binding in `compose.yaml`; that is your call, since it exposes the API on your network.

## Test

```sh
docker compose run --rm api pytest          # 45 tests: planner, simulation, API rules (needs the db service)
cd app && npm ci && npm run test:e2e         # 2 browser tests against the running stack (uses installed Google Chrome)
```

The API tests use a separate `crowdsync_test` database. The end-to-end test **resets the demo event** (tickets, positions, messages, exits) before it runs, and briefly stops and restarts the API container to check the offline behaviour. Screenshots go to `app/test-results/`.

What the tests cover:

- **Planner:** waves never put more people through an exit than it can pass, a closed or zero-flow exit is never used, re-planning after a closure, empty sectors, sectors with no open exit (reported, never dropped), all exits closed, too-large sectors (wave is lengthened and a note says so), bad input, and 300 random layouts.
- **Tickets:** single use, 20 simultaneous redemptions of one code (in-process and over real HTTP) give exactly one winner, one ticket per person even when sent at once.
- **Location privacy:** nothing stored before redemption, without consent, before the event starts or after it ends; withdrawing consent, leaving the venue and the 10-minute retention all delete the stored position; only venue metres are stored.
- **Access control:** every organiser action rejects anonymous users, attendees and other organisers; evacuation actions without `confirm=true` are refused; attendees only see messages for their sector; the live socket needs a valid token.
- **Main journey:** sign up, redeem, share position, organiser previews and confirms a dispersal, the attendee gets "Leave now" live, an exit closes and the attendee is re-routed, a broadcast arrives, the API goes down and the app still shows the last instruction after a reload, the simulation runs, the dispersal is stopped.

## Simulation results (simulated, not real)

`docker compose run --rm api python -m app.simulation` prints this. Demo venue at full capacity (680 simulated people), random seed 1:

| Wave length | Strategy | All out after | Longest queue at one exit |
|---|---|---|---|
| 3 min | everyone at once | 484 s | 135 people |
| 3 min | planner | 500 s | 75 people |
| 5 min | everyone at once | 484 s | 135 people |
| 5 min | planner | 544 s | 75 people |
| 8 min | everyone at once | 484 s | 135 people |
| 8 min | planner | 484 s | 135 people |

In this model, with 3- or 5-minute waves, the planner cuts the longest queue from 135 to 75 people, and everyone is out 16–60 seconds later. With 8-minute waves every exit can take its sectors in one wave, so the plan is the same as everyone leaving at once. Model assumptions: straight-line walking at 1.0–1.4 m/s, a 0–30 s reaction delay, no collisions, stairs or obstacles, and each exit passes exactly its set number of people per minute. These numbers describe the model, not a real venue.

## Limits

- Prototype: no certification, no load testing, no real venue data. The venue is a fictional layout made of rectangles.
- Occupancy is an estimate: located app users plus ticket holders with no recent position. People without the app are invisible.
- The planner ignores walking time and assumes a sector leaves as one group through one exit; the simulation shows queues still form at the start of each wave.
- Live updates use an in-memory list of connections, so the API must run as a single process.
- No push notifications: alerts appear while the app is open (and vibrate on phones). The original team's ideas of repeated push alerts and background tracking are not built.
- No login rate limiting, password reset or organiser sign-up; the organiser account and event come from the seed.
- The phone apps were bundled for iOS and Android (`expo export`) but not run on a device or simulator; the web app is the tested path.
