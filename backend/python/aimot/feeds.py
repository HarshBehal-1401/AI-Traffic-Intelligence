"""Safe management of camera feed sources.

Letting a web UI choose what the server connects to is risky (SSRF: pointing the server at internal
services or a cloud metadata endpoint). Rules enforced here:

  * only three source kinds are accepted: 'demo' (named video from an allow-listed folder),
    'url' (rtsp/rtsps/http/https) and 'device' (local webcam index 0-9);
  * loopback, link-local (incl. 169.254.169.254), multicast, reserved and unspecified addresses are always blocked;
  * private LAN addresses (where IP cameras normally live) are allowed unless ALLOW_PRIVATE_FEEDS=false;
  * credentials and query tokens are masked in everything that is displayed or logged;
  * the saved feeds file is written with owner-only permissions.
"""
from __future__ import annotations

import ipaddress
import json
import os
import socket
import threading
from pathlib import Path
from urllib.parse import urlsplit

import cv2

LANES = ("north", "east", "south", "west")
ALLOWED_SCHEMES = {"rtsp", "rtsps", "http", "https"}
NETWORK_PREFIXES = ("rtsp://", "rtsps://", "rtmp://", "http://", "https://", "udp://", "tcp://")
VIDEO_EXTENSIONS = {".mp4", ".avi", ".mov", ".mkv", ".m4v"}
MAX_URL_LEN = 500


class FeedError(ValueError):
    """A user-correctable problem with a requested feed. Message is safe to show."""


# ----------------------------------------------------------------- display
def mask_source(source) -> str:
    """Human-readable, secret-free description of a source (safe for logs and API responses)."""
    if isinstance(source, int):
        return f"webcam #{source}"
    s = str(source)
    if s.lower().startswith(NETWORK_PREFIXES):
        p = urlsplit(s)
        netloc = p.netloc
        if "@" in netloc:
            userinfo, host = netloc.rsplit("@", 1)
            netloc = f"{userinfo.split(':', 1)[0]}:***@{host}"
        out = f"{p.scheme}://{netloc}{p.path}"
        return out + ("?…" if p.query else "")
    return Path(s).name  # never reveal server directory layout


def source_kind(source) -> str:
    if isinstance(source, int):
        return "device"
    return "url" if str(source).lower().startswith(NETWORK_PREFIXES) else "demo"


# --------------------------------------------------------------- (de)serialise
def serialize(source) -> str:
    return f"device:{source}" if isinstance(source, int) else str(source)


def deserialize(text: str):
    if isinstance(text, str) and text.startswith("device:") and text[7:].isdigit():
        return int(text[7:])
    return text


# ---------------------------------------------------------------- validation
def validate_url(url: str, allow_private: bool = True) -> str:
    url = (url or "").strip()
    if not url or len(url) > MAX_URL_LEN:
        raise FeedError("Enter a stream URL (up to 500 characters).")
    if any(ord(c) < 33 or ord(c) == 127 for c in url):
        raise FeedError("The URL must not contain spaces or control characters.")
    try:
        parts = urlsplit(url)
        host = parts.hostname
        port = parts.port
    except ValueError:
        raise FeedError("That does not look like a valid URL.")
    if parts.scheme.lower() not in ALLOWED_SCHEMES:
        raise FeedError("Only rtsp://, rtsps://, http:// and https:// stream URLs are allowed.")
    if not host:
        raise FeedError("The URL has no host name.")
    try:
        infos = socket.getaddrinfo(host, port or 0, proto=socket.IPPROTO_TCP)
    except socket.gaierror:
        raise FeedError("The host name could not be resolved.")
    for info in infos:
        ip = ipaddress.ip_address(info[4][0].split("%")[0])
        if (ip.is_loopback or ip.is_link_local or ip.is_unspecified or ip.is_multicast or ip.is_reserved):
            raise FeedError("That address is not allowed (loopback, link-local, multicast or reserved).")
        if not ip.is_global and not allow_private:
            raise FeedError("Private network addresses are disabled on this server (ALLOW_PRIVATE_FEEDS=false).")
    return url


