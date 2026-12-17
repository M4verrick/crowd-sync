"""Demo data: one fictional venue, one organiser and numbered demo tickets.

Run at start-up when SEED_DEMO=1. Safe to run repeatedly. The demo event's
start and end are moved to "30 minutes ago" and "12 hours from now" on every
run, so the demo always has a live event.
"""

from datetime import datetime, timedelta, timezone

from .auth import hash_password

ORGANISER_EMAIL = "organiser@example.test"
EVENT_NAME = "Night Concert (demo)"

# Fictional "Harbourfront Arena", 160 m x 110 m, pitch in the middle.
DEMO_VENUE = {
    "venue_name": "Harbourfront Arena (fictional)",
    "width": 160,
    "height": 110,
    "origin": (1.2965, 103.8500),  # top-left corner; used only to turn GPS into venue metres
    "sectors": [
        {"id": "N1", "name": "North Stand 1", "x": 30, "y": 4, "w": 33, "h": 18, "capacity": 80, "exits": ["A", "M"]},
        {"id": "N2", "name": "North Stand 2", "x": 63, "y": 4, "w": 34, "h": 18, "capacity": 80, "exits": ["M", "A", "B"]},
        {"id": "N3", "name": "North Stand 3", "x": 97, "y": 4, "w": 33, "h": 18, "capacity": 80, "exits": ["B", "M"]},
        {"id": "E", "name": "East Stand", "x": 134, "y": 25, "w": 22, "h": 60, "capacity": 100, "exits": ["C", "B", "D"]},
        {"id": "S3", "name": "South Stand 3", "x": 97, "y": 88, "w": 33, "h": 18, "capacity": 80, "exits": ["D", "C"]},
        {"id": "S2", "name": "South Stand 2", "x": 63, "y": 88, "w": 34, "h": 18, "capacity": 80, "exits": ["D", "G"]},
        {"id": "S1", "name": "South Stand 1", "x": 30, "y": 88, "w": 33, "h": 18, "capacity": 80, "exits": ["G", "F"]},
        {"id": "W", "name": "West Stand", "x": 4, "y": 25, "w": 22, "h": 60, "capacity": 100, "exits": ["F", "A", "G"]},
    ],
    "exits": [
        {"id": "A", "name": "Gate A (north-west)", "x": 18, "y": 0, "flow_per_min": 20, "open": True},
        {"id": "M", "name": "Main Gate (north)", "x": 80, "y": 0, "flow_per_min": 40, "open": True},
        {"id": "B", "name": "Gate B (north-east)", "x": 142, "y": 0, "flow_per_min": 20, "open": True},
        {"id": "C", "name": "Gate C (east)", "x": 160, "y": 55, "flow_per_min": 30, "open": True},
        {"id": "D", "name": "Gate D (south-east)", "x": 118, "y": 110, "flow_per_min": 20, "open": True},
        {"id": "G", "name": "Gate G (south-west)", "x": 42, "y": 110, "flow_per_min": 20, "open": True},
        {"id": "F", "name": "Gate F (west)", "x": 0, "y": 55, "flow_per_min": 30, "open": True},
    ],
}


def demo_ticket_codes(sector_id, capacity):
    return [f"DEMO-{sector_id}-{n:03d}" for n in range(1, capacity + 1)]


