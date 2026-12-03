# Safety & real-world readiness

This project is a **simulation / research prototype**. Real traffic signals are safety-critical infrastructure governed by law and standards (e.g. NTCIP 1202, IRC / MUTCD-style timing rules, local authority approval). Software that "works in a demo" is not safe on a road.

## What the software already does
- Enforces yellow and all-red clearance on every transition (tested, including under random traffic and emergencies).
- Never lets configuration go below safe minimums (yellow ≥ 3 s, all-red ≥ 1 s, min green ≥ 5 s), validated on the server.
- Falls back to fixed timing when vision is lost; treats blind cameras as busy; bounds worst-case waiting.
- Keeps a human in the loop for ambulance priority by default and measures the false-alarm rate.
- Authenticates operators, records every action, refuses production start without credentials.

## What is still required before connecting to a real signal
| Requirement | Why |
|---|---|
| **Independent hardware conflict monitor / MMU** | Hardware must physically prevent conflicting greens regardless of any software bug. The software is *not* a substitute. |
| Certified signal controller as the final authority | This system should *recommend* timings to a certified controller (e.g. via NTCIP), not drive lamps itself. |
| Validated ambulance model | Train on local, diverse data; evaluate with `evaluate_ambulance.py` on hours of negative footage; monitor false-alarm rate. |
| Authenticated emergency inputs | Vision alone can be wrong or spoofed. Production preemption usually uses authenticated emitters (GPS/radio/optical, e.g. Opticom-class systems) or CAD integration. |
| Pedestrian safety | Real crossings need push-buttons / certified detection, accessible signals and legally mandated walk + clearance times. |
| Redundancy & watchdogs | Dual controller, heartbeat to the hardware, safe default (flashing red) on software failure. |
| Cybersecurity review | TLS everywhere, network segmentation, secret management, patching, penetration test. |
| Approval | Written approval from the traffic authority and a staged, supervised pilot. |

## Camera-feed changes are a security-sensitive feature
Letting a web UI choose what the server connects to can be abused (SSRF: reaching internal services or the cloud metadata endpoint). Mitigations in place: admin-only, every change audited, strict source types, blocked address ranges, masked credentials, test-before-apply. Residual risks to be aware of: a hostname can change its DNS answer between validation and connection (DNS rebinding); camera passwords are stored in plain text in `backend/python/data/feeds.json` (owner-only permissions; use disk encryption and restrict server access); and an admin account compromise lets an attacker blind a camera, which the controller treats as a busy approach rather than a free one.

## Operating guidance
- Keep `EMERGENCY_VISION_MODE=confirm`. Only consider `auto` after a documented validation.
- Never expose ports 5001/8000 to the internet; use a VPN or TLS reverse proxy.
- Set strong, unique passwords and `AUTH_SECRET`. Leave `NODE_ENV=production` on in any shared environment.
- The same video on all four approaches is a demo. Use independent cameras per approach, mounted to see the stop line and queue.
- Treat the "AI vs fixed" numbers as indicative, not proof: compare equal periods under similar traffic.
