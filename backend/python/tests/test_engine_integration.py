"""Runs the REAL engine on the bundled video with fake YOLO models (no GPU / weights needed)."""
import json
import sys
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np

from aimot.engine import LANES, Settings, VisionEngine, resolve_source

VIDEO = Path(__file__).resolve().parents[3] / "traffic-system" / "public" / "traffic.mp4"


class Box:
    def __init__(self, cls, xyxy, conf=0.9):
        self.cls, self.xyxy, self.conf = [cls], np.array([xyxy], dtype=float), [conf]


class Result:
    def __init__(self, boxes):
        self.boxes = boxes


class FakeVehicleModel:
    """3 cars drive across the frame, 1 car is parked, 1 pedestrian."""

    def __init__(self):
        self.calls = 0

    def predict(self, frame, **kw):
        self.calls += 1
        h, w = frame.shape[:2]
        x = 0.05 * w + self.calls * 0.004 * w  # slow steady motion, never wraps during the test
        boxes = [Box(2, [x, 0.5 * h, x + 0.1 * w, 0.62 * h]),
                 Box(7, [0.5 * w - x / 2, 0.7 * h, 0.5 * w - x / 2 + 0.12 * w, 0.85 * h]),
                 Box(2, [0.1 * w, 0.2 * h, 0.2 * w, 0.3 * h]),            # parked -> queued
                 Box(0, [0.8 * w, 0.8 * h, 0.82 * w, 0.9 * h])]            # pedestrian
        assert kw.get("classes"), "engine must restrict classes"
        return [Result(boxes)]


class FakeAmbulanceModel:
    names = {0: "ambulance"}

    def __init__(self, appear_after=3):
        self.calls, self.after = 0, appear_after

    def predict(self, frame, **kw):
        self.calls += 1
        h, w = frame.shape[:2]
        if self.calls > self.after:
            return [Result([Box(0, [0.3 * w, 0.3 * h, 0.5 * w, 0.5 * h], 0.8)])]
        return [Result([])]


class Capture(BaseHTTPRequestHandler):
    posts = []

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        Capture.posts.append((dict(self.headers), json.loads(body)))
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"{}")

    def log_message(self, *a):
        pass


@unittest.skipUnless(VIDEO.exists(), "sample video missing")
class EngineTests(unittest.TestCase):
    def test_end_to_end(self):
        srv = HTTPServer(("127.0.0.1", 0), Capture)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        env = {"NODE_URL": f"http://127.0.0.1:{srv.server_port}/detections", "VISION_API_KEY": "k", "INFER_FPS": "10",
               "SYNC_INTERVAL": "0.3", "AMBULANCE_CONFIRM_HITS": "3", "AMBULANCE_CONFIDENCE": "0.4"}
        eng = VisionEngine(Settings(env), FakeVehicleModel(), FakeAmbulanceModel(), sources={l: str(VIDEO) for l in LANES})
        eng.start()
        try:
            time.sleep(6)
            st = eng.state()
            n = st["north"]
            self.assertEqual(n["camera"], "online")
            self.assertEqual(n["vehicles"], 3)
            self.assertEqual(n["pedestrians"], 1)
            self.assertGreaterEqual(n["queue"], 1, "parked car should count as queued")
            self.assertEqual(n["cumulativeVehicles"], 3, "unique vehicles counted once")
            self.assertEqual(n["classCounts"].get("Truck"), 1)
            self.assertTrue(n["ambulance"], "ambulance should be confirmed after consecutive hits")
            self.assertEqual(n["ambulanceBoxes"][0]["class"], "Ambulance")
            ids = {t["id"] for t in n["trackedVehicles"]}
            self.assertLessEqual(max(ids), 6, f"track IDs should stay stable, got {ids}")
            self.assertIn(st["visibility"], ("good", "reduced", "poor"))
            self.assertEqual(st["ambulanceDetector"], "custom_model_ready")
            jpg, seq = eng.jpeg("east")
            self.assertTrue(jpg[:2] == b"\xff\xd8" and seq > 3)
            self.assertIn('aimot_camera_online{lane="north"} 1', eng.metrics_text())
            self.assertTrue(Capture.posts, "state must be pushed to the controller")
            headers, body = Capture.posts[-1]
            self.assertEqual(headers.get("x-vision-key"), "k")
            self.assertTrue(set(LANES) <= set(body))
            self.assertGreater(eng.health()["nodeSync"]["ok"], 2)
        finally:
            eng.stop()
            srv.shutdown()

    def test_unavailable_camera_is_reported_not_fatal(self):
        eng = VisionEngine(Settings({"NODE_URL": "http://127.0.0.1:9/x"}), FakeVehicleModel(), None,
                           sources={l: "/definitely/missing.mp4" for l in LANES})
        eng.start()
        try:
            time.sleep(1.5)
            self.assertEqual(eng.state()["north"]["camera"], "unavailable")
            self.assertEqual(eng.state()["ambulanceDetector"], "not_configured")
            self.assertEqual(eng.health()["lanes"]["south"], "unavailable")
        finally:
            eng.stop()

    def test_source_resolution(self):
        self.assertEqual(resolve_source({"NORTH_VIDEO": "0"}, "north"), 0)
        self.assertEqual(resolve_source({"NORTH_VIDEO": "rtsp://cam/1"}, "north"), "rtsp://cam/1")
        self.assertTrue(resolve_source({}, "north").endswith("traffic.mp4"))
        self.assertTrue(Path(resolve_source({"NORTH_VIDEO": "traffic.mp4"}, "north")).exists())


if __name__ == "__main__":
    unittest.main()
