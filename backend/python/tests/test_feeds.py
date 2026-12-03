import os
import stat
import sys
import tempfile
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import cv2
import numpy as np

from aimot.engine import LANES, Settings, VisionEngine
from aimot.feeds import (FeedError, FeedStore, deserialize, list_demo_videos, mask_source, parse_request,
                         probe_source, serialize, source_kind, validate_url)

VIDEO = Path(__file__).resolve().parents[3] / "traffic-system" / "public" / "traffic.mp4"


def make_clip(path, frames=60, size=(320, 240), fps=20):
    fourcc = cv2.VideoWriter_fourcc(*("MJPG" if str(path).endswith(".avi") else "mp4v"))
    w = cv2.VideoWriter(str(path), fourcc, fps, size)
    for i in range(frames):
        img = np.full((size[1], size[0], 3), 90, np.uint8)
        cv2.rectangle(img, (10 + i * 3, 100), (60 + i * 3, 140), (200, 200, 200), -1)
        w.write(img)
    w.release()
    return path


class MaskTests(unittest.TestCase):
    def test_credentials_and_query_are_masked(self):
        m = mask_source("rtsp://admin:S3cret!@192.168.1.20:554/stream1?token=abc")
        self.assertNotIn("S3cret", m)
        self.assertNotIn("abc", m)
        self.assertIn("admin:***@192.168.1.20:554/stream1", m)
        self.assertEqual(mask_source("https://cam.example.org/live.m3u8"), "https://cam.example.org/live.m3u8")
        self.assertEqual(mask_source(2), "webcam #2")
        self.assertEqual(mask_source("/srv/secret/dir/clip.mp4"), "clip.mp4", "no server paths leaked")

    def test_kind_and_roundtrip(self):
        self.assertEqual(source_kind(0), "device")
        self.assertEqual(source_kind("rtsp://x/y"), "url")
        self.assertEqual(source_kind("/a/b.mp4"), "demo")
        for src in (3, "rtsp://u:p@h/x", "/a/b.mp4"):
            self.assertEqual(deserialize(serialize(src)), src)


class ValidationTests(unittest.TestCase):
    BAD = ["file:///etc/passwd", "ftp://1.2.3.4/x", "javascript:alert(1)", "/etc/passwd", "rtsp://", "http://", "",
           "http://127.0.0.1:8000/admin", "http://localhost/x", "rtsp://[::1]/x", "http://169.254.169.254/latest/meta-data/",
           "http://0.0.0.0/", "http://224.0.0.1/x", "rtsp://1.2.3.4/a b", "http://" + "a" * 600, "http://10.0.0.1:99999/x"]

    def test_dangerous_urls_rejected(self):
        for url in self.BAD:
            with self.assertRaises(FeedError, msg=url):
                validate_url(url, allow_private=True)

    def test_private_lan_allowed_by_default_and_blockable(self):
        self.assertEqual(validate_url("rtsp://admin:pw@192.168.1.20:554/s1", True), "rtsp://admin:pw@192.168.1.20:554/s1")
        self.assertEqual(validate_url("http://10.1.2.3/video", True), "http://10.1.2.3/video")
        with self.assertRaises(FeedError):
            validate_url("rtsp://192.168.1.20/s1", allow_private=False)
        with self.assertRaises(FeedError):
            validate_url("http://100.64.0.5/x", allow_private=False)  # carrier-grade NAT counts as private
        self.assertTrue(validate_url("http://8.8.8.8/x", allow_private=False))

    def test_parse_request_kinds(self):
        demos = {"traffic.mp4": "/abs/traffic.mp4"}
        self.assertEqual(parse_request("demo", "traffic.mp4", demo_videos=demos), "/abs/traffic.mp4")
        for bad in ("../../etc/passwd", "/etc/passwd", "nope.mp4", "traffic.mp4/../x", ""):
            with self.assertRaises(FeedError, msg=bad):
                parse_request("demo", bad, demo_videos=demos)
        self.assertEqual(parse_request("device", "2", demo_videos=demos), 2)
        for bad in ("10", "-1", "abc", "1.5", ""):
            with self.assertRaises(FeedError, msg=bad):
                parse_request("device", bad, demo_videos=demos)
        with self.assertRaises(FeedError):
            parse_request("device", "0", demo_videos=demos, allow_devices=False)
        with self.assertRaises(FeedError):
            parse_request("magic", "x", demo_videos=demos)

    def test_demo_listing_only_videos(self):
        with tempfile.TemporaryDirectory() as d:
            make_clip(Path(d, "a.avi"))
            Path(d, "notes.txt").write_text("x")
            Path(d, "sub").mkdir()
            self.assertEqual(sorted(list_demo_videos(Path(d), None)), ["a.avi"])
            self.assertEqual(list_demo_videos(Path(d, "missing"), None), {})


