import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import numpy as np

from aimot.lanes import in_roi, load_lane_config, point_in_polygon
from aimot.scene import combine, estimate_scene, weather_label
from aimot.tracker import VehicleTracker, iou


def det(x, y, w=60, h=40, cls="Car", conf=0.9):
    return {"box": (x, y, x + w, y + h), "cls": cls, "conf": conf}


class TrackerTests(unittest.TestCase):
    def test_iou(self):
        self.assertAlmostEqual(iou((0, 0, 10, 10), (0, 0, 10, 10)), 1.0)
        self.assertEqual(iou((0, 0, 10, 10), (20, 20, 30, 30)), 0.0)

    def test_stable_ids_for_moving_vehicle_with_frame_gaps(self):
        t = VehicleTracker()
        ids = set()
        for i in range(20):  # 5 inferences/s, car moving 40 px per step
            out = t.update([det(100 + 40 * i, 200)], ts=i * 0.2)
            ids |= {tr.id for tr, _ in out}
        self.assertEqual(len(ids), 1)
        self.assertEqual(t.cumulative, 1)

    def test_two_vehicles_keep_separate_ids_and_count_once(self):
        t = VehicleTracker()
        seen = {}
        for i in range(15):
            out = t.update([det(50 + 10 * i, 100), det(400 - 10 * i, 300, cls="Bus")], ts=i * 0.2)
            for tr, d in out:
                seen.setdefault(d["cls"], set()).add(tr.id)
        self.assertEqual(len(seen["Car"]), 1)
        self.assertEqual(len(seen["Bus"]), 1)
        self.assertEqual(t.cumulative, 2)

    def test_flicker_does_not_inflate_count(self):
        t = VehicleTracker()
        for i in range(30):
            dets = [det(200, 200)] if i % 5 else []  # drops every 5th frame
            t.update(dets, ts=i * 0.2)
        self.assertEqual(t.cumulative, 1)

    def test_track_expires_and_new_id_assigned(self):
        t = VehicleTracker(max_age=1.0)
        for i in range(5):
            t.update([det(100, 100)], ts=i * 0.2)
        t.update([], ts=5.0)
        out = t.update([det(100, 100)], ts=5.2)
        self.assertEqual(out[0][0].id, 2)

    def test_stationary_vs_moving(self):
        t = VehicleTracker()
        for i in range(20):
            out = t.update([det(100, 100), det(100 + 30 * i, 300)], ts=i * 0.2)
        by_y = {round(tr.box[1]): tr for tr, _ in out}
        self.assertTrue(t.is_stationary(by_y[100], 19 * 0.2))
        self.assertFalse(t.is_stationary(by_y[300], 19 * 0.2))
        self.assertGreater(by_y[300].speed_bl, by_y[100].speed_bl)

    def test_new_track_is_not_immediately_stationary(self):
        t = VehicleTracker()
        out = t.update([det(5, 5)], ts=0.0)
        self.assertFalse(t.is_stationary(out[0][0], 0.0))


class LaneTests(unittest.TestCase):
    def test_point_in_polygon(self):
        sq = [(0.2, 0.2), (0.8, 0.2), (0.8, 0.8), (0.2, 0.8)]
        self.assertTrue(point_in_polygon(0.5, 0.5, sq))
        self.assertFalse(point_in_polygon(0.9, 0.5, sq))
        self.assertTrue(in_roi((50, 50), (100, 100), sq))
        self.assertFalse(in_roi((5, 5), (100, 100), sq))
        self.assertTrue(in_roi((5, 5), (100, 100), None))

    def test_shipped_example_file_loads(self):
        cfg = load_lane_config(Path(__file__).resolve().parents[1] / "lanes.example.json")
        self.assertEqual(list(cfg), ["north"])
        self.assertEqual(len(cfg["north"]["roi"]), 4)

    def test_load_lane_config_validates(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d, "lanes.json")
            p.write_text(json.dumps({"north": {"roi": [[0, 0], [1, 0], [1, 1]]}, "east": {"roi": [[0, 0], [2, 0], [1, 1]]},
                                     "south": {"roi": [[0, 0]]}, "west": None}))
            cfg = load_lane_config(p)
            self.assertEqual(list(cfg), ["north"])
            p.write_text("{corrupt")
            self.assertEqual(load_lane_config(p), {})
            self.assertEqual(load_lane_config(Path(d, "none.json")), {})


class SceneTests(unittest.TestCase):
    SAMPLE = Path(__file__).resolve().parents[3] / "traffic-system" / "public" / "traffic.mp4"

    def _real_frame(self):
        import cv2
        cap = cv2.VideoCapture(str(self.SAMPLE))
        ok, frame = cap.read()
        cap.release()
        if not ok:
            self.skipTest("sample video not available")
        return frame

    def test_real_daylight_frame_is_good(self):
        s = estimate_scene(self._real_frame())
        self.assertEqual((s["lighting"], s["visibility"]), ("day", "good"))

    def test_darkened_and_hazed_real_frames(self):
        import cv2
        f = self._real_frame()
        dark = (f * 0.25).astype(np.uint8)
        haze = cv2.addWeighted(f, 0.25, np.full_like(f, 200), 0.75, 0)
        self.assertEqual(estimate_scene(dark)["lighting"], "night")
        self.assertIn(estimate_scene(dark)["visibility"], ("reduced", "poor"))
        self.assertEqual(estimate_scene(haze)["visibility"], "poor")

    def test_blank_frame_is_poor_visibility(self):
        self.assertEqual(estimate_scene(np.full((360, 640, 3), 170, np.uint8))["visibility"], "poor")

    def test_combine_is_worst_case(self):
        c = combine([{"lighting": "day", "visibility": "good"}, {"lighting": "night", "visibility": "poor"}, None])
        self.assertEqual(c, {"lighting": "night", "visibility": "poor"})
        self.assertEqual(weather_label(c), "Low visibility")
        self.assertEqual(weather_label({"lighting": "day", "visibility": "good"}), "Clear")
        self.assertEqual(combine([]), {"lighting": "day", "visibility": "good"})


if __name__ == "__main__":
    unittest.main()
