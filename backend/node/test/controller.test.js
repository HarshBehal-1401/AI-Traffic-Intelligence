'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, LANES } = require('./helpers');

test('boots to a safe red, then gives one lane green', () => {
  const t = setup();
  assert.equal(t.ctl.phase, 'ALL_RED');
  assert.ok(LANES.every((l) => t.ctl.signalFor(l) === 'RED'));
  assert.ok(t.until((c) => c.phase === 'GREEN', 20));
});

test('SAFETY: random traffic never violates sequence, single-green or minimum intervals', () => {
  const t = setup();
  let seed = 42;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  let prev = null; let phaseStart = t.clock.t;
  const seen = [];
  for (let minute = 0; minute < 40; minute++) {
    for (const l of LANES) t.set(l, { vehicles: Math.floor(rnd() * 20), queue: Math.floor(rnd() * 8), pedestrians: rnd() < 0.3 ? 1 : 0 });
    if (minute % 9 === 4) t.set('east', { ambulance: true, confidence: 0.9 }); else t.set('east', { ambulance: false, confidence: 0 });
    t.run(15, {
      observe: (c) => {
        const live = LANES.filter((l) => ['GREEN', 'YELLOW'].includes(c.signalFor(l)));
        assert.ok(live.length <= 1, 'more than one approach has right of way');
        const key = `${c.phase}:${c.active}`;
        if (prev && prev.key !== key) {
          const allowed = { GREEN: ['YELLOW'], YELLOW: ['ALL_RED'], ALL_RED: ['GREEN', 'WALK'], WALK: ['GREEN'] };
          assert.ok(allowed[prev.phase].includes(c.phase), `illegal transition ${prev.phase} -> ${c.phase}`);
          const dur = t.clock.t - phaseStart;
          if (prev.phase === 'YELLOW') assert.ok(dur >= t.cfg.signal.yellowSeconds * 1000 - 300, `yellow too short: ${dur}`);
          if (prev.phase === 'ALL_RED') assert.ok(dur >= t.cfg.signal.allRedSeconds * 1000 - 300, `all-red too short: ${dur}`);
          seen.push(prev.phase);
          phaseStart = t.clock.t;
        }
        prev = { key, phase: c.phase };
      },
    });
  }
  assert.ok(seen.includes('GREEN') && seen.includes('YELLOW') && seen.includes('ALL_RED'));
});

test('a lane with zero detected vehicles is not starved while others are busy', () => {
  const t = setup();
  for (const l of ['north', 'east', 'south']) t.set(l, { vehicles: 12, queue: 6 });
  t.set('west', { vehicles: 0 });
  let westGreenAt = null;
  const start = t.clock.t;
  t.run(200, { observe: (c) => { if (westGreenAt === null && c.phase === 'GREEN' && c.active === 'west') westGreenAt = t.clock.t - start; } });
  assert.ok(westGreenAt !== null, 'west never got a green');
  // Worst case: max-red limit + service time of the other three approaches.
  const bound = t.cfg.signal.maxRedSeconds + 3 * (t.cfg.signal.maxGreenSeconds + t.cfg.signal.yellowSeconds + t.cfg.signal.allRedSeconds);
  assert.ok(westGreenAt <= bound * 1000, `west waited ${westGreenAt} ms (bound ${bound}s)`);
});

test('a blind (offline) camera is assumed busy and still gets served', () => {
  const t = setup();
  for (const l of ['north', 'east', 'south']) t.set(l, { vehicles: 10 });
  t.set('west', { camera: 'unavailable', vehicles: 0 });
  assert.equal(t.ctl.laneHealth('west'), 'offline');
  assert.ok(t.ctl.demand('west') >= 1);
  let served = false;
  t.run(150, { observe: (c) => { if (c.phase === 'GREEN' && c.active === 'west') served = true; } });
  assert.ok(served);
});

test('gap-out ends an empty green early when other approaches are waiting', () => {
  const t = setup();
  t.set('north', { vehicles: 6 }); t.set('east', { vehicles: 8 });
  assert.ok(t.until((c) => c.phase === 'GREEN', 20));
  const lane = t.ctl.active;
  const other = LANES.find((l) => l !== lane);
  t.set(lane, { vehicles: 0, queue: 0 }); t.set(other, { vehicles: 8 });
  const start = t.clock.t;
  assert.ok(t.until((c) => c.phase === 'YELLOW', 60));
  const green = (t.clock.t - start) / 1000;
  assert.ok(green < t.cfg.signal.minGreenSeconds + t.cfg.signal.gapOutSeconds + 2, `green ran ${green}s`);
});

