'use strict';
/**
 * Signal controller state machine (no I/O, injectable clock => unit-testable).
 *
 * Safety invariants (enforced by test/controller.test.js):
 *   1. Only one approach is ever GREEN or YELLOW at a time.
 *   2. Every change of right-of-way goes GREEN -> YELLOW -> ALL_RED -> GREEN.
 *      Emergency preemption, manual override and mode changes all obey this;
 *      none of them can skip the yellow or the all-red clearance.
 *   3. Yellow / all-red durations never fall below the configured minimums.
 *   4. A lane whose camera is blind or stale is assumed busy, so it is still
 *      served and can never starve.
 *   5. If the vision feed dies the controller falls back to fixed-cycle control
 *      and returns to adaptive control only after the feed has been stable.
 *
 * NOT a certified controller. See docs/SAFETY.md.
 */
const LANES = ['north', 'east', 'south', 'west'];
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function blankLane() {
  return {
    vehicles: 0, pedestrians: 0, queue: 0, avgSpeed: 0, cumulativeVehicles: 0,
    trackedVehicles: [], classCounts: {}, ambulance: false, confidence: 0, boxes: [], ambulanceBoxes: [],
    camera: 'unknown', fps: 0, inferMs: 0, stale: true,
  };
}

/** Defensive copy of one lane's detection payload (the endpoint is network-facing). */
function sanitizeLane(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const boxes = (Array.isArray(r.boxes) ? r.boxes : []).slice(0, 120);
  const ambBoxes = (Array.isArray(r.ambulanceBoxes) ? r.ambulanceBoxes : []).slice(0, 20);
  const lastFrameAt = num(r.lastFrameAt, 0);
  const classCounts = {};
  if (r.classCounts && typeof r.classCounts === 'object' && !Array.isArray(r.classCounts)) {
    for (const [k, v] of Object.entries(r.classCounts).slice(0, 8)) classCounts[String(k).slice(0, 20)] = clamp(Math.round(num(v)), 0, 500);
  }
  return {
    vehicles: clamp(Math.round(num(r.vehicles)), 0, 500),
    pedestrians: clamp(Math.round(num(r.pedestrians)), 0, 500),
    queue: clamp(Math.round(num(r.queue)), 0, 500),
    avgSpeed: clamp(num(r.avgSpeed), 0, 1000),
    cumulativeVehicles: Math.max(0, Math.round(num(r.cumulativeVehicles))),
    trackedVehicles: (Array.isArray(r.trackedVehicles) ? r.trackedVehicles : []).slice(0, 120),
    classCounts,
    ambulance: r.ambulance === true,
    confidence: clamp(num(r.confidence), 0, 1),
    boxes, ambulanceBoxes: ambBoxes,
    camera: typeof r.camera === 'string' ? r.camera.slice(0, 24) : 'unknown',
    fps: clamp(num(r.fps), 0, 240),
    inferMs: clamp(num(r.inferMs), 0, 60000),
    stale: true, // set by ingest() using the sender's own clock
    lastFrameAt,
  };
}

class SignalController {
  constructor({ config, clock = Date, onEvent = () => {}, onAlert = () => {} }) {
    this.cfg = config;
    this.clock = clock;
    this.onEvent = onEvent;
    this.onAlert = onAlert;
    const now = clock.now();
    this.startedAt = now;
    this.lastTick = now;

    this.mode = 'AI';
    this.fallback = false;
    this.recoverMs = 0;
    this.sensorOnline = false;
    this.lastPing = 0;
    this.engine = 'starting';
    this.ambulanceDetector = 'not_configured';
    this.weather = 'Clear';
    this.visibility = 'good';
    this.lighting = 'day';

    this.lanes = Object.fromEntries(LANES.map((l) => [l, blankLane()]));
    this.laneStaleMs = Object.fromEntries(LANES.map((l) => [l, 0]));

    this.phase = 'ALL_RED';
    this.active = 'north';
    this.remainingMs = this.cfg.signal.allRedSeconds * 1000 + 2000; // startup red
    this.elapsedMs = 0;
    this.gapMs = 0;
    this.waitSince = Object.fromEntries(LANES.map((l) => [l, now]));
    this.lastWalkAt = 0;
    this.walking = false;

    this.emergency = null;   // { lane, source, startedAt, elapsedMs, clearMs }
    this.request = null;     // pending preemption { lane, source, requestedAt }
    this.queue = [];         // further emergency requests waiting their turn
    this.manual = null;      // { lane, expiresAt }
    this.suppress = {};      // lane -> true while a dismissed/expired ambulance stays in view

    this.alerts = [];
    this.alertSeq = 0;

    this.metrics = {
      cycles: 0, emergencyEvents: 0,
      byMode: { AI: this._blankModeStats(), STATIC: this._blankModeStats() },
      alerts: { raised: 0, approved: 0, dismissed: 0, expired: 0, cleared: 0 },
      emergencyResponseMs: [],
    };
  }

