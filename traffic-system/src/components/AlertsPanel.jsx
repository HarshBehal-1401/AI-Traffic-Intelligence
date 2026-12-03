import React from 'react';
import { Ambulance, Check, X } from 'lucide-react';
import { can, title } from '../api';

/** Human-in-the-loop confirmation of vision-detected ambulances. */
export default function AlertsPanel({ alerts, user, onApprove, onDismiss }) {
  if (!alerts?.length) return null;
  const allowed = can(user, 'operator');
  return (
    <div className="alert-stack" role="alert">
      {alerts.map((a) => (
        <div key={a.id} className="alert-card">
          <div className="emergency-symbol"><Ambulance size={20} /></div>
          <div className="alert-body">
            <b>Possible ambulance · {title(a.lane)} approach</b>
            <p>Model confidence {Math.round(a.confidence * 100)}%. Check the camera, then grant priority or dismiss as a false alarm.</p>
            <Countdown until={a.expiresAt} />
          </div>
          <div className="alert-actions">
            <button className="btn-approve" disabled={!allowed} title={allowed ? '' : 'Operator sign-in required'} onClick={() => onApprove(a.id)}><Check size={15} /> Grant priority</button>
            <button className="btn-dismiss" disabled={!allowed} onClick={() => onDismiss(a.id)}><X size={15} /> False alarm</button>
          </div>
        </div>
      ))}
    </div>
  );
}

function Countdown({ until }) {
  const [now, setNow] = React.useState(Date.now());
  React.useEffect(() => { const t = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(t); }, []);
  const s = Math.max(0, Math.ceil((until - now) / 1000));
  return <small className="alert-expiry">Expires in {s}s without a response</small>;
}
