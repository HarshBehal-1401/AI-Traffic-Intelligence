import React from 'react';
import { LANES, title } from '../api';

// Arm geometry on a 400x400 canvas: where each approach's signal head + label sits.
const ARMS = {
  north: { lamp: [200, 128], label: [200, 40], anchor: 'middle' },
  east: { lamp: [272, 200], label: [392, 204], anchor: 'end' },
  south: { lamp: [200, 272], label: [200, 372], anchor: 'middle' },
  west: { lamp: [128, 200], label: [8, 204], anchor: 'start' },
};
const COLORS = { GREEN: '#4ce0a0', YELLOW: '#ffc95e', RED: '#ff667b' };

/** Live schematic of the intersection: signal state, counts, queues, pedestrian phase, emergency corridor. */
export default function IntersectionMap({ state }) {
  const walking = state.phase === 'WALK';
  return (
    <svg viewBox="0 0 400 400" className="xmap" role="img" aria-label="Live intersection signal status">
      <rect width="400" height="400" rx="14" className="xmap-bg" />
      <rect x="150" y="0" width="100" height="400" className="road" />
      <rect x="0" y="150" width="400" height="100" className="road" />
      <line x1="200" y1="0" x2="200" y2="150" className="dash" /><line x1="200" y1="250" x2="200" y2="400" className="dash" />
      <line x1="0" y1="200" x2="150" y2="200" className="dash" /><line x1="250" y1="200" x2="400" y2="200" className="dash" />
      {walking && [[160, 134, 80, 8], [160, 258, 80, 8], [134, 160, 8, 80], [258, 160, 8, 80]].map(([x, y, w, h], i) => (
        <rect key={i} x={x} y={y} width={w} height={h} className="crosswalk" />
      ))}
      {LANES.map((l) => {
        const d = state.lanes?.[l] || {};
        const arm = ARMS[l];
        const sig = d.signal || 'RED';
        const emergency = state.emergencyLane === l;
        return (
          <g key={l}>
            {emergency && <circle cx={arm.lamp[0]} cy={arm.lamp[1]} r="26" className="emerg-ring" />}
            <circle cx={arm.lamp[0]} cy={arm.lamp[1]} r="14" fill={COLORS[sig]} className={`lamp ${sig === 'GREEN' ? 'glow' : ''}`} />
            {d.time > 0 && <text x={arm.lamp[0]} y={arm.lamp[1] + 4} textAnchor="middle" className="lamp-time">{d.time}</text>}
            <text x={arm.label[0]} y={arm.label[1] - 8} textAnchor={arm.anchor} className="arm-name">{title(l)}</text>
            <text x={arm.label[0]} y={arm.label[1] + 8} textAnchor={arm.anchor} className="arm-stat">
              {d.vehicles ?? 0} veh · {d.queue ?? 0} queued
            </text>
            <text x={arm.label[0]} y={arm.label[1] + 22} textAnchor={arm.anchor} className={`arm-flag ${d.health !== 'ok' ? 'warn' : ''}`}>
              {emergency ? 'EMERGENCY' : d.ambulance ? 'AMBULANCE SEEN' : d.health && d.health !== 'ok' ? `CAMERA ${String(d.health).toUpperCase()}` : ''}
            </text>
          </g>
        );
      })}
      <text x="200" y="196" textAnchor="middle" className="center-phase">{walking ? 'PEDESTRIANS' : state.phase === 'ALL_RED' ? 'ALL RED' : ''}</text>
      {walking && <text x="200" y="214" textAnchor="middle" className="arm-stat">{state.walkRemaining}s</text>}
    </svg>
  );
}
