"""Vision engine (framework-free so it can be unit/integration tested).

Per approach (north/east/south/west) a worker thread:
  * reads a video file or live stream (files are played in real time and loop),
  * runs YOLO at INFER_FPS (frames in between are skipped, never queued),
  * tracks vehicles, estimates queue length and speed, counts unique vehicles,
  * confirms ambulances over several consecutive detections,
  * renders an annotated JPEG used by the dashboard's live MJPEG stream.
A sync thread posts the combined state to the Node controller every second.
"""
from __future__ import annotations

import logging
import os
import threading
import time
from collections import Counter, deque
from pathlib import Path

import cv2
import numpy as np
import requests

from .feeds import (NETWORK_PREFIXES, FeedError, FeedStore, list_demo_videos, mask_source, open_capture, parse_request, probe_source,
                    source_kind)
from .lanes import in_roi, load_lane_config
from .scene import combine, estimate_scene, weather_label
from .tracker import VehicleTracker

log = logging.getLogger("aimot-vision")
LANES = ["north", "east", "south", "west"]
ROOT = Path(__file__).resolve().parents[3]
VEHICLE_CLASSES = {2: "Car", 3: "Motorcycle", 5: "Bus", 7: "Truck"}
PEDESTRIAN_CLASS = 0


def _f(env, key, default):
    try:
        return float(env.get(key, default))
    except (TypeError, ValueError):
        return float(default)


class Settings:
    def __init__(self, env=None):
        e = env if env is not None else os.environ
        self.env = e
        self.vehicle_model_path = e.get("VEHICLE_MODEL_PATH", "").strip()
        self.ambulance_model_path = e.get("AMBULANCE_MODEL_PATH", "").strip()
        self.node_url = e.get("NODE_URL", "http://127.0.0.1:5001/detections")
        self.vision_key = e.get("VISION_API_KEY", "").strip()
        self.vehicle_conf = _f(e, "VEHICLE_CONFIDENCE", 0.30)
        self.amb_conf = _f(e, "AMBULANCE_CONFIDENCE", 0.45)
        self.amb_hits = max(1, int(_f(e, "AMBULANCE_CONFIRM_HITS", 3)))
        self.amb_clear = max(1, int(_f(e, "AMBULANCE_CLEAR_MISSES", 8)))
        self.amb_min_area = _f(e, "AMBULANCE_MIN_AREA_FRAC", 0.001)
        self.amb_names = {x.strip().lower().replace("-", " ").replace("_", " ")
                          for x in e.get("AMBULANCE_CLASS_NAMES", "ambulance,emergency vehicle").split(",") if x.strip()}
        self.infer_fps = max(0.5, _f(e, "INFER_FPS", 5))
        self.imgsz = int(_f(e, "YOLO_IMGSZ", 640))
        self.stream_width = int(_f(e, "STREAM_WIDTH", 640))
        self.jpeg_quality = int(_f(e, "JPEG_QUALITY", 70))
        self.sync_interval = _f(e, "SYNC_INTERVAL", 1.0)
        self.lanes_config = e.get("LANES_CONFIG", "").strip()
        self.scene_every = _f(e, "SCENE_EVERY_S", 5)
        self.scene_kwargs = {"low_contrast": _f(e, "SCENE_LOW_CONTRAST", 28), "low_sharp": _f(e, "SCENE_LOW_SHARPNESS", 400)}
        self.simulation = e.get("SIMULATION_MODE", "true").lower() == "true"
        self.feeds_file = e.get("FEEDS_FILE", "").strip() or str(ROOT / "backend" / "python" / "data" / "feeds.json")
        self.videos_dir = e.get("VIDEOS_DIR", "").strip() or str(ROOT / "backend" / "python" / "videos")
        self.allow_private_feeds = e.get("ALLOW_PRIVATE_FEEDS", "true").lower() != "false"
        self.allow_device_feeds = e.get("ALLOW_DEVICE_FEEDS", "true").lower() != "false"


