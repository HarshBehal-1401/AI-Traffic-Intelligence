# Changelog

## 2.1.0
### Added
- Full-page **login screen** (shown before the dashboard when authentication is on; optional read-only viewer entry; show-password toggle; the realtime socket reconnects with the token after sign-in).
- **Change camera feed** (admin): demo video / RTSP-HTTP URL / webcam, *Test feed*, hot-swap without restart, reset to default, persisted choices, masked credentials, audit + events, SSRF protections, 21 new tests.
### Changed
- Removed the login pop-up dialog; `/auth/me` now reports `publicRead`.

## 2.0.0
### Fixed
- `ambulance.py` contained literal `\n` text and could not run; removed (superseded by `backend/python/main.py`).
- Controller could jump ALL_RED → YELLOW on emergency/manual override and went GREEN → ALL_RED (no yellow) on mode change.
- Lanes with zero detected vehicles were never served while other lanes had traffic.
- Operator emergency test auto-released after 5 s because vision had not "seen" an ambulance.
- Sensor freshness used the Python machine's clock (false "offline" with clock skew); now uses the controller's clock.
- Fail-safe fixed-cycle mode never returned to adaptive control.
- `VEHICLE_MODEL_PATH` from `.env.example` resolved against the wrong directory.
- Video files were decoded as fast as possible (not real-time); inference now runs at a fixed `INFER_FPS`.
- Operator key was compiled into the browser bundle (`VITE_OPERATOR_API_KEY`); replaced by login + signed tokens.
- Dashboard overlays were drawn on a separate `<video>` unsynchronised with the analysed frames; now shows the annotated stream.
- `weather` was hard-coded to "Clear".
- Unused `axios` dependency removed; duplicate 11 MB video and 6.5 MB weights file removed from the repo root.
### Added
See the README table "What is new in v2".
