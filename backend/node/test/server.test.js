'use strict';
/* HTTP-level tests of the real Express app. Skipped automatically if dependencies are not installed. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

let createApp;
try { require('express'); require('socket.io'); require('cors'); ({ createApp } = require('../src/server')); } catch { /* deps missing */ }
const skip = createApp ? false : 'express/socket.io/cors not installed (run npm install)';

async function boot(extraEnv = {}, fetchImpl) {
  const env = { VISION_API_KEY: 'vk', EMERGENCY_VISION_MODE: 'confirm', ADMIN_PASSWORD: 'adm', OPERATOR_PASSWORD: 'op', VIEWER_PASSWORD: 'vw', AUTH_SECRET: 'x', ...extraEnv };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srv-'));
  const app = createApp({ env, dataDir: dir, fetchImpl });
  await new Promise((r) => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, p, body, headers = {}) => {
    const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    let j = null; try { j = await r.json(); } catch { /* none */ }
    return { s: r.status, j, h: r.headers };
  };
  const login = async (u, p) => ({ Authorization: `Bearer ${(await call('POST', '/auth/login', { username: u, password: p })).j.token}` });
  return { ...app, base, call, login, close: () => { app.shutdown(); app.server.close(); } };
}

test('auth, roles, security headers, vision key', { skip }, async () => {
  const t = await boot();
  try {
    let r = await t.call('GET', '/health'); assert.equal(r.s, 200); assert.equal(r.h.get('x-content-type-options'), 'nosniff');
    r = await t.call('GET', '/auth/me'); assert.deepEqual([r.j.authRequired, r.j.publicRead, r.j.user], [true, true, null]);
    r = await t.call('POST', '/mode', { mode: 'AI' }); assert.equal(r.s, 401);
    const viewer = await t.login('viewer', 'vw'); const op = await t.login('operator', 'op'); const adm = await t.login('admin', 'adm');
    r = await t.call('GET', '/auth/me', null, viewer); assert.equal(r.j.user.role, 'viewer');
    r = await t.call('POST', '/mode', { mode: 'AI' }, viewer); assert.equal(r.s, 403);
    r = await t.call('POST', '/mode', { mode: 'AI' }, op); assert.equal(r.s, 200);
    r = await t.call('POST', '/detections', { north: {} }); assert.equal(r.s, 401);
    r = await t.call('POST', '/detections', { north: {} }, { 'x-vision-key': 'vk' }); assert.equal(r.s, 200);
    r = await t.call('PUT', '/config', { signal: { yellowSeconds: 1 } }, adm); assert.equal(r.s, 400);
    r = await t.call('PUT', '/config', { signal: { baseGreenSeconds: 12 } }, op); assert.equal(r.s, 403);
    r = await t.call('PUT', '/config', { signal: { baseGreenSeconds: 12 } }, adm); assert.equal(r.s, 200);
    r = await t.call('GET', '/audit'); assert.equal(r.s, 401);
    for (let i = 0; i < 5; i++) await t.call('POST', '/auth/login', { username: 'admin', password: 'bad' });
    r = await t.call('POST', '/auth/login', { username: 'admin', password: 'bad' }); assert.equal(r.s, 429);
  } finally { t.close(); }
});

test('PUBLIC_READ=false hides read endpoints from anonymous users', { skip }, async () => {
  const t = await boot({ PUBLIC_READ: 'false' });
  try {
    assert.equal((await t.call('GET', '/status')).s, 401);
    assert.equal((await t.call('GET', '/status', null, await t.login('viewer', 'vw'))).s, 200);
    assert.equal((await t.call('GET', '/auth/me')).j.publicRead, false);
  } finally { t.close(); }
});

