'use strict';
/** Helpers for the camera-feed admin API (the Python service does the strict validation; this is the first gate). */
const FEED_TYPES = ['demo', 'url', 'device'];

/** Secret-free version of a feed value, safe for audit logs and events. */
function maskFeed(type, value) {
  const v = String(value ?? '');
  if (type !== 'url') return v.slice(0, 60);
  try {
    const u = new URL(v);
    const user = u.username ? `${u.username}:***@` : '';
    return `${u.protocol}//${user}${u.host}${u.pathname}${u.search ? '?…' : ''}`.slice(0, 200);
  } catch { return '(invalid url)'; }
}

/** Returns { ok, error, body } for a PUT/POST feed body. */
function validateFeedBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'Body must be a JSON object' };
  if (!FEED_TYPES.includes(body.type)) return { ok: false, error: `type must be one of: ${FEED_TYPES.join(', ')}` };
  if (typeof body.value !== 'string' && typeof body.value !== 'number') return { ok: false, error: 'value is required' };
  const value = String(body.value).trim();
  if (!value || value.length > 500) return { ok: false, error: 'value must be 1 to 500 characters' };
  return { ok: true, body: { type: body.type, value } };
}

/** Call the vision service's feed-admin API. Never throws; maps failures to a status + safe message. */
async function visionCall(doFetch, { baseUrl, key }, method, pathname, body) {
  const headers = { 'Content-Type': 'application/json', ...(key ? { 'x-vision-key': key } : {}) };
  let res;
  try {
    res = await doFetch(`${baseUrl}${pathname}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return { status: 502, data: { error: 'The vision service is unreachable.' } };
  }
  let data = {};
  try { data = await res.json(); } catch { /* empty body */ }
  if (res.ok) return { status: 200, data };
  const detail = typeof data.detail === 'string' ? data.detail : null;
  return { status: res.status === 422 ? 400 : (res.status >= 400 && res.status < 500 ? res.status : 502), data: { error: detail || data.error || 'Vision service rejected the request.' } };
}

module.exports = { FEED_TYPES, maskFeed, validateFeedBody, visionCall };