  _blankModeStats() { return { servedWithDemand: 0, totalWaitMs: 0, maxWaitMs: 0, greens: 0 }; }
  now() { return this.clock.now(); }
  log(type, message) { this.onEvent(type, message); }

  // ------------------------------------------------------------------ input
  /** Accept a vision-service payload. Freshness uses *our* clock, not the sender's. */
  ingest(payload) {
    const data = payload && typeof payload === 'object' ? payload : {};
    const now = this.now();
    this.lastPing = now;
    if (typeof data.engine === 'string') this.engine = data.engine.slice(0, 40);
    if (typeof data.weather === 'string') this.weather = data.weather.slice(0, 40);
    if (['good', 'reduced', 'poor'].includes(data.visibility)) this.visibility = data.visibility;
    if (['day', 'dusk', 'night'].includes(data.lighting)) this.lighting = data.lighting;
    if (typeof data.ambulanceDetector === 'string') this.ambulanceDetector = data.ambulanceDetector.slice(0, 40);
    const senderTs = num(data.timestamp, 0);
    for (const lane of LANES) {
      if (!data[lane]) continue;
      const clean = sanitizeLane(data[lane]);
      // A frame is stale when the sender's own clock says the last decoded frame is old.
      clean.stale = !clean.lastFrameAt || (senderTs > 0 && senderTs - clean.lastFrameAt > this.cfg.system.laneTimeoutMs);
      this.lanes[lane] = clean;
    }
  }

  laneHealthy(l) {
    const d = this.lanes[l];
    return this.sensorOnline && d.camera === 'online' && !d.stale;
  }
  laneHealth(l) {
    if (!this.sensorOnline) return 'offline';
    const d = this.lanes[l];
    if (d.camera !== 'online') return 'offline';
    return d.stale ? 'degraded' : 'ok';
  }
  /** Demand estimate. Blind lanes are assumed busy so they are never starved. */
  demand(l) {
    if (!this.laneHealthy(l)) return this.cfg.signal.degradedAssumedDemand;
    const d = this.lanes[l];
    return Math.max(d.vehicles, d.queue);
  }
  waitSeconds(l) { return Math.max(0, (this.now() - this.waitSince[l]) / 1000); }

  // ------------------------------------------------------------------- tick
  tick() {
    const now = this.now();
    let dt = now - this.lastTick;
    if (dt <= 0) return;
    dt = Math.min(dt, 2000);
    this.lastTick = now;
    this._updateSensor(now, dt);
    this._updateVision(now);
    this._updateAlerts(now);
    this.elapsedMs += dt;
    if (this.phase === 'GREEN') this._tickGreen(dt, now);
    else {
      this.remainingMs -= dt;
      if (this.remainingMs <= 0) this._phaseEnded(now);
    }
  }

  _updateSensor(now, dt) {
    const online = !!this.lastPing && now - this.lastPing < this.cfg.system.sensorTimeoutMs;
    if (online !== this.sensorOnline) {
      this.sensorOnline = online;
      if (!online && this.lastPing) this.log('warning', 'Vision feed lost.');
      if (online) this.log('success', 'Vision feed online.');
    }
    const booting = this.lastPing === 0 && now - this.startedAt < this.cfg.system.startupGraceSeconds * 1000;
    if (this.mode === 'AI' && !online && !booting) {
      this.mode = 'STATIC'; this.fallback = true; this.recoverMs = 0;
      this.log('warning', 'Vision feed unavailable. Fixed-cycle fail-safe mode engaged.');
    } else if (this.mode === 'STATIC' && this.fallback && online) {
      this.recoverMs += dt;
      if (this.recoverMs >= this.cfg.system.autoRecoverSeconds * 1000) {
        this.mode = 'AI'; this.fallback = false; this.recoverMs = 0;
        this.log('success', 'Vision feed stable. Adaptive control restored.');
      }
    } else this.recoverMs = 0;
  }

