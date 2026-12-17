import copy

from app.seed import DEMO_VENUE
from app.simulation import compare, simulate

FULL = {s["id"]: s["capacity"] for s in DEMO_VENUE["sectors"]}


def test_simulation_is_labelled_deterministic_and_everyone_leaves():
    a = simulate(DEMO_VENUE, FULL, "planner", seed=3)
    b = simulate(DEMO_VENUE, FULL, "planner", seed=3)
    assert a["simulated"] is True
    assert a["clear_seconds"] == b["clear_seconds"] and a["peak_queue"] == b["peak_queue"]
    assert a["people"] == sum(FULL.values()) and a["stranded"] == 0
    assert a["frames"][0]["t"] == 0 and len(a["frames"][0]["points"]) == a["people"]
    assert a["frames"][-1]["points"] == []


def test_planner_keeps_exit_queues_shorter_than_everyone_leaving_at_once():
    rows = {r["strategy"]: r for r in compare(DEMO_VENUE, FULL, wave_minutes=5, seed=1)}
    assert rows["planner"]["peak_queue_max"] < rows["all_at_once"]["peak_queue_max"]


def test_sector_without_an_open_exit_stays_put_in_the_simulation():
    venue = copy.deepcopy(DEMO_VENUE)
    for e in venue["exits"]:
        if e["id"] in ("G", "F"):
            e["open"] = False  # S1 can only use G or F
    r = simulate(venue, FULL, "planner", seed=1)
    assert r["stranded"] == FULL["S1"]
    assert r["clear_seconds"] is not None  # everyone else still got out
