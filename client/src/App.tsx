import { ComponentType, FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { closeSocket, useSocketEvent } from './util';
import { ToastProvider, useToast } from './toast';
import { Logo } from './Logo';
import { desktopPermission, desktopWanted, requestDesktopPermission, setDesktopUser, setDesktopWanted, showDesktopNotification } from './desktopNotify';
import Clock from './views/Clock';
import Dashboard from './views/Dashboard';
import Tasks from './views/Tasks';
import Projects from './views/Projects';
import Reports from './views/Reports';
import TaskTimeReport from './views/TaskTimeReport';
import Requests from './views/Requests';
import Team from './views/Team';
import AttendanceLog from './views/AttendanceLog';
import Payroll from './views/Payroll';
import Admin from './views/Admin';
import ClaudeConnect from './views/ClaudeConnect';
import Library from './views/media/Library';
import Chat from './views/Chat';
import { isViewingChat, type ChatMessage } from './chatState';
import { openSpecPage } from './views/spec/route';
import SharePage from './views/media/SharePage';
import AnalogClock from './views/AnalogClock';
import { Modal } from './views/TaskTimers';
import type { NewTaskDraft, TaskComment } from './views/tasks/model';

export interface Me { id: string; name: string; email: string; role: 'EMPLOYEE' | 'MANAGER'; videoPerms?: string[] }

const TABS = [
  { id: 'clock', label: 'שעון', icon: 'schedule', all: true },
  { id: 'me', label: 'הדשבורד שלי', icon: 'summarize', all: true },
  { id: 'tasks', label: 'משימות', icon: 'task_alt', all: true },
  { id: 'chat', label: "צ'אט", icon: 'forum', all: true },
  { id: 'projects', label: 'פרויקטים', icon: 'folder_open', all: true },
  { id: 'reports', label: 'דוחות', icon: 'bar_chart', all: true },
  { id: 'task-time', label: 'זמן משימות', icon: 'timer', all: true },
  { id: 'requests', label: 'בקשות', icon: 'event_note', all: true },
  { id: 'videos', label: 'ספריית סרטונים', icon: 'video_library', all: true },
  { id: 'claude', label: 'חיבור ל-Claude', icon: 'key', all: true },
  { id: 'team', label: 'דשבורד צוות', icon: 'groups', all: false },
  { id: 'attendance-log', label: 'רישומי נוכחות', icon: 'fact_check', all: false },
  { id: 'payroll', label: 'שכר', icon: 'payments', all: false },
  { id: 'admin', label: 'ניהול', icon: 'admin_panel_settings', all: false },
] as const;

const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('');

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
  const [showPw, setShowPw] = useState(false);
  const hebrewDate = new Date().toLocaleDateString('he-IL-u-ca-hebrew', { day: 'numeric', month: 'long', year: 'numeric' });
  return (
    <div className="login-shell">
      <div className="login-card">
        <section className="login-form" aria-label="טופס כניסה למערכת שעון נוכחות">
          <header>
            <div className="login-top">
              <div className="brandrow">
                <Logo className="mark" />
                <div><b>שעון נוכחות</b><small>Real-time developments</small></div>
              </div>
              <span className="date-pill"><i aria-hidden />{hebrewDate}</span>
            </div>
            <h1>ברוכים הבאים</h1>
            <p className="sub">הזינו את פרטי העובד כדי להתחיל את יום העבודה.</p>
          </header>
          <form onSubmit={submit}>
            <label>אימייל
              <span className="field">
                <span className="material-symbols-outlined" aria-hidden>mail</span>
                <input type="email" value={email} onChange={e => setEmail(e.target.value)} required autoFocus dir="ltr" autoComplete="username" placeholder="name@example.com" />
              </span>
            </label>
            <label>סיסמה
              <span className="field">
                <span className="material-symbols-outlined" aria-hidden>lock</span>
                <input type={showPw ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)} required dir="ltr" autoComplete="current-password" placeholder="הזינו סיסמה" />
                <button type="button" className="icon-btn pw-toggle" onClick={() => setShowPw(v => !v)} aria-label={showPw ? 'הסתר סיסמה' : 'הצג סיסמה'}>
                  <span className="material-symbols-outlined" aria-hidden>{showPw ? 'visibility_off' : 'visibility'}</span>
                </button>
              </span>
            </label>
            {error && (
              <div className="err-msg with-icon" role="alert">
                <span className="material-symbols-outlined" aria-hidden>error</span>{error}
              </div>
            )}
            <button className="btn" disabled={busy}>{busy ? 'מתחבר…' : 'כניסה'}{!busy && <span className="material-symbols-outlined" aria-hidden>arrow_back</span>}</button>
          </form>
          <footer>
            <small>איפוס סיסמה מתבצע דרך המנהל.</small>
            <small>מערכת שעון נוכחות</small>
          </footer>
        </section>
        <LoginPanel hebrewDate={hebrewDate} />
      </div>
    </div>
  );
}