  // -------------------------------------------------- vision -> emergencies
  _updateVision(now) {
    for (const l of LANES) if (this.suppress[l] && !this.lanes[l].ambulance) delete this.suppress[l];
    if (!this.sensorOnline) return;
    // Operator chose fixed-cycle on purpose -> vision is ignored. During automatic fail-safe
    // recovery (feed back, not yet trusted) alerts may still be raised for a human to confirm.
    if (this.mode === 'STATIC' && !this.fallback) return;
    const em = this.cfg.emergency;
    if (em.visionMode === 'off') return;
    const urgent = LANES
      .filter((l) => this.lanes[l].ambulance && !this.suppress[l] && this.lanes[l].confidence >= em.minConfidence)
      .sort((a, b) => this.lanes[b].confidence - this.lanes[a].confidence);
    for (const lane of urgent) {
      if (em.visionMode === 'auto') {
        if (this.mode !== 'AI') continue; // never auto-preempt on an untrusted (recovering) feed
        this.requestEmergency(lane, 'vision', { confidence: this.lanes[lane].confidence });
      } else this._raiseAlert(lane, now);
    }
  }

  _raiseAlert(lane, now) {
    if (this.emergency?.lane === lane || this.request?.lane === lane || this.queue.some((q) => q.lane === lane)) return;
    const conf = this.lanes[lane].confidence;
    const existing = this.alerts.find((a) => a.lane === lane && a.status === 'pending');
    if (existing) { existing.confidence = conf; existing.lastSeenAt = now; return; }
    const alert = {
      id: ++this.alertSeq, lane, confidence: conf, status: 'pending',
      createdAt: now, lastSeenAt: now, expiresAt: now + this.cfg.emergency.confirmTimeoutSeconds * 1000,
    };
    this.alerts.unshift(alert);
    this.alerts = this.alerts.slice(0, 50);
    this.metrics.alerts.raised++;
    this.log('emergency', `Possible ambulance on ${lane.toUpperCase()} approach (${Math.round(conf * 100)}%). Operator confirmation required.`);
    this.onAlert(alert);
  }

  _updateAlerts(now) {
    for (const a of this.alerts) {
      if (a.status !== 'pending') continue;
      if (!this.lanes[a.lane].ambulance) {
        a.status = 'cleared'; a.resolvedAt = now; this.metrics.alerts.cleared++;
        this.log('info', `Ambulance alert on ${a.lane.toUpperCase()} cleared (vehicle left view).`);
      } else if (now >= a.expiresAt) {
        a.status = 'expired'; a.resolvedAt = now; this.metrics.alerts.expired++;
        this.suppress[a.lane] = true;
        this.log('warning', `Ambulance alert on ${a.lane.toUpperCase()} expired without operator response.`);
      }
    }
  }

  approveAlert(id, actor = 'operator') {
    const a = this.alerts.find((x) => x.id === Number(id));
    if (!a) return { ok: false, status: 404, error: 'Alert not found' };
    if (a.status !== 'pending') return { ok: false, status: 409, error: `Alert already ${a.status}` };
    a.status = 'approved'; a.resolvedAt = this.now(); a.resolvedBy = actor;
    this.metrics.alerts.approved++;
    this.requestEmergency(a.lane, 'vision-approved', { confidence: a.confidence });
    return { ok: true, alert: a };
  }
  dismissAlert(id, actor = 'operator') {
    const a = this.alerts.find((x) => x.id === Number(id));
    if (!a) return { ok: false, status: 404, error: 'Alert not found' };
    if (a.status !== 'pending') return { ok: false, status: 409, error: `Alert already ${a.status}` };
    a.status = 'dismissed'; a.resolvedAt = this.now(); a.resolvedBy = actor;
    this.suppress[a.lane] = true;
    this.metrics.alerts.dismissed++;
    this.log('info', `Ambulance alert on ${a.lane.toUpperCase()} dismissed as false alarm by ${actor}.`);
    return { ok: true, alert: a };
  }

  // ------------------------------------------------------------- emergency
  requestEmergency(lane, source = 'operator', meta = {}) {
    if (!LANES.includes(lane)) return { ok: false, status: 400, error: 'A valid lane is required' };
    if (this.emergency?.lane === lane || this.request?.lane === lane) return { ok: true, status: 'already_active' };
    if (this.queue.some((q) => q.lane === lane)) return { ok: true, status: 'already_queued' };
    this.metrics.emergencyEvents++;
    this.manual = null;
    const entry = { lane, source, meta, requestedAt: this.now() };
    if (this.emergency || this.request) {
      this.queue.push(entry);
      this.log('emergency', `Emergency on ${lane.toUpperCase()} queued behind the active emergency.`);
      return { ok: true, status: 'queued' };
    }
    this.log('emergency', `Emergency priority requested for ${lane.toUpperCase()} approach (${source}).`);
    this.request = entry;
    if (this.phase === 'GREEN') {
      if (this.active === lane) this._grantEmergency();
      else this._toYellow('emergency preemption');
    }
    return { ok: true, status: 'requested' };
  }

