# Crowd Sync walkthrough

Prototype, not a certified safety system. This explains how it works and why it is built this way.

## The pieces

```
Expo app (web / iOS / Android)
   │  HTTPS JSON + one WebSocket per open screen
   ▼
nginx (web build only: serves the app, forwards /api to the API)
   ▼
FastAPI (server/app/main.py)  ── planner.py (pure)  ── simulation.py (pure)
   ▼
PostgreSQL (server/app/schema.sql)
```

- `server/app/main.py`: every HTTP route and the WebSocket. Read it top to bottom: auth, events and venue, attendee routes, organiser routes, live updates.
- `server/app/planner.py`: the dispersal planner. No database, no network: data in, plan out.
- `server/app/simulation.py`: the crowd simulation, also pure, using the planner.
- `server/app/venue.py`: GPS to venue metres, and which sector a point is in.
- `server/app/seed.py`: the fictional demo venue, organiser and tickets.
- `app/App.js`: picks one of three screens by who is logged in (no navigation library).
- `app/src/AttendeeScreen.js`, `DashboardScreen.js`, `SimulationPanel.js`: the screens. `VenueMap.js` draws the venue as SVG. `InstructionCard.js` is the emergency instruction.

## Main flows

**Ticket redemption.** `POST /events/{id}/redeem` runs one statement:
`UPDATE tickets SET redeemed_by = me ... WHERE code = ? AND redeemed_by IS NULL RETURNING code`.
Postgres locks the row while it updates it; a second request waiting on that lock re-checks `redeemed_by IS NULL` after the first commits, finds it false, and updates nothing. So exactly one request wins, without any application-level locking. A partial unique index (`event_id, redeemed_by`) stops one person holding two tickets for the same event, even if they send both at once.

**Location.** `POST /events/{id}/location` with `{lat, lng}`. The server refuses (and stores nothing) unless the person has redeemed a ticket for this event, agreed to share location, and the event is on now. It converts GPS to metres from the venue's corner, finds the sector, and upserts one row per person. Outside the venue it deletes their row instead. Raw GPS is never written to the database. A purge (`db.purge_locations`) deletes rows older than `LOCATION_RETENTION_MINUTES` (default 10) and all rows of events that have ended; it runs every minute and before every occupancy read.

**Occupancy.** Per sector: people located there, plus ticket holders for that sector with no stored position (we assume they are in their seat). That estimate feeds the planner.

**Dispersal.** The organiser previews a plan (`GET /plan`, sends nothing), then starts it (`POST /dispersal` with `confirm: true`). The plan is stored on the event with `current_wave = 1`. Each attendee's instruction is worked out from the plan, the released wave and their sector (`planner.instruction_for`): "go" if their wave is released, otherwise "wait" with the minutes until their wave. "Release next wave" bumps `current_wave`. Closing an exit during a dispersal re-plans from current occupancy and resends everything.

**Live updates.** Clients open `/events/{id}/live` and send their token as the first message (so tokens never end up in URLs or proxy logs). The server keeps a dictionary of open sockets per event. Attendees get their own instruction and messages for their sector; organisers get "occupancy changed" pings and refetch (at most once a second).

**Offline.** The app stores the last status (instruction, messages, time) and venue layout on the device (AsyncStorage, which is localStorage on the web). If the socket drops or a request fails or times out (10 s), it shows "You are offline. Showing the last instruction this phone received" and keeps the instruction on screen, also after a restart.

## The planner

**Inputs:** sectors (id, estimated people, usable exits in order of preference), exits (id, people per minute, open or closed), wave length in minutes.

**Rule it guarantees:** in every wave, the people sent to an exit are at most `flow_per_min × wave_minutes`.

**Method:** first-fit decreasing bin packing. Each (wave, exit) pair is a bin with that capacity. Take sectors from largest to smallest. Put each in the earliest wave that has room at one of its exits, trying its preferred exit first. Largest first, because big sectors are the hard ones to fit; small ones fill the gaps. An earlier wave beats a nearer exit, so the crowd clears sooner.

**Edge cases:**
- Closed or zero-flow exits are skipped.
- A sector with no usable exit goes in `unplaced` with a reason; its people are told to stay where they are and follow staff. It is never silently dropped.
- An empty sector still gets an exit in wave 1 (cost 0), so anyone the estimate missed still has an instruction.
- A sector bigger than one wave at every exit it can use would never fit, so the wave length is raised to the smallest whole number of minutes that fits it, and a note says so.
- Invalid input (negative people or flow, unknown exit, duplicate ids, zero wave length) raises `ValueError`.

