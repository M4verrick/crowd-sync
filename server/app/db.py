import os
from pathlib import Path

from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool

DATABASE_URL = os.environ.get("DATABASE_URL", "postgresql://crowdsync:crowdsync@db:5432/crowdsync")
LOCATION_RETENTION_MINUTES = int(os.environ.get("LOCATION_RETENTION_MINUTES", "10"))

# Autocommit: every statement commits on its own. The one rule that needs atomicity
# (single-use tickets) is a single conditional UPDATE.
pool = AsyncConnectionPool(DATABASE_URL, open=False, min_size=1, max_size=10, kwargs={"row_factory": dict_row, "autocommit": True})


async def open_pool():
    await pool.open()
    async with pool.connection() as conn:
        await conn.execute((Path(__file__).parent / "schema.sql").read_text())


async def purge_locations(conn):
    """Delete positions older than the retention window, and all positions for events that have ended."""
    await conn.execute(
        """DELETE FROM locations l USING events e
           WHERE l.event_id = e.id
             AND (l.recorded_at < now() - make_interval(mins => %s) OR e.ends_at < now())""",
        (LOCATION_RETENTION_MINUTES,),
    )
