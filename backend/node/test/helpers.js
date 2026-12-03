'use strict';
const { SignalController, LANES } = require('../src/controller');
const { DEFAULTS, clone } = require('../src/config');

function makeClock(start = 1_000_000) {
  const c = { t: start, now: () => c.t };
  return c;
}

function laneData(over = {}) {
  return { vehicles: 0, pedestrians: 0, queue: 0, avgSpeed: 0, cumulativeVehicles: 0, ambulance: false, confidence: 0,
    camera: 'online', fps: 25, boxes: [], ambulanceBoxes: [], trackedVehicles: [], ...over };
}

/** Build a controller on a fake clock with a live vision feed. */
function setup({ config, feed = true } = {}) {
  const clock = makeClock();
  const cfg = clone(DEFAULTS);
  cfg.emergency.visionMode = 'auto';
  if (config) for (const [g, v] of Object.entries(config)) Object.assign(cfg[g], v);
  const events = [];
  const ctl = new SignalController({ config: cfg, clock, onEvent: (type, message) => events.push({ type, message }) });
  const scene = Object.fromEntries(LANES.map((l) => [l, laneData({ lastFrameAt: clock.t })]));
  const api = {
    clock, ctl, events, scene, cfg,
    /** Set a lane's detection values and push a frame. */
    set(lane, over) { Object.assign(scene[lane], over); },
    push() {
      for (const l of LANES) scene[l].lastFrameAt = clock.t;
      ctl.ingest({ ...scene, timestamp: clock.t, engine: 'online', visibility: 'good', lighting: 'day' });
    },
    /** Advance simulated time in 250 ms steps, refreshing the vision feed each second. */
    run(seconds, { observe, keepFeed = true } = {}) {
      const steps = Math.round(seconds * 4);
      for (let i = 0; i < steps; i++) {
        clock.t += 250;
        if (keepFeed && feed && i % 4 === 0) api.push();
        ctl.tick();
        if (observe) observe(ctl);
      }
    },
    until(pred, maxSeconds = 120) {
      for (let i = 0; i < maxSeconds * 4; i++) { api.run(0.25); if (pred(ctl)) return true; }
      return false;
    },
  };
  if (feed) api.push();
  return api;
}

module.exports = { setup, makeClock, laneData, LANES };
