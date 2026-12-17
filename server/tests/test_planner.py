import random

import pytest

from app.planner import instruction_for, plan_dispersal


def ex(id, flow, open=True):
    return {"id": id, "flow_per_min": flow, "open": open}


def sec(id, people, exits):
    return {"id": id, "occupancy": people, "exits": exits}


def placement(plan):
    return {a["sector"]: (w["wave"], a["exit"]) for w in plan["waves"] for a in w["assignments"]}


def assert_no_exit_over_capacity(plan, exits):
    flow = {e["id"]: e["flow_per_min"] for e in exits}
    for w in plan["waves"]:
        used = {}
        for a in w["assignments"]:
            used[a["exit"]] = used.get(a["exit"], 0) + a["people"]
        for exit_id, people in used.items():
            assert people <= flow[exit_id] * plan["wave_minutes"], (w, exit_id)
        assert used == {k: v for k, v in w["exit_load"].items()}


def test_everyone_fits_in_one_wave_when_exits_are_big_enough():
    exits = [ex("A", 100), ex("B", 100)]
    plan = plan_dispersal([sec("S1", 200, ["A"]), sec("S2", 300, ["B"])], exits, wave_minutes=5)
    assert placement(plan) == {"S1": (1, "A"), "S2": (1, "B")}
    assert plan["unplaced"] == [] and plan["notes"] == []


def test_overflow_moves_to_a_later_wave_not_over_capacity():
    exits = [ex("A", 20)]  # 100 people per 5-minute wave
    plan = plan_dispersal([sec("S1", 80, ["A"]), sec("S2", 80, ["A"]), sec("S3", 20, ["A"])], exits, 5)
    p = placement(plan)
    assert p["S1"][0] != p["S2"][0]  # 160 people cannot share one 100-person wave
    assert_no_exit_over_capacity(plan, exits)
    assert [w["start_minute"] for w in plan["waves"]] == [0, 5]


def test_prefers_an_earlier_wave_at_a_second_choice_exit_over_waiting_for_the_first():
    exits = [ex("A", 20), ex("B", 20)]
    plan = plan_dispersal([sec("S1", 100, ["A"]), sec("S2", 50, ["A", "B"])], exits, 5)
    assert placement(plan) == {"S1": (1, "A"), "S2": (1, "B")}


def test_closed_exit_is_never_used_and_replanning_moves_people_elsewhere():
    sectors = [sec("S1", 50, ["A", "B"]), sec("S2", 50, ["A", "B"])]
    before = plan_dispersal(sectors, [ex("A", 20), ex("B", 20)], 5)
    assert placement(before) == {"S1": (1, "A"), "S2": (1, "A")}
    after = plan_dispersal(sectors, [ex("A", 20, open=False), ex("B", 20)], 5)
    assert {e for _, e in placement(after).values()} == {"B"}
    assert_no_exit_over_capacity(after, [ex("A", 20), ex("B", 20)])


def test_zero_flow_exit_counts_as_closed():
    plan = plan_dispersal([sec("S1", 10, ["A", "B"])], [ex("A", 0), ex("B", 10)], 5)
    assert placement(plan) == {"S1": (1, "B")}


def test_empty_sector_still_gets_an_exit_in_the_first_wave():
    plan = plan_dispersal([sec("S1", 0, ["A"]), sec("S2", 100, ["A"])], [ex("A", 20)], 5)
    assert placement(plan)["S1"] == (1, "A")
    assert plan["waves"][0]["exit_load"] == {"A": 100}


def test_sector_with_no_open_exit_is_reported_not_silently_dropped():
    plan = plan_dispersal([sec("S1", 40, ["A"]), sec("S2", 40, ["B"])], [ex("A", 20, open=False), ex("B", 20)], 5)
    assert plan["unplaced"] == [{"sector": "S1", "reason": "no open exit reachable from this sector"}]
    assert placement(plan) == {"S2": (1, "B")}
    assert any("wait for staff" in n for n in plan["notes"])


def test_impossible_layout_every_exit_closed():
    plan = plan_dispersal([sec("S1", 10, ["A"]), sec("S2", 10, [])], [ex("A", 20, open=False)], 5)
    assert plan["waves"] == []
    assert {u["sector"] for u in plan["unplaced"]} == {"S1", "S2"}


def test_wave_is_lengthened_when_a_sector_cannot_fit_through_any_exit_in_one_wave():
    plan = plan_dispersal([sec("S1", 250, ["A", "B"])], [ex("A", 20), ex("B", 40)], 5)
    assert plan["wave_minutes"] == 7  # 250 / 40 = 6.25 -> 7
    assert placement(plan) == {"S1": (1, "B")}
    assert "raised from 5 to 7" in plan["notes"][0]


def test_invalid_input_is_rejected():
    with pytest.raises(ValueError):
        plan_dispersal([sec("S1", -1, ["A"])], [ex("A", 10)])
    with pytest.raises(ValueError):
        plan_dispersal([sec("S1", 1, ["Z"])], [ex("A", 10)])
    with pytest.raises(ValueError):
        plan_dispersal([sec("S1", 1, ["A"])], [ex("A", 10)], wave_minutes=0)
    with pytest.raises(ValueError):
        plan_dispersal([sec("S1", 1, ["A"]), sec("S1", 1, ["A"])], [ex("A", 10)])


def test_no_sectors_gives_an_empty_plan():
    assert plan_dispersal([], [ex("A", 10)])["waves"] == []


def test_random_layouts_never_overload_an_exit_and_place_every_reachable_sector():
    rng = random.Random(7)
    for _ in range(300):
        exits = [ex(f"E{i}", rng.randint(0, 60), rng.random() > 0.2) for i in range(rng.randint(1, 5))]
        sectors = [
            sec(f"S{i}", rng.randint(0, 400), rng.sample([e["id"] for e in exits], rng.randint(0, len(exits))))
            for i in range(rng.randint(0, 12))
        ]
        plan = plan_dispersal(sectors, exits, rng.randint(1, 10))
        assert_no_exit_over_capacity(plan, exits)
        placed = set(placement(plan))
        unplaced = {u["sector"] for u in plan["unplaced"]}
        assert placed | unplaced == {s["id"] for s in sectors} and not placed & unplaced
        usable = {e["id"] for e in exits if e["open"] and e["flow_per_min"] > 0}
        for s in sectors:
            assert (s["id"] in unplaced) == (not set(s["exits"]) & usable)


def test_same_input_same_plan():
    sectors = [sec(f"S{i}", 50, ["A", "B"]) for i in range(6)]
    exits = [ex("A", 20), ex("B", 20)]
    assert plan_dispersal(sectors, exits) == plan_dispersal(sectors, exits)


def test_instruction_for_released_waiting_and_unplaced_sectors():
    plan = plan_dispersal(
        [sec("S1", 100, ["A"]), sec("S2", 100, ["A"]), sec("S3", 5, ["C"])],
        [ex("A", 20), ex("C", 20, open=False)],
        5,
    )
    first = plan["waves"][0]["assignments"][0]["sector"]
    second = plan["waves"][1]["assignments"][0]["sector"]
    assert instruction_for(plan, 1, first)["action"] == "go"
    wait = instruction_for(plan, 1, second)
    assert wait["action"] == "wait" and wait["wave"] == 2 and wait["minutes"] == 5
    assert instruction_for(plan, 2, second)["action"] == "go"
    assert instruction_for(plan, 1, "S3")["action"] == "wait" and instruction_for(plan, 1, "S3")["exit"] is None
    assert instruction_for(None, 0, "S1") is None
