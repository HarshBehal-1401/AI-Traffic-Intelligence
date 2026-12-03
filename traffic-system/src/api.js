// API client. No secrets are bundled: operators sign in and receive a short-lived token (kept in sessionStorage).
export const API = import.meta.env.VITE_API_URL || 'http://localhost:5001';
export const VISION = import.meta.env.VITE_VISION_URL || 'http://localhost:8000';
export const LANES = ['north', 'east', 'south', 'west'];
export const title = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');

const KEY = 'aimot_token';
let token = '';
try { token = sessionStorage.getItem(KEY) || ''; } catch { /* storage unavailable */ }
export const getToken = () => token;
export function setToken(t) {
  token = t || '';
  try { t ? sessionStorage.setItem(KEY, t) : sessionStorage.removeItem(KEY); } catch { /* ignore */ }
}

export class ApiError extends Error {
  constructor(message, status, details) { super(message); this.status = status; this.details = details; }
}

export async function request(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`${API}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Cannot reach the signal controller. Is backend/node running?', 0);
  }
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON body */ }
  if (!res.ok) throw new ApiError(data?.error || `Request failed (${res.status})`, res.status, data?.details);
  return data;
}

/** Download a CSV through fetch so the auth header is sent. */
export async function downloadCsv(path, filename) {
  const res = await fetch(`${API}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new ApiError(`Export failed (${res.status})`, res.status);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const roleRank = { viewer: 1, operator: 2, admin: 3 };
export const can = (user, role) => !!user && roleRank[user.role] >= roleRank[role];