/** הצד השני של מסך ההתחברות: שעון חי ושני פרטי מידע קצרים */
function LoginPanel({ hebrewDate }: { hebrewDate: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(i); }, []);
  const time = new Date(now).toLocaleTimeString('he-IL', { hour12: false });
  return (
    <div className="login-side" role="region" aria-label="שעון חי">
      <svg className="rings" viewBox="0 0 400 400" fill="none" aria-hidden>
        <circle cx="200" cy="200" r="190" stroke="currentColor" strokeWidth="1" strokeDasharray="6 6" />
        <circle cx="200" cy="200" r="145" stroke="currentColor" strokeWidth="1" />
        <circle cx="200" cy="200" r="100" stroke="#b8923a" strokeOpacity="0.22" strokeWidth="1.5" />
      </svg>
      <div className="side-top">
        <span className="status-pill"><i aria-hidden />המערכת פעילה</span>
        <span className="muted">{hebrewDate}</span>
      </div>
      <div className="side-center">
        <AnalogClock now={now} segs={[]} plain />
        <div className="digital" dir="ltr">{time}</div>
        <p className="muted">ניהול נוכחות מדויק, שקוף ונוח לצוות המרכז הקהילתי.</p>
      </div>
      <div className="side-cards">
        <div className="info"><span className="ic g"><span className="material-symbols-outlined" aria-hidden>touch_app</span></span><span><small>דיווח</small><b>בלחיצה אחת</b></span></div>
        <div className="info"><span className="ic a"><span className="material-symbols-outlined" aria-hidden>verified_user</span></span><span><small>זמן הדיווח</small><b>נקבע בשרת</b></span></div>
      </div>
    </div>
  );
}

