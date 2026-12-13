import { ComponentType, FormEvent, useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { closeSocket, useSocketEvent } from './util';
import { ToastProvider, useToast } from './toast';
import Clock from './views/Clock';
import Dashboard from './views/Dashboard';
import Tasks from './views/Tasks';
import Projects from './views/Projects';
import Reports from './views/Reports';
import Requests from './views/Requests';
import Team from './views/Team';
import Payroll from './views/Payroll';
import Admin from './views/Admin';

export interface Me { id: string; name: string; email: string; role: 'EMPLOYEE' | 'MANAGER' }

const TABS = [
  { id: 'clock', label: 'שעון', icon: '⏱', all: true },
  { id: 'me', label: 'הדשבורד שלי', icon: '📊', all: true },
  { id: 'tasks', label: 'משימות', icon: '✅', all: true },
  { id: 'projects', label: 'פרויקטים', icon: '📁', all: true },
  { id: 'reports', label: 'דוחות', icon: '📅', all: true },
  { id: 'requests', label: 'בקשות', icon: '📨', all: true },
  { id: 'team', label: 'דשבורד צוות', icon: '👥', all: false },
  { id: 'payroll', label: 'שכר', icon: '💰', all: false },
  { id: 'admin', label: 'ניהול', icon: '⚙️', all: false },
] as const;

function Login({ onLogin }: { onLogin: (m: Me) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try { await api('/auth/login', { body: { email, password } }); onLogin(await api('/me')); }
    catch (err: any) { setError(err.message); }
    finally { setBusy(false); }
  };
  return (
    <div className="login card">
      <h1>⏱ שעון נוכחות</h1>
      <p className="sub">התחברות למערכת</p>
      <form onSubmit={submit}>
        <label>אימייל<input type="email" value={email} onChange={e => setEmail(e.target.value)} required autoFocus dir="ltr" autoComplete="username" /></label>
        <label>סיסמה<input type="password" value={password} onChange={e => setPassword(e.target.value)} required dir="ltr" autoComplete="current-password" /></label>
        {error && <div className="err-msg" role="alert">{error}</div>}
        <button className="btn" disabled={busy}>{busy ? 'מתחבר…' : 'כניסה'}</button>
        <small className="muted">איפוס סיסמה מתבצע דרך המנהל.</small>
      </form>
    </div>
  );
}

function Shell({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const notify = useToast();
  const isManager = me.role === 'MANAGER';
  const tabs = TABS.filter(t => t.all || isManager);
  const [tab, setTab] = useState<string>('clock');
  const [stamp, setStamp] = useState(0); // מרענן מסכים כשמגיעה התראה
  const bump = useCallback(() => setStamp(s => s + 1), []);

  useSocketEvent('task:pinned', useCallback((t: any) => { notify(t.open ? `🔥 משימה פתוחה הוקפצה: ${t.title}` : `🔥 משימה הוקפצה אליך: ${t.title}`); bump(); }, [notify, bump]));
  useSocketEvent('request:decided', useCallback((r: any) => { notify(r.status === 'APPROVED' ? 'הבקשה שלך אושרה ✔' : 'הבקשה שלך נדחתה', r.status !== 'APPROVED'); bump(); }, [notify, bump]));
  useSocketEvent('task-timer:stopped', useCallback((p: any) => { notify(p.message); bump(); }, [notify, bump]));
  useSocketEvent('shift:autoclosed', useCallback((p: any) => { notify(p.message, true); bump(); }, [notify, bump]));

  const View = { clock: Clock, me: Dashboard, tasks: Tasks, projects: Projects, reports: Reports, requests: Requests, team: Team, payroll: Payroll, admin: Admin }[tab as 'clock'] as ComponentType<{ me: Me; stamp: number }>;
  return (
    <>
      <aside>
        <div className="logo">⏱ שעון נוכחות</div>
        <nav aria-label="ניווט ראשי">
          {tabs.map(t => (
            <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)} aria-current={tab === t.id ? 'page' : undefined} title={t.label}>
              <span aria-hidden>{t.icon}</span><span className="l">{t.label}</span>
            </button>
          ))}
        </nav>
        <div className="who"><b>{me.name}</b><span>{isManager ? 'מנהל' : 'עובד'}</span>
          <button className="btn sm gh" style={{ marginTop: 8, width: '100%' }} onClick={onLogout}>יציאה</button></div>
      </aside>
      <main><View me={me} stamp={stamp} /></main>
    </>
  );
}

export default function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  useEffect(() => { api('/me').then(setMe).catch(() => setMe(null)); }, []);
  const logout = async () => { await api('/auth/logout', { method: 'POST', body: {} }).catch(() => {}); closeSocket(); setMe(null); };
  return (
    <ToastProvider>
      {me === undefined ? <p className="muted" style={{ margin: 'auto' }}>טוען…</p> : me ? <Shell me={me} onLogout={logout} /> : <Login onLogin={setMe} />}
    </ToastProvider>
  );
}