class StoreTests(unittest.TestCase):
    def test_roundtrip_permissions_and_tamper_handling(self):
        with tempfile.TemporaryDirectory() as d:
            st = FeedStore(Path(d, "sub", "feeds.json"))
            st.set("north", "rtsp://u:p@10.0.0.5/s")
            st.set("east", 1)
            self.assertEqual(st.load(), {"north": "rtsp://u:p@10.0.0.5/s", "east": 1})
            if os.name == "posix":
                self.assertEqual(stat.S_IMODE(st.path.stat().st_mode), 0o600, "file may hold camera passwords")
            st.delete("north")
            self.assertEqual(st.load(), {"east": 1})
            st.path.write_text('{"north": "ftp://evil/x", "moon": "device:1", "south": "", "west": 5, "east": "concat:a|b", "x": 1}')
            self.assertEqual(st.load(), {}, "unsupported, unknown-lane and malformed entries are ignored")
            st.path.write_text('{"north": "file:///etc/passwd", "south": "subfile:x.mp4", "east": "/data/ok.mp4"}')
            self.assertEqual(st.load(), {"east": "/data/ok.mp4"})
            st.path.write_text("{corrupt")
            self.assertEqual(st.load(), {})
            self.assertEqual(FeedStore(Path(d, "none.json")).load(), {})


@unittest.skipUnless(VIDEO.exists(), "sample video missing")
class ProbeAndSwitchTests(unittest.TestCase):
    def test_probe(self):
        r = probe_source(str(VIDEO))
        self.assertTrue(r["ok"])
        self.assertGreater(r["width"], 100)
        bad = probe_source("/definitely/missing.mp4")
        self.assertFalse(bad["ok"])
        self.assertIn("error", bad)
        with tempfile.TemporaryDirectory() as d:
            junk = Path(d, "junk.mp4")
            junk.write_bytes(b"not a video" * 100)
            self.assertFalse(probe_source(str(junk))["ok"])

    def test_hot_switch_reset_and_persistence(self):
        from test_engine_integration import FakeVehicleModel
        with tempfile.TemporaryDirectory() as d:
            videos = Path(d, "videos")
            videos.mkdir()
            make_clip(videos / "second.avi")
            env = {"NODE_URL": "http://127.0.0.1:9/x", "INFER_FPS": "10", "FEEDS_FILE": str(Path(d, "feeds.json")),
                   "VIDEOS_DIR": str(videos), "NORTH_VIDEO": str(VIDEO), "EAST_VIDEO": str(VIDEO),
                   "SOUTH_VIDEO": str(VIDEO), "WEST_VIDEO": str(VIDEO)}
            eng = VisionEngine(Settings(env), FakeVehicleModel(), None)
            eng.start()
            try:
                time.sleep(3)
                before = eng.state()["north"]
                self.assertEqual(before["camera"], "online")
                self.assertGreaterEqual(before["cumulativeVehicles"], 1)
                info = eng.feeds_info()
                self.assertIn("second.avi", info["demoVideos"])
                self.assertTrue(all(x["isDefault"] for x in info["lanes"]))

                with self.assertRaises(FeedError):
                    eng.set_feed("north", "url", "http://169.254.169.254/latest")
                self.assertTrue(eng.test_feed("north", "demo", "second.avi")["ok"])

                worker = eng.workers["north"]
                old_tracker = worker.tracker
                eng.set_feed("north", "demo", "second.avi")
                time.sleep(3)
                self.assertIsNot(worker.tracker, old_tracker, "tracker/analysis state must be reset on switch")
                after = eng.state()["north"]
                self.assertEqual(after["camera"], "online")
                self.assertEqual(eng.state()["east"]["camera"], "online", "other lanes unaffected")
                row = next(x for x in eng.feeds_info()["lanes"] if x["lane"] == "north")
                self.assertEqual((row["type"], row["display"], row["isDefault"]), ("demo", "second.avi", False))
                self.assertTrue(Path(d, "feeds.json").exists())

                eng.set_feed("north", "device", "7")  # no such webcam -> lane goes unavailable, others fine
                time.sleep(2)
                self.assertEqual(eng.state()["north"]["camera"], "unavailable")
                self.assertEqual(eng.state()["south"]["camera"], "online")

                eng.reset_feed("north")
                time.sleep(3)
                self.assertEqual(eng.state()["north"]["camera"], "online")
                self.assertTrue(next(x for x in eng.feeds_info()["lanes"] if x["lane"] == "north")["isDefault"])
            finally:
                eng.stop()

            # saved choice survives a restart
            FeedStore(Path(d, "feeds.json")).set("west", str(videos / "second.avi"))
            eng2 = VisionEngine(Settings(env), FakeVehicleModel(), None)
            try:
                west = next(x for x in eng2.feeds_info()["lanes"] if x["lane"] == "west")
                self.assertEqual(west["display"], "second.avi")
                self.assertFalse(west["isDefault"])
            finally:
                eng2.stop()


if __name__ == "__main__":
    unittest.main()
