"""Venue geometry: convert GPS to venue metres and find which sector a point is in.

The venue is a flat rectangle measured in metres from its top-left corner
(x grows east, y grows south). Sectors are axis-aligned rectangles; that is a
simplification of real stands, chosen so the point-in-sector test is one line.
"""

import math

METRES_PER_DEG_LAT = 110_540
METRES_PER_DEG_LNG_AT_EQUATOR = 111_320


def to_venue_xy(origin_lat, origin_lng, lat, lng):
    """Equirectangular approximation: accurate to well under a metre across a stadium."""
    x = (lng - origin_lng) * METRES_PER_DEG_LNG_AT_EQUATOR * math.cos(math.radians(origin_lat))
    y = (origin_lat - lat) * METRES_PER_DEG_LAT
    return x, y


def inside_venue(width, height, x, y):
    return 0 <= x <= width and 0 <= y <= height


def sector_at(sectors, x, y):
    """Return the id of the sector containing (x, y), or None."""
    for s in sectors:
        if s["x"] <= x <= s["x"] + s["w"] and s["y"] <= y <= s["y"] + s["h"]:
            return s["id"]
    return None