test('camera feeds: admin only, validated, proxied with key, audited without secrets', { skip }, async () => {
  const calls = [];
  const fakeVision = async (url, opts) => {
    calls.push({ url, method: opts.method, key: opts.headers['x-vision-key'], body: opts.body && JSON.parse(opts.body) });
    const ok = (data) => ({ ok: true, status: 200, json: async () => data });
    if (url.endsWith('/test')) return ok({ ok: true, width: 1920, height: 1080, fps: 25 });
    if (opts.method === 'PUT' && /169\.254/.test(opts.body)) return { ok: false, status: 400, json: async () => ({ detail: 'That address is not allowed.' }) };
    if (opts.method === 'GET') return ok({ lanes: [], demoVideos: ['traffic.mp4'] });
    return ok({ lane: 'north', display: 'masked' });
  };
  const t = await boot({ VISION_URL: 'http://vision:8000/' }, fakeVision);
  try {
    const viewer = await t.login('viewer', 'vw'); const op = await t.login('operator', 'op'); const adm = await t.login('admin', 'adm');
    const secretUrl = 'rtsp://admin:Sup3rSecret@192.168.1.20:554/s1?token=zzz';
    let r = await t.call('PUT', '/feeds/north', { type: 'url', value: secretUrl }); assert.equal(r.s, 401);
    r = await t.call('PUT', '/feeds/north', { type: 'url', value: secretUrl }, viewer); assert.equal(r.s, 403);
    r = await t.call('PUT', '/feeds/north', { type: 'url', value: secretUrl }, op); assert.equal(r.s, 403, 'operators cannot change feeds');
    r = await t.call('GET', '/feeds', null, viewer); assert.equal(r.s, 403);
    r = await t.call('GET', '/feeds', null, op); assert.equal(r.s, 200); assert.deepEqual(r.j.demoVideos, ['traffic.mp4']);
    r = await t.call('PUT', '/feeds/moon', { type: 'url', value: 'rtsp://x/y' }, adm); assert.equal(r.s, 400);
    r = await t.call('PUT', '/feeds/north', { type: 'file', value: '/etc/passwd' }, adm); assert.equal(r.s, 400);
    r = await t.call('POST', '/feeds/north/test', { type: 'url', value: secretUrl }, adm); assert.equal(r.s, 200); assert.equal(r.j.width, 1920);
    r = await t.call('PUT', '/feeds/north', { type: 'url', value: 'http://169.254.169.254/x' }, adm);
    assert.deepEqual([r.s, r.j.error], [400, 'That address is not allowed.']);
    r = await t.call('PUT', '/feeds/north', { type: 'url', value: secretUrl }, adm); assert.equal(r.s, 200);
    r = await t.call('DELETE', '/feeds/north', null, adm); assert.equal(r.s, 200);

    const put = calls.find((c) => c.method === 'PUT' && c.body.value === secretUrl);
    assert.equal(put.url, 'http://vision:8000/feeds/north', 'trailing slash on VISION_URL is normalised');
    assert.equal(put.key, 'vk', 'shared key is forwarded');
    const audit = (await t.call('GET', '/audit', null, op)).j;
    const events = (await t.call('GET', '/events')).j;
    const dump = JSON.stringify([audit, events]);
    assert.ok(audit.some((a) => a.action === 'feed_change' && a.details.lane === 'north'));
    assert.ok(audit.some((a) => a.action === 'feed_reset'));
    assert.ok(!dump.includes('Sup3rSecret') && !dump.includes('zzz'), 'secrets must never reach audit log or events');
    assert.ok(dump.includes('admin:***@192.168.1.20'));
  } finally { t.close(); }
});

test('camera feeds: unreachable vision service gives a clean 502', { skip }, async () => {
  const t = await boot({}, async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:8000'); });
  try {
    const adm = await t.login('admin', 'adm');
    const r = await t.call('PUT', '/feeds/north', { type: 'demo', value: 'traffic.mp4' }, adm);
    assert.deepEqual([r.s, r.j.error], [502, 'The vision service is unreachable.']);
  } finally { t.close(); }
});

test('open demo mode (no credentials): login is a no-op and feeds are reachable', { skip }, async () => {
  const t = await boot({ ADMIN_PASSWORD: '', OPERATOR_PASSWORD: '', VIEWER_PASSWORD: '', VISION_API_KEY: '' },
    async () => ({ ok: true, status: 200, json: async () => ({ lanes: [] }) }));
  try {
    assert.equal((await t.call('GET', '/auth/me')).j.authRequired, false);
    assert.equal((await t.call('GET', '/feeds')).s, 200);
  } finally { t.close(); }
});
