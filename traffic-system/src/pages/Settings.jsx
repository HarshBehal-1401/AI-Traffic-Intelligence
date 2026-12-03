import React, { useCallback, useEffect, useState } from 'react';
import { LANES, can, request, title } from '../api';
import { Panel, Pill, healthTone } from '../components/common';

const LABELS = {
  yellowSeconds: 'Yellow interval (s)', allRedSeconds: 'All-red clearance (s)', minGreenSeconds: 'Minimum green (s)', maxGreenSeconds: 'Maximum green (s)',
  baseGreenSeconds: 'Base green (s)', secondsPerVehicle: 'Extra green per vehicle (s)', extendSeconds: 'Green extension (s)', gapOutSeconds: 'Gap-out after empty (s)',
  fixedGreenSeconds: 'Fixed-cycle green (s)', maxRedSeconds: 'Max wait before forced green (s)', degradedAssumedDemand: 'Assumed vehicles on blind camera',
  weightVehicle: 'Weight: vehicles', weightWait: 'Weight: waiting time', weightPedestrian: 'Weight: pedestrians',
  enabled: 'Pedestrian phase enabled', walkSeconds: 'Walk interval (s)', cooldownSeconds: 'Walk cooldown (s)',
  visionMode: 'Ambulance vision mode', maxSeconds: 'Max emergency green (s)', clearSeconds: 'Release after clear (s)', operatorHoldSeconds: 'Operator hold (s)',
  confirmTimeoutSeconds: 'Alert expires after (s)', minConfidence: 'Min confidence',
  sensorTimeoutMs: 'Vision timeout (ms)', laneTimeoutMs: 'Camera frame timeout (ms)', autoRecoverSeconds: 'Auto-recover after (s)', startupGraceSeconds: 'Startup grace (s)',
  moderate: 'Moderate at (vehicles)', high: 'High at (vehicles)', severe: 'Severe at (vehicles)',
};
const SECTIONS = { signal: 'Signal timing', pedestrian: 'Pedestrians', emergency: 'Emergency vehicles', system: 'Fail-safe', congestion: 'Congestion levels' };
const MODE_HELP = { auto: 'auto: vision preempts immediately (only after validation)', confirm: 'confirm: an operator must approve (recommended)', off: 'off: ignore vision' };