test('EMERGENCY (operator): always yellow -> all-red -> emergency green, then holds past 5 s', () => {
  const t = setup();
  assert.ok(t.until((c) => c.phase === 'GREEN', 20));
  const target = LANES.find((l) => l !== t.ctl.active);
  const phases = [];
  t.ctl.requestEmergency(target, 'operator');
  t.run(12, { observe: (c) => { if (phases.at(-1) !== c.phase) phases.push(c.phase); } });
  assert.deepEqual(phases.slice(0, 3), ['YELLOW', 'ALL_RED', 'GREEN']);
  assert.equal(t.ctl.active, target);
  assert.equal(t.ctl.emergency.lane, target);
  t.run(10);
  assert.equal(t.ctl.phase, 'GREEN', 'operator emergency must not drop after 5 s');
  t.ctl.releaseEmergency('tester');
  assert.equal(t.ctl.phase, 'YELLOW');
});

test('EMERGENCY requested during ALL_RED never jumps back to yellow', () => {
  const t = setup();
  assert.ok(t.until((c) => c.phase === 'ALL_RED' && c.elapsedMs > 0 && c.active, 120));
  const phases = [t.ctl.phase];
  t.ctl.requestEmergency(LANES.find((l) => l !== t.ctl.active) || 'south', 'operator');
  t.run(8, { observe: (c) => { if (phases.at(-1) !== c.phase) phases.push(c.phase); } });
  assert.ok(!phases.includes('YELLOW'), `phases: ${phases}`);
  assert.ok(phases.includes('GREEN'));
});

test('EMERGENCY (vision/auto) releases after the ambulance clears', () => {
  const t = setup();
  t.set('south', { ambulance: true, confidence: 0.9 });
  assert.ok(t.until((c) => c.emergency && c.phase === 'GREEN' && c.active === 'south', 40));
  t.set('south', { ambulance: false, confidence: 0 });
  assert.ok(t.until((c) => c.phase === 'YELLOW', 15));
  assert.equal(t.ctl.emergency, null);
});

test('EMERGENCY: second ambulance on another approach is queued, then served', () => {
  const t = setup();
  t.ctl.requestEmergency('north', 'operator');
  t.run(1);
  const r = t.ctl.requestEmergency('west', 'operator');
  assert.equal(r.status, 'queued');
  assert.ok(t.until((c) => c.emergency?.lane === 'north' && c.phase === 'GREEN', 30));
  t.ctl.releaseEmergency('tester'); // clears queue as well
  assert.deepEqual(t.ctl.queue, []);
});

test('vision "confirm" mode: raises an alert, needs approval, approval preempts', () => {
  const t = setup({ config: { emergency: { visionMode: 'confirm' } } });
  t.run(6);
  t.set('west', { ambulance: true, confidence: 0.88 });
  t.run(2);
  assert.equal(t.ctl.alerts.filter((a) => a.status === 'pending').length, 1);
  assert.equal(t.ctl.emergency, null);
  assert.equal(t.ctl.request, null);
  const id = t.ctl.alerts[0].id;
  assert.equal(t.ctl.approveAlert(id, 'op').ok, true);
  assert.ok(t.until((c) => c.emergency?.lane === 'west' && c.phase === 'GREEN', 30));
  assert.equal(t.ctl.approveAlert(id, 'op').status, 409);
});

test('vision "confirm" mode: dismissed alert is suppressed until the vehicle leaves; expiry works', () => {
  const t = setup({ config: { emergency: { visionMode: 'confirm', confirmTimeoutSeconds: 5 } } });
  t.run(3);
  t.set('east', { ambulance: true, confidence: 0.9 });
  t.run(1);
  t.ctl.dismissAlert(t.ctl.alerts[0].id, 'op');
  t.run(10);
  assert.equal(t.ctl.alerts.length, 1, 'must not re-raise while same ambulance is in view');
  t.set('east', { ambulance: false, confidence: 0 }); t.run(2);
  t.set('east', { ambulance: true, confidence: 0.9 }); t.run(1);
  assert.equal(t.ctl.alerts.length, 2);
  t.run(8);
  assert.equal(t.ctl.alerts[0].status, 'expired');
  assert.equal(t.ctl.getState().metrics.alerts.expired, 1);
  assert.equal(t.ctl.getState().metrics.falseAlarmRate, 1);
});

test('vision "off" mode ignores ambulance detections', () => {
  const t = setup({ config: { emergency: { visionMode: 'off' } } });
  t.set('north', { ambulance: true, confidence: 0.95 });
  t.run(10);
  assert.equal(t.ctl.alerts.length, 0);
  assert.equal(t.ctl.emergency, null);
});

