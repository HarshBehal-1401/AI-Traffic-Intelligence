# API reference

Base URLs: controller `http://localhost:5001`, vision `http://localhost:8000`.
Auth: `Authorization: Bearer <token>` from `POST /auth/login` (or legacy `x-operator-key`). With no credentials configured the controller is in open demo mode.
Roles: **V**iewer < **O**perator < **A**dmin.

## Controller
| Method & path | Role | Purpose |
|---|---|---|
| `GET /health` | – | status, version, `authRequired` |
| `POST /auth/login` `{username,password}` | – | returns `{token, user, expiresAt}`; 5 failures/min/IP → 429 |
| `GET /auth/me` | – | current user plus `authRequired` and `publicRead` (used by the login page) |
| `GET /status` | V* | full state (signals, lanes, alerts, metrics) |
| `GET /events` · `GET /alerts` · `GET /diagnostics` · `GET /config` | V* | events, alert history, health, config + bounds |
| `GET /analytics?limit=360` | V* | 10-second samples + summary metrics |
| `GET /export/analytics.csv` · `/export/events.csv` | V* | CSV downloads |
| `GET /audit` | O | operator/admin action log |
| `POST /mode` `{mode:"AI"\|"STATIC"}` | O | switch control mode (via yellow) |
| `POST /emergency/override` `{active:true,lane}` / `{active:false}` | O | request / release emergency priority |
| `POST /signal/override` `{lane,durationSeconds:5..60}` · `POST /signal/override/clear` | O | hold a green |
| `POST /alerts/:id/approve` · `/dismiss` | O | act on a vision ambulance alert |
| `PUT /config` `{signal:{…},emergency:{…}}` | A | validated partial update (400 + `details` if unsafe) |
| `GET /feeds` | O | per-approach camera source (credentials masked), available demo videos, server policy |
| `POST /feeds/:lane/test` `{type,value}` | A | try the source and read a frame (never changes anything) |
| `PUT /feeds/:lane` `{type,value}` | A | switch an approach to `demo` (named video), `url` (rtsp/rtsps/http/https) or `device` (webcam 0-9) |
| `DELETE /feeds/:lane` | A | reset an approach to its configured default |
| `POST /detections` | key | vision → controller (`x-vision-key`) |

\* open unless `PUBLIC_READ=false`.

Socket.IO events: `state_update` (≈1 Hz and on change), `event`, `alert`.

### Camera-feed rules (enforced by the vision service)
Only three source types are accepted; arbitrary file paths and other URL schemes (`file:`, `ftp:`, `concat:` …) are rejected. Loopback, link-local (including cloud metadata `169.254.169.254`), multicast and reserved addresses are always blocked; private LAN addresses are allowed unless `ALLOW_PRIVATE_FEEDS=false`. Passwords and query tokens are masked in every response, log line, event and audit record. Choices persist in `backend/python/data/feeds.json` (owner-only file). The vision endpoints `GET|PUT|DELETE /feeds…` and `POST /feeds/:lane/test` are called by the controller with the shared `x-vision-key`; without a key configured they accept localhost callers only.

## Vision service
`GET /health` · `GET /detections` · `GET /stream/{north|east|south|west}` (MJPEG) · `GET /snapshot/{lane}` (JPEG) · `GET /metrics` (Prometheus text).

### Detection payload (vision → controller)
```json
{ "timestamp": 1700000000000, "engine": "online", "weather": "Clear", "visibility": "good", "lighting": "day",
  "ambulanceDetector": "custom_model_ready",
  "north": { "vehicles": 7, "queue": 3, "avgSpeed": 0.4, "pedestrians": 1, "cumulativeVehicles": 120,
             "classCounts": {"Car": 5, "Truck": 2}, "ambulance": false, "confidence": 0,
             "boxes": [], "ambulanceBoxes": [], "camera": "online", "fps": 25, "inferMs": 41, "lastFrameAt": 1700000000000 } }
```