def resolve_path(value, default=None):
    """Relative paths are tried against the CWD, then the project root, then backend/python."""
    if not value:
        return default
    p = Path(value).expanduser()
    if p.is_absolute() and p.exists():
        return p
    for base in (Path.cwd(), ROOT, ROOT / "backend" / "python"):
        if (base / p).exists():
            return (base / p).resolve()
    return p


def resolve_source(env, lane):
    value = env.get(f"{lane.upper()}_VIDEO", "").strip()
    if value.isdigit():
        return int(value)  # OpenCV camera index
    if value.lower().startswith(NETWORK_PREFIXES):
        return value
    p = resolve_path(value) if value else None
    if p and Path(p).exists():
        return str(p)
    for cand in (ROOT / "traffic.mp4", ROOT / "traffic-system" / "public" / "traffic.mp4"):
        if cand.exists():
            return str(cand)
    return str(p or ROOT / "traffic-system" / "public" / "traffic.mp4")


def is_network(source):
    return isinstance(source, int) or (isinstance(source, str) and source.lower().startswith(NETWORK_PREFIXES))


def _norm(name):
    return str(name).lower().replace("-", " ").replace("_", " ")


class Detector:
    """Wraps the COCO vehicle model and the optional custom ambulance model."""

    def __init__(self, vehicle_model, ambulance_model, settings):
        self.vm, self.am, self.s = vehicle_model, ambulance_model, settings
        self.lock = threading.Lock()  # the models are shared by all lane threads

    def run(self, frame):
        h, w = frame.shape[:2]
        vehicles, peds, amb = [], 0, []
        if self.vm is not None:
            with self.lock:
                results = self.vm.predict(frame, conf=self.s.vehicle_conf, imgsz=self.s.imgsz,
                                          classes=[PEDESTRIAN_CLASS, *VEHICLE_CLASSES], verbose=False)
            for r in results:
                for b in r.boxes:
                    cls = int(b.cls[0])
                    box = tuple(float(v) for v in b.xyxy[0].tolist())
                    if cls == PEDESTRIAN_CLASS:
                        peds += 1
                    elif cls in VEHICLE_CLASSES:
                        vehicles.append({"box": box, "cls": VEHICLE_CLASSES[cls], "conf": float(b.conf[0])})
        if self.am is not None:
            with self.lock:
                results = self.am.predict(frame, conf=self.s.amb_conf, imgsz=self.s.imgsz, verbose=False)
            names = self.am.names
            for r in results:
                for b in r.boxes:
                    cls = int(b.cls[0])
                    label = _norm(names.get(cls, cls) if isinstance(names, dict) else names[cls])
                    if label not in self.s.amb_names:
                        continue
                    box = tuple(float(v) for v in b.xyxy[0].tolist())
                    if (box[2] - box[0]) * (box[3] - box[1]) < self.s.amb_min_area * w * h:
                        continue  # too small to be reliable (distant blob)
                    amb.append({"box": box, "cls": "Ambulance", "conf": float(b.conf[0])})
        return vehicles, peds, amb


