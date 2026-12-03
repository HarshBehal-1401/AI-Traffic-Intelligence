import { useCallback, useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { API, LANES, getToken, request, setToken } from '../api';

const blankLane = { vehicles: 0, pedestrians: 0, queue: 0, signal: 'RED', time: 0, boxes: [], ambulanceBoxes: [], classCounts: {}, health: 'offline', congestion: 'LOW' };
export const EMPTY = {
  mode: 'AI', weather: 'Clear', visibility: 'good', lighting: 'day', phase: 'ALL_RED', activeLane: 'north', emergency: false, alerts: [], metrics: {},
  lanes: Object.fromEntries(LANES.map((l) => [l, blankLane])),
};

/** One place for server state, realtime updates, auth session and toasts. */
export function useTraffic() {
  const [state, setState] = useState(EMPTY);
  const [connected, setConnected] = useState(false);
  const [apiOk, setApiOk] = useState(false);
  const [events, setEvents] = useState([]);
  const [analytics, setAnalytics] = useState({ samples: [], summary: {} });
  const [auth, setAuth] = useState({ required: false, publicRead: true, user: null, loaded: false });
  const [session, setSession] = useState(0); // bumps on login/logout so the socket reconnects with the right token
  const authKnown = useRef(false);
  const [toasts, setToasts] = useState([]);
  const [soundOn, setSoundOn] = useState(true);
  const soundRef = useRef(true);
  soundRef.current = soundOn;

  const toast = useCallback((type, text) => {
    const id = Math.random().toString(36).slice(2);
    setToasts((t) => [...t.slice(-3), { id, type, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  }, []);

  const beep = useCallback(() => {
    if (!soundRef.current) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      [0, 0.25, 0.5].forEach((d) => {
        const o = ctx.createOscillator(); const g = ctx.createGain();
        o.frequency.value = 880; g.gain.value = 0.08; o.connect(g); g.connect(ctx.destination);
        o.start(ctx.currentTime + d); o.stop(ctx.currentTime + d + 0.15);
      });
      setTimeout(() => ctx.close(), 1500);
    } catch { /* audio blocked until user interaction */ }
  }, []);

  const loadMe = useCallback(async () => {
    try {
      const me = await request('/auth/me');
      authKnown.current = true;
      setAuth({ required: !!me.authRequired, publicRead: me.publicRead !== false, user: me.user || null, loaded: true });
    } catch { authKnown.current = false; setAuth((a) => ({ ...a, loaded: true })); }
  }, []);

  useEffect(() => {
    let alive = true;
    const safe = (fn) => async () => { try { await fn(); } catch { /* handled by apiOk */ } };
    const pollStatus = safe(async () => {
      try {
        const d = await request('/status');
        if (alive) { setState((s) => ({ ...s, ...d })); setApiOk(true); }
        if (!authKnown.current) loadMe(); // backend came up after the page loaded
      }
      catch (e) { if (alive) setApiOk(e.status > 0); throw e; }
    });
    const pollEvents = safe(async () => { const d = await request('/events'); if (alive) setEvents(d); });
    const pollAnalytics = safe(async () => { const d = await request('/analytics?limit=360'); if (alive) setAnalytics(d); });
    loadMe(); pollStatus(); pollEvents(); pollAnalytics();
    const timers = [setInterval(pollStatus, 4000), setInterval(pollEvents, 8000), setInterval(pollAnalytics, 10000)];

    const socket = io(API, { transports: ['websocket', 'polling'], reconnectionAttempts: Infinity, timeout: 2500, auth: { token: getToken() } });
    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));
    socket.on('state_update', (d) => { setState((s) => ({ ...s, ...d })); setApiOk(true); });
    socket.on('event', (e) => setEvents((old) => [e, ...old.filter((x) => x.id !== e.id)].slice(0, 100)));
    socket.on('alert', (a) => { beep(); toast('warning', `Possible ambulance on ${a.lane} approach. Confirm or dismiss.`); });
    return () => { alive = false; timers.forEach(clearInterval); socket.disconnect(); };
  }, [beep, loadMe, toast, session]);

  const login = useCallback(async (username, password) => {
    const res = await request('/auth/login', { method: 'POST', body: { username, password } });
    if (res.token) setToken(res.token);
    setAuth((a) => ({ ...a, required: true, user: res.user, loaded: true }));
    setSession((n) => n + 1);
    toast('success', `Signed in as ${res.user.username} (${res.user.role})`);
  }, [toast]);
  const logout = useCallback(() => { setToken(''); setAuth((a) => ({ ...a, user: null })); setSession((n) => n + 1); }, []);

  /** Run an operator action with uniform success/error toasts and an immediate refresh. */
  const act = useCallback(async (path, body, okText, method = 'POST') => {
    try {
      const r = await request(path, { method, body });
      if (okText) toast('success', okText);
      request('/status').then((d) => setState((s) => ({ ...s, ...d }))).catch(() => {});
      return r;
    } catch (e) {
      toast('error', e.details?.length ? `${e.message}: ${e.details.join('; ')}` : e.message);
      if (e.status === 401) logout();
      return null;
    }
  }, [toast, logout]);

  return { state, connected, apiOk, events, analytics, auth, login, logout, act, toast, toasts, soundOn, setSoundOn };
}