  _grantEmergency() {
    const r = this.request;
    this.request = null;
    this.emergency = { lane: r.lane, source: r.source, startedAt: this.now(), elapsedMs: 0, clearMs: 0 };
    const latency = this.now() - r.requestedAt;
    this.metrics.emergencyResponseMs.push(latency);
    if (this.metrics.emergencyResponseMs.length > 50) this.metrics.emergencyResponseMs.shift();
    this._setPhase('GREEN', this.cfg.emergency.maxSeconds * 1000, r.lane);
    this.log('emergency', `Emergency green granted to ${r.lane.toUpperCase()} (response ${(latency / 1000).toFixed(1)} s).`);
  }

  _finishEmergency(reason) {
    const em = this.emergency;
    if (!em) return;
    if (em.source.startsWith('vision') && this.lanes[em.lane].ambulance) this.suppress[em.lane] = true;
    this.log('success', `Emergency priority released on ${em.lane.toUpperCase()} approach (${reason}).`);
    this.emergency = null;
    while (this.queue.length) {
      const next = this.queue.shift();
      const stillThere = !next.source.startsWith('vision') || this.lanes[next.lane].ambulance;
      if (stillThere) { this.request = next; break; }
    }
  }

  releaseEmergency(actor = 'operator') {
    if (!this.emergency && !this.request && !this.queue.length) return { ok: true, status: 'none_active' };
    this.queue = [];
    if (this.request && !this.emergency) { this.log('info', `Pending emergency request cancelled by ${actor}.`); this.request = null; return { ok: true, status: 'cancelled' }; }
    this._finishEmergency(`released by ${actor}`);
    this.request = null;
    if (this.phase === 'GREEN') this._toYellow('emergency released');
    return { ok: true, status: 'released' };
  }

  // ------------------------------------------------------- manual override
  setManual(lane, durationSeconds) {
    if (!LANES.includes(lane)) return { ok: false, status: 400, error: 'A valid lane is required' };
    if (!Number.isInteger(durationSeconds) || durationSeconds < 5 || durationSeconds > 60) {
      return { ok: false, status: 400, error: 'durationSeconds must be an integer from 5 to 60' };
    }
    if (this.emergency || this.request) return { ok: false, status: 409, error: 'Emergency priority is active; release it first' };
    this.manual = { lane, expiresAt: this.now() + durationSeconds * 1000 };
    this.log('warning', `Operator signal override requested for ${lane.toUpperCase()} (${durationSeconds} s).`);
    if (this.phase === 'GREEN' && this.active !== lane) this._toYellow('manual override');
    return { ok: true };
  }
  clearManual() {
    if (!this.manual) return { ok: true };
    this.manual = null;
    this.log('info', 'Manual override cleared.');
    if (this.phase === 'GREEN') this._toYellow('manual override cleared');
    return { ok: true };
  }

  setMode(mode) {
    if (!['AI', 'STATIC'].includes(mode)) return { ok: false, status: 400, error: 'mode must be AI or STATIC' };
    this.mode = mode; this.fallback = false; this.recoverMs = 0;
    this.manual = null; this.request = null; this.queue = []; this.suppress = {};
    if (this.emergency) this._finishEmergency('mode changed');
    if (this.phase === 'GREEN') this._toYellow('mode change');
    this.log('info', `Control mode changed to ${mode}.`);
    return { ok: true, mode };
  }

  // ------------------------------------------------------- phase handling
  _setPhase(phase, ms, lane) {
    this.phase = phase; this.remainingMs = ms; this.elapsedMs = 0; this.gapMs = 0;
    if (lane) this.active = lane;
  }
  _toYellow() {
    if (this.phase !== 'GREEN') return;
    this._setPhase('YELLOW', this.cfg.signal.yellowSeconds * 1000);
  }

