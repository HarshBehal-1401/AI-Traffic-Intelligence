# Hosting AIMOT as a web app

The system is three services (dashboard, controller, vision) behind one HTTPS reverse proxy. The easiest reliable way is **one small Linux server + Docker + Caddy** (automatic HTTPS). Everything below is already prepared in this repo.

## What you need
| Item | Notes |
|---|---|
| A VPS | Ubuntu 22.04/24.04, **2 vCPU / 4 GB RAM minimum** (the AI model runs on CPU). 8 GB is more comfortable. Pick a region near your users. Check the provider's current pricing. |
| A domain name | You need three DNS names, e.g. `app.`, `api.`, `vision.` under it. |
| 15 minutes | |

Why three names? The dashboard, the Socket.IO WebSocket API and the MJPEG streams are separate origins; subdomains need no code changes and Caddy issues a certificate for each.

## Step by step
1. **Create the server** and note its public IP. Open ports 22, 80, 443 only (`ufw allow 22,80,443/tcp && ufw enable`).
2. **DNS**: add three `A` records (`app`, `api`, `vision`) pointing to the server IP. Wait until they resolve.
   *No domain yet?* Use a wildcard-DNS name such as `app.203-0-113-10.nip.io`, `api.203-0-113-10.nip.io`, `vision.203-0-113-10.nip.io` (replace the IP, dashes instead of dots). Fine for demos.
3. **Install Docker**: `curl -fsSL https://get.docker.com | sh`
4. **Copy the project** to the server (`git clone …` or `scp AI-Traffic-Intelligence-v2.zip` then `unzip`).
5. **Configure**:
   ```bash
   cd AI-Traffic-Intelligence-Improved
   cp .env.production.example .env
   nano .env        # set the 3 domains, passwords, AUTH_SECRET, VISION_API_KEY
   openssl rand -hex 32    # run twice: one for AUTH_SECRET, one for VISION_API_KEY
   ```
6. **Start**:
   ```bash
   docker compose -f docker-compose.prod.yml up -d --build
   docker compose -f docker-compose.prod.yml logs -f
   ```
   The first build takes several minutes (it installs PyTorch CPU and builds the dashboard).
7. **Verify**
   - `https://API_DOMAIN/health` → `{"status":"ok", …}`
   - `https://VISION_DOMAIN/health` → `engine: online`
   - `https://APP_DOMAIN` → dashboard, header shows *LIVE*; sign in with your operator or admin login.
   - Cameras page shows **AI STREAM** (not PREVIEW).

## Operating it
```bash
docker compose -f docker-compose.prod.yml ps                 # status
docker compose -f docker-compose.prod.yml logs -f vision     # one service's logs
git pull && docker compose -f docker-compose.prod.yml up -d --build   # update
docker compose -f docker-compose.prod.yml down               # stop (data volumes are kept)
```
Back up the `controller-data` volume (audit trail, history, saved settings): `docker run --rm -v aimot_controller-data:/d -v $PWD:/b alpine tar czf /b/aimot-data.tgz -C /d .` (volume name = folder name + `_controller-data`; check `docker volume ls`).

## Cost / capacity tuning
- CPU is the limit. Defaults in `.env.production.example` (`INFER_FPS=2`, `YOLO_IMGSZ=480`) suit 2 vCPU. If `https://VISION_DOMAIN/metrics` shows `aimot_infer_ms` above ~500, lower them further.
- A GPU server lets you raise `INFER_FPS` to 10+ (remove the CPU-torch line in `backend/python/Dockerfile`).

## Cheaper or free alternatives (with trade-offs)
| Option | Works? |
|---|---|
| **Dashboard on Vercel / Netlify / Cloudflare Pages** | Yes: build with `VITE_API_URL` and `VITE_VISION_URL` set. But the controller and vision still need a server. |
| **Controller on Render / Railway / Fly.io** | Yes for the Node controller (needs WebSocket support and a persistent disk for `data/`). Free tiers sleep when idle, which looks like a vision outage and triggers fail-safe. |
| **Vision on a free PaaS** | Generally **no**: too little CPU/RAM for YOLO. |
| **Hybrid** | Host dashboard + controller in the cloud and run the vision service at home/lab, with `NODE_URL=https://API_DOMAIN/detections` and the same `VISION_API_KEY`. Expose its streams through a Cloudflare Tunnel and set `VITE_VISION_URL` to that URL. |
| **Oracle Cloud "Always Free" ARM VM** | Often enough for the whole stack at no cost; capacity varies by region and availability. |

## Security checklist before sharing the URL
- [ ] Strong, unique `ADMIN_PASSWORD` / `OPERATOR_PASSWORD`; `AUTH_SECRET` and `VISION_API_KEY` set (production mode refuses to start otherwise).
- [ ] Only ports 80/443/22 open; `.env` is not committed.
- [ ] **Vision streams are public** to anyone who knows the URL. With the bundled sample video this is harmless. With real camera feeds, put them behind a VPN or an authenticating proxy first.
- [ ] `PUBLIC_READ=false` if the dashboard must not be visible to the public (reload the page after signing in).
- [ ] Feed changes: only admins can do them. On a public server set `ALLOW_PRIVATE_FEEDS=false` if cameras are reachable on public addresses only, and read the feed section of SAFETY.md.
- [ ] Keep `EMERGENCY_VISION_MODE=confirm`. Never connect a hosted instance to real road signals (see SAFETY.md).

## Troubleshooting
| Symptom | Cause / fix |
|---|---|
| Dashboard loads but header says *CONNECTING* | `API_DOMAIN` wrong at build time or CORS. Rebuild the dashboard after changing domains (`up -d --build`); check `CORS_ORIGINS` equals `https://APP_DOMAIN`. |
| Camera cards show PREVIEW | Vision unreachable or mixed content: `VITE_VISION_URL` must be `https://…`. |
| Browser blocks request (mixed content) | A URL still starts with `http://`. Rebuild with https URLs. |
| Certificate not issued | DNS not pointing at the server yet, or ports 80/443 blocked. See `docker compose … logs caddy`. |
| Everything shows fail-safe / STATIC | Vision can't reach the controller: `VISION_API_KEY` mismatch or vision container still starting. |
| Vision container restarts / OOM | Not enough RAM; use ≥ 4 GB or lower `YOLO_IMGSZ`. |
| Login says too many attempts | 5 failed logins per minute per IP; wait one minute. |
