"""Distance and transport estimation helpers."""
from __future__ import annotations

from math import asin, cos, radians, sin, sqrt


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0088
    p1, p2 = radians(lat1), radians(lat2)
    dphi = p2 - p1
    dlmb = radians(lon2 - lon1)
    a = sin(dphi / 2) ** 2 + cos(p1) * cos(p2) * sin(dlmb / 2) ** 2
    return 2 * r * asin(sqrt(a))


def estimate_road(lat1: float, lon1: float, lat2: float, lon2: float,
                  road_factor: float, speed_kmph: float, handling_hours: float = 1.0) -> tuple[float, float]:
    """Return (estimated road km, estimated door-to-door hours).

    Straight-line distance is multiplied by a road-circuity factor. This is an
    *estimate* for ranking/feasibility, not a routing-engine result.
    """
    km = haversine_km(lat1, lon1, lat2, lon2) * road_factor
    hours = km / max(speed_kmph, 1.0) + handling_hours
    return round(km, 1), round(hours, 1)