**Assumptions:** a sector leaves as one group through one exit (one clear instruction per sector); walking time is ignored; occupancy is an estimate; exits pass people at a steady rate. First-fit decreasing is a heuristic: it does not promise the fewest possible waves, but it is fast, easy to check and always respects exit capacity.

**Tests:** `server/tests/test_planner.py`, including a 300-case random check that no exit is ever over capacity and that every sector is either placed or reported.

## The simulation

Clearly labelled as simulated in the API response (`"simulated": true`), the UI and the README. Each simulated person starts at a random point in their sector, waits for their release (wave start plus 0–30 s reaction), walks in a straight line at 1.0–1.4 m/s to their exit and joins a first-in-first-out queue. Each exit lets out `flow_per_min / 60` people per second. It records the longest queue at each exit and when the last person is out, and snapshots positions every 5 simulated seconds for playback. "Everyone at once" sends each sector to its first-choice open exit at t = 0. It is seeded, so the same inputs give the same result.

What the measured numbers show (README table): smaller waves keep queues shorter but take a little longer overall. Queues do not disappear, because a whole wave arrives at the exit together; the planner caps the total per wave, not the queue at each instant.

## Main decisions

- **PostgreSQL, not SQLite:** the single-use ticket rule relies on row locking under real concurrent writers, and the tests exercise exactly that. SQLite serialises all writes, which would hide the problem rather than test it.
- **No ORM:** about 35 SQL statements, all in `main.py`, `db.py` and `seed.py`. psycopg with plain SQL is easy to read and to explain.
- **Autocommit connections:** every statement commits alone. The one rule that needs atomicity is a single conditional `UPDATE`.
- **scrypt from the standard library** for passwords, and **random session tokens stored only as SHA-256 hashes**: no extra dependencies, and a database leak does not reveal passwords or live sessions.
- **Schematic SVG map instead of Google Maps:** works the same on web and phones, needs no API key, and a stadium plan is clearer than street tiles in an emergency.
- **Confirmation in two places:** the dashboard shows a dialog, and the API refuses evacuation actions without `confirm: true`, so a script or a mis-click cannot send them by accident.
- **Instructions never rely on colour alone:** each state has a symbol (➜, ✋, ✓), a headline in words, and plain-English detail; closed exits are crossed out and labelled CLOSED; occupancy shows numbers and OK / HIGH / FULL.
- **One API process:** the WebSocket registry is in memory. Enough for a prototype; Postgres `LISTEN/NOTIFY` would let several processes share it.

## Design

Night-shift steward look: charcoal surfaces kept from the original app's dark login, a hi-vis orange accent close to the original `#ff4500`, and safety-sign green and amber for instructions. Tokens live in `app/src/theme.js`. Text on the orange buttons is dark because white on that orange fails contrast.

## Likely interview questions

1. **How do you stop two people redeeming the same ticket?** One conditional `UPDATE ... WHERE redeemed_by IS NULL`. Postgres row locking means only one concurrent request can change the row; the others match nothing and get 409. A test fires 20 at once and expects one 200 and nineteen 409s, both in-process and over HTTP.
2. **What does the planner guarantee, and what doesn't it?** It guarantees no exit is assigned more people per wave than it can pass. It does not guarantee the fewest waves (first-fit decreasing is a heuristic), and it ignores walking time.
3. **What happens when an exit closes mid-evacuation?** The API re-plans from current occupancy without that exit and pushes new instructions to every connected attendee straight away. People already moving may be told to wait; holding position when an exit closes is the safer default.
4. **How do you protect location privacy?** No location before redemption, without consent, or outside the event window. Only the latest position, in venue metres, never raw GPS. Deleted after 10 minutes, on leaving the venue, on withdrawing consent, and when the event ends. Each rule has a test.
5. **Why is the simulation trustworthy enough to show?** It is not evidence about real crowds. It is a simple, seeded, labelled model used to compare two strategies under the same assumptions, and the README reports only what it measured.
6. **What if the phone loses signal?** The last instruction and its time are stored on the device and stay on screen with an offline banner; the end-to-end test stops the API and reloads the page to check it.
7. **How is access control done?** Every organiser route calls `organiser_event`, which checks the role and that this user owns this event. Tests hit each route as anonymous, attendee and a different organiser.
8. **What would you change for production?** Push notifications and background location, rate limiting and password reset, a shared pub/sub for live updates, real venue geometry and measured gate flows, and independent safety review. It would still need certification before anyone relied on it.
