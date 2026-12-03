import React, { useState } from 'react';
import { Check, RefreshCw, X } from 'lucide-react';
import { request, title } from '../api';

const KINDS = [
  { id: 'demo', label: 'Demo video', help: 'A video file stored on the server (for testing without a camera).' },
  { id: 'url', label: 'IP camera / stream URL', help: 'rtsp://, rtsps://, http:// or https:// address of a camera or stream.' },
  { id: 'device', label: 'Webcam on the server', help: 'USB/built-in camera of the machine running the vision service (index 0 to 9).' },
];

/** Admin dialog: test a feed, then apply it. Credentials in URLs are stored server-side and never shown again. */
export default function FeedDialog({ lane, current, options, onClose, onChanged }) {
  const initialKind = current?.type === 'url' ? 'url' : current?.type === 'device' ? 'device' : 'demo';
  const [kind, setKind] = useState(initialKind);
  const [demo, setDemo] = useState(options.demoVideos?.[0] || '');
  const [url, setUrl] = useState('');
  const [device, setDevice] = useState('0');
  const [busy, setBusy] = useState('');
  const [result, setResult] = useState(null); // { ok, text }

  const value = kind === 'demo' ? demo : kind === 'url' ? url.trim() : device;
  const body = { type: kind, value };
  const ready = kind === 'url' ? value.length > 0 : kind === 'demo' ? !!demo : true;
  const kinds = KINDS.filter((k) => k.id !== 'device' || options.allowDevices);

  const run = async (name, fn) => {
    setBusy(name); setResult(null);
    try { await fn(); } catch (e) { setResult({ ok: false, text: e.message }); } finally { setBusy(''); }
  };
  const test = () => run('test', async () => {
    const r = await request(`/feeds/${lane}/test`, { method: 'POST', body });
    setResult(r.ok ? { ok: true, text: `Connected: ${r.width}×${r.height}${r.fps ? ` at ${r.fps} fps` : ''}` } : { ok: false, text: r.error || 'The test failed.' });
  });
  const apply = () => run('apply', async () => {
    await request(`/feeds/${lane}`, { method: 'PUT', body });
    onChanged(`${title(lane)} camera feed changed`);
  });
  const reset = () => run('reset', async () => {
    await request(`/feeds/${lane}`, { method: 'DELETE' });
    onChanged(`${title(lane)} camera feed reset to default`);
  });

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal feed-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`Change ${title(lane)} camera feed`}>
        <div className="modal-head"><h2>Change feed · {title(lane)} approach</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close"><X size={16} /></button></div>
        <p className="feed-current">Current: <b>{current?.display || 'unknown'}</b>{current?.isDefault ? ' (default)' : ''}</p>

        <div className="kind-tabs" role="tablist">
          {kinds.map((k) => (
            <button key={k.id} type="button" role="tab" aria-selected={kind === k.id} className={`kind-tab ${kind === k.id ? 'chosen' : ''}`}
              onClick={() => { setKind(k.id); setResult(null); }}>{k.label}</button>
          ))}
        </div>
        <p className="config-hint">{KINDS.find((k) => k.id === kind).help}</p>

        {kind === 'demo' && (
          <label>Video<select value={demo} onChange={(e) => { setDemo(e.target.value); setResult(null); }}>
            {(options.demoVideos || []).map((v) => <option key={v}>{v}</option>)}</select></label>
        )}
        {kind === 'url' && (
          <label>Stream URL
            <input value={url} onChange={(e) => { setUrl(e.target.value); setResult(null); }} placeholder="rtsp://user:password@192.168.1.20:554/stream1"
              autoComplete="off" spellCheck={false} />
            <small>The password is kept on the server and shown masked afterwards. {options.allowPrivate ? 'Local network addresses are allowed.' : 'Only public addresses are allowed on this server.'}</small>
          </label>
        )}
        {kind === 'device' && (
          <label>Webcam index
            <select value={device} onChange={(e) => { setDevice(e.target.value); setResult(null); }}>
              {Array.from({ length: 10 }, (_, i) => <option key={i} value={String(i)}>{i}{i === 0 ? ' (first camera)' : ''}</option>)}</select>
            <small>Only works if the vision service runs on the machine that has the camera.</small>
          </label>
        )}

        {result && <p className={result.ok ? 'feed-ok' : 'form-error'} role="status">{result.ok ? <Check size={14} /> : null} {result.text}</p>}

        <div className="feed-actions">
          <button type="button" className="subtle-button" disabled={!ready || !!busy} onClick={test}>{busy === 'test' ? 'Testing…' : 'Test feed'}</button>
          <button type="button" className="btn-approve" disabled={!ready || !!busy} onClick={apply}>{busy === 'apply' ? 'Applying…' : 'Apply'}</button>
          <button type="button" className="release-button" disabled={!!busy || current?.isDefault} onClick={reset} title="Go back to the configured default"><RefreshCw size={13} /> Reset to default</button>
        </div>
        <p className="config-hint">Changing the feed resets this approach's tracking and counters. Changes are recorded in the audit log.</p>
      </div>
    </div>
  );
}
