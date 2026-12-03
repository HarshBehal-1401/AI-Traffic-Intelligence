import React, { useState } from 'react';
import { Ambulance, RefreshCw, ShieldCheck, SlidersHorizontal, Zap } from 'lucide-react';
import { LANES, can, title } from '../api';
import { Panel } from '../components/common';
import AlertsPanel from '../components/AlertsPanel';

export default function Signals({ t, openLogin }) {
  const { state, auth, act } = t;
  const [lane, setLane] = useState('north');
  const [seconds, setSeconds] = useState(20);
  const allowed = can(auth.user, 'operator');
  const manual = state.manual;
  return (
    <>
      <AlertsPanel alerts={state.alerts} user={auth.user}
        onApprove={(id) => act(`/alerts/${id}/approve`, undefined, 'Priority granted')}
        onDismiss={(id) => act(`/alerts/${id}/dismiss`, undefined, 'Alert dismissed as false alarm')} />
      {!allowed && (
        <div className="notice">Controls are read-only. {auth.required ? <button className="text-button" onClick={openLogin}>Sign in as an operator</button> : 'Backend unreachable.'}</div>
      )}
      <section className="split">
        <Panel title="Control mode" sub="How the intersection controller decides right of way" right={<SlidersHorizontal size={18} />}>
          <div className="mode-options">
            <button className={`mode-option ${state.mode === 'AI' ? 'chosen' : ''}`} disabled={!allowed} onClick={() => act('/mode', { mode: 'AI' }, 'Adaptive mode enabled')}>
              <span className="mode-icon ai"><Zap size={18} /></span><span><b>AI adaptive</b><small>Demand, queue and waiting-time based, with gap-out</small></span><span className="radio-mark" /></button>
            <button className={`mode-option ${state.mode === 'STATIC' ? 'chosen' : ''}`} disabled={!allowed} onClick={() => act('/mode', { mode: 'STATIC' }, 'Fixed-cycle mode enabled')}>
              <span className="mode-icon fixed"><RefreshCw size={18} /></span><span><b>Fixed cycle</b><small>Rotate on a timer; ignores vision</small></span><span className="radio-mark" /></button>
          </div>
          {state.fallback && <p className="notice warn">Fail-safe active: the vision feed was lost. Adaptive control resumes automatically once it has been stable.</p>}
          <div className="control-note"><ShieldCheck size={16} /><span>Every change goes through yellow and all-red clearance. Actions are recorded in the audit log.</span></div>
        </Panel>
        <Panel title="Operator overrides" sub="Authorised testing and supervised use only">
          <div className="operator-override"><div><b>Emergency priority</b><small>Grant right of way to an approach</small></div>
            <div className="override-actions">
              <select value={lane} onChange={(e) => setLane(e.target.value)} aria-label="Approach">{LANES.map((l) => <option key={l} value={l}>{title(l)}</option>)}</select>
              <button disabled={!allowed} onClick={() => act('/emergency/override', { active: true, lane }, `Emergency priority requested for ${title(lane)}`)}><Ambulance size={14} /> Grant</button>
              <button className="release-button" disabled={!allowed || !state.emergency} onClick={() => act('/emergency/override', { active: false }, 'Emergency priority released')}>Release</button>
            </div></div>
          <div className="operator-override"><div><b>Hold green</b><small>{manual ? `${title(manual.lane)} held · ${manual.remainingSeconds}s left` : 'Manual green for a fixed time (5–60 s)'}</small></div>
            <div className="override-actions">
              <select value={lane} onChange={(e) => setLane(e.target.value)} aria-label="Approach for hold">{LANES.map((l) => <option key={l} value={l}>{title(l)}</option>)}</select>
              <input type="number" min="5" max="60" value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} aria-label="Seconds" className="num" />
              <button disabled={!allowed || state.emergency} onClick={() => act('/signal/override', { lane, durationSeconds: seconds }, `Holding ${title(lane)} green`)}>Hold</button>
              <button className="release-button" disabled={!allowed || !manual} onClick={() => act('/signal/override/clear', {}, 'Manual override cleared')}>Clear</button>
            </div></div>
        </Panel>
      </section>
    </>
  );
}
