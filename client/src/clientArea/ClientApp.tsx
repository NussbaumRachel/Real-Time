import { FormEvent, KeyboardEvent, useCallback, useEffect, useRef, useState } from 'react';
import { discardAnswers, flushAnswers } from './answerSaver';
import { browserStore, ClientApiError, DRAFTS_KEY, fileUrl, getProject, logout, REQUEST_KEY, sendRequest, tabStore } from './clientApi';
import { ClientQuestions } from './ClientQuestions';
import { SignIn } from './SignIn';
import type { ClientProject, ClientRequestStatus, SpecFile } from './types';
import './client.css';

const REFRESH_MS = 30_000;
const INVITE_KEY = 'ca-invite';
/** מזהה הלקוח שהעוגייה בדפדפן שייכת לו. העוגייה עצמה לא נגישה לדף. */
const CLIENT_KEY = 'ca-client';

type Phase = { kind: 'loading' | 'project' } | { kind: 'signin' | 'nolink' | 'failed'; message: string };
interface Loaded { project: ClientProject; at: number }

/** הקישור שבכתובת גובר. הוא נשמר ללשונית ויורד משורת הכתובת. */
function takeInvite(): string | null {
  const hash = window.location.hash.slice(1);
  if (hash) {
    tabStore.set(INVITE_KEY, hash.slice(0, 500));
    history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  return tabStore.get(INVITE_KEY);
}
const clientIdOf = (invite: string) => invite.split('.')[0];

export function ClientApp() {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [invite, setInvite] = useState<string | null>(null);
  // inside: הדף אמור להציג פרויקט. בזמן כניסה תשובה מאוחרת לא מחזירה אליו.
  const session = useRef({ inside: false, clientId: null as string | null, invite: null as string | null, loading: false, again: false, hasProject: false });

  const accept = useCallback((project: ClientProject, at: number) => {
    if (!session.current.inside) return;
    session.current.hasProject = true;
    setLoaded(cur => (cur && cur.at > at ? cur : { project, at }));
    setPhase({ kind: 'project' });
  }, []);

  const lost = useCallback((message: string) => {
    const s = session.current;
    s.inside = false;
    s.hasProject = false;
    setLoaded(null);
    setPhase(s.invite ? { kind: 'signin', message } : { kind: 'nolink', message: message || 'כדי להיכנס, פתחו את הקישור האישי שקיבלתם במייל.' });
  }, []);

  const load = useCallback(async () => {
    const s = session.current;
    if (!s.inside) return;
    if (s.loading) { s.again = true; return; }
    const signedIn = browserStore.get(CLIENT_KEY);
    if (s.clientId && signedIn && signedIn !== s.clientId) return lost('בחלון אחר נכנסו עם קישור אישי אחר. כדי להמשיך כאן צריך להיכנס שוב.');
    s.loading = true;
    const at = performance.now();
    const who = s.clientId;
    try {
      const project = await getProject();
      if (s.clientId === who) accept(project, at);
    } catch (e) {
      const err = e as ClientApiError;
      if (s.inside && s.clientId === who) {
        if ([401, 403, 404].includes(err.status)) {
          if (signedIn && signedIn === browserStore.get(CLIENT_KEY)) browserStore.remove(CLIENT_KEY);
          lost(s.hasProject || signedIn ? (s.invite ? 'עבר זמן מאז הכניסה האחרונה. נשלח קוד חדש וממשיכים מאותו מקום.' : 'עבר זמן מאז הכניסה האחרונה. כדי להמשיך, פתחו שוב את הקישור האישי שקיבלתם במייל.') : '');
        } else if (!s.hasProject) setPhase({ kind: 'failed', message: err.message });
        // כשהפרויקט כבר מוצג, רענון ברקע שנכשל לא מפריע. הבא יגיע בעוד 30 שניות.
      }
    } finally {
      s.loading = false;
      if (s.again) { s.again = false; void load(); }
    }
  }, [accept, lost]);

  const enter = useCallback((clientId: string | null) => {
    Object.assign(session.current, { inside: true, clientId });
    setPhase({ kind: 'loading' });
    void load();
  }, [load]);

  useEffect(() => {
    const start = () => {
      const link = takeInvite();
      session.current.invite = link;
      setInvite(link);
      const signedIn = browserStore.get(CLIENT_KEY);
      // חיבור קיים של לקוח אחר לא מתאים לקישור הזה, ולכן נכנסים מחדש
      if (link && signedIn !== clientIdOf(link)) lost('');
      else enter(signedIn);
    };
    const relink = () => { if (window.location.hash.length > 1) start(); };
    const seen = () => { if (document.visibilityState === 'visible') void load(); };
    const stored = (e: StorageEvent) => { if (e.key === CLIENT_KEY) void load(); };
    start();
    const timer = setInterval(seen, REFRESH_MS);
    window.addEventListener('hashchange', relink);
    window.addEventListener('focus', seen);
    document.addEventListener('visibilitychange', seen);
    window.addEventListener('storage', stored);
    return () => {
      clearInterval(timer);
      window.removeEventListener('hashchange', relink);
      window.removeEventListener('focus', seen);
      document.removeEventListener('visibilitychange', seen);
      window.removeEventListener('storage', stored);
    };
  }, [enter, load, lost]);

  const leave = async () => {
    if (!(await flushAnswers()) && !window.confirm('יש תשובות שעוד לא נשמרו. לצאת בכל זאת?')) return;
    try { await logout(); } catch (e) {
      if ((e as ClientApiError).status !== 401) return window.alert('היציאה לא הצליחה. ' + (e as Error).message);
    }
    discardAnswers();
    for (const k of [DRAFTS_KEY, REQUEST_KEY]) tabStore.remove(k);
    browserStore.remove(CLIENT_KEY);
    lost(session.current.invite ? 'יצאתם. כדי להיכנס שוב נשלח קוד חדש.' : 'יצאתם. כדי להיכנס שוב, פתחו את הקישור האישי שקיבלתם במייל.');
  };

  return (
    <main className="ca-root ca-page">
      {phase.kind === 'loading' && <p className="ca-muted ca-center" role="status">טוען…</p>}
      {phase.kind === 'failed' && (
        <Message title="לא הצלחנו לפתוח את הדף" text={phase.message}><button type="button" className="ca-btn ca-gap-l" onClick={() => enter(session.current.clientId)}>לנסות שוב</button></Message>
      )}
      {phase.kind === 'nolink' && <Message title="צריך קישור כדי להיכנס" text={phase.message} />}
      {phase.kind === 'signin' && invite && (
        <SignIn key={invite} invite={invite} message={phase.message}
          onDone={() => { const id = clientIdOf(invite); browserStore.set(CLIENT_KEY, id); enter(id); }}
          onDead={() => setPhase({ kind: 'nolink', message: 'הקישור הזה כבר לא פעיל. אפשר לבקש קישור חדש ממי ששלח לכם אותו.' })} />
      )}
      {phase.kind === 'project' && loaded && <Project {...loaded} reload={load} accept={accept} onLeave={leave} />}
    </main>
  );
}

function Message({ title, text, children }: { title: string; text: string; children?: React.ReactNode }) {
  return <div className="ca-card ca-center"><h1 className="ca-big">{title}</h1><p className="ca-muted ca-gap-s" role="alert">{text}</p>{children}</div>;
}

const TABS = [['questions', 'השאלות'], ['requests', 'דרישות והערות'], ['files', 'קבצים ודמו']] as const;
type Tab = (typeof TABS)[number][0];

function Project({ project, at, reload, accept, onLeave }: Loaded & { reload: () => Promise<void>; accept: (p: ClientProject, at: number) => void; onLeave: () => Promise<void> }) {
  const [tab, setTab] = useState<Tab>('questions');
  const [leaving, setLeaving] = useState(false);
  const tabs = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});
  useEffect(() => { document.title = project.projectName; }, [project.projectName]);

  const select = (t: Tab, focus = false) => { setTab(t); if (focus) tabs.current[t]?.focus(); };
  const keys = (e: KeyboardEvent) => {
    const i = TABS.findIndex(([k]) => k === tab);
    // מימין לשמאל: החץ השמאלי מתקדם
    const to = e.key === 'ArrowLeft' ? i + 1 : e.key === 'ArrowRight' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    select(TABS[(to + TABS.length) % TABS.length][0], true);
  };
  const panel = (t: Tab) => ({ role: 'tabpanel', id: `ca-panel-${t}`, 'aria-labelledby': `ca-tab-${t}`, hidden: tab !== t });

  return (
    <>
      <div className="ca-row ca-top">
        <h1 className="ca-h1 ca-grow ca-wrap">{project.projectName}</h1>
        <button type="button" className="ca-btn ca-text" disabled={leaving} onClick={() => { setLeaving(true); void onLeave().finally(() => setLeaving(false)); }}>יציאה</button>
      </div>
      <p className="ca-muted">שלום {project.clientName}, כמה שאלות קצרות יעזרו לנו לבנות את המערכת שמתאימה לכם.</p>
      {project.statusText && <p className="ca-info"><b>איפה הפרויקט עומד:</b> {project.statusText}</p>}
      <div className="ca-tabs" role="tablist" aria-label="אזור אישי" onKeyDown={keys}>
        {TABS.map(([k, label]) => (
          <button key={k} type="button" role="tab" id={`ca-tab-${k}`} aria-controls={`ca-panel-${k}`} aria-selected={tab === k} tabIndex={tab === k ? 0 : -1}
            className="ca-tab" ref={el => { tabs.current[k] = el; }} onClick={() => select(k)}>{label}</button>
        ))}
      </div>
      {/* כל הלשוניות נשארות קיימות, כדי שמעבר ביניהן לא ימחק מה שכתבו */}
      <div {...panel('questions')}><ClientQuestions project={project} preview={false} loadedAt={at} onChange={() => void reload()} onRequest={() => select('requests', true)} /></div>
      <div {...panel('requests')}><Requests project={project} accept={accept} reload={reload} /></div>
      <div {...panel('files')}><SharedFiles files={project.files} /></div>
    </>
  );
}

