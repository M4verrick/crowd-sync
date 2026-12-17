"""SIMULATED crowd dispersal, for demos and for comparing strategies.

Nothing here is real data. It is a deliberately simple agent model:
- Each simulated attendee starts at a random point in their sector.
- When released (plus a random reaction delay of 0-30 s) they walk in a straight
  line to their exit at 1.0-1.4 m/s. No collisions, no stairs, no obstacles.
- At the exit they join a first-in-first-out queue. The exit lets out
  `flow_per_min / 60` people per second.
- "Queue" = people standing at an exit waiting to pass. A long queue is the
  crowding risk the planner tries to avoid.

Two strategies:
- "all_at_once": everyone leaves at t=0 through their nearest open exit.
- "planner": sectors leave in the waves and exits chosen by plan_dispersal.
"""

import math
import random

from .planner import plan_dispersal

MAX_SECONDS = 3600


def simulate(venue, occupancy, strategy, wave_minutes=5, seed=1, frame_every=5):
    """Run one simulation. occupancy: {sector id: people}. Returns metrics and frames."""
    if strategy not in ("all_at_once", "planner"):
        raise ValueError("strategy must be 'all_at_once' or 'planner'")
    rng = random.Random(seed)
    exits = {e["id"]: e for e in venue["exits"]}
    open_exits = {x for x, e in exits.items() if e["open"] and e["flow_per_min"] > 0}

    route = {}  # sector id -> (exit id, release second); sectors without a route stay put
    plan = None
    if strategy == "planner":
        plan = plan_dispersal(
            [{"id": s["id"], "occupancy": occupancy.get(s["id"], 0), "exits": s["exits"]} for s in venue["sectors"]],
            venue["exits"],
            wave_minutes,
        )
        for wave in plan["waves"]:
            for a in wave["assignments"]:
                route[a["sector"]] = (a["exit"], wave["start_minute"] * 60)
    else:
        for s in venue["sectors"]:
            usable = [x for x in s["exits"] if x in open_exits]
            if usable:
                route[s["id"]] = (usable[0], 0)

    agents = []
    for s in venue["sectors"]:
        exit_id, release = route.get(s["id"], (None, None))
        for _ in range(occupancy.get(s["id"], 0)):
            agents.append({
                "x": rng.uniform(s["x"], s["x"] + s["w"]),
                "y": rng.uniform(s["y"], s["y"] + s["h"]),
                "exit": exit_id,
                "start": None if exit_id is None else release + rng.uniform(0, 30),
                "speed": rng.uniform(1.0, 1.4),
                "state": "waiting",
            })

    queues = {x: [] for x in exits}
    credit = {x: 0.0 for x in exits}
    peak_queue = {x: 0 for x in exits}
    frames = []
    t = 0
    clear_seconds = None
    mid_x, mid_y = venue["width"] / 2, venue["height"] / 2

    while t <= MAX_SECONDS:
        for a in agents:
            if a["state"] == "waiting" and a["start"] is not None and t >= a["start"]:
                a["state"] = "walking"
            if a["state"] == "walking":
                e = exits[a["exit"]]
                dx, dy = e["x"] - a["x"], e["y"] - a["y"]
                dist = math.hypot(dx, dy)
                if dist <= a["speed"]:
                    a["x"], a["y"], a["state"] = e["x"], e["y"], "queued"
                    queues[a["exit"]].append(a)
                else:
                    a["x"] += dx / dist * a["speed"]
                    a["y"] += dy / dist * a["speed"]
        for x, q in queues.items():
            credit[x] += exits[x]["flow_per_min"] / 60 if x in open_exits else 0
            while credit[x] >= 1 and q:
                q.pop(0)["state"] = "out"
                credit[x] -= 1
            if not q:
                credit[x] = min(credit[x], 1.0)  # an idle exit cannot bank capacity
            peak_queue[x] = max(peak_queue[x], len(q))

        if t % frame_every == 0:
            frames.append(_frame(t, agents, queues, exits, venue, mid_x, mid_y))
        movable_left = any(a["state"] != "out" and a["exit"] is not None for a in agents)
        if not movable_left:
            clear_seconds = t
            if t % frame_every:
                frames.append(_frame(t, agents, queues, exits, venue, mid_x, mid_y))
            break
        t += 1

    stranded = sum(1 for a in agents if a["exit"] is None)
    return {
        "simulated": True,
        "strategy": strategy,
        "people": len(agents),
        "clear_seconds": clear_seconds,
        "stranded": stranded,
        "peak_queue": peak_queue,
        "peak_queue_max": max(peak_queue.values(), default=0),
        "plan": plan,
        "frames": frames,
    }


def _frame(t, agents, queues, exits, venue, mid_x, mid_y):
    """Snapshot positions. Queued people are drawn packed behind their exit, 8 per row."""
    points = []
    for a in agents:
        if a["state"] in ("waiting", "walking"):
            points.append([round(a["x"], 1), round(a["y"], 1)])
    for x, q in queues.items():
        e = exits[x]
        nx, ny = mid_x - e["x"], mid_y - e["y"]
        n = math.hypot(nx, ny) or 1
        nx, ny = nx / n, ny / n  # points into the venue
        for i in range(len(q)):
            row, col = divmod(i, 8)
            depth, side = 0.6 * (row + 1), 0.6 * (col - 3.5)
            points.append([round(e["x"] + nx * depth - ny * side, 1), round(e["y"] + ny * depth + nx * side, 1)])
    counts = {}
    for s in venue["sectors"]:
        counts[s["id"]] = sum(
            1 for a in agents
            if a["state"] in ("waiting", "walking")
            and s["x"] <= a["x"] <= s["x"] + s["w"] and s["y"] <= a["y"] <= s["y"] + s["h"]
        )
    return {"t": t, "points": points, "sector_counts": counts, "queues": {x: len(q) for x, q in queues.items()}}


def compare(venue, occupancy, wave_minutes=5, seed=1):
    """Run both strategies on the same crowd and return their headline metrics."""
    rows = []
    for strategy in ("all_at_once", "planner"):
        r = simulate(venue, occupancy, strategy, wave_minutes, seed)
        rows.append({k: r[k] for k in ("strategy", "people", "clear_seconds", "stranded", "peak_queue_max", "peak_queue")})
    return rows



if __name__ == "__main__":
    # python -m app.simulation  -> prints the measured comparison used in the README
    from .seed import DEMO_VENUE

    full = {s["id"]: s["capacity"] for s in DEMO_VENUE["sectors"]}
    print("SIMULATED, demo venue at full capacity, seed 1")
    print(f"{'wave min':>8} {'strategy':>12} {'people':>6} {'clear s':>7} {'peak queue':>10}")
    for minutes in (3, 5, 8):
        for r in compare(DEMO_VENUE, full, wave_minutes=minutes, seed=1):
            print(f"{minutes:>8} {r['strategy']:>12} {r['people']:>6} {r['clear_seconds']:>7} {r['peak_queue_max']:>10}")