export default function Settings({ t, openLogin }) {
  const { state, auth, act, toast } = t;
  const [cfg, setCfg] = useState(null);
  const [bounds, setBounds] = useState({});
  const [draft, setDraft] = useState({});
  const [audit, setAudit] = useState([]);
  const [diag, setDiag] = useState(null);
  const admin = can(auth.user, 'admin');

  const load = useCallback(async () => {
    try { const r = await request('/config'); setCfg(r.config); setBounds(r.bounds); setDraft({}); } catch (e) { toast('error', e.message); }
    try { setDiag(await request('/diagnostics')); } catch { /* shown as offline */ }
    if (can(auth.user, 'operator')) { try { setAudit(await request('/audit')); } catch { /* ignore */ } }
  }, [auth.user, toast]);
  useEffect(() => { load(); }, [load]);

  const set = (g, k, v) => setDraft((d) => ({ ...d, [g]: { ...(d[g] || {}), [k]: v } }));
  const value = (g, k) => draft[g]?.[k] ?? cfg?.[g]?.[k];
  const dirty = Object.keys(draft).length > 0;
  const save = async () => { const r = await act('/config', draft, 'Configuration saved', 'PUT'); if (r) { setCfg(r.config); setDraft({}); } };

  return (
    <>
      <section className="split">
        <Panel title="System diagnostics" sub="Health of the AI pipeline">
          <div className="diagnostic-grid">
            <div><span className={state.sensorOnline ? 'diag-good' : 'diag-bad'} /><span>Vision service</span><b>{state.sensorOnline ? 'Online' : 'Offline'}</b></div>
            <div><span className={t.connected ? 'diag-good' : 'diag-bad'} /><span>Realtime channel</span><b>{t.connected ? 'Connected' : 'Reconnecting'}</b></div>
            <div><span className={state.ambulanceDetector === 'custom_model_ready' ? 'diag-good' : 'diag-bad'} /><span>Ambulance model</span><b>{state.ambulanceDetector === 'custom_model_ready' ? 'Loaded' : 'Not configured'}</b></div>
            <div><span className={state.fallback ? 'diag-bad' : 'diag-good'} /><span>Control</span><b>{state.fallback ? 'Fail-safe' : state.mode}</b></div>
          </div>
          <table className="data-table">
            <thead><tr><th>Approach</th><th>Camera</th><th>Health</th><th>FPS</th></tr></thead>
            <tbody>{LANES.map((l) => <tr key={l}><td>{title(l)}</td><td>{diag?.lanes?.[l]?.camera ?? '—'}</td><td><Pill tone={healthTone(diag?.lanes?.[l]?.health)}>{diag?.lanes?.[l]?.health ?? '—'}</Pill></td><td>{diag?.lanes?.[l]?.fps ?? '—'}</td></tr>)}</tbody>
          </table>
          <p className="config-hint">Conditions estimate: {state.weather} (lighting {state.lighting}, visibility {state.visibility}). Poor visibility lengthens the all-red clearance by 1 s. Rain is not detected.</p>
        </Panel>
        <Panel title="Audit log" sub="Operator and admin actions">
          {!can(auth.user, 'operator') ? <p className="config-hint">{auth.required ? <>Operator access required. <button className="text-button" onClick={openLogin}>Sign in</button></> : 'Unavailable.'}</p> : (
            <div className="event-list">{audit.length === 0 && <p className="config-hint">No actions recorded yet.</p>}
              {audit.map((a, i) => <div className="event-row" key={i}><span className="event-icon info">{(a.actor || '?')[0].toUpperCase()}</span><div><p><b>{a.actor}</b> · {a.action.replaceAll('_', ' ')} {a.details?.lane ? `· ${a.details.lane}` : ''}</p><small>{new Date(a.at).toLocaleString()} · {a.ip}</small></div></div>)}</div>)}
        </Panel>
      </section>
      <Panel title="Controller configuration" sub="Values are clamped to safety bounds server-side (e.g. yellow ≥ 3 s)"
        right={admin && <div className="override-actions"><button disabled={!dirty} onClick={save}>Save changes</button><button className="release-button" disabled={!dirty} onClick={() => setDraft({})}>Discard</button></div>}>
        {!admin && <p className="notice">Read-only. {auth.required ? <button className="text-button" onClick={openLogin}>Sign in as admin</button> : ''} to change settings.</p>}
        {cfg && Object.keys(SECTIONS).map((g) => (
          <fieldset key={g} className="cfg-group"><legend>{SECTIONS[g]}</legend>
            <div className="cfg-grid">
              {Object.keys(cfg[g]).map((k) => {
                const b = bounds[g]?.[k]; const v = value(g, k);
                return (
                  <label key={k} className="cfg-item"><span>{LABELS[k] || k}</span>
                    {b === 'bool' ? <input type="checkbox" checked={!!v} disabled={!admin} onChange={(e) => set(g, k, e.target.checked)} />
                      : Array.isArray(b) && typeof b[0] === 'string' ? (<><select value={v} disabled={!admin} onChange={(e) => set(g, k, e.target.value)}>{b.map((o) => <option key={o}>{o}</option>)}</select><small>{MODE_HELP[v]}</small></>)
                        : <input type="number" value={v} min={b?.[0]} max={b?.[1]} step={b?.[1] <= 1 ? 0.05 : b?.[1] <= 10 ? 0.5 : 1} disabled={!admin} onChange={(e) => set(g, k, Number(e.target.value))} />}
                    {Array.isArray(b) && typeof b[0] === 'number' && <small>{b[0]} – {b[1]}</small>}
                  </label>
                );
              })}
            </div>
          </fieldset>
        ))}
      </Panel>
    </>
  );
}