class LaneWorker(threading.Thread):
    def __init__(self, lane, source, detector, settings, roi, stop):
        super().__init__(daemon=True, name=f"camera-{lane}")
        self.lane, self.source, self.det, self.s, self.roi, self.stop_evt = lane, source, detector, settings, roi, stop
        self.tracker = VehicleTracker()
        self.lock = threading.Lock()
        self.reopen = threading.Event()  # set when the feed source is changed
        self.hits = self.misses = 0
        self.jpeg = None
        self.jpeg_seq = 0
        self.scene_hist = deque(maxlen=5)
        self.last_scene_at = 0.0
        self.infer_ms = 0.0
        self.errors = 0
        self.frames = 0
        self.state = {"vehicles": 0, "pedestrians": 0, "queue": 0, "avgSpeed": 0.0, "ambulance": False, "confidence": 0.0,
                      "boxes": [], "ambulanceBoxes": [], "trackedVehicles": [], "classCounts": {}, "cumulativeVehicles": 0,
                      "camera": "starting", "fps": 0.0, "lastFrameAt": 0, "inferMs": 0.0}

    def _set(self, **kw):
        with self.lock:
            self.state.update(kw)

    def snapshot(self):
        with self.lock:
            return dict(self.state)

    def scene(self):
        with self.lock:
            if not self.scene_hist:
                return None
            return {"lighting": Counter(x[0] for x in self.scene_hist).most_common(1)[0][0],
                    "visibility": Counter(x[1] for x in self.scene_hist).most_common(1)[0][0]}

    # ------------------------------------------------------------------ loop
    def set_source(self, source):
        """Hot-swap the camera feed. The worker re-opens the new source and starts from a clean slate."""
        with self.lock:
            self.source = source
        self._set(camera="switching")
        self.reopen.set()

    def _sleep(self, seconds):
        """Interruptible sleep: wakes immediately on stop or on a source change."""
        end = time.time() + seconds
        while time.time() < end and not self.stop_evt.is_set() and not self.reopen.is_set():
            time.sleep(0.1)

    def _reset_analysis(self):
        self.tracker = VehicleTracker()
        self.hits = self.misses = 0
        with self.lock:
            self.scene_hist.clear()
            self.state.update({"vehicles": 0, "pedestrians": 0, "queue": 0, "avgSpeed": 0.0, "ambulance": False, "confidence": 0.0,
                               "boxes": [], "ambulanceBoxes": [], "trackedVehicles": [], "classCounts": {}, "cumulativeVehicles": 0})

    def run(self):
        backoff = 1.0
        while not self.stop_evt.is_set():
            with self.lock:
                source = self.source
            if self.reopen.is_set():
                self.reopen.clear()
                self._reset_analysis()
            cap = open_capture(source)
            if not cap.isOpened():
                self._set(camera="unavailable")
                log.error("%s camera cannot open: %s (retry in %.0fs)", self.lane, mask_source(source), backoff)
                self._sleep(backoff)
                backoff = 1.0 if self.reopen.is_set() else min(30.0, backoff * 2)
                continue
            backoff = 1.0
            fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
            if fps < 1 or fps > 240:
                fps = 25.0
            net = is_network(source)
            log.info("%s camera opened (%.1f fps, %s): %s", self.lane, fps, "stream" if net else "file", mask_source(source))
            self._set(camera="online", fps=round(float(fps), 1))
            self._read_loop(cap, fps, net)
            cap.release()
            if net and not self.stop_evt.is_set() and not self.reopen.is_set():
                self._set(camera="reconnecting")
                self._sleep(2)

    def _read_loop(self, cap, fps, net):
        interval = 1.0 / self.s.infer_fps
        t0, idx, next_infer = time.time(), 0, 0.0
        while not self.stop_evt.is_set() and not self.reopen.is_set():
            now = time.time()
            if net:
                # Always drain the stream so we never process stale buffered frames.
                if not cap.grab():
                    log.warning("%s stream stalled; reconnecting", self.lane)
                    self._set(camera="reconnecting")
                    return
                if now < next_infer:
                    continue
                ok, frame = cap.retrieve()
            else:
                # Files play in real time: decode up to the frame that is "on screen" now.
                if now < next_infer:
                    self.stop_evt.wait(min(0.01, next_infer - now))
                    continue
                target = int((now - t0) * fps)
                if idx > target:
                    self.stop_evt.wait(0.005)
                    continue
                if target - idx > fps * 3:  # fell far behind (slow CPU): jump ahead instead of replaying
                    cap.set(cv2.CAP_PROP_POS_FRAMES, target)
                    idx = target
                ok = True
                while idx <= target:
                    ok = cap.grab()
                    idx += 1
                    if not ok:
                        break
                frame = None
                if ok:
                    ok, frame = cap.retrieve()
                if not ok:
                    cap.set(cv2.CAP_PROP_POS_FRAMES, 0)  # end of file: loop
                    t0, idx = time.time(), 0
                    continue
            if not ok:
                self._set(camera="reconnecting")
                return
            next_infer = time.time() + interval
            try:
                self._process(frame, time.time())
                self._set(camera="online")
            except Exception:
                self.errors += 1
                log.exception("Inference failed for %s", self.lane)
                self._set(camera="inference_error")
                self.stop_evt.wait(0.5)

    # --------------------------------------------------------------- process
    def _process(self, frame, ts):
        h, w = frame.shape[:2]
        t_start = time.time()
        vehicles, peds, amb = self.det.run(frame)
        vehicles = [d for d in vehicles if in_roi(((d["box"][0] + d["box"][2]) / 2, d["box"][3]), (w, h), self.roi)]
        tracked = self.tracker.update(vehicles, ts)

        boxes, tracked_out, stationary, speeds, classes = [], [], 0, [], Counter()
        for t, d in tracked:
            still = self.tracker.is_stationary(t, ts)
            stationary += 1 if still else 0
            if self.tracker.is_confirmed(t) and not still:
                speeds.append(t.speed_bl)
            classes[d["cls"]] += 1
            x1, y1, x2, y2 = d["box"]
            boxes.append({"x1": round(x1 / w * 100, 2), "y1": round(y1 / h * 100, 2), "x2": round(x2 / w * 100, 2),
                          "y2": round(y2 / h * 100, 2), "class": d["cls"], "confidence": round(d["conf"], 3),
                          "trackId": t.id, "stationary": still})
            tracked_out.append({"id": t.id, "class": d["cls"], "confidence": round(d["conf"], 3), "stationary": still,
                                "speed": round(t.speed_bl, 2)})

        amb_boxes, amb_conf = [], 0.0
        for d in amb:
            x1, y1, x2, y2 = d["box"]
            amb_conf = max(amb_conf, d["conf"])
            amb_boxes.append({"x1": round(x1 / w * 100, 2), "y1": round(y1 / h * 100, 2), "x2": round(x2 / w * 100, 2),
                              "y2": round(y2 / h * 100, 2), "class": "Ambulance", "confidence": round(d["conf"], 3)})
        if amb_boxes:
            self.hits += 1
            self.misses = 0
        else:
            self.misses += 1
            if self.misses >= self.s.amb_clear:
                self.hits = 0
        confirmed = self.hits >= self.s.amb_hits and self.misses < self.s.amb_clear

        if ts - self.last_scene_at >= self.s.scene_every:
            self.last_scene_at = ts
            sc = estimate_scene(frame, **self.s.scene_kwargs)
            with self.lock:
                self.scene_hist.append((sc["lighting"], sc["visibility"]))

        took_ms = (time.time() - t_start) * 1000
        self.infer_ms = took_ms if not self.infer_ms else 0.8 * self.infer_ms + 0.2 * took_ms
        self.frames += 1
        jpeg = self._render(frame, boxes, amb_boxes if confirmed else [], len(boxes), stationary)
        with self.lock:
            self.state.update({
                "vehicles": len(boxes), "pedestrians": peds, "queue": stationary,
                "avgSpeed": round(sum(speeds) / len(speeds), 2) if speeds else 0.0,
                "cumulativeVehicles": self.tracker.cumulative, "trackedVehicles": tracked_out, "classCounts": dict(classes),
                "ambulance": confirmed, "confidence": round(amb_conf, 3) if confirmed else 0.0,
                "boxes": boxes, "ambulanceBoxes": amb_boxes if confirmed else [],
                "lastFrameAt": int(time.time() * 1000), "inferMs": round(self.infer_ms, 1),
            })
            if jpeg is not None:
                self.jpeg = jpeg
                self.jpeg_seq += 1

    def _render(self, frame, boxes, amb_boxes, count, queue):
        try:
            h, w = frame.shape[:2]
            scale = min(1.0, self.s.stream_width / w)
            img = cv2.resize(frame, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA) if scale < 1 else frame.copy()
            ih, iw = img.shape[:2]
            if self.roi:
                pts = [(int(x * iw), int(y * ih)) for x, y in self.roi]
                cv2.polylines(img, [np.array(pts, dtype="int32")], True, (230, 217, 85), 1)
            for b in boxes:
                col = (80, 160, 255) if b["stationary"] else (160, 224, 76)
                p1, p2 = (int(b["x1"] / 100 * iw), int(b["y1"] / 100 * ih)), (int(b["x2"] / 100 * iw), int(b["y2"] / 100 * ih))
                cv2.rectangle(img, p1, p2, col, 2)
                cv2.putText(img, f"{b['class']} #{b['trackId']}", (p1[0], max(12, p1[1] - 4)), cv2.FONT_HERSHEY_SIMPLEX, 0.45, col, 1, cv2.LINE_AA)
            for b in amb_boxes:
                p1, p2 = (int(b["x1"] / 100 * iw), int(b["y1"] / 100 * ih)), (int(b["x2"] / 100 * iw), int(b["y2"] / 100 * ih))
                cv2.rectangle(img, p1, p2, (123, 102, 255), 3)
                cv2.putText(img, f"AMBULANCE {int(b['confidence'] * 100)}%", (p1[0], max(14, p1[1] - 6)), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (123, 102, 255), 2, cv2.LINE_AA)
            cv2.putText(img, f"{self.lane.upper()}  vehicles {count}  queued {queue}", (8, ih - 10), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1, cv2.LINE_AA)
            ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, self.s.jpeg_quality])
            return buf.tobytes() if ok else None
        except Exception:
            log.exception("Render failed for %s", self.lane)
            return None