  _tickGreen(dt, now) {
    const s = this.cfg.signal;
    const em = this.emergency;
    if (em && em.lane === this.active) {
      em.elapsedMs += dt;
      const lane = this.lanes[em.lane];
      let release = null;
      if (em.source.startsWith('vision')) {
        const still = this.sensorOnline && lane.ambulance;
        em.clearMs = still ? 0 : em.clearMs + dt;
        if (em.clearMs >= this.cfg.emergency.clearSeconds * 1000) release = 'ambulance cleared the approach';
      } else if (em.elapsedMs >= this.cfg.emergency.operatorHoldSeconds * 1000) release = 'operator hold time elapsed';
      if (em.elapsedMs >= this.cfg.emergency.maxSeconds * 1000) release = 'maximum emergency time reached';
      if (release) { this._finishEmergency(release); this._toYellow(); return; }
      this.remainingMs = Math.max(1000, this.cfg.emergency.maxSeconds * 1000 - em.elapsedMs);
      return;
    }
    if (this.manual && this.manual.lane === this.active) {
      if (now >= this.manual.expiresAt) {
        this.manual = null;
        this.log('info', 'Manual signal override expired; automatic control resumed.');
        this._toYellow();
      } else this.remainingMs = this.manual.expiresAt - now;
      return;
    }
    this.remainingMs -= dt;
    if (this.mode === 'AI' && this.elapsedMs >= s.minGreenSeconds * 1000) {
      this.gapMs = this.demand(this.active) === 0 ? this.gapMs + dt : 0;
      const othersWaiting = LANES.some((l) => l !== this.active && this.demand(l) > 0);
      if (this.gapMs >= s.gapOutSeconds * 1000 && othersWaiting) {
        this.log('info', `Gap-out: ${this.active.toUpperCase()} approach empty, ending green early.`);
        this._toYellow(); return;
      }
      if (this.remainingMs <= 2000 && this.demand(this.active) >= 3 && this.elapsedMs + s.extendSeconds * 1000 <= s.maxGreenSeconds * 1000) {
        this.remainingMs += s.extendSeconds * 1000;
      }
    }
    if (this.remainingMs <= 0) this._toYellow();
  }

  _phaseEnded(now) {
    if (this.phase === 'YELLOW') {
      const extra = this.visibility === 'poor' ? 1000 : 0; // longer clearance in poor visibility
      this.waitSince[this.active] = now;
      this._setPhase('ALL_RED', this.cfg.signal.allRedSeconds * 1000 + extra);
    } else if (this.phase === 'WALK') {
      this.walking = false;
      this._startNextGreen(now, false);
    } else this._startNextGreen(now, true);
  }

  _startNextGreen(now, allowWalk) {
    if (this.request) { this._grantEmergency(); return; }
    if (this.manual && now >= this.manual.expiresAt) this.manual = null;
    if (this.manual) {
      this._setPhase('GREEN', this.manual.expiresAt - now, this.manual.lane);
      return;
    }
    if (allowWalk && this._walkDue(now)) {
      this.lastWalkAt = now; this.walking = true;
      this._setPhase('WALK', this.cfg.pedestrian.walkSeconds * 1000);
      this.log('warning', `Pedestrian presence detected; ${this.cfg.pedestrian.walkSeconds}-second all-red walk interval started.`);
      return;
    }
    const lane = this.mode === 'STATIC' ? this._nextLane(this.active) : this._pickLane(now);
    const stats = this.metrics.byMode[this.mode];
    const waited = now - this.waitSince[lane];
    if (this.mode === 'STATIC' || this.demand(lane) > 0) {
      stats.servedWithDemand++; stats.totalWaitMs += waited; stats.maxWaitMs = Math.max(stats.maxWaitMs, waited);
    }
    stats.greens++; this.metrics.cycles++;
    this._setPhase('GREEN', this._greenMs(lane), lane);
  }

  _walkDue(now) {
    if (!this.cfg.pedestrian.enabled) return false;
    const peds = LANES.reduce((n, l) => n + (this.laneHealthy(l) ? this.lanes[l].pedestrians : 0), 0);
    return peds > 0 && now - this.lastWalkAt > this.cfg.pedestrian.cooldownSeconds * 1000;
  }
  _nextLane(l) { return LANES[(LANES.indexOf(l) + 1) % LANES.length]; }

  _pickLane(now) {
    const s = this.cfg.signal;
    let best = null;
    for (const l of LANES) {
      const wait = (now - this.waitSince[l]) / 1000;
      // Past the max-red limit a lane is forced; among forced lanes the longest-waiting wins.
      const forced = wait >= s.maxRedSeconds ? 1e6 + wait : 0;
      const peds = this.laneHealthy(l) ? this.lanes[l].pedestrians : 0;
      const score = forced + this.demand(l) * s.weightVehicle + wait * s.weightWait + peds * s.weightPedestrian;
      // Ties keep the earlier lane in N-E-S-W order.
      if (!best || score > best.score + 1e-9) best = { lane: l, score };
    }
    return best.lane;
  }

