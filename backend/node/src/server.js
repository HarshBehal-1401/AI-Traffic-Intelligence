'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');
const express = require('express');
const cors = require('cors');
const { Server } = require('socket.io');

const { SignalController, LANES } = require('./controller');
const { RULES, applyPatch, loadConfig, saveConfig } = require('./config');
const { createAuth, createRateLimiter } = require('./auth');
const { createStore, toCsv } = require('./store');
const { maskFeed, validateFeedBody, visionCall } = require('./feeds');
const pkg = require('../package.json');

/** Minimal .env loader (no dependency). Existing environment variables win. */
function loadDotEnv(files) {
  for (const f of files) {
    try {
      if (!fs.existsSync(f)) continue;
      for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
        if (!m || line.trim().startsWith('#')) continue;
        if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
      }
    } catch { /* ignore unreadable env file */ }
  }
}

function createApp({ env = process.env, clock = Date, dataDir, fetchImpl } = {}) {
  const production = env.NODE_ENV === 'production';
  const auth = createAuth(env, clock);
  if (production && !auth.authRequired) throw new Error('Refusing to start in production without ADMIN_/OPERATOR_ credentials (or OPERATOR_API_KEY).');
  if (production && !env.VISION_API_KEY) throw new Error('Refusing to start in production without VISION_API_KEY.');
  if (production && !env.AUTH_SECRET) console.warn('AUTH_SECRET is unset: login tokens will be invalidated on every restart.');

  const store = createStore(dataDir || env.DATA_DIR || path.join(__dirname, '..', 'data'));
  const configFile = store.file('config.json');
  let config = loadConfig(configFile, env);

  const events = store.tail('events.jsonl', 200).reverse(); // newest first
  const auditTrail = store.tail('audit.jsonl', 200).reverse();
  const history = store.tail('history.jsonl', 2880);

  const allowedOrigins = (env.CORS_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173').split(',').map((x) => x.trim()).filter(Boolean);
  const originOk = (origin) => !origin || allowedOrigins.includes('*') || allowedOrigins.includes(origin);
  const publicRead = (env.PUBLIC_READ || 'true').toLowerCase() !== 'false';
  const vision = { baseUrl: (env.VISION_URL || 'http://127.0.0.1:8000').replace(/\/+$/, ''), key: env.VISION_API_KEY || '' };
  const doFetch = fetchImpl || globalThis.fetch;

  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, { cors: { origin: (o, cb) => cb(null, originOk(o)), methods: ['GET', 'POST'] } });

  function pushEvent(type, message) {
    const event = { id: `${clock.now()}-${Math.random().toString(36).slice(2, 7)}`, at: new Date(clock.now()).toISOString(), type, message };
    events.unshift(event);
    if (events.length > 200) events.length = 200;
    store.append('events.jsonl', event);
    io.emit('event', event);
  }
  const controller = new SignalController({
    config, clock,
    onEvent: pushEvent,
    onAlert: (alert) => io.emit('alert', alert),
  });

  function audit(req, action, details = {}) {
    const entry = { at: new Date(clock.now()).toISOString(), actor: req.user?.username || 'unknown', role: req.user?.role || null, ip: req.ip, action, details };
    auditTrail.unshift(entry);
    if (auditTrail.length > 200) auditTrail.length = 200;
    store.append('audit.jsonl', entry);
  }

  // ---------------------------------------------------------------- middleware
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY === 'true');
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' });
    next();
  });
  app.use(cors({ origin: (o, cb) => cb(null, originOk(o)), allowedHeaders: ['Content-Type', 'Authorization', 'x-operator-key', 'x-vision-key'] }));
  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => { req.user = auth.identify(req.headers); next(); });

  const need = (role) => (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required' });
    if (!auth.has(req.user, role)) return res.status(403).json({ error: `${role} role required` });
    next();
  };
  const readable = publicRead ? (req, res, next) => next() : need('viewer');

  io.use((socket, next) => {
    if (publicRead) return next();
    const user = auth.identify({ authorization: `Bearer ${socket.handshake.auth?.token || ''}` });
    return auth.has(user, 'viewer') ? next() : next(new Error('unauthorized'));
  });

  // -------------------------------------------------------------------- routes
  const state = () => controller.getState();

  app.get('/health', (req, res) => {
    const s = state();
    res.json({ status: 'ok', version: pkg.version, mode: s.mode, sensorOnline: s.sensorOnline, ambulanceDetector: s.ambulanceDetector,
      authRequired: auth.authRequired, uptimeSeconds: s.metrics.uptimeSeconds });
  });

  // ---- auth
  const loginLimiter = createRateLimiter({ max: 5, windowMs: 60_000, clock });
  app.post('/auth/login', (req, res) => {
    if (!auth.authRequired) return res.json({ authRequired: false, user: req.user });
    if (loginLimiter.blocked(req.ip)) return res.status(429).json({ error: 'Too many failed attempts. Try again in a minute.' });
    const { username, password } = req.body || {};
    const result = auth.login(String(username || ''), String(password || ''));
    if (!result) {
      loginLimiter.take(req.ip);
      store.append('audit.jsonl', { at: new Date(clock.now()).toISOString(), actor: String(username || '').slice(0, 40), ip: req.ip, action: 'login_failed', details: {} });
      return res.status(401).json({ error: 'Invalid username or password' });
    }
    loginLimiter.reset(req.ip);
    req.user = result.user;
    audit(req, 'login');
    res.json({ authRequired: true, ...result });
  });
  app.get('/auth/me', (req, res) => res.json({ authRequired: auth.authRequired, publicRead, user: req.user }));

  // ---- read-only
  app.get('/status', readable, (req, res) => res.json(state()));
  app.get('/events', readable, (req, res) => res.json(events.slice(0, 100)));
  app.get('/alerts', readable, (req, res) => res.json(controller.alerts));
  app.get('/analytics', readable, (req, res) => {
    const limit = Math.min(2880, Math.max(1, Number(req.query.limit) || 360));
    const s = state();
    res.json({ samples: history.slice(-limit), summary: s.metrics, generatedAt: new Date(clock.now()).toISOString() });
  });
  app.get('/diagnostics', readable, (req, res) => {
    const s = state();
    res.json({ mode: s.mode, fallback: s.fallback, sensorOnline: s.sensorOnline, engine: s.engine, visionEngine: s.visionEngine,
      ambulanceDetector: s.ambulanceDetector, weather: s.weather, visibility: s.visibility, lighting: s.lighting,
      lanes: Object.fromEntries(LANES.map((l) => [l, { camera: s.lanes[l].camera, health: s.lanes[l].health, fps: s.lanes[l].fps,
        vehicles: s.lanes[l].vehicles, pedestrians: s.lanes[l].pedestrians, queue: s.lanes[l].queue }])) });
  });
  app.get('/config', readable, (req, res) => res.json({ config, bounds: RULES }));
  app.get('/audit', need('operator'), (req, res) => res.json(auditTrail.slice(0, 100)));

  app.get('/export/analytics.csv', readable, (req, res) => {
    res.type('text/csv').set('Content-Disposition', 'attachment; filename="traffic-analytics.csv"').send(toCsv(history, [
      { key: 'at', label: 'timestamp' }, { key: 'mode', label: 'mode' }, { key: 'phase', label: 'phase' },
      { key: 'totalVehicles', label: 'vehicles' }, { key: 'totalPedestrians', label: 'pedestrians' }, { key: 'totalQueue', label: 'queued_vehicles' },
      { key: 'cumulative', label: 'cumulative_count' },
      ...LANES.flatMap((l) => [
        { label: `${l}_vehicles`, get: (r) => r.lanes?.[l]?.vehicles }, { label: `${l}_queue`, get: (r) => r.lanes?.[l]?.queue },
      ]),
    ]));
  });
  app.get('/export/events.csv', readable, (req, res) => {
    res.type('text/csv').set('Content-Disposition', 'attachment; filename="traffic-events.csv"').send(toCsv([...events].reverse(), [
      { key: 'at', label: 'timestamp' }, { key: 'type', label: 'type' }, { key: 'message', label: 'message' },
    ]));
  });

  // ---- vision input (machine-to-machine)
  app.post('/detections', (req, res) => {
    const key = env.VISION_API_KEY;
    if (key && req.get('x-vision-key') !== key) return res.status(401).json({ error: 'Vision engine authentication required' });
    controller.ingest(req.body);
    res.json({ success: true, receivedAt: clock.now() });
  });

  // ---- operator controls
  app.post('/mode', need('operator'), (req, res) => {
    const r = controller.setMode(req.body?.mode);
    if (!r.ok) return res.status(r.status).json({ error: r.error });
    audit(req, 'set_mode', { mode: r.mode });
    res.json({ success: true, mode: r.mode });
  });
  app.post('/emergency/override', need('operator'), (req, res) => {
    const { active, lane } = req.body || {};
    if (active === true) {
      const r = controller.requestEmergency(lane, 'operator');
      if (!r.ok) return res.status(r.status).json({ error: r.error });
      audit(req, 'emergency_request', { lane, result: r.status });
      return res.json({ success: true, message: 'Emergency transition initiated', result: r.status });
    }
    if (active === false) {
      const r = controller.releaseEmergency(req.user.username);
      audit(req, 'emergency_release', { result: r.status });
      return res.json({ success: true, message: 'Emergency release initiated', result: r.status });
    }
    res.status(400).json({ error: 'active must be true or false' });
  });
  app.post('/signal/override', need('operator'), (req, res) => {
    const { lane, durationSeconds = 20 } = req.body || {};
    const r = controller.setManual(lane, durationSeconds);
    if (!r.ok) return res.status(r.status).json({ error: r.error });
    audit(req, 'manual_override', { lane, durationSeconds });
    res.json({ success: true, lane, durationSeconds });
  });
  app.post('/signal/override/clear', need('operator'), (req, res) => {
    controller.clearManual();
    audit(req, 'manual_override_clear');
    res.json({ success: true });
  });
  app.post('/alerts/:id/approve', need('operator'), (req, res) => {
    const r = controller.approveAlert(req.params.id, req.user.username);
    if (!r.ok) return res.status(r.status).json({ error: r.error });
    audit(req, 'alert_approve', { id: r.alert.id, lane: r.alert.lane });
    res.json({ success: true, alert: r.alert });
  });
  app.post('/alerts/:id/dismiss', need('operator'), (req, res) => {
    const r = controller.dismissAlert(req.params.id, req.user.username);
    if (!r.ok) return res.status(r.status).json({ error: r.error });
    audit(req, 'alert_dismiss', { id: r.alert.id, lane: r.alert.lane });
    res.json({ success: true, alert: r.alert });
  });

  // ---- camera feeds (proxied to the vision service, which enforces the strict source rules)
  const laneOf = (req, res) => {
    if (!LANES.includes(req.params.lane)) { res.status(400).json({ error: 'Unknown approach' }); return null; }
    return req.params.lane;
  };
  app.get('/feeds', need('operator'), async (req, res) => {
    const r = await visionCall(doFetch, vision, 'GET', '/feeds');
    res.status(r.status).json(r.data);
  });
  app.post('/feeds/:lane/test', need('admin'), async (req, res) => {
    const lane = laneOf(req, res); if (!lane) return;
    const v = validateFeedBody(req.body);
    if (!v.ok) return res.status(400).json({ error: v.error });
    const r = await visionCall(doFetch, vision, 'POST', `/feeds/${lane}/test`, v.body);
    res.status(r.status).json(r.data);
  });
  app.put('/feeds/:lane', need('admin'), async (req, res) => {
    const lane = laneOf(req, res); if (!lane) return;
    const v = validateFeedBody(req.body);
    if (!v.ok) return res.status(400).json({ error: v.error });
    const r = await visionCall(doFetch, vision, 'PUT', `/feeds/${lane}`, v.body);
    if (r.status === 200) {
      const shown = maskFeed(v.body.type, v.body.value);
      audit(req, 'feed_change', { lane, type: v.body.type, source: shown });
      pushEvent('warning', `Camera feed for ${lane.toUpperCase()} changed by ${req.user.username} (${v.body.type}: ${shown}).`);
    }
    res.status(r.status).json(r.data);
  });
  app.delete('/feeds/:lane', need('admin'), async (req, res) => {
    const lane = laneOf(req, res); if (!lane) return;
    const r = await visionCall(doFetch, vision, 'DELETE', `/feeds/${lane}`);
    if (r.status === 200) {
      audit(req, 'feed_reset', { lane });
      pushEvent('warning', `Camera feed for ${lane.toUpperCase()} reset to default by ${req.user.username}.`);
    }
    res.status(r.status).json(r.data);
  });

  // ---- admin
  app.put('/config', need('admin'), (req, res) => {
    const r = applyPatch(config, req.body);
    if (!r.ok) return res.status(400).json({ error: 'Invalid configuration', details: r.errors });
    config = r.config;
    controller.cfg = config;
    try { saveConfig(configFile, config); } catch (err) { return res.status(500).json({ error: `Config applied but not saved: ${err.message}` }); }
    audit(req, 'config_update', req.body);
    pushEvent('info', `Configuration updated by ${req.user.username}.`);
    res.json({ config });
  });

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Malformed JSON body' });
    console.error('Unhandled error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  // ---------------------------------------------------------- realtime loop
  let lastEmitSig = '';
  let lastEmitAt = 0;
  let lastSampleAt = 0;
  const loop = setInterval(() => {
    controller.tick();
    const now = clock.now();
    const c = controller;
    const sig = `${c.phase}|${c.active}|${Math.ceil(c.remainingMs / 1000)}|${c.mode}|${!!c.emergency}|${c.request?.lane || ''}|${c.alerts.filter((a) => a.status === 'pending').length}`;
    if (sig !== lastEmitSig || now - lastEmitAt >= 1000) {
      lastEmitSig = sig; lastEmitAt = now;
      io.emit('state_update', state());
    }
    if (now - lastSampleAt >= 10_000) {
      lastSampleAt = now;
      const s = state();
      const sample = {
        at: new Date(now).toISOString(), mode: s.mode, phase: s.phase,
        totalVehicles: s.metrics.totalVehicles, totalPedestrians: s.metrics.totalPedestrians,
        totalQueue: s.metrics.totalQueue, cumulative: s.metrics.totalCumulative,
        lanes: Object.fromEntries(LANES.map((l) => [l, { vehicles: s.lanes[l].vehicles, pedestrians: s.lanes[l].pedestrians, queue: s.lanes[l].queue }])),
      };
      if (c.sensorOnline) { history.push(sample); if (history.length > 2880) history.shift(); store.append('history.jsonl', sample); }
    }
  }, 250);
  loop.unref?.();

  io.on('connection', (socket) => socket.emit('state_update', state()));

  function shutdown() {
    clearInterval(loop);
    io.close();
    server.close();
  }
  return { app, server, io, controller, auth, store, shutdown, pushEvent };
}

if (require.main === module) {
  loadDotEnv([path.join(__dirname, '..', '.env'), path.join(__dirname, '..', '..', '..', '.env')]);
  const { server, auth, pushEvent, shutdown } = createApp();
  const PORT = Number(process.env.PORT || 5001);
  server.listen(PORT, () => {
    pushEvent('success', `Signal controller listening on ${PORT}`);
    console.log(`AIMOT signal controller v${pkg.version} listening on ${PORT}`);
    if (!auth.authRequired) console.warn('WARNING: no credentials configured. Running in open DEMO mode: anyone who can reach this port can control the signals.');
    else if (auth.ephemeralSecret) console.warn('AUTH_SECRET is unset: login sessions will reset when the server restarts.');
  });
  const stop = () => { console.log('Shutting down…'); shutdown(); setTimeout(() => process.exit(0), 300).unref(); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

module.exports = { createApp, loadDotEnv };