async def create_event(conn, organiser_id, name, venue, starts_at, ends_at, ticket_codes=True):
    """Insert an event with its venue layout. Returns the new event id."""
    lat, lng = venue["origin"]
    cur = await conn.execute(
        """INSERT INTO events (name, venue_name, organiser_id, starts_at, ends_at, width_m, height_m, origin_lat, origin_lng)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING id""",
        (name, venue["venue_name"], organiser_id, starts_at, ends_at, venue["width"], venue["height"], lat, lng),
    )
    event_id = (await cur.fetchone())["id"]
    for e in venue["exits"]:
        await conn.execute(
            "INSERT INTO exits (event_id, code, name, x, y, flow_per_min, is_open) VALUES (%s, %s, %s, %s, %s, %s, %s)",
            (event_id, e["id"], e["name"], e["x"], e["y"], e["flow_per_min"], e["open"]),
        )
    for s in venue["sectors"]:
        await conn.execute(
            "INSERT INTO sectors (event_id, code, name, x, y, w, h, capacity) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
            (event_id, s["id"], s["name"], s["x"], s["y"], s["w"], s["h"], s["capacity"]),
        )
        for rank, exit_code in enumerate(s["exits"], start=1):
            await conn.execute(
                "INSERT INTO sector_exits (event_id, sector_code, exit_code, rank) VALUES (%s, %s, %s, %s)",
                (event_id, s["id"], exit_code, rank),
            )
        if ticket_codes:
            for n, code in enumerate(demo_ticket_codes(s["id"], s["capacity"]), start=1):
                await conn.execute(
                    "INSERT INTO tickets (code, event_id, sector_code, seat) VALUES (%s, %s, %s, %s)",
                    (code, event_id, s["id"], f"{s['id']}-{n}"),
                )
    return event_id


async def seed_demo(conn, organiser_password, now=None):
    """Create the demo organiser and event if missing; refresh the event window. Returns the event id."""
    now = now or datetime.now(timezone.utc)
    cur = await conn.execute("SELECT id FROM users WHERE email = %s", (ORGANISER_EMAIL,))
    row = await cur.fetchone()
    if row:
        organiser_id = row["id"]
    else:
        cur = await conn.execute(
            "INSERT INTO users (email, password_hash, role) VALUES (%s, %s, 'organiser') RETURNING id",
            (ORGANISER_EMAIL, hash_password(organiser_password)),
        )
        organiser_id = (await cur.fetchone())["id"]

    starts_at, ends_at = now - timedelta(minutes=30), now + timedelta(hours=12)
    cur = await conn.execute("SELECT id FROM events WHERE name = %s AND organiser_id = %s", (EVENT_NAME, organiser_id))
    row = await cur.fetchone()
    if row:
        await conn.execute("UPDATE events SET starts_at = %s, ends_at = %s WHERE id = %s", (starts_at, ends_at, row["id"]))
        return row["id"]
    async with conn.transaction():
        return await create_event(conn, organiser_id, EVENT_NAME, DEMO_VENUE, starts_at, ends_at)


# Share of each sector's seats taken by invented ticket holders, so the dashboard has a crowd to show.
DEMO_FILL = {"N1": 0.70, "N2": 0.94, "N3": 0.55, "E": 0.80, "S3": 0.86, "S2": 0.64, "S1": 0.38, "W": 0.50}


async def seed_crowd(conn, event_id):
    """Give the demo event invented ticket holders, unless somebody already holds a ticket.

    They take the LAST codes of each sector, so DEMO-<sector>-001 onwards stay free to redeem by hand.
    They share no location and cannot log in ("!" is never a valid password hash).
    """
    async with conn.transaction():
        cur = await conn.execute("SELECT 1 FROM tickets WHERE event_id = %s AND redeemed_by IS NOT NULL LIMIT 1", (event_id,))
        if await cur.fetchone():
            return
        for sector in DEMO_VENUE["sectors"]:
            seats = sector["capacity"]
            for code in demo_ticket_codes(sector["id"], seats)[seats - round(seats * DEMO_FILL[sector["id"]]):]:
                cur = await conn.execute(
                    """INSERT INTO users (email, password_hash, role) VALUES (%s, '!', 'attendee')
                       ON CONFLICT (email) DO UPDATE SET role = users.role RETURNING id""",
                    (f"crowd-{code.lower()}@example.test",),
                )
                await conn.execute("UPDATE tickets SET redeemed_by = %s, redeemed_at = now() WHERE code = %s",
                                   ((await cur.fetchone())["id"], code))
