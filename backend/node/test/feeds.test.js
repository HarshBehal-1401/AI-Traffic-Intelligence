'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { maskFeed, validateFeedBody, visionCall } = require('../src/feeds');

test('maskFeed hides credentials and query tokens', () => {
  const m = maskFeed('url', 'rtsp://admin:S3cret@192.168.1.20:554/stream1?token=abc123');
  assert.ok(!m.includes('S3cret') && !m.includes('abc123'));
  assert.equal(m, 'rtsp://admin:***@192.168.1.20:554/stream1?…');
  assert.equal(maskFeed('url', 'not a url'), '(invalid url)');
  assert.equal(maskFeed('device', '2'), '2');
  assert.equal(maskFeed('demo', 'traffic.mp4'), 'traffic.mp4');
});

test('validateFeedBody accepts only known shapes', () => {
  assert.deepEqual(validateFeedBody({ type: 'url', value: ' rtsp://x/y ' }), { ok: true, body: { type: 'url', value: 'rtsp://x/y' } });
  assert.equal(validateFeedBody({ type: 'device', value: 2 }).body.value, '2');
  for (const bad of [null, [], 'x', {}, { type: 'file', value: '/etc/passwd' }, { type: 'url' }, { type: 'url', value: '' },
    { type: 'url', value: 'x'.repeat(501) }, { type: 'url', value: { a: 1 } }]) {
    assert.equal(validateFeedBody(bad).ok, false, JSON.stringify(bad));
  }
});

test('visionCall maps outcomes to safe statuses and messages', async () => {
  const cfg = { baseUrl: 'http://v', key: 'k' };
  const mk = (status, body) => async () => ({ ok: status < 400, status, json: async () => body });
  assert.deepEqual(await visionCall(mk(200, { a: 1 }), cfg, 'GET', '/feeds'), { status: 200, data: { a: 1 } });
  assert.deepEqual(await visionCall(mk(400, { detail: 'Bad address' }), cfg, 'PUT', '/x', {}), { status: 400, data: { error: 'Bad address' } });
  assert.equal((await visionCall(mk(422, { detail: [{ x: 1 }] }), cfg, 'PUT', '/x', {})).status, 400);
  assert.equal((await visionCall(mk(401, { detail: 'key' }), cfg, 'GET', '/x')).status, 401);
  assert.equal((await visionCall(mk(500, {}), cfg, 'GET', '/x')).status, 502);
  const down = await visionCall(async () => { throw new Error('ECONNREFUSED 10.0.0.5'); }, cfg, 'GET', '/x');
  assert.deepEqual(down, { status: 502, data: { error: 'The vision service is unreachable.' } }, 'internal error text must not leak');
  let seen; await visionCall(async (u, o) => { seen = { u, o }; return mk(200, {})(); }, cfg, 'PUT', '/feeds/north', { type: 'demo', value: 'a' });
  assert.equal(seen.u, 'http://v/feeds/north'); assert.equal(seen.o.headers['x-vision-key'], 'k');
});
