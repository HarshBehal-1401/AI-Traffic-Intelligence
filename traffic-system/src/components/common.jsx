import React from 'react';
import { AlertTriangle, CheckCircle2, Activity } from 'lucide-react';

export function Toasts({ toasts }) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.type}`}>
          {t.type === 'success' ? <CheckCircle2 size={15} /> : t.type === 'error' ? <AlertTriangle size={15} /> : <Activity size={15} />}
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}

export const Panel = ({ title, sub, right, children, className = '' }) => (
  <article className={`panel ${className}`}>
    <div className="panel-heading"><div><h2>{title}</h2>{sub && <p>{sub}</p>}</div>{right}</div>
    {children}
  </article>
);

export const Pill = ({ tone = 'neutral', children }) => <span className={`pill pill-${tone}`}>{children}</span>;

export const congestionTone = (c) => ({ LOW: 'good', MODERATE: 'warn', HIGH: 'bad', SEVERE: 'bad' }[c] || 'neutral');
export const healthTone = (h) => ({ ok: 'good', degraded: 'warn', offline: 'bad' }[h] || 'neutral');

/** Dependency-free responsive SVG line chart. */
export function LineChart({ labels = [], series = [], height = 180, unit = '' }) {
  const W = 640; const H = height; const pad = { l: 34, r: 10, t: 10, b: 22 };
  const all = series.flatMap((s) => s.values).filter(Number.isFinite);
  if (!labels.length || !all.length) return <p className="config-hint">Charts appear once the controller has received vision data.</p>;
  const max = Math.max(5, Math.ceil(Math.max(...all) * 1.15));
  const x = (i) => pad.l + (labels.length === 1 ? 0 : (i / (labels.length - 1)) * (W - pad.l - pad.r));
  const y = (v) => pad.t + (1 - v / max) * (H - pad.t - pad.b);
  const ticks = [0, 0.5, 1].map((f) => Math.round(max * f));
  const tickIdx = labels.length > 1 ? [0, Math.floor(labels.length / 2), labels.length - 1] : [0];
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label={series.map((s) => s.name).join(', ')}>
        {ticks.map((t) => (
          <g key={t}><line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} className="grid" /><text x={pad.l - 6} y={y(t) + 4} textAnchor="end" className="axis">{t}{unit}</text></g>
        ))}
        {tickIdx.map((i) => <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 ? 'start' : i === labels.length - 1 ? 'end' : 'middle'} className="axis">{labels[i]}</text>)}
        {series.map((s) => (
          <polyline key={s.name} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round"
            points={s.values.map((v, i) => `${x(i).toFixed(1)},${y(Number(v) || 0).toFixed(1)}`).join(' ')} />
        ))}
      </svg>
      <div className="legend">{series.map((s) => <span key={s.name}><i style={{ background: s.color }} />{s.name}</span>)}</div>
    </div>
  );
}
