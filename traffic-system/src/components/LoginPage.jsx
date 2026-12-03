import React, { useState } from 'react';
import { Activity, Eye, EyeOff, LogIn, ShieldCheck } from 'lucide-react';

/** Full-page sign-in shown before the dashboard whenever the controller requires authentication. */
export default function LoginPage({ onLogin, onGuest, canGuest, backendDown }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    try { await onLogin(username.trim(), password); }
    catch (err) { setError(err.message || 'Sign-in failed'); setPassword(''); }
    finally { setBusy(false); }
  };

  return (
    <div className="login-screen">
      <div className="login-glow" aria-hidden="true" />
      <main className="login-card">
        <div className="brand login-brand">
          <div className="brand-icon"><Activity size={22} /></div>
          <div><strong>AIMOT<span>•</span></strong><small>TRAFFIC INTELLIGENCE</small></div>
        </div>
        <h1>Sign in</h1>
        <p className="login-sub">Operators and administrators control signals, ambulance alerts and camera feeds.</p>

        {backendDown && <p className="notice warn" role="alert">Cannot reach the signal controller. Check that it is running, then try again.</p>}

        <form onSubmit={submit} className="login-form">
          <label>Username
            <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoFocus required
              spellCheck={false} autoCapitalize="none" />
          </label>
          <label>Password
            <span className="pw-wrap">
              <input type={show ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password" required />
              <button type="button" className="pw-toggle" onClick={() => setShow((v) => !v)} aria-label={show ? 'Hide password' : 'Show password'}>
                {show ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </span>
          </label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="login-submit" disabled={busy || !username || !password}><LogIn size={16} /> {busy ? 'Signing in…' : 'Sign in'}</button>
        </form>

        {canGuest && (
          <button type="button" className="login-guest" onClick={onGuest}>Continue as read-only viewer</button>
        )}
        <div className="login-foot"><ShieldCheck size={14} /> Actions are recorded in the audit log. Five failed attempts lock sign-in for one minute.</div>
      </main>
    </div>
  );
}
