import asyncio
import threading
from concurrent.futures import ThreadPoolExecutor

import psycopg
import pytest
from psycopg.rows import dict_row
from starlette.websockets import WebSocketDisconnect

from app.seed import DEMO_VENUE, seed_crowd
from conftest import DB, gps, organiser, signup, sql

IN_N1 = gps(46, 13)
IN_S1 = gps(46, 97)
CONCOURSE = gps(20, 2)  # inside the venue, in no sector
FAR_AWAY = gps(-500, -500)


def redeem(c, headers, code="DEMO-N1-001", consent=True):
    return c.post(f"/events/{c.event_id}/redeem", json={"code": code, "location_consent": consent}, headers=headers)


def location_rows():
    return sql("SELECT * FROM locations")


# ---------- accounts ----------

def test_passwords_are_hashed_and_login_works(client):
    signup(client, "ana@example.test")
    stored = sql("SELECT password_hash FROM users WHERE email = 'ana@example.test'")[0]["password_hash"]
    assert stored.startswith("scrypt$") and "attendee-pass-1" not in stored
    assert client.post("/auth/login", json={"email": "ana@example.test", "password": "attendee-pass-1"}).status_code == 200
    assert client.post("/auth/login", json={"email": "ana@example.test", "password": "wrong-pass-1"}).status_code == 401
    assert client.post("/auth/signup", json={"email": "ana@example.test", "password": "another-pass"}).status_code == 409


def test_signup_validates_input_and_cannot_choose_a_role(client):
    assert client.post("/auth/signup", json={"email": "not-an-email", "password": "attendee-pass-1"}).status_code == 422
    assert client.post("/auth/signup", json={"email": "b@example.test", "password": "short"}).status_code == 422
    r = client.post("/auth/signup", json={"email": "b@example.test", "password": "attendee-pass-1", "role": "organiser"})
    assert r.json()["user"]["role"] == "attendee"


def test_logout_ends_the_session(client):
    h = signup(client, "c@example.test")
    assert client.post("/auth/logout", headers=h).status_code == 204
    assert client.get("/me", headers=h).status_code == 401


# ---------- single-use redemption ----------

def test_ticket_is_single_use(client):
    a, b = signup(client, "a@example.test"), signup(client, "b@example.test")
    r = redeem(client, a)
    assert r.status_code == 200 and r.json()["ticket"] == {"sector": "N1", "seat": "N1-1"}
    assert redeem(client, b).status_code == 409
    assert redeem(client, a, "DEMO-N1-002").status_code == 409  # one ticket per person per event
    assert redeem(client, b, "NOT-A-CODE").status_code == 409


def test_simultaneous_redemptions_of_one_ticket_have_exactly_one_winner(client):
    people = [signup(client, f"p{i}@example.test") for i in range(20)]
    start = threading.Barrier(len(people))

    def attempt(headers):
        start.wait()
        return redeem(client, headers, "DEMO-S2-007").status_code

    with ThreadPoolExecutor(len(people)) as pool:
        codes = list(pool.map(attempt, people))
    assert sorted(codes) == [200] + [409] * 19
    assert len(sql("SELECT 1 FROM tickets WHERE code = 'DEMO-S2-007' AND redeemed_by IS NOT NULL")) == 1


def test_one_person_redeeming_two_tickets_at_once_gets_only_one(client):
    h = signup(client, "twice@example.test")
    start = threading.Barrier(10)

    def attempt(n):
        start.wait()
        return redeem(client, h, f"DEMO-E-{n:03d}").status_code

    with ThreadPoolExecutor(10) as pool:
        codes = list(pool.map(attempt, range(1, 11)))
    assert codes.count(200) == 1
    assert len(sql("SELECT 1 FROM tickets WHERE redeemed_by IS NOT NULL")) == 1


# ---------- location privacy ----------

def test_no_location_is_stored_before_redemption(client):
    h = signup(client, "early@example.test")
    r = client.post(f"/events/{client.event_id}/location", json=IN_N1, headers=h)
    assert r.status_code == 403
    assert location_rows() == []


def test_no_location_is_stored_without_consent_and_withdrawal_deletes_it(client):
    h = signup(client, "shy@example.test")
    redeem(client, h, consent=False)
    assert client.post(f"/events/{client.event_id}/location", json=IN_N1, headers=h).status_code == 403
    assert location_rows() == []
    client.put(f"/events/{client.event_id}/consent", json={"location_consent": True}, headers=h)
    assert client.post(f"/events/{client.event_id}/location", json=IN_N1, headers=h).status_code == 200
    assert len(location_rows()) == 1
    client.put(f"/events/{client.event_id}/consent", json={"location_consent": False}, headers=h)
    assert location_rows() == []


