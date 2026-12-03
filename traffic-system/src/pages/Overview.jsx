import React from 'react';
import { Activity, Ambulance, CloudRain, Footprints, Gauge, ShieldCheck, Signal, Timer } from 'lucide-react';
import { LANES, title } from '../api';
import IntersectionMap from '../components/IntersectionMap';
import AlertsPanel from '../components/AlertsPanel';
import { Panel, Pill, congestionTone, healthTone } from '../components/common';

export default function Overview({ t }) {
  const { state, auth, act, events } = t;
  const lanes = LANES.map((id) => ({ id, ...(state.lanes?.[id] || {}) }));
  const m = state.metrics || {};
  const live = lanes.find((l) => l.signal === 'GREEN') || lanes.find((l) => l.signal === 'YELLOW');
  const cards = [
    { label: 'Vehicles in view', value: m.totalVehicles ?? 0, sub: `${m.totalQueue ?? 0} queued · ${m.totalCumulative ?? 0} counted`, icon: Activity },
    { label: 'Pedestrians', value: m.totalPedestrians ?? 0, sub: state.pedestrianPhase ? `Walk interval · ${state.walkRemaining}s` : 'Safety monitoring', icon: Footprints },
    { label: 'Right of way', value: live ? title(live.id) : state.phase === 'WALK' ? 'Pedestrians' : 'All red', sub: live ? `${live.signal} · ${live.time}s` : 'Clearance interval', icon: Signal },
    { label: 'Control mode', value: state.mode === 'AI' ? 'Adaptive' : 'Fixed', sub: state.fallback ? 'Fail-safe: vision feed lost' : state.mode === 'AI' ? 'Demand-responsive' : 'Timer rotation', icon: Gauge },
    { label: 'Conditions', value: state.weather || 'Clear', sub: `${state.lighting} · visibility ${state.visibility}`, icon: state.visibility === 'good' ? ShieldCheck : CloudRain },
    { label: 'Emergency response', value: m.avgEmergencyResponseSeconds != null ? `${m.avgEmergencyResponseSeconds}s` : '—', sub: `${m.emergencyEvents ?? 0} events`, icon: Timer },
  ];
  return (
    <>
      {state.emergency && (
        <div className="emergency-banner">
          <div className="emergency-symbol"><Ambulance size={20} /></div>
          <div><b>Emergency vehicle priority active</b><p>Approach: {title(state.emergencyLane)} · source: {state.emergencySource}{state.emergencyQueue?.length ? ` · queued: ${state.emergencyQueue.map(title).join(', ')}` : ''}</p></div>
          <span className="emergency-tag">PRIORITY OVERRIDE</span>
        </div>
      )}
      <AlertsPanel alerts={state.alerts} user={auth.user}
        onApprove={(id) => act(`/alerts/${id}/approve`, undefined, 'Priority granted')}
        onDismiss={(id) => act(`/alerts/${id}/dismiss`, undefined, 'Alert dismissed as false alarm')} />
      <section className="metrics six">
        {cards.map((c, i) => (
          <article className="metric-card" key={c.label}>
            <div className="metric-top"><span>{c.label}</span><div className={`metric-icon mi-${i % 4}`}><c.icon size={17} /></div></div>
            <div className="metric-value">{c.value}</div>
            <div className="metric-bottom"><span>{c.sub}</span></div>
          </article>
        ))}
      </section>
      <section className="split">
        <Panel title="Intersection" sub="Live signal state, demand and pedestrian phase"><IntersectionMap state={state} /></Panel>
        <Panel title="Approaches" sub="Demand, congestion and camera health">
          <table className="data-table">
            <thead><tr><th>Approach</th><th>Signal</th><th>Veh</th><th>Queue</th><th>Wait</th><th>Load</th><th>Camera</th></tr></thead>
            <tbody>
              {lanes.map((l) => (
                <tr key={l.id}>
                  <td>{title(l.id)}</td>
                  <td><span className={`signal-badge ${String(l.signal || 'RED').toLowerCase()}`}><i />{l.signal}</span></td>
                  <td>{l.vehicles ?? 0}</td><td>{l.queue ?? 0}</td><td>{l.waitSeconds ? `${l.waitSeconds}s` : '—'}</td>
                  <td><Pill tone={congestionTone(l.congestion)}>{l.congestion}</Pill></td>
                  <td><Pill tone={healthTone(l.health)}>{l.health}</Pill></td>
                </tr>
              ))}
            </tbody>
          </table>
          <h3 className="sub-h">Recent events</h3>
          <EventList events={events.slice(0, 6)} />
        </Panel>
      </section>
    </>
  );
}

export function EventList({ events }) {
  if (!events.length) return <p className="config-hint">No events yet.</p>;
  return (
    <div className="event-list">
      {events.map((e) => (
        <div className="event-row" key={e.id}>
          <span className={`event-icon ${e.type}`}><Activity size={14} /></span>
          <div><p>{e.message}</p><small>{new Date(e.at).toLocaleTimeString()}</small></div>
        </div>
      ))}
    </div>
  );
}
