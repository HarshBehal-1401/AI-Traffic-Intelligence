"""Multi-object tracker (IoU + predicted-centroid association, constant-velocity prediction).

Pure Python, no heavy dependencies, so it is unit-testable and cheap. It estimates
per-vehicle speed in *vehicle-heights per second*, which is roughly camera-independent,
and flags vehicles as stationary. That gives real queue-length and flow metrics.

For multi-km deployments use a full tracker (ByteTrack/BoT-SORT) - see docs/ARCHITECTURE.md.
"""
from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass, field


def iou(a, b) -> float:
    ix1, iy1 = max(a[0], b[0]), max(a[1], b[1])
    ix2, iy2 = min(a[2], b[2]), min(a[3], b[3])
    iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
    inter = iw * ih
    if inter <= 0:
        return 0.0
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


@dataclass
class Track:
    id: int
    cls: str
    box: tuple
    first_ts: float
    last_ts: float
    hits: int = 1
    vx: float = 0.0          # px/s, smoothed
    vy: float = 0.0
    speed_bl: float = 0.0    # body-lengths (box heights) per second, smoothed
    conf: float = 0.0
    counted: bool = False
    history: deque = field(default_factory=lambda: deque(maxlen=12))

    @property
    def cx(self):
        return (self.box[0] + self.box[2]) / 2

    @property
    def cy(self):
        return (self.box[1] + self.box[3]) / 2

    @property
    def height(self):
        return max(1.0, self.box[3] - self.box[1])

    @property
    def foot(self):
        """Bottom-centre of the box - where the vehicle touches the road."""
        return (self.cx, self.box[3])

    def predicted_box(self, ts):
        dt = max(0.0, ts - self.last_ts)
        dx, dy = self.vx * dt, self.vy * dt
        b = self.box
        return (b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy)

    def age(self, ts):
        return ts - self.first_ts


class VehicleTracker:
    def __init__(self, max_age=2.5, iou_min=0.15, dist_ratio=0.9, confirm_hits=3,
                 stationary_speed=0.12, stationary_min_age=1.5, smooth=0.5):
        self.max_age = max_age
        self.iou_min = iou_min
        self.dist_ratio = dist_ratio
        self.confirm_hits = confirm_hits
        self.stationary_speed = stationary_speed
        self.stationary_min_age = stationary_min_age
        self.smooth = smooth
        self.tracks: dict[int, Track] = {}
        self._next_id = 1
        self.cumulative = 0  # unique, confirmed vehicles since start

    def update(self, detections, ts):
        """detections: iterable of dicts {box:(x1,y1,x2,y2), cls:str, conf:float}. Returns [(Track, det)]."""
        dets = list(detections)
        self.tracks = {i: t for i, t in self.tracks.items() if ts - t.last_ts <= self.max_age}

        pairs = []
        for tid, t in self.tracks.items():
            pb = t.predicted_box(ts)
            pcx, pcy = (pb[0] + pb[2]) / 2, (pb[1] + pb[3]) / 2
            limit = max(t.height, t.box[2] - t.box[0]) * self.dist_ratio
            for di, d in enumerate(dets):
                ov = max(iou(pb, d["box"]), iou(t.box, d["box"]))
                dcx, dcy = (d["box"][0] + d["box"][2]) / 2, (d["box"][1] + d["box"][3]) / 2
                dist = math.hypot(dcx - pcx, dcy - pcy)
                if ov >= self.iou_min:
                    pairs.append((1.0 + ov, tid, di))
                elif dist <= limit:
                    pairs.append((1.0 - dist / limit, tid, di))
        pairs.sort(reverse=True)

        used_t, used_d, out = set(), set(), []
        for _, tid, di in pairs:
            if tid in used_t or di in used_d:
                continue
            used_t.add(tid)
            used_d.add(di)
            out.append((self._apply(self.tracks[tid], dets[di], ts), dets[di]))
        for di, d in enumerate(dets):
            if di in used_d:
                continue
            t = Track(id=self._next_id, cls=d["cls"], box=tuple(d["box"]), first_ts=ts, last_ts=ts, conf=d.get("conf", 0.0))
            t.history.append((ts, t.cx, t.cy))
            self._next_id += 1
            self.tracks[t.id] = t
            out.append((t, d))
        for t, _ in out:
            if not t.counted and t.hits >= self.confirm_hits:
                t.counted = True
                self.cumulative += 1
        return out

    def _apply(self, t: Track, d, ts):
        dt = ts - t.last_ts
        old_cx, old_cy = t.cx, t.cy
        t.box = tuple(d["box"])
        t.cls = d["cls"]
        t.conf = d.get("conf", t.conf)
        if dt > 1e-3:
            a = self.smooth
            t.vx = a * ((t.cx - old_cx) / dt) + (1 - a) * t.vx
            t.vy = a * ((t.cy - old_cy) / dt) + (1 - a) * t.vy
            inst = math.hypot(t.cx - old_cx, t.cy - old_cy) / dt / t.height
            t.speed_bl = a * inst + (1 - a) * t.speed_bl
        t.last_ts = ts
        t.hits += 1
        t.history.append((ts, t.cx, t.cy))
        return t

    def is_confirmed(self, t: Track):
        return t.hits >= self.confirm_hits

    def is_stationary(self, t: Track, ts):
        return (self.is_confirmed(t) and t.age(ts) >= self.stationary_min_age
                and t.speed_bl < self.stationary_speed)
