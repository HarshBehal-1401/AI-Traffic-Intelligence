# AI Traffic Intelligence (AIMOT) v2.1

AI-assisted vehicle monitoring, adaptive traffic-signal control and ambulance priority for a four-approach intersection.
Built as a B.Tech CSE (Data Science) project, then hardened toward real-world practice: safe signal sequencing, human-in-the-loop emergency priority, authentication, audit trail, fail-safes, analytics and automated tests.

> **Not a certified traffic controller.** Never connect this software directly to public-road signal hardware. Read [docs/SAFETY.md](docs/SAFETY.md) for what is required before any real deployment.

## What is new in v2
| Area | Improvement |
|---|---|
| **Safety** | Every right-of-way change goes GREEN → YELLOW → ALL-RED → GREEN, including emergency, manual override and mode change (the old code could jump from all-red back to yellow). Configurable minimums can never go below 3 s yellow / 1 s all-red. 30 automated tests including a randomised safety check. |
| **Fairness** | A lane with zero detected vehicles used to starve forever while others had traffic. Now: weighted demand + waiting time, forced service after a max-wait limit, and blind cameras are assumed busy. |
| **Actuated control** | Gap-out (ends an empty green early) and green extension, on top of demand-based green length. |
| **Ambulance priority** | Three modes: `confirm` (operator approves, default), `auto`, `off`. Alerts with sound + countdown, false-alarm rate tracking, queued second emergency, hold-until-clear, response-time KPI. |
| **Fail-safe** | Vision loss → fixed cycle; automatic return to adaptive only after a stable period; startup grace; per-camera health; stale-frame detection. |
| **Security** | Role-based login (viewer / operator / admin), signed tokens, login rate-limit, audit log, no secrets in the browser bundle, strict CORS, input sanitising, production refuses to start without credentials. |
| **Vision** | Real-time-paced video, true tracker with speed + **queue length**, per-approach ROI polygons, vehicle-class mix, unique-vehicle counting, lighting/visibility estimate, annotated **live MJPEG stream** (you see the frames the AI analysed), `/metrics`. |
| **Login & camera feeds** | Full-page sign-in (with optional read-only viewer access). Admins can change each approach's camera feed from the dashboard (demo video, RTSP/HTTP stream, webcam) with a *Test feed* step, hot-swap without restart, masked credentials and SSRF protection. |
| **Dashboard** | Five real pages, live intersection map, alert approval, charts, AI-vs-fixed measured comparison, admin configuration with server-side validation, CSV export, audit view. |
| **Ops** | Persistent events/history, Dockerfiles + compose, CI workflow, one-command dev script, model evaluation tool. |

## Quick start (3 terminals, or one script)
Requirements: Python 3.10–3.12, Node.js 20+.

```bash
cp .env.example .env          # demo mode works with empty passwords
./scripts/dev.sh              # starts controller, vision service and dashboard
```
Or manually:
```bash
cd backend/node   && npm install && npm start                    # controller :5001
cd backend/python && python3 -m venv .venv && source .venv/bin/activate \
                  && pip install -r requirements.txt && python main.py   # vision :8000
cd traffic-system && npm install && npm run dev                  # dashboard :5173
```
Open http://localhost:5173. With **no passwords set the server is in open demo mode** (a "DEMO MODE" tag shows). Set `ADMIN_PASSWORD`, `OPERATOR_PASSWORD` (and `AUTH_SECRET`) in `.env` to enable sign-in.

Docker (local): `docker compose up --build`.  **Host it online with HTTPS:** see [docs/HOSTING.md](docs/HOSTING.md).

## Using real cameras
Easiest: sign in as **admin** → *Cameras* → **Change feed** on an approach → choose *IP camera / stream URL*, paste e.g. `rtsp://user:pass@192.168.1.20:554/stream1`, press **Test feed** (shows resolution and fps), then **Apply**. The choice is saved and survives restarts; **Reset to default** undoes it. Put extra demo videos in `backend/python/videos/` to pick them in the same dialog. Webcams only work when the vision service runs on the machine that has the camera (not inside Docker unless the device is passed through).
Or set them in `.env`: `NORTH_VIDEO=rtsp://user:pass@host/stream`, `EAST_VIDEO=…`, or a file path / camera index. Using the bundled clip on all four approaches is a **demo only**; it is not four independent cameras.
For accurate per-approach counts, draw a polygon per approach (`backend/python/lanes.example.json` → `lanes.json`) so opposing traffic and parked cars are ignored.

## Ambulance detection
The bundled `yolov8n.pt` is a general COCO model: it **cannot** recognise ambulances. You need a trained model:

1. Prepare a YOLO-format dataset (class `ambulance`) with varied views/lighting **and negatives** (white vans, buses, trucks). `cp backend/python/datasets/ambulance/data.yaml.example backend/python/datasets/ambulance/data.yaml` and edit the path.
2. Train: `python train_ambulance.py --data datasets/ambulance/data.yaml --epochs 100 --device cpu`
3. **Evaluate before trusting it:**
   `python evaluate_ambulance.py --weights runs/ambulance/ambulance_yolov8n/weights/best.pt --data datasets/ambulance/data.yaml --positive amb.mp4 --negative normal_day.mp4 normal_night.mp4`
4. Set `AMBULANCE_MODEL_PATH` in `.env`, restart, check `http://localhost:8000/health` → `ambulanceDetectionReady: true`.
5. Keep `EMERGENCY_VISION_MODE=confirm` until the evaluation shows no false alarms on large, varied negative footage. The dashboard's false-alarm rate tracks real-world performance.

## Roles
| Role | Can |
|---|---|
| viewer | see everything read-only |
| operator | + approve/dismiss alerts, emergency priority, hold green, change mode, view audit log |
| admin | + change controller configuration (validated against safety bounds) and **change camera feeds** |

## Tests
```bash
./scripts/test-all.sh
# Node: 39 tests (signal safety invariants, emergency, fail-safe, auth, config bounds, persistence, HTTP routes, feed proxy)
# Python: 26 tests (tracker, ROI, scene, feed validation/SSRF rules, hot-swap, and an end-to-end engine run with fake models)
```

## Project layout
```
backend/node/src      controller.js (state machine) · server.js (API) · auth.js · config.js · store.js
backend/node/test     deterministic simulated-clock tests
backend/python        main.py (FastAPI) · aimot/{engine,tracker,lanes,scene,feeds}.py · train/evaluate scripts · tests
traffic-system/src    React dashboard (pages/, components/ incl. LoginPage + FeedDialog, hooks/)
docs/                 ARCHITECTURE · API · SAFETY · DEPLOYMENT
```

## Documentation
[Architecture](docs/ARCHITECTURE.md) · [API reference](docs/API.md) · [Safety & real-world readiness](docs/SAFETY.md) · [Deployment](docs/DEPLOYMENT.md) · [Hosting online](docs/HOSTING.md) · [Changelog](CHANGELOG.md)

## Common fixes
- **Port in use:** stop the older process or change `PORT` / `VISION_PORT`.
- **`No module named cv2` / ultralytics:** activate `backend/python/.venv` and `pip install -r requirements.txt`.
- **Dashboard shows "PREVIEW" not "AI STREAM":** the vision service is not reachable at `VITE_VISION_URL` (default `http://localhost:8000`).
- **Ambulance model not ready:** check the `AMBULANCE_MODEL_PATH` file exists; the vision log prints a warning if not.
- **Everything is in "fail-safe / STATIC":** the vision service is not posting; check `NODE_URL` and `VISION_API_KEY` match.
