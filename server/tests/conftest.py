"""API tests run against a real Postgres database (crowdsync_test), inside the compose network:
    docker compose run --rm api pytest
"""

import asyncio
import math
import os

import psycopg
import pytest
from psycopg.rows import dict_row

os.environ["DATABASE_URL"] = os.environ.get("TEST_DATABASE_URL", "postgresql://crowdsync:crowdsync@db:5432/crowdsync_test")
os.environ.pop("SEED_DEMO", None)

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.seed import seed_demo  # noqa: E402

DB = os.environ["DATABASE_URL"]
ORGANISER_PASSWORD = "organiser-test-pass"


@pytest.fixture(scope="session")
def app_client():
    with TestClient(app) as c:  # runs start-up: opens the pool and applies the schema
        yield c


def sql(query, params=()):
    with psycopg.connect(DB, autocommit=True, row_factory=dict_row) as conn:
        cur = conn.execute(query, params)
        return cur.fetchall() if cur.description else None


async def _seed():
    async with await psycopg.AsyncConnection.connect(DB, autocommit=True, row_factory=dict_row) as conn:
        return await seed_demo(conn, ORGANISER_PASSWORD)


@pytest.fixture
def client(app_client):
    sql("TRUNCATE users, sessions, events, sectors, exits, sector_exits, tickets, locations, messages RESTART IDENTITY CASCADE")
    app_client.event_id = asyncio.run(_seed())
    return app_client


def signup(c, email):
    r = c.post("/auth/signup", json={"email": email, "password": "attendee-pass-1"})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def organiser(c):
    r = c.post("/auth/login", json={"email": "organiser@example.test", "password": ORGANISER_PASSWORD})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def gps(x, y):
    """Venue metres -> GPS for the demo venue (inverse of app.venue.to_venue_xy)."""
    lat0, lng0 = 1.2965, 103.8500
    return {"lat": lat0 - y / 110_540, "lng": lng0 + x / (111_320 * math.cos(math.radians(lat0)))}