class VisionEngine:
    def __init__(self, settings, vehicle_model, ambulance_model, sources=None):
        self.s = settings
        self.stop_evt = threading.Event()
        self.detector = Detector(vehicle_model, ambulance_model, settings)
        self.vehicle_ready = vehicle_model is not None
        self.ambulance_ready = ambulance_model is not None
        roi_cfg = load_lane_config(resolve_path(settings.lanes_config) if settings.lanes_config else ROOT / "backend" / "python" / "lanes.json")
        self.defaults = {l: resolve_source(settings.env, l) for l in LANES}
        self.feed_store = FeedStore(settings.feeds_file)
        if sources is None:  # explicit `sources` (tests) bypass saved choices
            sources = {**self.defaults, **self.feed_store.load()}
        self.workers = {l: LaneWorker(l, sources[l], self.detector, settings, (roi_cfg.get(l) or {}).get("roi"), self.stop_evt) for l in LANES}
        self.sync_ok = 0
        self.sync_fail = 0
        self._last_warn = 0.0
        self._threads = []

    def start(self):
        for w in self.workers.values():
            w.start()
        t = threading.Thread(target=self._sync_loop, daemon=True, name="node-sync")
        t.start()
        self._threads.append(t)

    def stop(self):
        self.stop_evt.set()
        for t in [*self.workers.values(), *self._threads]:
            if t.is_alive():
                t.join(timeout=3)

    def state(self):
        lanes = {l: w.snapshot() for l, w in self.workers.items()}
        sc = combine([w.scene() for w in self.workers.values()])
        return {**lanes, "weather": weather_label(sc), "visibility": sc["visibility"], "lighting": sc["lighting"],
                "timestamp": int(time.time() * 1000), "engine": "online" if self.vehicle_ready else "model_unavailable",
                "ambulanceDetector": "custom_model_ready" if self.ambulance_ready else "not_configured",
                "simulation": self.s.simulation}

    # ------------------------------------------------------------ feed admin
    def demo_videos(self):
        bundled = next((c for c in (ROOT / "traffic.mp4", ROOT / "traffic-system" / "public" / "traffic.mp4") if c.exists()), None)
        return list_demo_videos(Path(self.s.videos_dir), bundled)

    def _parse_feed(self, lane, kind, value):
        if lane not in self.workers:
            raise FeedError("Unknown approach.")
        return parse_request(kind, value, demo_videos=self.demo_videos(),
                             allow_private=self.s.allow_private_feeds, allow_devices=self.s.allow_device_feeds)

    def feeds_info(self):
        lanes = []
        for lane, w in self.workers.items():
            with w.lock:
                src = w.source
            lanes.append({"lane": lane, "type": source_kind(src), "display": mask_source(src),
                          "isDefault": src == self.defaults[lane], "camera": w.snapshot()["camera"]})
        return {"lanes": lanes, "demoVideos": sorted(self.demo_videos()), "allowDevices": self.s.allow_device_feeds,
                "allowPrivate": self.s.allow_private_feeds}

    def test_feed(self, lane, kind, value):
        return probe_source(self._parse_feed(lane, kind, value))

    def set_feed(self, lane, kind, value):
        source = self._parse_feed(lane, kind, value)
        self.workers[lane].set_source(source)
        self.feed_store.set(lane, source)
        log.warning("Feed for %s changed to %s", lane, mask_source(source))
        return next(x for x in self.feeds_info()["lanes"] if x["lane"] == lane)

    def reset_feed(self, lane):
        if lane not in self.workers:
            raise FeedError("Unknown approach.")
        self.workers[lane].set_source(self.defaults[lane])
        self.feed_store.delete(lane)
        log.warning("Feed for %s reset to default (%s)", lane, mask_source(self.defaults[lane]))
        return next(x for x in self.feeds_info()["lanes"] if x["lane"] == lane)

    def jpeg(self, lane):
        w = self.workers[lane]
        with w.lock:
            return w.jpeg, w.jpeg_seq

    def health(self):
        return {"status": "ok", "engine": "online" if self.vehicle_ready else "model_unavailable",
                "ambulanceDetector": "custom_model_ready" if self.ambulance_ready else "not_configured",
                "ambulanceDetectionReady": self.ambulance_ready,
                "ambulanceModelPath": self.s.ambulance_model_path if self.ambulance_ready else None,
                "ambulanceClassNames": sorted(self.s.amb_names),
                "tracking": "iou_centroid_velocity", "pedestrianDetection": "COCO person class",
                "lanes": {l: w.snapshot()["camera"] for l, w in self.workers.items()},
                "nodeSync": {"ok": self.sync_ok, "failed": self.sync_fail}}

    def metrics_text(self):
        out = ["# HELP aimot_camera_online 1 when the camera is online", "# TYPE aimot_camera_online gauge"]
        for l, w in self.workers.items():
            s = w.snapshot()
            out.append(f'aimot_camera_online{{lane="{l}"}} {1 if s["camera"] == "online" else 0}')
        for name, key in (("aimot_infer_ms", "inferMs"), ("aimot_vehicles", "vehicles"), ("aimot_queue", "queue")):
            out.append(f"# TYPE {name} gauge")
            out += [f'{name}{{lane="{l}"}} {w.snapshot()[key]}' for l, w in self.workers.items()]
        out.append("# TYPE aimot_frames_total counter")
        out += [f'aimot_frames_total{{lane="{l}"}} {w.frames}' for l, w in self.workers.items()]
        out.append("# TYPE aimot_inference_errors_total counter")
        out += [f'aimot_inference_errors_total{{lane="{l}"}} {w.errors}' for l, w in self.workers.items()]
        out += ["# TYPE aimot_node_sync_total counter", f'aimot_node_sync_total{{result="ok"}} {self.sync_ok}',
                f'aimot_node_sync_total{{result="failed"}} {self.sync_fail}']
        return "\n".join(out) + "\n"

    def _sync_loop(self):
        session = requests.Session()
        if self.s.vision_key:
            session.headers.update({"x-vision-key": self.s.vision_key})
        while not self.stop_evt.is_set():
            try:
                session.post(self.s.node_url, json=self.state(), timeout=2).raise_for_status()
                self.sync_ok += 1
            except requests.RequestException as exc:
                self.sync_fail += 1
                if time.time() - self._last_warn > 30:  # don't spam the log every second
                    self._last_warn = time.time()
                    log.warning("Node sync failed (%d failures so far): %s", self.sync_fail, exc)
            self.stop_evt.wait(self.s.sync_interval)
