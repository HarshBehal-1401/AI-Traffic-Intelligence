'use strict';
/**
 * Lightweight authentication using only Node built-ins.
 *
 * Roles (low -> high): viewer < operator < admin
 *   viewer   : read-only dashboard
 *   operator : approve/dismiss ambulance alerts, emergency + signal overrides, mode switch
 *   admin    : everything above + change controller configuration
 *
 * Users come from environment variables, e.g.
 *   ADMIN_USER=admin       ADMIN_PASSWORD=...
 *   OPERATOR_USER=operator OPERATOR_PASSWORD=...
 *   VIEWER_USER=viewer     VIEWER_PASSWORD=...
 * Legacy: OPERATOR_API_KEY is still accepted in the x-operator-key header (operator role)
 * for scripts. Browsers must use /auth/login instead so no secret ships in the JS bundle.
 *
 * If NO credentials are configured the server runs in open demo mode (everyone is admin).
 */
const crypto = require('crypto');

const ROLE_RANK = { viewer: 1, operator: 2, admin: 3 };
const b64 = (buf) => Buffer.from(buf).toString('base64url');
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));

function createAuth(env = process.env, clock = Date) {
  const users = [];
  for (const role of ['admin', 'operator', 'viewer']) {
    const R = role.toUpperCase();
    const pass = env[`${R}_PASSWORD`];
    if (pass) users.push({ username: env[`${R}_USER`] || role, password: pass, role });
  }
  const apiKey = env.OPERATOR_API_KEY || '';
  const authRequired = users.length > 0 || !!apiKey;
  let secret = env.AUTH_SECRET || '';
  let ephemeralSecret = false;
  if (!secret) { secret = crypto.randomBytes(32).toString('hex'); ephemeralSecret = true; }
  const ttlMs = (Number(env.TOKEN_TTL_HOURS) || 8) * 3600 * 1000;

  function sign(payload) {
    const body = b64(JSON.stringify(payload));
    const mac = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    return `${body}.${mac}`;
  }
  function verify(token) {
    if (typeof token !== 'string') return null;
    const [body, mac] = token.split('.');
    if (!body || !mac) return null;
    const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    if (mac.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
    try {
      const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
      if (!p.exp || p.exp < clock.now() || !ROLE_RANK[p.role]) return null;
      return { username: p.sub, role: p.role };
    } catch { return null; }
  }

  function login(username, password) {
    const user = users.find((u) => safeEqual(u.username, username || '') && safeEqual(u.password, password || ''));
    if (!user) return null;
    const exp = clock.now() + ttlMs;
    return { token: sign({ sub: user.username, role: user.role, exp }), user: { username: user.username, role: user.role }, expiresAt: exp };
  }

  /** Resolve the caller of a request. Returns {username, role} or null. */
  function identify(headers) {
    if (!authRequired) return { username: 'local-demo', role: 'admin', open: true };
    const h = (n) => (typeof headers.get === 'function' ? headers.get(n) : headers[n]);
    const bearer = (h('authorization') || '').replace(/^Bearer\s+/i, '');
    const viaToken = bearer && verify(bearer);
    if (viaToken) return viaToken;
    const key = h('x-operator-key');
    if (apiKey && key && safeEqual(key, apiKey)) return { username: 'api-key', role: 'operator' };
    return null;
  }

  const has = (user, role) => !!user && ROLE_RANK[user.role] >= ROLE_RANK[role];

  return { authRequired, ephemeralSecret, users: users.map((u) => ({ username: u.username, role: u.role })),
    login, verify, identify, has, sign };
}

/** Sliding-window limiter (per key). Used for login brute-force protection. */
function createRateLimiter({ max, windowMs, clock = Date }) {
  const hits = new Map();
  return {
    /** Returns true if the action is allowed (and records it). */
    take(key) {
      const now = clock.now();
      const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
      if (arr.length >= max) { hits.set(key, arr); return false; }
      arr.push(now); hits.set(key, arr);
      if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
      return true;
    },
    /** True if the key is currently blocked (does not record a hit). */
    blocked(key) {
      const now = clock.now();
      return (hits.get(key) || []).filter((t) => now - t < windowMs).length >= max;
    },
    reset(key) { hits.delete(key); },
  };
}

module.exports = { createAuth, createRateLimiter, ROLE_RANK };