def test_only_venue_metres_are_stored_never_raw_gps(client):
    h = signup(client, "d@example.test")
    redeem(client, h)
    client.post(f"/events/{client.event_id}/location", json=IN_N1, headers=h)
    row = location_rows()[0]
    assert set(row) == {"event_id", "user_id", "x", "y", "sector_code", "recorded_at"}
    assert row["sector_code"] == "N1" and abs(row["x"] - 46) < 0.5 and abs(row["y"] - 13) < 0.5


def test_leaving_the_venue_deletes_the_stored_position(client):
    h = signup(client, "e@example.test")
    redeem(client, h)
    client.post(f"/events/{client.event_id}/location", json=IN_N1, headers=h)
    r = client.post(f"/events/{client.event_id}/location", json=FAR_AWAY, headers=h)
    assert r.json()["inside_venue"] is False
    assert location_rows() == []


def test_no_location_is_stored_after_the_event_and_old_positions_are_purged(client):
    h = signup(client, "late@example.test")
    redeem(client, h)
    assert client.post(f"/events/{client.event_id}/location", json=IN_N1, headers=h).status_code == 200
    sql("UPDATE events SET starts_at = now() - interval '5 hours', ends_at = now() - interval '1 minute'")
    assert client.post(f"/events/{client.event_id}/location", json=IN_N1, headers=h).status_code == 403
    client.get(f"/events/{client.event_id}/occupancy", headers=organiser(client))  # runs the purge
    assert location_rows() == []


def test_no_location_is_stored_before_the_event_starts(client):
    h = signup(client, "keen@example.test")
    redeem(client, h)
    sql("UPDATE events SET starts_at = now() + interval '1 hour', ends_at = now() + interval '5 hours'")
    assert client.post(f"/events/{client.event_id}/location", json=IN_N1, headers=h).status_code == 403
    assert location_rows() == []


def test_positions_older_than_the_retention_window_are_deleted(client):
    h = signup(client, "f@example.test")
    redeem(client, h)
    client.post(f"/events/{client.event_id}/location", json=IN_N1, headers=h)
    sql("UPDATE locations SET recorded_at = now() - interval '11 minutes'")  # retention is 10 minutes
    client.get(f"/events/{client.event_id}/occupancy", headers=organiser(client))
    assert location_rows() == []


def test_out_of_sector_alert(client):
    h = signup(client, "g@example.test")
    redeem(client, h)  # N1
    inside = client.post(f"/events/{client.event_id}/location", json=IN_N1, headers=h).json()
    assert inside["sector"] == "N1" and inside["alert"] is None
    outside = client.post(f"/events/{client.event_id}/location", json=IN_S1, headers=h).json()
    assert outside["sector"] == "S1" and "outside your sector" in outside["alert"]
    concourse = client.post(f"/events/{client.event_id}/location", json=CONCOURSE, headers=h).json()
    assert concourse["sector"] is None and concourse["alert"]


# ---------- access control ----------

ORGANISER_ONLY = [
    ("get", "/occupancy", None),
    ("get", "/plan", None),
    ("post", "/dispersal", {"confirm": True}),
    ("post", "/dispersal/next-wave", {"confirm": True}),
    ("post", "/dispersal/stop", {"confirm": True}),
    ("put", "/exits/A", {"open": False, "confirm": True}),
    ("post", "/messages", {"body": "hi", "confirm": True}),
    ("get", "/simulation", None),
]


@pytest.mark.parametrize("method,path,body", ORGANISER_ONLY)
def test_organiser_endpoints_reject_anonymous_attendees_and_other_organisers(client, method, path, body):
    url = f"/events/{client.event_id}{path}"
    kwargs = {"json": body} if body else {}
    assert getattr(client, method)(url, **kwargs).status_code == 401
    attendee = signup(client, "nosy@example.test")
    redeem(client, attendee)
    assert getattr(client, method)(url, headers=attendee, **kwargs).status_code == 403
    sql("INSERT INTO users (email, password_hash, role) VALUES ('other@example.test', 'x', 'organiser')")
    sql("""INSERT INTO sessions (token_hash, user_id, expires_at)
           SELECT encode(sha256('other-token'::bytea), 'hex'), id, now() + interval '1 hour'
           FROM users WHERE email = 'other@example.test'""")
    other = {"Authorization": "Bearer other-token"}
    assert getattr(client, method)(url, headers=other, **kwargs).status_code == 403


def test_evacuation_actions_need_explicit_confirmation(client):
    h, base = organiser(client), f"/events/{client.event_id}"
    assert client.post(f"{base}/dispersal", json={}, headers=h).status_code == 400
    assert client.post(f"{base}/messages", json={"body": "Leave now"}, headers=h).status_code == 400
    assert client.put(f"{base}/exits/A", json={"open": False}, headers=h).status_code == 400
    assert sql("SELECT plan FROM events")[0]["plan"] is None
    assert sql("SELECT * FROM messages") == []


