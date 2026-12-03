import React from 'react';
import { Download } from 'lucide-react';
import { LANES, downloadCsv, title } from '../api';
import { LineChart, Panel } from '../components/common';

const COLORS = { north: '#55d9ce', east: '#ffc95e', south: '#ff667b', west: '#8aa7ff' };

export default function Analytics({ t }) {
  const { analytics, state, toast } = t;
  const s = analytics.samples || [];
  const labels = s.map((x) => new Date(x.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  const m = state.metrics || {};
  const modes = m.byMode || {};
  const dl = (path, name) => downloadCsv(path, name).catch((e) => toast('error', e.message));
  const a = m.alerts || {};
  const peak = s.reduce((p, x) => (x.totalVehicles > (p?.totalVehicles ?? -1) ? x : p), null);
  const avg = s.length ? (s.reduce((n, x) => n + x.totalVehicles, 0) / s.length).toFixed(1) : '—';
  return (
    <>
      <section className="split">
        <Panel title="Traffic volume" sub="Vehicles in view, 10-second samples" right={<span className="log-count">{s.length} SAMPLES</span>}>
          <LineChart labels={labels} series={[{ name: 'Total', color: '#e7edf8', values: s.map((x) => x.totalVehicles) }, { name: 'Queued', color: '#ffc95e', values: s.map((x) => x.totalQueue || 0) }]} />
          <div className="analytics-summary"><div><small>Average in view</small><b>{avg}</b></div><div><small>Peak</small><b>{peak ? peak.totalVehicles : '—'}</b></div><div><small>Unique vehicles counted</small><b>{m.totalCumulative ?? 0}</b></div></div>
        </Panel>
        <Panel title="By approach" sub="Vehicles per approach">
          <LineChart labels={labels} series={LANES.map((l) => ({ name: title(l), color: COLORS[l], values: s.map((x) => x.lanes?.[l]?.vehicles || 0) }))} />
        </Panel>
      </section>
      <section className="split">
        <Panel title="Adaptive vs fixed-cycle" sub="Measured on this intersection, not estimated">
          <table className="data-table">
            <thead><tr><th>Mode</th><th>Green phases</th><th>Avg wait of served approach</th><th>Longest wait</th></tr></thead>
            <tbody>{['AI', 'STATIC'].map((k) => (
              <tr key={k}><td>{k === 'AI' ? 'AI adaptive' : 'Fixed cycle'}</td><td>{modes[k]?.greens ?? 0}</td>
                <td>{modes[k]?.avgWaitSeconds != null ? `${modes[k].avgWaitSeconds}s` : '—'}</td><td>{modes[k]?.maxWaitSeconds ? `${modes[k].maxWaitSeconds}s` : '—'}</td></tr>))}</tbody>
          </table>
          <p className="config-hint">Run each mode for a comparable period and traffic level before drawing conclusions; short or uneven runs are not statistically meaningful.</p>
        </Panel>
        <Panel title="Emergency & detection quality" sub="Use these numbers to decide whether auto mode is safe to enable">
          <div className="analytics-summary four">
            <div><small>Alerts raised</small><b>{a.raised ?? 0}</b></div><div><small>Approved</small><b>{a.approved ?? 0}</b></div>
            <div><small>Dismissed (false)</small><b>{a.dismissed ?? 0}</b></div><div><small>Expired</small><b>{a.expired ?? 0}</b></div>
          </div>
          <div className="analytics-summary"><div><small>False-alarm rate</small><b>{m.falseAlarmRate != null ? `${Math.round(m.falseAlarmRate * 100)}%` : '—'}</b></div>
            <div><small>Avg priority response</small><b>{m.avgEmergencyResponseSeconds != null ? `${m.avgEmergencyResponseSeconds}s` : '—'}</b></div>
            <div><small>Uptime</small><b>{m.uptimeSeconds != null ? `${Math.floor(m.uptimeSeconds / 60)} min` : '—'}</b></div></div>
          <div className="override-actions">
            <button onClick={() => dl('/export/analytics.csv', 'traffic-analytics.csv')}><Download size={14} /> Traffic CSV</button>
            <button onClick={() => dl('/export/events.csv', 'traffic-events.csv')}><Download size={14} /> Events CSV</button>
          </div>
        </Panel>
      </section>
    </>
  );
}
