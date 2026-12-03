import React, { useEffect, useState } from 'react';
import { Activity, Bell, Camera, Clock3, LayoutDashboard, LogIn, LogOut, Settings2, Signal, Volume2, VolumeX } from 'lucide-react';
import { useTraffic } from './hooks/useTraffic';
import { Toasts } from './components/common';
import LoginPage from './components/LoginPage';
import Overview from './pages/Overview';
import Cameras from './pages/Cameras';
import Signals from './pages/Signals';
import Analytics from './pages/Analytics';
import Settings from './pages/Settings';

const PAGES = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard, view: Overview, blurb: 'Live intersection status, demand and alerts.' },
  { id: 'cameras', label: 'Cameras', icon: Camera, view: Cameras, blurb: 'Live AI-annotated approach streams.' },
  { id: 'signals', label: 'Signal control', icon: Signal, view: Signals, blurb: 'Control mode, emergency priority and overrides.' },
  { id: 'analytics', label: 'Analytics', icon: Activity, view: Analytics, blurb: 'Traffic history, mode comparison and detection quality.' },
  { id: 'settings', label: 'Configuration', icon: Settings2, view: Settings, blurb: 'Diagnostics, audit trail and controller settings.' },
];

const pageFromHash = () => PAGES.find((p) => `#/${p.id}` === window.location.hash)?.id || 'overview';

export default function App() {
  const t = useTraffic();
  const [page, setPage] = useState(pageFromHash());
  const [guest, setGuest] = useState(() => { try { return sessionStorage.getItem('aimot_guest') === '1'; } catch { return false; } });
  const chooseGuest = (v) => { setGuest(v); try { v ? sessionStorage.setItem('aimot_guest', '1') : sessionStorage.removeItem('aimot_guest'); } catch { /* ignore */ } };
  const openLogin = () => chooseGuest(false);
  useEffect(() => {
    const on = () => setPage(pageFromHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const current = PAGES.find((p) => p.id === page) || PAGES[0];
  const View = current.view;
  const pending = t.state.alerts?.length || 0;
  const { user, required, publicRead, loaded } = t.auth;

  if (!loaded) return <div className="login-screen"><p className="login-sub">Connecting…</p></div>;
  if (required && !user && !(guest && publicRead)) {
    return (
      <>
        <LoginPage canGuest={publicRead} backendDown={!t.apiOk} onGuest={() => chooseGuest(true)}
          onLogin={async (u, p) => { await t.login(u, p); chooseGuest(false); }} />
        <Toasts toasts={t.toasts} />
      </>
    );
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand"><div className="brand-icon"><Activity size={22} /></div><div><strong>AIMOT<span>•</span></strong><small>TRAFFIC INTELLIGENCE</small></div></div>
        <div className="side-label">WORKSPACE</div>
        <nav aria-label="Main">
          {PAGES.map((p) => (
            <a key={p.id} href={`#/${p.id}`} className={`nav-item ${p.id === page ? 'selected' : ''}`} aria-current={p.id === page ? 'page' : undefined}>
              <p.icon size={17} /> {p.label}
              {p.id === 'signals' && pending > 0 && <span className="nav-badge">{pending}</span>}
            </a>
          ))}
        </nav>
        <div className="side-bottom">
          <div className="mini-status"><span className={t.apiOk ? 'pulse' : 'pulse offline'} />
            <div><b>{t.apiOk ? 'Controller online' : 'Controller offline'}</b><small>{t.connected ? 'Realtime connected' : 'Reconnecting…'}</small></div></div>
          <div className="version">AIMOT Dashboard <span>v2.1</span></div>
        </div>
      </aside>
      <main className="main">
        <header className="topbar">
          <div className="crumb">Workspace <span>/</span> <b>{current.label}</b></div>
          <div className="top-actions">
            {pending > 0 && <a href="#/signals" className="live-pill alertpill"><Bell size={13} /> {pending} ALERT{pending > 1 ? 'S' : ''}</a>}
            <button className="icon-button" onClick={() => t.setSoundOn((s) => !s)} title={t.soundOn ? 'Mute alert sound' : 'Unmute alert sound'} aria-label="Toggle alert sound">
              {t.soundOn ? <Volume2 size={16} /> : <VolumeX size={16} />}</button>
            <div className="live-pill"><span className={t.connected ? 'pulse' : 'pulse offline'} />{t.connected ? 'LIVE' : 'CONNECTING'}</div>
            {user && required ? (
              <button className="subtle-button" onClick={() => { t.logout(); chooseGuest(false); }} title="Sign out"><LogOut size={14} /> {user.username} · {user.role}</button>
            ) : required ? (
              <button className="subtle-button" onClick={openLogin}><LogIn size={14} /> Sign in</button>
            ) : <span className="demo-tag" title="No credentials configured on the server">DEMO MODE</span>}
          </div>
        </header>
        <section className="page-head">
          <div><div className="eyebrow"><span className="eyebrow-line" /> SMART CITY OPERATIONS</div><h1>{current.label === 'Overview' ? 'Traffic command center' : current.label}</h1><p>{current.blurb}</p></div>
          <div className="head-right"><div className="date-chip"><Clock3 size={15} />{new Date().toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</div></div>
        </section>
        {!t.apiOk && <div className="notice warn">Cannot reach the signal controller. Start <code>backend/node</code> (default port 5001).</div>}
        <View t={t} openLogin={openLogin} />
        <footer><span>AIMOT · academic prototype · not a certified traffic controller</span>
          <span className="footer-right"><span className={t.apiOk ? 'pulse' : 'pulse offline'} />{t.apiOk ? 'Backend reachable' : 'Backend not connected'}</span></footer>
      </main>
      <Toasts toasts={t.toasts} />
    </div>
  );
}
