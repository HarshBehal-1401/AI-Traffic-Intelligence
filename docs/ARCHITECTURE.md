# Architecture

```
 cameras / video files                                       browsers
        │                                                      ▲  ▲
        ▼                                                      │  │ REST + Socket.IO
┌──────────────────────┐  POST /detections (1 Hz, x-vision-key) │  │
│ Python vision service│ ─────────────────────────────────────► │  │
│  FastAPI :8000       │                                ┌───────┴──┴────────┐
│  • 4 lane workers    │ ◄── GET /stream/{lane} (MJPEG) │ Node controller   │
│  • YOLO vehicles     │     (browser loads directly)   │ Express :5001     │
│  • YOLO ambulance    │                                │  controller.js    │
│  • tracker, queue    │                                │  (state machine)  │
│  • scene estimate    │                                │  auth · audit     │
└──────────────────────┘                                │  config · history │
                                                        └───────────────────┘
```

## Components
**Vision service** (`backend/python`). One thread per approach reads video at real speed, runs YOLO at `INFER_FPS`, filters to the approach ROI, tracks vehicles (IoU + constant-velocity prediction), estimates per-vehicle speed in vehicle-heights/s, flags stationary vehicles as *queued*, and counts each confirmed vehicle once. Ambulances need `AMBULANCE_CONFIRM_HITS` consecutive detections and clear after `AMBULANCE_CLEAR_MISSES` misses. A sync thread pushes the combined state to the controller every second.

**Controller** (`backend/node/src/controller.js`). A pure state machine with an injected clock: no I/O, so tests simulate hours in milliseconds. It owns phases (`GREEN → YELLOW → ALL_RED → [WALK] → GREEN`), lane selection, emergency preemption, manual override, alerts and fail-safe logic. `server.js` only adds HTTP, WebSocket, auth, persistence.

**Dashboard** (`traffic-system`). Receives `state_update` over Socket.IO (with 4 s polling as a fallback) and shows the annotated MJPEG streams straight from the vision service.

## Control logic
1. **Phase order is fixed**; nothing can skip yellow or all-red. Poor visibility adds 1 s to all-red.
2. **Adaptive lane choice**: `score = vehicles·wV + wait·wW + pedestrians·wP`; a lane waiting longer than `maxRedSeconds` is forced (longest wait first). Blind cameras count as `degradedAssumedDemand` vehicles. Worst-case wait ≈ `maxRed + 3·(maxGreen+yellow+allRed)`.
3. **Green length** = `base + perVehicle·load` clamped to min/max, then **gap-out** (empty approach and others waiting → end early) and **extension** (still busy near the end → +3 s up to max).
4. **Emergency**: request → (YELLOW → ALL_RED if needed) → green for that approach → hold until the ambulance has been clear for `clearSeconds` (vision) or `operatorHoldSeconds` (operator), max `maxSeconds`. A second request is queued. A pedestrian walk interval in progress finishes first.
5. **Vision modes**: `confirm` raises an alert (expires after `confirmTimeoutSeconds`; dismissed/expired alerts are suppressed until that vehicle leaves view); `auto` preempts immediately but only when control is in trusted AI mode; `off` ignores vision.
6. **Fail-safe**: no vision data for `sensorTimeoutMs` → fixed cycle. Back to AI only after `autoRecoverSeconds` of stable data. 20 s startup grace.

## Data & persistence
`backend/node/data/` (git-ignored): `events.jsonl`, `audit.jsonl`, `history.jsonl` (10 s samples, reloaded on start), `config.json`. Files rotate at 5 MB. For multi-site or long-term analytics replace `store.js` with a database.

## Known limits (deliberate simplifications)
- One intersection, four approaches, fixed phases (no turn-specific movements, no transit priority).
- Tracker is lightweight; for dense traffic swap in ByteTrack/BoT-SORT.
- Pedestrian phase triggers on detected people, not a push button.
- Visibility is an image-statistics heuristic; rain is not detected.
- Single controller process: no redundancy/failover.