  _greenMs(lane) {
    const s = this.cfg.signal;
    if (this.mode === 'STATIC') return s.fixedGreenSeconds * 1000;
    const d = this.lanes[lane];
    const load = this.laneHealthy(lane) ? d.vehicles + d.queue * 0.5 : s.degradedAssumedDemand;
    return clamp(s.baseGreenSeconds + s.secondsPerVehicle * load, s.minGreenSeconds, s.maxGreenSeconds) * 1000;
  }

  // ----------------------------------------------------------------- output
  congestion(l) {
    const d = this.lanes[l];
    const load = Math.max(d.vehicles, d.queue * 1.5);
    const c = this.cfg.congestion;
    return load >= c.severe ? 'SEVERE' : load >= c.high ? 'HIGH' : load >= c.moderate ? 'MODERATE' : 'LOW';
  }

  signalFor(l) {
    if (this.phase === 'GREEN' || this.phase === 'YELLOW') return l === this.active ? this.phase : 'RED';
    return 'RED';
  }

  getState() {
    const lanes = {};
    let totalVehicles = 0, totalPeds = 0, totalQueue = 0;
    for (const l of LANES) {
      const d = this.lanes[l];
      const signal = this.signalFor(l);
      lanes[l] = {
        ...d, signal,
        time: l === this.active && (this.phase === 'GREEN' || this.phase === 'YELLOW') ? Math.max(0, Math.ceil(this.remainingMs / 1000)) : 0,
        waitSeconds: signal === 'RED' ? Math.round(this.waitSeconds(l)) : 0,
        health: this.laneHealth(l), congestion: this.congestion(l),
      };
      totalVehicles += d.vehicles; totalPeds += d.pedestrians; totalQueue += d.queue;
    }
    const resp = this.metrics.emergencyResponseMs;
    return {
      mode: this.mode, fallback: this.fallback, weather: this.weather, visibility: this.visibility, lighting: this.lighting,
      phase: this.phase, activeLane: this.active,
      pedestrianPhase: this.phase === 'WALK',
      walkRemaining: this.phase === 'WALK' ? Math.ceil(this.remainingMs / 1000) : 0,
      emergency: !!(this.emergency || this.request),
      emergencyLane: this.emergency?.lane || this.request?.lane || null,
      emergencySource: this.emergency?.source || this.request?.source || null,
      emergencyQueue: this.queue.map((q) => q.lane),
      manual: this.manual ? { lane: this.manual.lane, remainingSeconds: Math.max(0, Math.ceil((this.manual.expiresAt - this.now()) / 1000)) } : null,
      sensorOnline: this.sensorOnline, engine: this.sensorOnline ? 'online' : 'offline',
      visionEngine: this.engine, ambulanceDetector: this.ambulanceDetector,
      lastDetectionAt: this.lastPing || null,
      alerts: this.alerts.filter((a) => a.status === 'pending'),
      lanes, ...lanes,
      metrics: {
        cycles: this.metrics.cycles, emergencyEvents: this.metrics.emergencyEvents,
        totalVehicles, totalPedestrians: totalPeds, totalQueue,
        totalCumulative: LANES.reduce((n, l) => n + this.lanes[l].cumulativeVehicles, 0),
        avgEmergencyResponseSeconds: resp.length ? +(resp.reduce((a, b) => a + b, 0) / resp.length / 1000).toFixed(1) : null,
        alerts: { ...this.metrics.alerts },
        falseAlarmRate: (this.metrics.alerts.approved + this.metrics.alerts.dismissed) > 0
          ? +(this.metrics.alerts.dismissed / (this.metrics.alerts.approved + this.metrics.alerts.dismissed)).toFixed(2) : null,
        byMode: Object.fromEntries(Object.entries(this.metrics.byMode).map(([m, s]) => [m, {
          greens: s.greens, avgWaitSeconds: s.servedWithDemand ? +(s.totalWaitMs / s.servedWithDemand / 1000).toFixed(1) : null,
          maxWaitSeconds: +(s.maxWaitMs / 1000).toFixed(1),
        }])),
        uptimeSeconds: Math.round((this.now() - this.startedAt) / 1000),
      },
    };
  }
}

module.exports = { SignalController, LANES, sanitizeLane };