def list_demo_videos(videos_dir: Path, bundled: Path | None):
    """name -> absolute path for the allow-listed demo videos."""
    found = {}
    if bundled and Path(bundled).is_file():
        found[Path(bundled).name] = str(Path(bundled).resolve())
    try:
        for p in sorted(Path(videos_dir).iterdir()):
            if p.is_file() and p.suffix.lower() in VIDEO_EXTENSIONS:
                found.setdefault(p.name, str(p.resolve()))
    except OSError:
        pass
    return found


def parse_request(kind: str, value, *, demo_videos: dict, allow_private=True, allow_devices=True):
    """Turn a UI request into a source (int | str). Raises FeedError with a safe message."""
    value = "" if value is None else str(value).strip()
    if kind == "demo":
        if value not in demo_videos:  # exact name match: no paths, no traversal
            raise FeedError("Choose one of the available demo videos.")
        return demo_videos[value]
    if kind == "device":
        if not allow_devices:
            raise FeedError("Local webcams are disabled on this server (ALLOW_DEVICE_FEEDS=false).")
        if not (value.isdigit() and 0 <= int(value) <= 9):
            raise FeedError("Webcam index must be a number from 0 to 9.")
        return int(value)
    if kind == "url":
        return validate_url(value, allow_private)
    raise FeedError("Feed type must be demo, url or device.")


# --------------------------------------------------------------- persistence
class FeedStore:
    def __init__(self, path):
        self.path = Path(path)
        self._lock = threading.Lock()

    def load(self) -> dict:
        try:
            raw = json.loads(self.path.read_text())
        except (OSError, ValueError):
            return {}
        out = {}
        for lane, text in (raw if isinstance(raw, dict) else {}).items():
            if lane not in LANES or not isinstance(text, str) or not text:
                continue
            src = deserialize(text)
            if isinstance(src, str):
                if "://" in src:
                    if urlsplit(src).scheme.lower() not in ALLOWED_SCHEMES:
                        continue  # FFmpeg understands many protocols (ftp, file, concat...): only ours are accepted
                elif Path(src).suffix.lower() not in VIDEO_EXTENSIONS or ":" in src[2:]:
                    continue  # must look like a plain video file path
            out[lane] = src
        return out

    def _write(self, data: dict):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)  # owner-only: may contain camera passwords
        with os.fdopen(fd, "w") as fh:
            json.dump(data, fh)
        os.replace(tmp, self.path)

    def set(self, lane: str, source):
        with self._lock:
            data = {k: serialize(v) for k, v in self.load().items()}
            data[lane] = serialize(source)
            self._write(data)

    def delete(self, lane: str):
        with self._lock:
            data = {k: serialize(v) for k, v in self.load().items()}
            data.pop(lane, None)
            self._write(data)


# ------------------------------------------------------------------- opening
def open_capture(source):
    """VideoCapture with sane network time-outs where OpenCV supports them."""
    if isinstance(source, str) and source.lower().startswith(NETWORK_PREFIXES):
        try:
            return cv2.VideoCapture(source, cv2.CAP_FFMPEG,
                                    [cv2.CAP_PROP_OPEN_TIMEOUT_MSEC, 5000, cv2.CAP_PROP_READ_TIMEOUT_MSEC, 5000])
        except Exception:
            pass
    return cv2.VideoCapture(source)


def probe_source(source, timeout: float = 8.0) -> dict:
    """Try to open the source and read one frame, without ever hanging the caller."""
    result: dict = {}

    def work():
        cap = None
        try:
            cap = open_capture(source)
            if not cap.isOpened():
                result["error"] = "Could not open the stream. Check the address, credentials and network."
                return
            frame = None
            for _ in range(15):  # allow a few warm-up frames
                ok, frame = cap.read()
                if ok:
                    break
            else:
                result["error"] = "The stream opened but no video frames arrived."
                return
            h, w = frame.shape[:2]
            result.update(ok=True, width=int(w), height=int(h), fps=round(float(cap.get(cv2.CAP_PROP_FPS) or 0), 1))
        except Exception:
            result["error"] = "Testing the stream failed."
        finally:
            if cap is not None:
                cap.release()

    t = threading.Thread(target=work, daemon=True, name="feed-probe")
    t.start()
    t.join(timeout)
    if t.is_alive():
        return {"ok": False, "error": f"Timed out after {timeout:.0f} seconds. The camera is not responding."}
    return {"ok": bool(result.get("ok")), **result}
