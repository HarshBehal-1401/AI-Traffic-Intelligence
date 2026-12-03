"""AIMOT vision API (FastAPI).

  GET /health                 model / camera / sync status
  GET /detections             latest detection state (same payload that is pushed to the Node controller)
  GET /stream/{lane}          live annotated MJPEG stream (what the AI actually analysed)
  GET /snapshot/{lane}.jpg    latest annotated frame
  GET /metrics                Prometheus-style metrics
  GET|PUT|DELETE /feeds[/{lane}], POST /feeds/{lane}/test
                              camera feed management (admin only; called by the Node controller, see below)

The heavy lifting lives in aimot/engine.py. NOTE: the bundled COCO model cannot identify ambulances;
set AMBULANCE_MODEL_PATH to a trained ambulance model (see README).
"""
import asyncio
import hmac
import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path

import uvicorn
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import PlainTextResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

HERE = Path(__file__).resolve().parent
try:  # optional convenience: .env in project root or backend/python (real env vars win)
    from dotenv import load_dotenv
    for _p in (HERE.parents[1] / ".env", HERE / ".env"):
        load_dotenv(_p, override=False)
except ImportError:
    pass

from aimot.engine import LANES, Settings, VisionEngine, resolve_path  # noqa: E402
from aimot.feeds import FeedError  # noqa: E402

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("aimot-vision")
engine: VisionEngine | None = None


def load_model(path, label):
    if not path:
        return None
    try:
        from ultralytics import YOLO
        model = YOLO(str(path))
        log.info("%s model loaded: %s", label, path)
        return model
    except Exception:
        log.exception("Unable to load %s model from %s", label, path)
        return None


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global engine
    s = Settings()
    vehicle_path = resolve_path(s.vehicle_model_path, HERE / "yolov8n.pt")
    amb_path = resolve_path(s.ambulance_model_path) if s.ambulance_model_path else None
    if s.ambulance_model_path and not (amb_path and Path(amb_path).is_file()):
        log.warning("AMBULANCE_MODEL_PATH does not exist (%s). Ambulance detection is DISABLED.", s.ambulance_model_path)
        amb_path = None
    engine = VisionEngine(s, load_model(vehicle_path, "Vehicle"), load_model(amb_path, "Ambulance") if amb_path else None)
    engine.start()
    log.info("Vision engine started. Streams: /stream/{%s}", ",".join(LANES))
    try:
        yield
    finally:
        engine.stop()


app = FastAPI(title="AIMOT Vision API", version="3.0", lifespan=lifespan)
_origins = [o.strip() for o in os.getenv("CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",") if o.strip()]
app.add_middleware(CORSMiddleware, allow_origins=_origins, allow_methods=["GET"], allow_headers=["*"])


def _lane(lane: str) -> str:
    lane = lane.lower().removesuffix(".jpg")
    if lane not in LANES:
        raise HTTPException(404, "Unknown lane")
    return lane


@app.get("/")
@app.get("/health")
def health():
    return engine.health()


@app.get("/detections")
def detections():
    return engine.state()


@app.get("/metrics", response_class=PlainTextResponse)
def metrics():
    return engine.metrics_text()


@app.get("/snapshot/{lane}")
def snapshot(lane: str):
    jpg, _ = engine.jpeg(_lane(lane))
    if jpg is None:
        raise HTTPException(503, "No frame available yet")
    return Response(jpg, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@app.get("/stream/{lane}")
async def stream(lane: str):
    lane = _lane(lane)

    async def frames():
        last = -1
        while True:  # cancelled by Starlette when the client disconnects
            jpg, seq = engine.jpeg(lane)
            if jpg is not None and seq != last:
                last = seq
                yield (b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: " + str(len(jpg)).encode() + b"\r\n\r\n" + jpg + b"\r\n")
            await asyncio.sleep(0.05)

    return StreamingResponse(frames(), media_type="multipart/x-mixed-replace; boundary=frame", headers={"Cache-Control": "no-store"})


# ------------------------------------------------------------------ feed admin
# These are called by the Node controller (which performs user authentication, role checks and auditing),
# never directly by browsers. They require the shared VISION_API_KEY. If no key is configured (local demo)
# only requests from localhost are accepted, so a demo server on a LAN cannot be abused.
class FeedRequest(BaseModel):
    type: Literal["demo", "url", "device"]
    value: str = Field(default="", max_length=500)


def _require_feed_admin(request: Request):
    key = engine.s.vision_key
    if key:
        if not hmac.compare_digest(request.headers.get("x-vision-key", ""), key):
            raise HTTPException(401, "Vision admin key required")
    elif (request.client.host if request.client else "") not in ("127.0.0.1", "::1", "localhost"):
        raise HTTPException(403, "Without VISION_API_KEY, feed changes are accepted from localhost only")


def _feed_call(fn, *args):
    try:
        return fn(*args)
    except FeedError as exc:
        raise HTTPException(400, str(exc))


@app.get("/feeds")
def feeds_list(request: Request):
    _require_feed_admin(request)
    return engine.feeds_info()


@app.put("/feeds/{lane}")
def feeds_set(lane: str, body: FeedRequest, request: Request):
    _require_feed_admin(request)
    return _feed_call(engine.set_feed, _lane(lane), body.type, body.value)


@app.post("/feeds/{lane}/test")
def feeds_test(lane: str, body: FeedRequest, request: Request):  # sync def: runs in a worker thread (may take seconds)
    _require_feed_admin(request)
    return _feed_call(engine.test_feed, _lane(lane), body.type, body.value)


@app.delete("/feeds/{lane}")
def feeds_reset(lane: str, request: Request):
    _require_feed_admin(request)
    return _feed_call(engine.reset_feed, _lane(lane))


if __name__ == "__main__":
    uvicorn.run(app, host=os.getenv("HOST", "0.0.0.0"), port=int(os.getenv("VISION_PORT", "8000")))
