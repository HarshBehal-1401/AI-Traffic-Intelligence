import React, { useCallback, useEffect, useState } from 'react';
import { LANES, can, request } from '../api';
import CameraCard from '../components/CameraCard';
import FeedDialog from '../components/FeedDialog';

export default function Cameras({ t }) {
  const { state, auth, toast } = t;
  const isAdmin = can(auth.user, 'admin');
  const isOperator = can(auth.user, 'operator');
  const [feeds, setFeeds] = useState(null);       // { lanes, demoVideos, allowDevices, allowPrivate }
  const [feedsError, setFeedsError] = useState('');
  const [editing, setEditing] = useState(null);   // lane being edited
  const loadFeeds = useCallback(async () => {
    if (!isOperator) { setFeeds(null); return; }
    try { setFeeds(await request('/feeds')); setFeedsError(''); } catch (e) { setFeedsError(e.message); }
  }, [isOperator]);
  useEffect(() => { loadFeeds(); const id = setInterval(loadFeeds, 15000); return () => clearInterval(id); }, [loadFeeds]);
  const feedOf = (l) => feeds?.lanes?.find((x) => x.lane === l);
  const [paused, setPaused] = useState(false);
  const [showBoxes, setShowBoxes] = useState(true);
  const [filter, setFilter] = useState('ALL');
  const lanes = LANES.filter((l) => filter === 'ALL' || state.lanes?.[l]?.signal === filter);
  return (
    <>
      <section className="section-heading">
        <div><h2><span className="heading-mark" /> Intersection cameras</h2><p>Live annotated streams from the vision service: the exact frames the AI analysed. Boxes: green moving · orange queued · red ambulance.</p></div>
        <div className="section-tools">
          <label className="filter-label">Show <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter lanes">
            <option value="ALL">All lanes</option><option value="GREEN">Green</option><option value="YELLOW">Yellow</option><option value="RED">Red</option></select></label>
          <label className="toggle-label"><input type="checkbox" checked={showBoxes} onChange={(e) => setShowBoxes(e.target.checked)} /> Overlays (preview only)</label>
          <button className="subtle-button" onClick={() => setPaused((p) => !p)}>{paused ? '▶ Resume feeds' : 'Ⅱ Pause feeds'}</button>
        </div>
      </section>
      <section className="camera-grid">
        {lanes.map((l) => (
          <CameraCard key={l} lane={l} data={state.lanes?.[l] || {}} mode={state.mode} showBoxes={showBoxes} paused={paused}
            feed={feedOf(l)} onChangeFeed={isAdmin && feeds ? () => setEditing(l) : undefined} />
        ))}
        {!lanes.length && <div className="empty-state">No camera lanes match this signal filter.</div>}
      </section>
      {isAdmin && feedsError && <p className="notice warn">Camera feed management is unavailable: {feedsError}</p>}
      {editing && feeds && (
        <FeedDialog lane={editing} current={feedOf(editing)} options={feeds} onClose={() => setEditing(null)}
          onChanged={(msg) => { toast('success', msg); setEditing(null); loadFeeds(); }} />
      )}
    </>
  );
}