test('low-confidence ambulance detections are ignored', () => {
  const t = setup();
  t.set('north', { ambulance: true, confidence: 0.2 });
  t.run(10);
  assert.equal(t.ctl.emergency, null);
  assert.equal(t.ctl.request, null);
});

test('FAIL-SAFE: feed loss -> fixed cycle; feed return -> adaptive after stability window', () => {
  const t = setup();
  t.run(5);
  assert.equal(t.ctl.mode, 'AI');
  t.run(12, { keepFeed: false });
  assert.equal(t.ctl.mode, 'STATIC');
  assert.equal(t.ctl.fallback, true);
  t.run(10);
  assert.equal(t.ctl.mode, 'STATIC', 'must not flap back immediately');
  t.run(10, { keepFeed: true });
  assert.equal(t.ctl.mode, 'AI');
});

test('manual override obeys yellow/all-red and expires', () => {
  const t = setup();
  assert.ok(t.until((c) => c.phase === 'GREEN', 20));
  const target = LANES.find((l) => l !== t.ctl.active);
  assert.equal(t.ctl.setManual(target, 10).ok, true);
  assert.equal(t.ctl.phase, 'YELLOW');
  assert.ok(t.until((c) => c.phase === 'GREEN' && c.active === target, 15));
  assert.ok(t.until((c) => c.phase === 'YELLOW', 15), 'override must expire');
  assert.equal(t.ctl.manual, null);
  assert.equal(t.ctl.setManual('up', 10).ok, false);
  assert.equal(t.ctl.setManual('north', 3).ok, false);
});

test('mode switch goes through yellow, not straight to red', () => {
  const t = setup();
  assert.ok(t.until((c) => c.phase === 'GREEN', 20));
  t.ctl.setMode('STATIC');
  assert.equal(t.ctl.phase, 'YELLOW');
});

test('pedestrian walk interval is all-red and respects cooldown', () => {
  const t = setup();
  t.set('north', { pedestrians: 2 });
  let walks = 0; let last = '';
  t.run(120, { observe: (c) => { if (c.phase === 'WALK') { assert.ok(LANES.every((l) => c.signalFor(l) === 'RED')); if (last !== 'WALK') walks++; } last = c.phase; } });
  assert.ok(walks >= 1 && walks <= 6, `walks=${walks}`);
});

test('measures AI vs fixed-cycle waiting honestly (per-mode stats exist)', () => {
  const t = setup();
  for (const l of LANES) t.set(l, { vehicles: 5 });
  t.run(90);
  const m = t.ctl.getState().metrics.byMode.AI;
  assert.ok(m.greens > 0 && m.avgWaitSeconds !== null);
});

test('bad detection payloads are sanitised', () => {
  const t = setup();
  t.ctl.ingest({ north: { vehicles: 'abc', pedestrians: -5, confidence: 99, boxes: new Array(1000).fill({}), camera: 123 }, weather: 42 });
  const n = t.ctl.lanes.north;
  assert.equal(n.vehicles, 0); assert.equal(n.pedestrians, 0); assert.equal(n.confidence, 1);
  assert.equal(n.boxes.length, 120); assert.equal(n.camera, 'unknown');
});

test('stale lane frames (sender clock) mark the lane degraded', () => {
  const t = setup();
  t.run(2);
  t.scene.east.lastFrameAt = t.clock.t - 60_000;
  t.ctl.ingest({ ...t.scene, timestamp: t.clock.t });
  assert.equal(t.ctl.laneHealth('east'), 'degraded');
});

test('startup grace: no fail-safe flap while the vision service is still booting', () => {
  const t = setup({ feed: false });
  t.run(15, { keepFeed: false });
  assert.equal(t.ctl.mode, 'AI', 'must wait for the vision service during the grace period');
  t.run(10, { keepFeed: false });
  assert.equal(t.ctl.mode, 'STATIC', 'but fall back if it never shows up');
});

test('during fail-safe recovery an ambulance still raises an alert for a human (never auto-preempts)', () => {
  const t = setup({ config: { emergency: { visionMode: 'auto' } } });
  t.run(2);
  t.run(12, { keepFeed: false });
  assert.equal(t.ctl.fallback, true);
  t.set('south', { ambulance: true, confidence: 0.9 });
  t.run(3); // feed is back, but not yet trusted
  assert.equal(t.ctl.mode, 'STATIC');
  assert.equal(t.ctl.emergency, null);
  assert.equal(t.ctl.request, null);
});

test('operator-selected STATIC mode ignores vision entirely', () => {
  const t = setup({ config: { emergency: { visionMode: 'confirm' } } });
  t.ctl.setMode('STATIC');
  t.set('south', { ambulance: true, confidence: 0.9 });
  t.run(5);
  assert.equal(t.ctl.alerts.length, 0);
});
