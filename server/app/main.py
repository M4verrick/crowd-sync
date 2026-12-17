"""Crowd Sync API. PROTOTYPE: not a certified safety system."""

import asyncio
import json
import logging
import os
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

from fastapi import Depends, FastAPI, Header, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from psycopg.errors import UniqueViolation
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field

from . import auth, db
from .planner import instruction_for, plan_dispersal
from .seed import seed_crowd, seed_demo
from .simulation import simulate
from .venue import inside_venue, sector_at, to_venue_xy

SESSION_HOURS = 12
PURGE_EVERY_SECONDS = 60


async def purge_loop():
    while True:
        try:
            async with db.pool.connection() as conn:
                await db.purge_locations(conn)
        except Exception:  # keep purging after a database blip; reads also purge
            logging.exception("location purge failed")
        await asyncio.sleep(PURGE_EVERY_SECONDS)


@asynccontextmanager
async def lifespan(app):
    await db.open_pool()
    if os.environ.get("SEED_DEMO") == "1":
        async with db.pool.connection() as conn:
            event_id = await seed_demo(conn, os.environ["DEMO_ORGANISER_PASSWORD"])
            await seed_crowd(conn, event_id)
    task = asyncio.create_task(purge_loop())
    yield
    task.cancel()
    await db.pool.close()


app = FastAPI(title="Crowd Sync API (prototype)", lifespan=lifespan)
# Only needed when the web app runs from the Expo dev server; the nginx build is same-origin.
# Bearer tokens, not cookies, so no credentials are allowed cross-origin.
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:8096", "http://127.0.0.1:8096"],
                   allow_methods=["*"], allow_headers=["Authorization", "Content-Type"])


# ---------- request bodies ----------

