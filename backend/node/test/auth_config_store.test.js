'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createAuth, createRateLimiter } = require('../src/auth');
const { DEFAULTS, applyPatch, loadConfig, saveConfig } = require('../src/config');
const { createStore, toCsv, csvCell } = require('../src/store');
const { makeClock } = require('./helpers');

test('auth: open demo mode when nothing is configured', () => {
  const a = createAuth({});
  assert.equal(a.authRequired, false);
  assert.equal(a.identify({}).role, 'admin');
});

test('auth: login, token round-trip, roles, tampering and expiry', () => {
  const clock = makeClock(Date.now());
  const a = createAuth({ ADMIN_PASSWORD: 'adm-pass', OPERATOR_PASSWORD: 'op-pass', VIEWER_PASSWORD: 'v-pass', AUTH_SECRET: 's3cret', TOKEN_TTL_HOURS: '1' }, clock);
  assert.equal(a.authRequired, true);
  assert.equal(a.login('admin', 'wrong'), null);
  assert.equal(a.login('nobody', 'adm-pass'), null);
  const op = a.login('operator', 'op-pass');
  const who = a.identify({ authorization: `Bearer ${op.token}` });
  assert.deepEqual(who, { username: 'operator', role: 'operator' });
  assert.equal(a.has(who, 'viewer'), true);
  assert.equal(a.has(who, 'operator'), true);
  assert.equal(a.has(who, 'admin'), false);
  assert.equal(a.identify({}), null, 'anonymous must be rejected when auth is on');
  const [body, mac] = op.token.split('.');
  const forged = Buffer.from(JSON.stringify({ sub: 'x', role: 'admin', exp: clock.t + 1e9 })).toString('base64url');
  assert.equal(a.verify(`${forged}.${mac}`), null);
  assert.equal(a.verify(`${body}.${mac.slice(0, -2)}AA`), null);
  clock.t += 2 * 3600 * 1000;
  assert.equal(a.verify(op.token), null, 'token must expire');
});

test('auth: tokens signed with a different secret are rejected; legacy API key = operator', () => {
  const a1 = createAuth({ ADMIN_PASSWORD: 'x', AUTH_SECRET: 'one' });
  const a2 = createAuth({ ADMIN_PASSWORD: 'x', AUTH_SECRET: 'two' });
  assert.equal(a2.verify(a1.login('admin', 'x').token), null);
  const k = createAuth({ OPERATOR_API_KEY: 'key123' });
  assert.equal(k.identify({ 'x-operator-key': 'key123' }).role, 'operator');
  assert.equal(k.identify({ 'x-operator-key': 'nope' }), null);
});

test('rate limiter blocks after max failures and recovers after the window', () => {
  const clock = makeClock(0);
  const rl = createRateLimiter({ max: 3, windowMs: 1000, clock });
  for (let i = 0; i < 3; i++) { assert.equal(rl.blocked('ip'), false); rl.take('ip'); }
  assert.equal(rl.blocked('ip'), true);
  assert.equal(rl.blocked('other'), false);
  clock.t += 1001;
  assert.equal(rl.blocked('ip'), false);
});

test('config: valid patch applies, unsafe values are rejected, base is untouched', () => {
  const ok = applyPatch(DEFAULTS, { signal: { maxGreenSeconds: 50 }, emergency: { visionMode: 'auto' } });
  assert.equal(ok.ok, true);
  assert.equal(ok.config.signal.maxGreenSeconds, 50);
  assert.equal(DEFAULTS.signal.maxGreenSeconds, 35);
  for (const bad of [
    { signal: { yellowSeconds: 1 } }, { signal: { allRedSeconds: 0 } }, { signal: { minGreenSeconds: 3 } },
    { signal: { maxGreenSeconds: 9 } }, { signal: { nope: 1 } }, { nothing: {} }, { emergency: { visionMode: 'yolo' } },
    { signal: { minGreenSeconds: 30, maxGreenSeconds: 20 } }, { signal: { yellowSeconds: 'abc' } }, { pedestrian: { enabled: 'yes' } },
    { congestion: { moderate: 10, high: 5 } }, [], null,
  ]) assert.equal(applyPatch(DEFAULTS, bad).ok, false, JSON.stringify(bad));
});

test('config: persists and reloads; EMERGENCY_VISION_MODE env wins; corrupt file ignored', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimot-'));
  const f = path.join(dir, 'config.json');
  const patched = applyPatch(DEFAULTS, { signal: { baseGreenSeconds: 12 } }).config;
  saveConfig(f, patched);
  assert.equal(loadConfig(f, {}).signal.baseGreenSeconds, 12);
  assert.equal(loadConfig(f, { EMERGENCY_VISION_MODE: 'AUTO' }).emergency.visionMode, 'auto');
  fs.writeFileSync(f, '{broken');
  assert.equal(loadConfig(f, {}).signal.baseGreenSeconds, DEFAULTS.signal.baseGreenSeconds);
});

test('store: append, tail, survives corrupt lines; CSV is injection-safe', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimot-'));
  const s = createStore(dir);
  for (let i = 0; i < 10; i++) s.append('x.jsonl', { i });
  fs.appendFileSync(s.file('x.jsonl'), '{not json\n');
  s.append('x.jsonl', { i: 10 });
  const t = s.tail('x.jsonl', 3);
  assert.deepEqual(t.map((r) => r.i), [8, 9, 10]);
  assert.deepEqual(s.tail('missing.jsonl', 5), []);
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(toCsv([{ a: 1, b: 'x,y' }], [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }]), 'A,B\n1,"x,y"\n');
});