const REQUEST_STATUS: Record<ClientRequestStatus, string> = {
  RECEIVED: 'התקבלה, בבדיקה', IN_PROGRESS: 'אושרה, בטיפול', INTEGRATED: 'אושרה ונכנסה לאפיון', REJECTED: 'לא תיכנס בשלב הזה',
};

function Requests({ project, accept, reload }: { project: ClientProject; accept: (p: ClientProject, at: number) => void; reload: () => Promise<void> }) {
  const [text, setText] = useState(() => tabStore.get(REQUEST_KEY) ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);

  const write = (v: string) => { setText(v); setSent(false); if (v) tabStore.set(REQUEST_KEY, v); else tabStore.remove(REQUEST_KEY); };
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!text.trim()) { setError('כתבו קודם את הדרישה או ההערה.'); return field.current?.focus(); }
    setBusy(true); setError(''); setSent(false);
    const at = performance.now();
    try {
      const p = await sendRequest(text.trim());
      write('');
      setSent(true);
      accept(p, at);
    } catch (err) {
      setError((err as Error).message);
      if ([401, 403, 404].includes((err as ClientApiError).status)) void reload();
    } finally { setBusy(false); }
  };

  return (
    <>
      <form className="ca-card" onSubmit={send} noValidate>
        <label className="ca-big ca-block" htmlFor="ca-request">יש לכם דרישה חדשה או הערה?</label>
        <textarea id="ca-request" ref={field} className="ca-input ca-textarea" placeholder="כתבו במילים שלכם" maxLength={5000} value={text} disabled={busy} onChange={e => write(e.target.value)} />
        {error && <p className="ca-miss" role="alert">{error}</p>}
        <div className="ca-row ca-gap-m">
          <button className="ca-btn" disabled={busy}>{busy ? 'שולח…' : 'שליחה'}</button>
          <span role="status" className="ca-ok">{sent && 'תודה, הבקשה התקבלה.'}</span>
        </div>
      </form>
      {project.requests.map(r => (
        <div key={r.id} className="ca-card">
          <p className="ca-wrap ca-lines">{r.text}</p>
          {r.finalText && r.finalText !== r.text && <p className="ca-muted ca-wrap ca-lines">הנוסח שאושר: {r.finalText}</p>}
          <span className={'ca-pill' + (r.status === 'INTEGRATED' ? ' ca-pill-ok' : '')}>{REQUEST_STATUS[r.status]}</span>
        </div>
      ))}
    </>
  );
}

const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} מגה` : `${Math.max(1, Math.round(n / 1024))} ק"ב`);

function SharedFiles({ files }: { files: SpecFile[] }) {
  return (
    <div className="ca-card">
      <h2 className="ca-step">קבצים ודמו מהמפתח</h2>
      {!files.length && <p className="ca-muted ca-gap-s">עוד לא שותפו קבצים. כאן יופיעו קבצים וקישורים שהמפתח בחר לשתף.</p>}
      {files.length > 0 && (
        <ul className="ca-files ca-gap-m">
          {files.map(f => {
            const href = f.kind === 'FILE' ? fileUrl(f.id) : /^https?:\/\//i.test(f.url ?? '') ? f.url! : undefined;
            return (
              <li key={f.id} className="ca-file">
                <span aria-hidden="true">{f.kind === 'LINK' ? '🔗' : '📄'}</span>
                <a className="ca-wrap" href={href} target="_blank" rel="noopener noreferrer">{f.name}</a>
                {f.size !== null && <span className="ca-small ca-muted">{size(f.size)}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
