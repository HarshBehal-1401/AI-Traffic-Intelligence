import React, { useState } from 'react';
import { Radio } from 'lucide-react';
import { LANES, VISION, title } from '../api';
import { Pill, healthTone } from './common';

/**
 * Shows the annotated MJPEG stream produced by the vision service, i.e. exactly the frames the AI analysed.
 * If the stream is unreachable it falls back to a plain preview video with client-side box overlays.
 */
export default function CameraCard({ lane, data, mode, showBoxes, paused, feed, onChangeFeed }) {
  const [streamFailed, setStreamFailed] = useState(false);
  const i = LANES.indexOf(lane);
  const online = data.camera === 'online';
  const sig = String(data.signal || 'RED').toLowerCase();
  const boxes = [...(data.boxes || []), ...(data.ambulanceBoxes || [])];
  const useStream = online && !streamFailed && !paused;

  return (
    <article className="camera-card">
      <div className="camera-title">
        <div className="camera-name">
          <span className="camera-number">0{i + 1}</span>
          <div><b>{title(lane)} approach</b><small><span className={`tiny-dot ${online ? '' : 'offline'}`} /> {data.camera || 'unknown'}{data.fps ? ` · ${data.fps} fps` : ''}</small></div>
        </div>
        <div className="camera-title-actions">
          {onChangeFeed && <button type="button" className="subtle-button feed-btn" onClick={onChangeFeed}>Change feed</button>}
          <Pill tone={healthTone(data.health)}>{data.health || 'offline'}</Pill>
          <span className={`signal-badge ${sig}`}><i />{data.signal || 'RED'}</span>
        </div>
      </div>
      <div className="video-wrap">
        {useStream ? (
          <img className="stream" alt={`${title(lane)} approach live analysis`} src={`${VISION}/stream/${lane}`} onError={() => setStreamFailed(true)} />
        ) : (
          <>
            <video src="/traffic.mp4" muted loop playsInline autoPlay={!paused} />
            {showBoxes && mode === 'AI' && boxes.length > 0 && (
              <div className="detection-frame">
                {boxes.map((b, j) => (
                  <div key={j} className={`bbox ${b.class === 'Ambulance' ? 'ambulance-box' : ''}`}
                    style={{ left: `${b.x1}%`, top: `${b.y1}%`, width: `${Math.max(1, b.x2 - b.x1)}%`, height: `${Math.max(1, b.y2 - b.y1)}%` }}>
                    <span className="bbox-label">{b.class} #{b.trackId ?? '·'}</span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
        <div className="video-shade" />
        <div className="feed-label"><span className="rec-dot" /> {useStream ? 'AI STREAM' : 'PREVIEW'} <span>CAM-{String(i + 1).padStart(2, '0')}</span></div>
        {!online && <div className="video-error">{data.camera === 'switching' ? 'Switching camera feed…' : `Camera ${data.camera || 'offline'}. This approach is assumed busy by the controller.`}</div>}
        {streamFailed && online && <button className="subtle-button retry" onClick={() => setStreamFailed(false)}>Retry stream</button>}
        <div className="video-bottom"><span><Radio size={12} /> {data.inferMs ? `${Math.round(data.inferMs)} ms/frame` : 'NO DATA'}</span><span>{title(lane).toUpperCase()} LANE</span></div>
      </div>
      <div className="camera-stats">
        <div><small>VEHICLES</small><b>{data.vehicles ?? 0}</b></div>
        <div><small>QUEUED</small><b>{data.queue ?? 0}</b></div>
        <div><small>PEDESTRIANS</small><b>{data.pedestrians ?? 0}</b></div>
        <div><small>WAITING</small><b>{data.waitSeconds ? `${data.waitSeconds}s` : '—'}</b></div>
        <div><small>COUNTDOWN</small><b>{data.time > 0 ? `${data.time}s` : '—'}</b></div>
      </div>
      {feed && <div className="feed-source" title="Current camera source (credentials hidden)">Source: <b>{feed.display}</b>{feed.isDefault ? '' : ' · custom'}</div>}
      <div className="mix">
        {Object.entries(data.classCounts || {}).map(([k, v]) => <span key={k}>{k} <b>{v}</b></span>)}
        {data.ambulance && <span className="amb">AMBULANCE {Math.round((data.confidence || 0) * 100)}%</span>}
      </div>
    </article>
  );
}
