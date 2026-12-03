# Deployment guide

## Single machine (lab / demo)
`./scripts/dev.sh`, or `docker compose up --build` after `cp .env.example .env` and setting passwords.

## Recommended hardening for a shared / pilot environment
1. **TLS reverse proxy** (Caddy, nginx or Traefik) in front of dashboard, controller (incl. WebSocket upgrade) and vision streams. Set `TRUST_PROXY=true`, `CORS_ORIGINS=https://your-dashboard`.
2. `.env`: `NODE_ENV=production`, strong `ADMIN_PASSWORD`/`OPERATOR_PASSWORD`, `AUTH_SECRET` (`openssl rand -hex 32`), `VISION_API_KEY`, `PUBLIC_READ=false` if the dashboard must not be public. (With `PUBLIC_READ=false` reload the page after signing in so the realtime socket picks up the token.)
3. Build the dashboard with the public URLs: `VITE_API_URL=https://… VITE_VISION_URL=https://… npm run build`.
4. Firewall ports 5001/8000 to the proxy only. The vision streams are unauthenticated; protect them at the proxy.
5. Back up `backend/node/data/` (audit trail, history, saved configuration).

## Sizing the vision service
Each approach runs YOLO `INFER_FPS` times per second. CPU (yolov8n): ≈ 4 approaches × 5 fps is heavy; lower `INFER_FPS` to 2–3 or `YOLO_IMGSZ` to 480. With a GPU (`pip install` a CUDA build of PyTorch) raise `INFER_FPS` to 10+. Watch `GET :8000/metrics` (`aimot_infer_ms`).

## Monitoring
- Controller `GET /health`; vision `GET /health` and Prometheus `GET /metrics`.
- Dashboard → Configuration → diagnostics shows per-camera health. A lane marked `offline`/`degraded` is treated as busy.
- Audit trail: dashboard (operator+) or `backend/node/data/audit.jsonl`.

## Calibrating for a new site
1. Point one camera per approach at the stop line and queue.
2. Draw an ROI per approach (`lanes.json`) so only that approach's vehicles count.
3. Check `queue`/`vehicles` against a manual count for ~15 minutes; adjust `VEHICLE_CONFIDENCE`.
4. Tune `SCENE_LOW_CONTRAST` / `SCENE_LOW_SHARPNESS` against that camera's day/night footage.
5. Tune signal timings in Configuration (admin); compare AI vs fixed over equal periods.