class Credentials(BaseModel):
    email: str = Field(min_length=3, max_length=254, pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    password: str = Field(min_length=8, max_length=200)


class Redeem(BaseModel):
    code: str = Field(min_length=1, max_length=64)
    location_consent: bool


class Consent(BaseModel):
    location_consent: bool


class Position(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)


class Confirmed(BaseModel):
    confirm: bool = False  # evacuation-related actions must be sent with confirm=true


class StartDispersal(Confirmed):
    wave_minutes: int = Field(default=5, ge=1, le=60)


class ExitState(Confirmed):
    open: bool


class Message(Confirmed):
    body: str = Field(min_length=1, max_length=500)
    sector: str | None = None


def require_confirm(body):
    if not body.confirm:
        raise HTTPException(400, "This action sends instructions to attendees. Resend with confirm=true.")


# ---------- auth ----------

async def user_for_token(conn, token):
    cur = await conn.execute(
        """SELECT u.id, u.email, u.role FROM sessions s JOIN users u ON u.id = s.user_id
           WHERE s.token_hash = %s AND s.expires_at > now()""",
        (auth.token_hash(token),),
    )
    return await cur.fetchone()


async def get_conn():
    async with db.pool.connection() as conn:
        yield conn


async def current_user(authorization: str = Header(default=""), conn=Depends(get_conn)):
    scheme, _, token = authorization.partition(" ")
    user = await user_for_token(conn, token) if scheme.lower() == "bearer" and token else None
    if not user:
        raise HTTPException(401, "Please log in.")
    return user


async def start_session(conn, user):
    token = auth.new_token()
    await conn.execute(
        "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (%s, %s, %s)",
        (auth.token_hash(token), user["id"], datetime.now(timezone.utc) + timedelta(hours=SESSION_HOURS)),
    )
    return {"token": token, "user": user}


@app.post("/auth/signup", status_code=201)
async def signup(body: Credentials, conn=Depends(get_conn)):
    password_hash = await asyncio.to_thread(auth.hash_password, body.password)
    cur = await conn.execute(
        """INSERT INTO users (email, password_hash, role) VALUES (%s, %s, 'attendee')
           ON CONFLICT (email) DO NOTHING RETURNING id, email, role""",
        (body.email.lower(), password_hash),
    )
    user = await cur.fetchone()
    if not user:
        raise HTTPException(409, "An account with that email already exists.")
    return await start_session(conn, user)


@app.post("/auth/login")
async def login(body: Credentials, conn=Depends(get_conn)):
    cur = await conn.execute("SELECT id, email, role, password_hash FROM users WHERE email = %s", (body.email.lower(),))
    row = await cur.fetchone()
    ok = row and await asyncio.to_thread(auth.verify_password, body.password, row["password_hash"])
    if not ok:
        raise HTTPException(401, "Wrong email or password.")
    return await start_session(conn, {k: row[k] for k in ("id", "email", "role")})


@app.post("/auth/logout", status_code=204)
async def logout(authorization: str = Header(default=""), conn=Depends(get_conn)):
    await conn.execute("DELETE FROM sessions WHERE token_hash = %s", (auth.token_hash(authorization.partition(" ")[2]),))


@app.get("/me")
async def me(user=Depends(current_user)):
    return user


# ---------- events and venue ----------

async def load_event(conn, event_id):
    cur = await conn.execute("SELECT * FROM events WHERE id = %s", (event_id,))
    event = await cur.fetchone()
    if not event:
        raise HTTPException(404, "Event not found.")
    return event


async def organiser_event(conn, event_id, user):
    event = await load_event(conn, event_id)
    if user["role"] != "organiser" or event["organiser_id"] != user["id"]:
        raise HTTPException(403, "Only this event's organiser can do that.")
    return event


async def load_layout(conn, event_id):
    cur = await conn.execute("SELECT code AS id, name, x, y, w, h, capacity FROM sectors WHERE event_id = %s ORDER BY code", (event_id,))
    sectors = await cur.fetchall()
    cur = await conn.execute(
        "SELECT sector_code, exit_code FROM sector_exits WHERE event_id = %s ORDER BY sector_code, rank", (event_id,)
    )
    routes = await cur.fetchall()
    for s in sectors:
        s["exits"] = [r["exit_code"] for r in routes if r["sector_code"] == s["id"]]
    cur = await conn.execute(
        "SELECT code AS id, name, x, y, flow_per_min, is_open AS open FROM exits WHERE event_id = %s ORDER BY code", (event_id,)
    )
    return sectors, await cur.fetchall()


def event_summary(e):
    now = datetime.now(timezone.utc)
    return {
        "id": e["id"], "name": e["name"], "venue_name": e["venue_name"],
        "starts_at": e["starts_at"], "ends_at": e["ends_at"],
        "live": e["starts_at"] <= now <= e["ends_at"],
        "dispersal_active": e["plan"] is not None, "current_wave": e["current_wave"],
    }


@app.get("/events")
async def list_events(user=Depends(current_user), conn=Depends(get_conn)):
    if user["role"] == "organiser":
        cur = await conn.execute("SELECT * FROM events WHERE organiser_id = %s ORDER BY starts_at", (user["id"],))
    else:
        cur = await conn.execute("SELECT * FROM events WHERE ends_at > now() ORDER BY starts_at")
    return [event_summary(e) for e in await cur.fetchall()]


@app.get("/events/{event_id}")
async def get_event(event_id: int, user=Depends(current_user), conn=Depends(get_conn)):
    event = await load_event(conn, event_id)
    sectors, exits = await load_layout(conn, event_id)
    return {**event_summary(event), "width": event["width_m"], "height": event["height_m"],
            "origin": {"lat": event["origin_lat"], "lng": event["origin_lng"]},
            "sectors": sectors, "exits": exits,
            "plan": event["plan"] if event["organiser_id"] == user["id"] else None}


# ---------- attendee: ticket, consent, location ----------

async def my_ticket(conn, event_id, user_id):
    cur = await conn.execute(
        "SELECT code, sector_code, seat, location_consent FROM tickets WHERE event_id = %s AND redeemed_by = %s",
        (event_id, user_id),
    )
    return await cur.fetchone()


async def attendee_status(conn, event, user):
    ticket = await my_ticket(conn, event["id"], user["id"])
    cur = await conn.execute(
        """SELECT id, sector_code AS sector, body, created_at FROM messages
           WHERE event_id = %s AND (sector_code IS NULL OR sector_code = %s) ORDER BY id DESC LIMIT 20""",
        (event["id"], ticket["sector_code"] if ticket else None),
    )
    messages = await cur.fetchall() if ticket else []
    return {
        "event": event_summary(event),
        "ticket": ticket and {"sector": ticket["sector_code"], "seat": ticket["seat"]},
        "location_consent": bool(ticket and ticket["location_consent"]),
        "instruction": ticket and instruction_for(event["plan"], event["current_wave"], ticket["sector_code"]),
        "messages": messages,
    }


@app.get("/events/{event_id}/me")
async def my_status(event_id: int, user=Depends(current_user), conn=Depends(get_conn)):
    return await attendee_status(conn, await load_event(conn, event_id), user)


@app.post("/events/{event_id}/redeem")
async def redeem(event_id: int, body: Redeem, user=Depends(current_user), conn=Depends(get_conn)):
    if user["role"] != "attendee":
        raise HTTPException(403, "Only attendee accounts redeem tickets.")
    event = await load_event(conn, event_id)
    if event["ends_at"] < datetime.now(timezone.utc):
        raise HTTPException(409, "This event has ended.")
    if await my_ticket(conn, event_id, user["id"]):
        raise HTTPException(409, "You have already redeemed a ticket for this event.")
    # Single use: the WHERE clause only matches an unredeemed ticket, and Postgres row locking
    # means only one of several simultaneous requests can make this UPDATE succeed.
    try:
        cur = await conn.execute(
            """UPDATE tickets SET redeemed_by = %s, redeemed_at = now(), location_consent = %s
               WHERE code = %s AND event_id = %s AND redeemed_by IS NULL RETURNING code""",
            (user["id"], body.location_consent, body.code.strip().upper(), event_id),
        )
        row = await cur.fetchone()
    except UniqueViolation:  # the same person redeeming two codes at once
        raise HTTPException(409, "You have already redeemed a ticket for this event.")
    if not row:
        raise HTTPException(409, "That ticket code is not valid for this event or has already been used.")
    await notify_organisers(event_id)
    return await attendee_status(conn, event, user)


@app.put("/events/{event_id}/consent")
async def set_consent(event_id: int, body: Consent, user=Depends(current_user), conn=Depends(get_conn)):
    if not await my_ticket(conn, event_id, user["id"]):
        raise HTTPException(403, "Redeem a ticket for this event first.")
    await conn.execute(
        "UPDATE tickets SET location_consent = %s WHERE event_id = %s AND redeemed_by = %s",
        (body.location_consent, event_id, user["id"]),
    )
    if not body.location_consent:
        await conn.execute("DELETE FROM locations WHERE event_id = %s AND user_id = %s", (event_id, user["id"]))
        await notify_organisers(event_id)
    return {"location_consent": body.location_consent}


@app.delete("/events/{event_id}/location", status_code=204)
async def delete_location(event_id: int, user=Depends(current_user), conn=Depends(get_conn)):
    await conn.execute("DELETE FROM locations WHERE event_id = %s AND user_id = %s", (event_id, user["id"]))
    await notify_organisers(event_id)


@app.post("/events/{event_id}/location")
async def update_location(event_id: int, body: Position, user=Depends(current_user), conn=Depends(get_conn)):
    """Store the attendee's latest position, only with a redeemed ticket, consent, and while the event is on."""
    event = await load_event(conn, event_id)
    ticket = await my_ticket(conn, event_id, user["id"])
    if not ticket:
        raise HTTPException(403, "Location is only used after you redeem a ticket for this event.")
    if not ticket["location_consent"]:
        raise HTTPException(403, "You have not agreed to share your location.")
    now = datetime.now(timezone.utc)
    if not event["starts_at"] <= now <= event["ends_at"]:
        raise HTTPException(403, "Location is only used while the event is on.")

    x, y = to_venue_xy(event["origin_lat"], event["origin_lng"], body.lat, body.lng)
    assigned = ticket["sector_code"]
    if not inside_venue(event["width_m"], event["height_m"], x, y):
        # Not at the venue: keep nothing.
        await conn.execute("DELETE FROM locations WHERE event_id = %s AND user_id = %s", (event_id, user["id"]))
        await notify_organisers(event_id)
        return {"inside_venue": False, "sector": None, "assigned_sector": assigned, "alert": None}

    sectors, _ = await load_layout(conn, event_id)
    here = sector_at(sectors, x, y)
    await conn.execute(
        """INSERT INTO locations (event_id, user_id, x, y, sector_code, recorded_at) VALUES (%s, %s, %s, %s, %s, now())
           ON CONFLICT (event_id, user_id) DO UPDATE
           SET x = EXCLUDED.x, y = EXCLUDED.y, sector_code = EXCLUDED.sector_code, recorded_at = now()""",
        (event_id, user["id"], x, y, here),
    )
    await notify_organisers(event_id)
    instruction = instruction_for(event["plan"], event["current_wave"], assigned)
    moving = instruction and instruction["action"] == "go"
    alert = None
    if here != assigned and not moving:
        alert = f"You are outside your sector ({assigned}). Please go back to it."
    return {"inside_venue": True, "x": round(x, 1), "y": round(y, 1), "sector": here, "assigned_sector": assigned, "alert": alert}


# ---------- organiser: occupancy, planning, dispersal, messages ----------

async def occupancy(conn, event_id):
    """Estimate people per sector: located attendees where they are, plus ticket holders with no
    recent location counted in their ticket's sector."""
    await db.purge_locations(conn)
    cur = await conn.execute(
        """SELECT s.code AS id, s.capacity,
                  (SELECT count(*) FROM locations l WHERE l.event_id = s.event_id AND l.sector_code = s.code) AS located,
                  (SELECT count(*) FROM tickets t WHERE t.event_id = s.event_id AND t.sector_code = s.code
                      AND t.redeemed_by IS NOT NULL) AS ticketed,
                  (SELECT count(*) FROM tickets t WHERE t.event_id = s.event_id AND t.sector_code = s.code
                      AND t.redeemed_by IS NOT NULL
                      AND NOT EXISTS (SELECT 1 FROM locations l WHERE l.event_id = t.event_id AND l.user_id = t.redeemed_by)
                  ) AS unlocated
           FROM sectors s WHERE s.event_id = %s ORDER BY s.code""",
        (event_id,),
    )
    rows = await cur.fetchall()
    for r in rows:
        r["estimate"] = r["located"] + r.pop("unlocated")
    cur = await conn.execute(
        "SELECT count(*) AS n FROM locations WHERE event_id = %s AND sector_code IS NULL", (event_id,)
    )
    return {"sectors": rows, "outside_sectors": (await cur.fetchone())["n"]}


async def make_plan(conn, event_id, wave_minutes):
    sectors, exits = await load_layout(conn, event_id)
    occ = {r["id"]: r["estimate"] for r in (await occupancy(conn, event_id))["sectors"]}
    return plan_dispersal(
        [{"id": s["id"], "occupancy": occ[s["id"]], "exits": s["exits"]} for s in sectors],
        exits,
        wave_minutes,
    )


@app.get("/events/{event_id}/occupancy")
async def get_occupancy(event_id: int, user=Depends(current_user), conn=Depends(get_conn)):
    await organiser_event(conn, event_id, user)
    return await occupancy(conn, event_id)


@app.get("/events/{event_id}/plan")
async def preview_plan(event_id: int, wave_minutes: int = 5, user=Depends(current_user), conn=Depends(get_conn)):
    await organiser_event(conn, event_id, user)
    if not 1 <= wave_minutes <= 60:
        raise HTTPException(422, "wave_minutes must be between 1 and 60.")
    return await make_plan(conn, event_id, wave_minutes)


async def save_plan(conn, event_id, plan, wave):
    await conn.execute("UPDATE events SET plan = %s, current_wave = %s WHERE id = %s",
                       (Jsonb(plan) if plan else None, wave, event_id))
    await push_instructions(event_id)


@app.post("/events/{event_id}/dispersal")
async def start_dispersal(event_id: int, body: StartDispersal, user=Depends(current_user), conn=Depends(get_conn)):
    await organiser_event(conn, event_id, user)
    require_confirm(body)
    plan = await make_plan(conn, event_id, body.wave_minutes)
    await save_plan(conn, event_id, plan, 1)
    return {"plan": plan, "current_wave": 1}


@app.post("/events/{event_id}/dispersal/next-wave")
async def next_wave(event_id: int, body: Confirmed, user=Depends(current_user), conn=Depends(get_conn)):
    event = await organiser_event(conn, event_id, user)
    require_confirm(body)
    if not event["plan"]:
        raise HTTPException(409, "No dispersal is running.")
    wave = min(event["current_wave"] + 1, max(len(event["plan"]["waves"]), 1))
    await save_plan(conn, event_id, event["plan"], wave)
    return {"plan": event["plan"], "current_wave": wave}


@app.post("/events/{event_id}/dispersal/stop")
async def stop_dispersal(event_id: int, body: Confirmed, user=Depends(current_user), conn=Depends(get_conn)):
    await organiser_event(conn, event_id, user)
    require_confirm(body)
    await save_plan(conn, event_id, None, 0)
    return {"plan": None, "current_wave": 0}


@app.put("/events/{event_id}/exits/{code}")
async def set_exit(event_id: int, code: str, body: ExitState, user=Depends(current_user), conn=Depends(get_conn)):
    """Open or close an exit. If a dispersal is running, re-plan straight away and resend instructions."""
    event = await organiser_event(conn, event_id, user)
    require_confirm(body)
    cur = await conn.execute(
        "UPDATE exits SET is_open = %s WHERE event_id = %s AND code = %s RETURNING code", (body.open, event_id, code)
    )
    if not await cur.fetchone():
        raise HTTPException(404, "No such exit.")
    if event["plan"]:
        plan = await make_plan(conn, event_id, event["plan"]["wave_minutes"])
        plan["notes"].insert(0, f"Re-planned after exit {code} was {'opened' if body.open else 'closed'}.")
        await save_plan(conn, event_id, plan, 1)
        return {"plan": plan, "current_wave": 1}
    await notify_organisers(event_id)
    return {"plan": None, "current_wave": 0}


@app.post("/events/{event_id}/messages", status_code=201)
async def send_message(event_id: int, body: Message, user=Depends(current_user), conn=Depends(get_conn)):
    await organiser_event(conn, event_id, user)
    require_confirm(body)
    if not body.body.strip():
        raise HTTPException(422, "The message is empty.")
    if body.sector:
        cur = await conn.execute("SELECT 1 FROM sectors WHERE event_id = %s AND code = %s", (event_id, body.sector))
        if not await cur.fetchone():
            raise HTTPException(404, "No such sector.")
    cur = await conn.execute(
        "INSERT INTO messages (event_id, sector_code, body) VALUES (%s, %s, %s) RETURNING id, sector_code AS sector, body, created_at",
        (event_id, body.sector, body.body.strip()),
    )
    message = await cur.fetchone()
    await push(event_id, lambda c: {"type": "message", "message": message}
               if c["role"] == "organiser" or message["sector"] in (None, c["sector"]) else None)
    return message


@app.get("/events/{event_id}/simulation")
async def run_simulation(event_id: int, strategy: str = "planner", wave_minutes: int = 5, fill: float = 1.0,
                         user=Depends(current_user), conn=Depends(get_conn)):
    """SIMULATED crowd on this event's layout. Occupancy = sector capacity x fill. Not real data."""
    await organiser_event(conn, event_id, user)
    if strategy not in ("all_at_once", "planner") or not 1 <= wave_minutes <= 60 or not 0 <= fill <= 1:
        raise HTTPException(422, "strategy must be all_at_once or planner; wave_minutes 1-60; fill 0-1.")
    event = await load_event(conn, event_id)
    sectors, exits = await load_layout(conn, event_id)
    venue = {"width": event["width_m"], "height": event["height_m"], "sectors": sectors, "exits": exits}
    occ = {s["id"]: round(s["capacity"] * fill) for s in sectors}
    return await asyncio.to_thread(simulate, venue, occ, strategy, wave_minutes)


# ---------- live updates over WebSocket ----------
# ponytail: in-memory registry, so one API process only. Use Postgres LISTEN/NOTIFY to fan out across several.

clients = {}  # event_id -> {websocket: {"role", "sector"}}


async def push(event_id, make):
    """Send make(client) to every connected client of the event (skipping None)."""
    for ws, info in list(clients.get(event_id, {}).items()):
        msg = make(info)
        if msg is None:
            continue
        try:
            await ws.send_text(json.dumps(msg, default=str))
        except Exception:
            clients.get(event_id, {}).pop(ws, None)


async def notify_organisers(event_id):
    await push(event_id, lambda c: {"type": "occupancy_changed"} if c["role"] == "organiser" else None)


async def push_instructions(event_id):
    async with db.pool.connection() as conn:
        event = await load_event(conn, event_id)
    plan, wave = event["plan"], event["current_wave"]
    await push(event_id, lambda c: {"type": "dispersal", "plan": plan, "current_wave": wave} if c["role"] == "organiser"
               else {"type": "instruction", "instruction": instruction_for(plan, wave, c["sector"])})


@app.websocket("/events/{event_id}/live")
async def live(ws: WebSocket, event_id: int):
    """First message from the client must be {"token": "..."}; tokens are not put in URLs."""
    await ws.accept()
    try:
        first = json.loads(await asyncio.wait_for(ws.receive_text(), timeout=10))
        async with db.pool.connection() as conn:
            user = await user_for_token(conn, str(first.get("token", "")))
            event = await load_event(conn, event_id) if user else None
            ticket = await my_ticket(conn, event_id, user["id"]) if user else None
    except (asyncio.TimeoutError, ValueError, AttributeError, HTTPException, WebSocketDisconnect):
        await ws.close(code=4401)
        return
    if not user:
        await ws.close(code=4401)
        return
    if not (ticket or event["organiser_id"] == user["id"]):
        await ws.close(code=4403)
        return
    info = {"role": "organiser" if event["organiser_id"] == user["id"] else "attendee",
            "sector": ticket["sector_code"] if ticket else None}
    clients.setdefault(event_id, {})[ws] = info
    if info["role"] == "attendee":
        await ws.send_text(json.dumps({"type": "instruction",
                                       "instruction": instruction_for(event["plan"], event["current_wave"], info["sector"])}))
    try:
        while True:
            await ws.receive_text()  # clients only send keep-alive pings
    except WebSocketDisconnect:
        pass
    finally:
        clients.get(event_id, {}).pop(ws, None)


@app.get("/health")
async def health():
    return {"ok": True}

