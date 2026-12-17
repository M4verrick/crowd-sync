"""Dispersal planner: release sectors in waves so no exit is overloaded.

Pure function, no database or network. See docs/WALKTHROUGH.md for the method.

Model and assumptions
- A sector leaves as one group through one exit (one clear instruction per sector).
- Each exit passes at most `flow_per_min` people per minute, so in a wave of
  `wave_minutes` it can take `flow_per_min * wave_minutes` people. That is the
  exit's capacity per wave, and the plan never assigns more than that.
- A sector may only use the exits listed for it, in order of preference
  (nearest first). Closed exits and exits with no flow are skipped.
- Walking time to the exit is ignored here; the simulation measures it.
- Occupancy is an estimate supplied by the caller.

Method: first-fit decreasing bin packing. Bins are (wave, exit) pairs.
Sectors are taken largest first; each goes into the earliest wave, and within
that wave the most preferred exit, that still has room. Largest first means the
hard-to-fit sectors claim space before small ones fragment it.

If a sector is bigger than one wave's capacity at every exit it can use, the
wave is lengthened to the smallest whole number of minutes that fits it, and a
note says so. A sector with no usable exit cannot be placed; it is listed in
`unplaced` with a reason and should be told to wait for staff.
"""

import math


def plan_dispersal(sectors, exits, wave_minutes=5):
    """Plan which sectors leave in which wave and through which exit.

    sectors: list of {"id", "occupancy", "exits": [exit ids, preferred first]}
    exits:   list of {"id", "flow_per_min", "open"}
    Returns {"wave_minutes", "waves": [{"wave", "start_minute", "assignments":
    [{"sector", "exit", "people"}], "exit_load": {exit: people}}],
    "unplaced": [{"sector", "reason"}], "notes": [str]}.
    """
    if wave_minutes <= 0:
        raise ValueError("wave_minutes must be positive")
    exit_by_id = {e["id"]: e for e in exits}
    if len(exit_by_id) != len(exits):
        raise ValueError("duplicate exit id")
    for e in exits:
        if e["flow_per_min"] < 0:
            raise ValueError(f"exit {e['id']} has negative flow")
    seen = set()
    for s in sectors:
        if s["id"] in seen:
            raise ValueError(f"duplicate sector id {s['id']}")
        seen.add(s["id"])
        if s["occupancy"] < 0:
            raise ValueError(f"sector {s['id']} has negative occupancy")
        for exit_id in s["exits"]:
            if exit_id not in exit_by_id:
                raise ValueError(f"sector {s['id']} lists unknown exit {exit_id}")

    def usable(exit_id):
        e = exit_by_id[exit_id]
        return e["open"] and e["flow_per_min"] > 0

    notes = []
    unplaced = []
    placeable = []
    for s in sectors:
        options = [x for x in s["exits"] if usable(x)]
        if options:
            placeable.append((s, options))
        else:
            unplaced.append({"sector": s["id"], "reason": "no open exit reachable from this sector"})

    # Every placeable sector must fit through at least one of its exits in one wave.
    needed = max(
        (min(s["occupancy"] / exit_by_id[x]["flow_per_min"] for x in options) for s, options in placeable),
        default=0,
    )
    if needed > wave_minutes:
        new_length = math.ceil(needed)
        notes.append(f"Wave length raised from {wave_minutes} to {new_length} minutes so the largest sector fits through one exit.")
        wave_minutes = new_length

    capacity = {x: exit_by_id[x]["flow_per_min"] * wave_minutes for x in exit_by_id}
    load = []  # load[w][exit_id] = people already assigned in wave w
    assignment = {}  # sector id -> (wave index, exit id)

    for s, options in sorted(placeable, key=lambda item: (-item[0]["occupancy"], str(item[0]["id"]))):
        w = 0
        while s["id"] not in assignment:
            if w == len(load):
                load.append({x: 0 for x in exit_by_id})
            for x in options:
                if load[w][x] + s["occupancy"] <= capacity[x]:
                    load[w][x] += s["occupancy"]
                    assignment[s["id"]] = (w, x)
                    break
            w += 1  # always terminates: an empty wave fits the sector (wave length checked above)

    waves = []
    for w, exit_load in enumerate(load):
        rows = [
            {"sector": s["id"], "exit": assignment[s["id"]][1], "people": s["occupancy"]}
            for s in sectors
            if s["id"] in assignment and assignment[s["id"]][0] == w
        ]
        waves.append({
            "wave": w + 1,
            "start_minute": w * wave_minutes,
            "assignments": rows,
            "exit_load": {x: n for x, n in exit_load.items() if n},
        })
    if unplaced:
        notes.append("Some sectors have no open exit: tell them to wait for staff.")
    return {"wave_minutes": wave_minutes, "waves": waves, "unplaced": unplaced, "notes": notes}


def instruction_for(plan, current_wave, sector_id):
    """What one sector should do now, given a stored plan and the released wave."""
    if not plan:
        return None
    for item in plan["unplaced"]:
        if item["sector"] == sector_id:
            return {"action": "wait", "exit": None, "wave": None, "minutes": None,
                    "reason": "No safe exit is open for your sector. Stay where you are and follow staff."}
    for wave in plan["waves"]:
        for a in wave["assignments"]:
            if a["sector"] == sector_id:
                if wave["wave"] <= current_wave:
                    return {"action": "go", "exit": a["exit"], "wave": wave["wave"], "minutes": 0, "reason": None}
                minutes = (wave["wave"] - current_wave) * plan["wave_minutes"]
                return {"action": "wait", "exit": a["exit"], "wave": wave["wave"], "minutes": minutes, "reason": None}
    return None
