"""Per-approach region of interest (ROI) so only vehicles on the controlled approach are counted."""
from __future__ import annotations

import json
from pathlib import Path


def point_in_polygon(x: float, y: float, poly) -> bool:
    """Ray casting. `poly` is a list of (x, y)."""
    inside = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-12) + xi:
            inside = not inside
        j = i
    return inside


def load_lane_config(path):
    """lanes.json: {"north": {"roi": [[x,y],...]}} with coordinates normalised 0..1. Invalid entries ignored."""
    cfg = {}
    try:
        p = Path(path)
        if not p.is_file():
            return cfg
        raw = json.loads(p.read_text())
        for lane, v in raw.items():
            if lane not in {"north", "east", "south", "west"} or not isinstance(v, dict):
                continue  # ignores "_comment" keys and malformed entries
            roi = v.get("roi")
            if (isinstance(roi, list) and len(roi) >= 3
                    and all(isinstance(pt, (list, tuple)) and len(pt) == 2 and all(isinstance(c, (int, float)) and 0 <= c <= 1 for c in pt) for pt in roi)):
                cfg[lane] = {"roi": [tuple(pt) for pt in roi]}
    except Exception:  # corrupt file must never stop the service
        return {}
    return cfg


def in_roi(foot_xy, size, roi) -> bool:
    if not roi:
        return True
    w, h = size
    return point_in_polygon(foot_xy[0] / w, foot_xy[1] / h, roi)