def test_attendees_only_see_messages_for_their_sector_or_everyone(client):
    h, base = organiser(client), f"/events/{client.event_id}"
    client.post(f"{base}/messages", json={"body": "For all", "confirm": True}, headers=h)
    client.post(f"{base}/messages", json={"body": "For S1", "sector": "S1", "confirm": True}, headers=h)
    a = signup(client, "n1@example.test")
    redeem(client, a)  # N1
    assert [m["body"] for m in client.get(f"{base}/me", headers=a).json()["messages"]] == ["For all"]


def test_live_socket_needs_a_valid_token(client):
    with client.websocket_connect(f"/events/{client.event_id}/live") as ws:
        ws.send_json({"token": "nonsense"})
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
    assert closed.value.code == 4401


# ---------- main journey ----------

def test_main_journey_redeem_locate_plan_disperse_replan_and_broadcast(client):
    base = f"/events/{client.event_id}"
    org = organiser(client)
    n1 = signup(client, "nia@example.test")
    s1 = signup(client, "sam@example.test")

    assert [e["name"] for e in client.get("/events", headers=n1).json()] == ["Night Concert (demo)"]
    layout = client.get(base, headers=n1).json()
    assert {s["id"] for s in layout["sectors"]} == {s["id"] for s in DEMO_VENUE["sectors"]}

    assert redeem(client, n1, "DEMO-N1-001").json()["instruction"] is None
    redeem(client, s1, "DEMO-S1-001")
    client.post(f"{base}/location", json=IN_N1, headers=n1)

    occ = {r["id"]: r for r in client.get(f"{base}/occupancy", headers=org).json()["sectors"]}
    assert occ["N1"]["located"] == 1 and occ["N1"]["estimate"] == 1
    assert occ["S1"]["located"] == 0 and occ["S1"]["estimate"] == 1  # ticket holder without a position

    with client.websocket_connect(f"{base}/live") as live:
        live.send_json({"token": n1["Authorization"].split()[1]})
        assert live.receive_json() == {"type": "instruction", "instruction": None}

        preview = client.get(f"{base}/plan?wave_minutes=5", headers=org).json()
        assert sql("SELECT plan FROM events")[0]["plan"] is None  # preview sends nothing
        started = client.post(f"{base}/dispersal", json={"confirm": True, "wave_minutes": 5}, headers=org).json()
        assert started["plan"] == preview
        pushed = live.receive_json()
        assert pushed["type"] == "instruction" and pushed["instruction"]["action"] == "go"
        assert pushed["instruction"]["exit"] == "A"  # N1's first choice

        # Gate A closes: N1 is re-planned to its next exit and told straight away.
        client.put(f"{base}/exits/A", json={"open": False, "confirm": True}, headers=org)
        assert live.receive_json()["instruction"]["exit"] == "M"

        client.post(f"{base}/messages", json={"body": "Walk, do not run.", "confirm": True}, headers=org)
        assert live.receive_json()["message"]["body"] == "Walk, do not run."

    me = client.get(f"{base}/me", headers=s1).json()
    assert me["instruction"]["action"] == "go" and me["instruction"]["exit"] == "G"
    assert me["messages"][0]["body"] == "Walk, do not run."

    # While moving to an exit, being outside your sector is expected and does not raise an alert.
    assert client.post(f"{base}/location", json=CONCOURSE, headers=n1).json()["alert"] is None

    client.post(f"{base}/dispersal/stop", json={"confirm": True}, headers=org)
    assert client.get(f"{base}/me", headers=n1).json()["instruction"] is None


def test_simulation_endpoint_is_labelled_simulated(client):
    r = client.get(f"/events/{client.event_id}/simulation?strategy=all_at_once&fill=0.5", headers=organiser(client))
    body = r.json()
    assert body["simulated"] is True and body["people"] == sum(round(s["capacity"] * 0.5) for s in DEMO_VENUE["sectors"])


def test_demo_crowd_leaves_low_codes_free_and_never_adds_to_real_attendees(client):
    async def crowd():
        async with await psycopg.AsyncConnection.connect(DB, autocommit=True, row_factory=dict_row) as conn:
            await seed_crowd(conn, client.event_id)

    asyncio.run(crowd())
    held = [r["code"] for r in sql("SELECT code FROM tickets WHERE redeemed_by IS NOT NULL ORDER BY code")]
    assert len(held) == 455 and "DEMO-N1-080" in held and "DEMO-N1-001" not in held
    asyncio.run(crowd())  # a restart changes nothing
    assert sql("SELECT count(*) AS n FROM tickets WHERE redeemed_by IS NOT NULL")[0]["n"] == 455

    sql("UPDATE tickets SET redeemed_by = NULL, redeemed_at = NULL")
    headers = signup(client, "real@example.test")
    assert redeem(client, headers).status_code == 200
    asyncio.run(crowd())  # somebody real holds a ticket, so no invented people are added
    assert sql("SELECT count(*) AS n FROM tickets WHERE redeemed_by IS NOT NULL")[0]["n"] == 1