function Shell({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const notify = useToast();
  const isManager = me.role === 'MANAGER';
  const canVideos = !!me.videoPerms?.includes('videos:view');
  const tabs = TABS.filter(t => (t.all || isManager) && (t.id !== 'videos' || canVideos));
  const [tab, setTab] = useState<string>(() => (canVideos && location.hash.startsWith('#/videos') ? 'videos' : location.hash.startsWith('#/projects/') ? 'projects' : 'clock'));
  const tabRef = useRef(tab); // הלשונית הנוכחית, לקריאה מתוך מאזיני socket בלי להירשם מחדש
  tabRef.current = tab;
  // פתיחת סרטון מכל מקום במערכת (למשל מתוך פרויקט) עוברת ללשונית הספרייה
  useEffect(() => {
    const go = () => setTab('videos');
    window.addEventListener('rt:open-video', go);
    return () => window.removeEventListener('rt:open-video', go);
  }, []);
  const [stamp, setStamp] = useState(0); // מרענן מסכים כשמגיעה התראה
  const bump = useCallback(() => setStamp(s => s + 1), []);
  // שאלה שנשלחה אליי על משימה: חלונית קופצת עם שם המשימה והשאלה
  const [questions, setQuestions] = useState<(TaskComment & { taskTitle: string })[]>([]);
  const [focusTaskId, setFocusTaskId] = useState<string | null>(null);
  const clearFocus = useCallback(() => setFocusTaskId(null), []);
  // משימה שנפתחת מהודעה בצ'אט: הטופס במסך המשימות נפתח עם הפרטים מההודעה
  const [taskDraft, setTaskDraft] = useState<NewTaskDraft | null>(null);
  const clearDraft = useCallback(() => setTaskDraft(null), []);
  setDesktopUser(me.id); // לפני קריאת ההעדפה: היא נשמרת לכל משתמש בנפרד
  const [notifPerm, setNotifPerm] = useState(desktopPermission());
  const [notifWanted, setNotifWanted] = useState(desktopWanted());
  const notifOn = notifPerm === 'granted' && notifWanted;
  /** הפעלה והשבתה של התראות שולחן העבודה. הפעלה ראשונה מבקשת אישור מהדפדפן */
  const toggleDesktop = async () => {
    if (notifPerm === 'granted') { setDesktopWanted(!notifWanted); setNotifWanted(!notifWanted); return; }
    const perm = await requestDesktopPermission();
    setNotifPerm(perm);
    if (perm === 'granted') { setDesktopWanted(true); setNotifWanted(true); }
  };
  const notifUi = ({
    granted: notifWanted
      ? { icon: 'notifications_active', label: 'התראות פעילות', title: 'התראות שולחן העבודה פעילות. לחיצה תכבה אותן' }
      : { icon: 'notifications_off', label: 'התראות כבויות', title: 'התראות שולחן העבודה כבויות. לחיצה תפעיל אותן' },
    default: { icon: 'notifications', label: 'הפעלת התראות', title: 'קבלת התראות על הודעות ומשימות גם כשהחלון ברקע' },
    denied: { icon: 'notifications_off', label: 'התראות חסומות', title: 'הדפדפן חוסם התראות לאתר הזה. כדי להפעיל: לחצו על סמל המנעול ליד כתובת האתר ואפשרו התראות' },
    unsupported: { icon: 'notifications_off', label: 'לא נתמך', title: 'הדפדפן הזה לא תומך בהתראות שולחן עבודה' },
  } as const)[notifPerm];
  /** פותח את המערכת בלשונית הנכונה (ובמשימה או בשיחה הנכונה): קורה בלחיצה על התראת שולחן עבודה */
  const [focusChatId, setFocusChatId] = useState<string | null>(null);
  const clearChatFocus = useCallback(() => setFocusChatId(null), []);
  const openTarget = useCallback((target: { tab: string; taskId?: string; chatId?: string }) => {
    setTab(target.tab);
    setFocusTaskId(target.taskId ?? null);
    setFocusChatId(target.chatId ?? null);
  }, []);
  /** הודעה בתוך האפליקציה + התראת שולחן עבודה שנפתחת בלחיצה */
  const alertUser = useCallback((title: string, o: { body?: string; err?: boolean; tag?: string; target?: { tab: string; taskId?: string } } = {}) => {
    notify(o.body ? `${title}: ${o.body}` : title, o.err);
    showDesktopNotification(title, { body: o.body, tag: o.tag, onClick: () => o.target && openTarget(o.target) });
  }, [notify, openTarget]);

  useSocketEvent('task:question', useCallback((q: TaskComment & { taskTitle: string }) => {
    setQuestions(l => (l.some(x => x.id === q.id) ? l : [...l, q]));
    showDesktopNotification(`שאלה מ${q.authorName} על "${q.taskTitle}"`, { body: q.body, tag: `comment:${q.id}`, onClick: () => openTarget({ tab: 'tasks', taskId: q.taskId }) });
  }, [openTarget]));
  const question = questions[0];
  const answer = () => { setTab('tasks'); setFocusTaskId(question.taskId); setQuestions(l => l.slice(1)); };

  // הודעה חדשה במשימה (שאלה ישירה מטופלת למעלה, כדי לא להתריע פעמיים)
  useSocketEvent('task:comment', useCallback((c: TaskComment & { taskTitle?: string }) => {
    if (c.toId === me.id) return;
    const title = `הודעה חדשה מ${c.authorName}${c.taskTitle ? ` במשימה "${c.taskTitle}"` : ''}`;
    const open = () => openTarget({ tab: 'tasks', taskId: c.taskId });
    showDesktopNotification(title, { body: c.body, tag: `comment:${c.id}`, onClick: open });
    // הודעה בתוך האתר, אלא אם המשימה כבר פתוחה על המסך
    if (!document.querySelector(`[data-task="${CSS.escape(c.taskId)}"].open`)) notify(`💬 ${title}${c.body ? `: ${c.body.slice(0, 80)}` : ''}`, false, { label: 'פתיחה', run: open });
  }, [me.id, notify, openTarget]));
  // מונה בתפריט: בכמה משימות מחכות הודעות שלא נקראו
  const [taskUnread, setTaskUnread] = useState(0);
  const loadTaskUnread = useCallback(() => { api<{ total: number }>('/task-unread').then(r => setTaskUnread(r.total)).catch(() => {}); }, []);
  useEffect(loadTaskUnread, [loadTaskUnread]);
  useSocketEvent('task:changed', loadTaskUnread); // נשלח גם אחרי כל הודעה חדשה
  useSocketEvent('task:read', loadTaskUnread);
  // משימה חדשה ששויכה אליי
  useSocketEvent('task:assigned', useCallback((t: any) => { alertUser('משימה חדשה בשבילך', { body: t.title, tag: `task:${t.id}`, target: { tab: 'tasks', taskId: t.id } }); bump(); }, [alertUser, bump]));

  useSocketEvent('task:pinned', useCallback((t: any) => { alertUser(t.open ? '🔥 משימה פתוחה הוקפצה' : '🔥 משימה הוקפצה אליך', { body: t.title, tag: `task:${t.id}`, target: { tab: 'tasks', taskId: t.id } }); bump(); }, [alertUser, bump]));
  useSocketEvent('request:decided', useCallback((r: any) => { alertUser(r.status === 'APPROVED' ? 'הבקשה שלך אושרה ✔' : 'הבקשה שלך נדחתה', { err: r.status !== 'APPROVED', tag: `request:${r.id}`, target: { tab: 'requests' } }); bump(); }, [alertUser, bump]));
  useSocketEvent('task-timer:stopped', useCallback((p: any) => { alertUser(p.message, { tag: `timer:${p.taskId}`, target: { tab: 'tasks', taskId: p.taskId } }); bump(); }, [alertUser, bump]));
  // כל תתי־המשימות של משימה שלי הושלמו: מציעים לסמן גם אותה
  const [allDone, setAllDone] = useState<{ taskId: string; title: string; total: number } | null>(null);
  useSocketEvent('task:subtasks-done', useCallback((p: any) => { setAllDone(p); bump(); }, [bump]));
  const completeParent = async () => {
    const p = allDone!;
    setAllDone(null);
    try { await api(`/tasks/${p.taskId}`, { method: 'PATCH', body: { status: 'DONE' } }); notify(`"${p.title}" סומנה כהושלמה ✔`); }
    catch (e: any) { notify(e.message, true); }
    bump();
  };
  // ----- צ'אט: מונה הודעות שלא נקראו (בתפריט ובכותרת הלשונית בכרום) והתראה על הודעה חדשה -----
  const [chatUnread, setChatUnread] = useState(0);
  const loadUnread = useCallback(() => { api<{ total: number }>('/chat/unread').then(r => setChatUnread(r.total)).catch(() => {}); }, []);
  useEffect(loadUnread, [loadUnread]);
  useSocketEvent('chat:read', loadUnread);
  useSocketEvent('chat:conversation', loadUnread); // למשל שיחה שנמחקה עם הודעות שלא נקראו
  useSocketEvent('chat:message', useCallback((m: ChatMessage) => {
    loadUnread();
    // לא מתריעים על הודעה שלי, על הודעת מערכת, או על שיחה שהמשתמש מסתכל עליה עכשיו
    if (m.authorId === me.id || m.kind !== 'TEXT' || (tabRef.current === 'chat' && isViewingChat(m.conversationId))) return;
    const title = m.conversationKind === 'GROUP' ? `${m.authorName} בקבוצה "${m.conversationName}"` : `הודעה חדשה מ${m.authorName}`;
    const body = m.body || (m.attachments.length ? `📎 ${m.attachments.map(a => a.name).join(', ')}` : '');
    const open = () => openTarget({ tab: 'chat', chatId: m.conversationId });
    showDesktopNotification(title, { body, tag: `chat:${m.conversationId}`, renotify: true, onClick: open });
    if (tabRef.current !== 'chat') notify(`💬 ${title}${body ? `: ${body.slice(0, 80)}` : ''}`);
  }, [me.id, loadUnread, notify, openTarget]));
  useEffect(() => {
    const base = 'שעון נוכחות';
    document.title = chatUnread ? `(${chatUnread}) ${base}` : base;
    return () => { document.title = base; };
  }, [chatUnread]);

  // הלקוח הגיש תשובות או שלח בקשה בסוכן האפיון
  useSocketEvent('spec:notice', useCallback((p: { projectId: string; message: string }) => {
    const open = () => { setTab('projects'); openSpecPage(p.projectId); };
    notify(`🧭 ${p.message}`, false, { label: 'פתיחה', run: open });
    showDesktopNotification(p.message, { tag: `spec:${p.projectId}`, renotify: true, onClick: open });
  }, [notify]));

  useSocketEvent('video:mention', useCallback((p: any) => { notify(`🎬 ${p.authorName} הזכיר/ה אותך בסרטון "${p.videoTitle}"`); }, [notify]));
  useSocketEvent('shift:autoclosed', useCallback((p: any) => { alertUser(p.message, { err: true, tag: 'shift:autoclosed', target: { tab: 'requests' } }); bump(); }, [alertUser, bump]));

  const View = { clock: Clock, me: Dashboard, tasks: Tasks, projects: Projects, reports: Reports, 'task-time': TaskTimeReport, requests: Requests, team: Team, 'attendance-log': AttendanceLog, payroll: Payroll, admin: Admin, claude: ClaudeConnect, videos: Library }[tab as 'clock'] as ComponentType<{ me: Me; stamp: number; focusTaskId?: string | null; onFocusHandled?: () => void; taskDraft?: NewTaskDraft | null; onDraftHandled?: () => void; onNavigate?: (tab: string) => void }>;
  return (
    <>
      <aside>
        <div className="logo">
          <Logo className="mark" />
          <div className="brand"><b>שעון נוכחות</b><small>Real-time developments</small></div>
        </div>
        <nav aria-label="ניווט ראשי">
          {tabs.map(t => (
            <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)} aria-current={tab === t.id ? 'page' : undefined} title={t.label}>
              <span className="material-symbols-outlined" aria-hidden>{t.icon}</span><span className="l">{t.label}</span>
              {t.id === 'chat' && chatUnread > 0 && <span className="badge" aria-label={`${chatUnread} הודעות שלא נקראו`}>{chatUnread > 99 ? '99+' : chatUnread}</span>}
              {t.id === 'tasks' && taskUnread > 0 && <span className="badge" aria-label={`${taskUnread} משימות עם הודעות שלא נקראו`}>{taskUnread > 99 ? '99+' : taskUnread}</span>}
            </button>
          ))}
        </nav>
        <button
          className={'btn sm gh notif-enable' + (notifOn ? ' on' : '')}
          onClick={toggleDesktop}
          disabled={notifPerm === 'denied' || notifPerm === 'unsupported'}
          title={notifUi.title}
          aria-label={notifUi.title}
          aria-pressed={notifPerm === 'granted' ? notifWanted : undefined}
        >
          <span className="material-symbols-outlined" aria-hidden>{notifUi.icon}</span><span className="l">{notifUi.label}</span>
        </button>
        <div className="who">
          <div className="avatar" aria-hidden>{initials(me.name)}</div>
          <div className="who-info"><b>{me.name}</b><span>{isManager ? 'מנהל' : 'עובד'}</span></div>
          <button className="icon-btn" onClick={onLogout} title="התנתקות" aria-label="התנתקות מהמערכת">
            <span className="material-symbols-outlined flip" aria-hidden>logout</span>
          </button>
        </div>
      </aside>
      <main className={tab === 'chat' ? 'main-chat' : undefined}>
        {tab === 'chat'
          ? <Chat me={me} focusChatId={focusChatId} onFocusHandled={clearChatFocus} onNewTask={d => { setTaskDraft(d); setTab('tasks'); }} />
          : <View me={me} stamp={stamp} focusTaskId={focusTaskId} onFocusHandled={clearFocus} taskDraft={taskDraft} onDraftHandled={clearDraft} onNavigate={setTab} />}
      </main>
      {allDone && !question && (
        <Modal title="כל תתי־המשימות הושלמו 🎉" onClose={() => setAllDone(null)}>
          <p>כל {allDone.total} תתי־המשימות של <b>"{allDone.title}"</b> הושלמו. לסמן גם אותה כהושלמה?</p>
          <div className="btns">
            <button className="btn sm go" onClick={completeParent}>✔ לסמן כהושלמה</button>
            <button className="btn sm gh" onClick={() => setAllDone(null)}>לא עכשיו</button>
          </div>
        </Modal>
      )}
      {question && (
        <Modal title={`שאלה על המשימה "${question.taskTitle}"`} onClose={() => setQuestions(l => l.slice(1))}>
          <p className="muted"><b>{question.authorName}</b> שואל/ת אותך:</p>
          <blockquote className="question">{question.body}</blockquote>
          {questions.length > 1 && <p className="muted">ועוד {questions.length - 1} שאלות ממתינות.</p>}
          <div className="btns">
            <button className="btn sm go" onClick={answer}>💬 מעבר למשימה והשבה</button>
            <button className="btn sm gh" onClick={() => setQuestions(l => l.slice(1))}>אענה אחר כך</button>
          </div>
        </Modal>
      )}
    </>
  );
}

export default function App() {
  // דף צפייה ללקוח חיצוני: ללא התחברות וללא שום חלק מהמערכת הפנימית
  const share = location.pathname.match(/^\/share\/([A-Za-z0-9_-]{20,100})\/?$/);
  if (share) return <SharePage token={share[1]} />;
  return <InternalApp />;
}

function InternalApp() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  useEffect(() => { api('/me').then(setMe).catch(() => setMe(null)); }, []);
  const logout = async () => { await api('/auth/logout', { method: 'POST', body: {} }).catch(() => {}); closeSocket(); setMe(null); };
  return (
    <ToastProvider>
      {me === undefined ? <p className="muted center-msg">טוען…</p> : me ? <Shell me={me} onLogout={logout} /> : <Login onLogin={setMe} />}
    </ToastProvider>
  );
}
