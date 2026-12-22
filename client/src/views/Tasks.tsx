import { FormEvent, MouseEvent, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { fmtHMS, fmtMin, today, useLoad, useSocketEvent } from '../util';
import { RunningTimer, StartTimerDialog, useTick } from './TaskTimers';
import SplitDialog from './SplitDialog';
import TaskPage from './TaskPage';
import SubtaskProgress from './Progress';
import { useToast } from '../toast';
import type { Me } from '../App';

const COLS = [['TODO', 'לביצוע'], ['DOING', 'בתהליך'], ['DONE', 'הושלם']] as const;
const PRIO = ['', 'נמוכה', 'רגילה', 'גבוהה'];
const OPEN = '__open'; // ערך בבוררים: "פתוחה לכולם"
const ALL = '__all';
const NONE = '__none'; // סינון: "ללא פרויקט"

type Filters = { q: string; project: string; prio: number; due: '' | 'overdue' | 'week' | 'none' };
const NO_FILTERS: Filters = { q: '', project: '', prio: 0, due: '' };
const addDays = (day: string, n: number) => new Date(Date.parse(day + 'T12:00:00Z') + n * 86400_000).toISOString().slice(0, 10);

/** האם משימה עוברת את הסינון. החיפוש בודק כותרת, תיאור, פרויקט, משימת־אב ושמות. */
function matches(t: any, f: Filters, day: string) {
  if (f.project === NONE ? t.projectId : f.project && t.projectId !== f.project) return false;
  if (f.prio && t.priority !== f.prio) return false;
  if (f.due === 'overdue' && !t.overdue) return false;
  if (f.due === 'week' && (!t.dueDate || t.dueDate < day || t.dueDate > addDays(day, 7))) return false;
  if (f.due === 'none' && t.dueDate) return false;
  const words = f.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length) {
    const hay = [t.code, t.title, t.description, t.projectName, t.parentTitle, t.assigneeName, t.createdByName].filter(Boolean).join(' ').toLowerCase();
    if (!words.every(w => hay.includes(w))) return false;
  }
  return true;
}

export default function Tasks({ me, stamp, focusTaskId, onFocusHandled }: { me: Me; stamp: number; focusTaskId?: string | null; onFocusHandled?: () => void }) {
  const notify = useToast();
  const [editingId, setEditingId] = useState<string | null>(null); // דף עריכת משימה פתוח
  // פתיחה ישירה של משימה, למשל מחלונית שאלה שקיבלתי
  useEffect(() => { if (focusTaskId) { setEditingId(focusTaskId); onFocusHandled?.(); } }, [focusTaskId, onFocusHandled]);
  const isM = me.role === 'MANAGER';
  const fetchedAt = useRef(Date.now()); // מתי הגיעו הנתונים מהשרת, לחישוב שעונים חיים
  const { data: tasks, error, reload } = useLoad<any[]>(() => api<any[]>('/tasks').then(d => { fetchedAt.current = Date.now(); return d; }), [stamp]);
  const { data: emps } = useLoad<any[]>(() => (isM ? api('/employees') : Promise.resolve([])), []);
  const { data: projects } = useLoad<any[]>(() => api('/projects'), [stamp]);
  const activeProjects = projects?.filter(p => p.active) ?? [];
  const [projectId, setProjectId] = useState(''); // פרויקט למשימה חדשה (לא חובה)
  const [splitting, setSplitting] = useState<any>(null);
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [dependsOn, setDependsOn] = useState(''); // המשימה החדשה תופיע רק אחרי שהמשימה הזו תושלם
  const [prio, setPrio] = useState(2);
  const [target, setTarget] = useState<string>(me.id); // למי המשימה: אני, עובד אחר (מנהל) או פתוחה לכולם
  const [who, setWho] = useState<string>(ALL); // סינון הקנבן לפי עובד (מנהל)
  const [f, setF] = useState<Filters>(NO_FILTERS);
  const setFilter = (patch: Partial<Filters>) => setF(x => ({ ...x, ...patch }));
  const filtering = f.q.trim() !== '' || f.project !== '' || f.prio !== 0 || f.due !== '' || who !== ALL;

  // משימה פתוחה נוספה, נלקחה או הוחזרה ללוח, אצל מישהו אחר בצוות
  useSocketEvent('task:open', reload);
  useSocketEvent('task:claimed', reload);
  useSocketEvent('task-timer:stopped', reload);

  // שעונים חיים: הזמן מהשרת + מה שעבר מאז הטעינה
  useTick();
  const liveSec = (t: any) => {
    if (!t.myRunningSince) return t.trackedSec ?? 0;
    const sinceFetch = (Date.now() - fetchedAt.current) / 1000;
    const stopAt = t.myAutoStopAt ? (Date.parse(t.myAutoStopAt) - fetchedAt.current) / 1000 : Infinity;
    return t.trackedSec + Math.max(0, Math.min(sinceFetch, stopAt));
  };
  const [startFor, setStartFor] = useState<{ task: any; running: RunningTimer[] } | null>(null);
  const startTimer = async (t: any) => {
    try {
      const { running } = await api<{ running: RunningTimer[] }>('/task-timers');
      // שעונים אחרים רצים: שואלים אם להשהות אותם או להמשיך במקביל
      if (running.length) setStartFor({ task: t, running });
      else await run(() => api(`/tasks/${t.id}/timer/start`, { body: { pause: [] } }));
    } catch (e: any) { notify(e.message, true); }
  };
  const confirmStart = (pause: string[]) => {
    const t = startFor!.task;
    setStartFor(null);
    run(() => api(`/tasks/${t.id}/timer/start`, { body: { pause } }));
  };
  const stopTimer = (t: any) => run(() => api(`/tasks/${t.id}/timer/stop`, { method: 'POST', body: {} }));
  const timerCtl = (t: any) => {
    const mine = t.assigneeId === me.id && t.status !== 'DONE';
    const sec = liveSec(t);
    if (!mine) return sec > 0 ? <span className="tmr" title="זמן שהושקע במשימה">⏱ {fmtHMS(sec)}</span> : null;
    return t.myRunningSince
      ? <button className="btn sm gh" onClick={() => stopTimer(t)} aria-label="עצור שעון משימה"><span className="tmr run">⏸ {fmtHMS(sec)}</span></button>
      : <button className="btn sm gh" onClick={() => startTimer(t)} aria-label="הפעל שעון משימה"><span className="tmr">▶ {fmtHMS(sec)}</span></button>;
  };

  const activeEmps = emps?.filter(e => e.active) ?? [];
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); if (ok) notify(ok); } catch (e: any) { notify(e.message, true); }
    reload();
  };
  const add = (e: FormEvent) => {
    e.preventDefault();
    const open = target === OPEN;
    run(async () => {
      await api('/tasks', { body: { title, priority: prio, dueDate: due || null, open, assigneeId: isM && !open ? target : undefined, projectId: projectId || null, dependsOnId: dependsOn || null } });
      setTitle(''); setDue(''); setDependsOn('');
    }, dependsOn ? 'המשימה נוספה, ותופיע לעובדים כשהמשימה הקודמת תושלם' : open ? 'המשימה נוספה ללוח הפתוח' : undefined);
  };
  const move = (t: any, dir: number) => {
    const i = COLS.findIndex(c => c[0] === t.status) + dir;
    if (i >= 0 && i < COLS.length) run(() => api(`/tasks/${t.id}`, { method: 'PATCH', body: { status: COLS[i][0] } }));
  };
  const claim = (t: any) => run(() => api(`/tasks/${t.id}/claim`, { method: 'POST', body: {} }), `לקחת את "${t.title}" לאחריותך`);
  const release = (t: any) => run(() => api(`/tasks/${t.id}/release`, { method: 'POST', body: {} }), 'המשימה הוחזרה ללוח הפתוח');
  const reassign = (t: any, v: string) => run(() => api(`/tasks/${t.id}`, { method: 'PATCH', body: { assigneeId: v === OPEN ? null : v } }));

  const assignSelect = (t: any) => (
    <select aria-label="העבר לעובד אחר" value={t.assigneeId ?? OPEN} onChange={e => reassign(t, e.target.value)}>
      <option value={OPEN}>🙋 פתוחה לכולם</option>
      {activeEmps.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
    </select>
  );
  // הצעת עובד מה-AI ישירות מהכרטיס (מנהל). בחירה בהצעה משייכת את המשימה מיד.
  type AdvicePick = { employeeId: string; name: string; reason: string };
  const [advice, setAdvice] = useState<{ taskId: string; picks?: AdvicePick[] } | null>(null);
  const askAdvice = async (t: any) => {
    setAdvice({ taskId: t.id });
    try {
      const r = await api<{ best: AdvicePick; alternatives: AdvicePick[] }>(`/tasks/${t.id}/suggest-assignee`, { body: {} });
      setAdvice(a => (a?.taskId === t.id ? { taskId: t.id, picks: [r.best, ...r.alternatives] } : a));
    } catch (e: any) {
      setAdvice(a => (a?.taskId === t.id ? null : a));
      notify(e.message, true);
    }
  };
  const suggestBtn = (t: any) => isM && t.status !== 'DONE' && (
    <button className="btn sm gh" onClick={() => askAdvice(t)} disabled={advice?.taskId === t.id && !advice?.picks}
      title="ה-AI מציע עובד לפי ניסיון במשימות דומות, תפקיד ועומס">
      {advice?.taskId === t.id && !advice?.picks ? 'ה-AI בודק…' : '✨ הצע עובד'}
    </button>
  );
  const advicePanel = (t: any) => advice?.taskId === t.id && advice?.picks && (
    <div className="advice" role="status">
      <div className="advice-head">
        <b>✨ הצעת ה-AI</b>
        <button type="button" className="link close" onClick={() => setAdvice(null)} aria-label="סגירת ההצעה">✕</button>
      </div>
      {advice.picks!.map((p, i) => (
        <div key={p.employeeId} className="advice-row">
          <div>
            <b>{i === 0 ? '⭐ ' : ''}{p.name}</b>
            <p className="muted">{p.reason}</p>
          </div>
          <button type="button" className={'btn sm ' + (i === 0 ? 'go' : 'gh')} disabled={t.assigneeId === p.employeeId}
            onClick={() => { setAdvice(null); run(() => api(`/tasks/${t.id}`, { method: 'PATCH', body: { assigneeId: p.employeeId } }), `המשימה שויכה ל${p.name}`); }}>
            {t.assigneeId === p.employeeId ? 'כבר אצלו/ה ✔' : 'לשייך'}
          </button>
        </div>
      ))}
    </div>
  );
  const pinBtn = (t: any) => (
    <button className="btn sm gh" onClick={() => run(() => api(`/tasks/${t.id}/pin`, { body: { pinned: !t.pinned } }))}>{t.pinned ? 'בטל הקפצה' : '🔥 הקפץ'}</button>
  );
  // מי יכול לפרק: מנהל, האחראי, או מי שהעלה משימה פתוחה (כמו בשרת)
  const canSplit = (t: any) => t.status !== 'DONE' && (isM || t.assigneeId === me.id || (t.open && t.createdById === me.id));
  const splitBtn = (t: any) => canSplit(t) && (
    <button className="btn sm gh" onClick={() => setSplitting(t)} title="פירוק לתתי־משימות בעזרת AI לפי אפיון הפרויקט">✨ פרק</button>
  );
  const meta = (t: any) => (t.projectName || t.parentTitle || t.subtasks) && (
    <>
      {(t.projectName || t.parentTitle) && (
        <div className="row start">
          {t.projectName && <span className="tag">📁 {t.projectName}</span>}
          {t.parentTitle && <span title="תת־משימה של">↳ {t.parentTitle}</span>}
        </div>
      )}
      {t.subtasks && <SubtaskProgress {...t.subtasks} />}
    </>
  );
  // לחיצה על המשימה (לא על כפתור או בורר שבתוכה) פותחת את דף המשימה
  const openCard = (e: MouseEvent, t: any) => {
    if (!(e.target as HTMLElement).closest('button,select,input,a')) setEditingId(t.id);
  };
  // הערכת זמן מול מה שנמדד: אדום כשחורגים מההערכה
  const estTag = (t: any) => {
    if (!t.estimateMin) return null;
    const over = liveSec(t) > t.estimateMin * 60;
    return <span className={'est' + (over ? ' over' : '')} title={over ? 'הזמן שנמדד עבר את ההערכה' : 'הערכת זמן'}>/ הערכה {fmtMin(t.estimateMin)}{over && ' ⚠'}</span>;
  };
  const dueTag = (t: any) => t.dueDate && <span className={t.overdue ? 'dn' : ''}>{t.dueDate}{t.overdue && ' ⚠ באיחור'}</span>;

  if (editingId) return <TaskPage key={editingId} me={me} taskId={editingId} onBack={() => { setEditingId(null); reload(); }} onChanged={reload} onOpenTask={setEditingId} />;
  if (error) return <p className="err-msg" role="alert">{error}</p>;
  const day = today();
  const shown = tasks?.filter(t => matches(t, f, day)) ?? [];
  // ממתינות למשימה אחרת: השרת שולח אותן רק למנהל ולמי שיצר אותן
  const waiting = shown.filter(t => t.waitingFor && (who === ALL || t.assigneeId === who));
  const open = shown.filter(t => t.open && t.status !== 'DONE' && !t.waitingFor);
  const mine = shown.filter(t => !t.open && !t.waitingFor && (who === ALL || t.assigneeId === who));
  const total = tasks?.filter(t => !(t.open && t.status === 'DONE')).length ?? 0;

  // בעברית (RTL) "ימינה" הוא קדימה בתהליך
  return (
    <>
      <h1>משימות</h1>
      <p className="sub">{isM ? 'כל משימות הצוות. אפשר להקצות, להעביר, להקפיץ ולפתוח משימות לכולם.' : 'המשימות שלך, ומשימות פתוחות שאפשר לקחת.'}</p>
      <form className="card row2" onSubmit={add}>
        <label className="grow">משימה חדשה<input value={title} onChange={e => setTitle(e.target.value)} required maxLength={200} /></label>
        <label>תאריך יעד<input type="date" value={due} onChange={e => setDue(e.target.value)} /></label>
        <label>עדיפות<select value={prio} onChange={e => setPrio(+e.target.value)}>{[1, 2, 3].map(p => <option key={p} value={p}>{PRIO[p]}</option>)}</select></label>
        {activeProjects.length > 0 && (
          <label>פרויקט
            <select value={projectId} onChange={e => setProjectId(e.target.value)}>
              <option value="">ללא</option>
              {activeProjects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        )}
        <label>למי
          <select value={target} onChange={e => setTarget(e.target.value)}>
            <option value={me.id}>אליי</option>
            <option value={OPEN}>🙋 פתוחה לכולם</option>
            {isM && activeEmps.filter(e => e.id !== me.id).map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
        </label>
        {(tasks?.some(t => t.status !== 'DONE') ?? false) && (
          <label>תלויה במשימה
            <select className="dep-select" value={dependsOn} onChange={e => setDependsOn(e.target.value)} title="המשימה החדשה תופיע לעובדים רק כשהמשימה שתיבחר תושלם">
              <option value="">לא תלויה</option>
              {tasks!.filter(t => t.status !== 'DONE').map(t => <option key={t.id} value={t.id}>{t.code && `${t.code} · `}{t.title}</option>)}
            </select>
          </label>
        )}
        <button className="btn sm">הוספה</button>
      </form>

      <div className="card filters" role="search" aria-label="סינון משימות">
        <div className="row2">
          <label className="grow">חיפוש
            <input type="search" value={f.q} onChange={e => setFilter({ q: e.target.value })} placeholder="כותרת, תיאור, פרויקט או שם…" />
          </label>
          {(projects?.length ?? 0) > 0 && (
            <label>פרויקט
              <select value={f.project} onChange={e => setFilter({ project: e.target.value })}>
                <option value="">הכול</option>
                <option value={NONE}>ללא פרויקט</option>
                {projects!.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          )}
          <label>עדיפות
            <select value={f.prio} onChange={e => setFilter({ prio: +e.target.value })}>
              <option value={0}>הכול</option>
              {[3, 2, 1].map(p => <option key={p} value={p}>{PRIO[p]}</option>)}
            </select>
          </label>
          <label>תאריך יעד
            <select value={f.due} onChange={e => setFilter({ due: e.target.value as Filters['due'] })}>
              <option value="">הכול</option>
              <option value="overdue">⚠ באיחור</option>
              <option value="week">בשבוע הקרוב</option>
              <option value="none">בלי תאריך</option>
            </select>
          </label>
          {isM && (
            <label>של מי
              <select value={who} onChange={e => setWho(e.target.value)}>
                <option value={ALL}>כל הצוות</option>
                {activeEmps.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
              </select>
            </label>
          )}
        </div>
        {filtering && (
          <div className="row start" aria-live="polite">
            <span className="muted">מוצגות {open.length + mine.length + waiting.length} מתוך {total} משימות</span>
            <button className="btn sm gh" onClick={() => { setF(NO_FILTERS); setWho(ALL); }}>✕ ניקוי סינון</button>
          </div>
        )}
      </div>

      <div className="card">
        <h3>🙋 פתוחות לכולם ({open.length})</h3>
        {open.length === 0 && <p className="muted">{filtering ? 'אין משימות פתוחות שמתאימות לסינון.' : 'אין כרגע משימות פתוחות.'}</p>}
        <div className="open-grid">
          {open.map(t => (
            <div key={t.id} className={'task clickable' + (t.pinned ? ' hot' : '')} onClick={e => openCard(e, t)}>
              <button className="task-title" onClick={() => setEditingId(t.id)} title="פתיחת דף המשימה">{t.pinned && '🔥 '}{t.code && <span className="muted task-code">{t.code} </span>}{t.title}</button>
              {meta(t)}
              <div className="row">
                <span>{t.createdByName && `העלה/תה: ${t.createdByName}`} · {PRIO[t.priority]}{t.estimateMin && ` · הערכה ${fmtMin(t.estimateMin)}`}</span>
                {dueTag(t)}
              </div>
              <div className="row">
                <button className="btn sm go" onClick={() => claim(t)}>✋ אני לוקח/ת</button>
                {splitBtn(t)}
                {isM && <>{pinBtn(t)}{suggestBtn(t)}{assignSelect(t)}</>}
              </div>
              {advicePanel(t)}
            </div>
          ))}
        </div>
      </div>

      {waiting.length > 0 && (
        <div className="card">
          <h3>⏳ ממתינות למשימה אחרת ({waiting.length})</h3>
          <p className="muted">העובדים לא רואים את המשימות האלה. כל משימה תופיע אצלם אוטומטית כשהמשימה שהיא תלויה בה תושלם.</p>
          <div className="open-grid">
            {waiting.map(t => (
              <div key={t.id} className="task clickable waiting" onClick={e => openCard(e, t)}>
                <button className="task-title" onClick={() => setEditingId(t.id)} title="פתיחת דף המשימה">{t.code && <span className="muted task-code">{t.code} </span>}{t.title}</button>
                <div className="row start"><span className="tag">⏳ אחרי: {t.waitingFor.code && `${t.waitingFor.code} · `}{t.waitingFor.title}</span></div>
                {meta(t)}
                <div className="row">
                  <span>{t.open ? '🙋 פתוחה לכולם' : t.assigneeName} · {PRIO[t.priority]}</span>
                  {dueTag(t)}
                </div>
                {isM && <div className="row">{assignSelect(t)}</div>}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="kan">
        {COLS.map(([st, label]) => (
          <div className="col" key={st}>
            <h4>{label} ({mine.filter(t => t.status === st).length})</h4>
            {mine.filter(t => t.status === st).map(t => (
              <div key={t.id} className={'task clickable' + (t.pinned ? ' hot' : '')} onClick={e => openCard(e, t)}>
                <button className="task-title" onClick={() => setEditingId(t.id)} title="פתיחת דף המשימה">{t.pinned && '🔥 '}{t.code && <span className="muted task-code">{t.code} </span>}{t.title}</button>
                {meta(t)}
                <div className="row">
                  <span>{isM && t.assigneeName && `${t.assigneeName} · `}{PRIO[t.priority]}</span>
                  {dueTag(t)}
                </div>
                <div className="row">
                  {timerCtl(t)}
                  {estTag(t)}
                  {t.myAutoStopAt && t.myRunningSince && <span className="muted">ייעצר אוטומטית</span>}
                </div>
                <div className="row">
                  <span>
                    <button className="btn sm gh" disabled={st === 'DONE'} onClick={() => move(t, 1)} aria-label="העבר לשלב הבא">→</button>{' '}
                    <button className="btn sm gh" disabled={st === 'TODO'} onClick={() => move(t, -1)} aria-label="העבר לשלב הקודם">←</button>
                  </span>
                  {splitBtn(t)}
                  {st !== 'DONE' && <button className="btn sm gh" onClick={() => release(t)} title="המשימה תחזור ללוח הפתוח וכל אחד יוכל לקחת אותה">↩ החזר ללוח</button>}
                  {isM && <>{pinBtn(t)}{suggestBtn(t)}{assignSelect(t)}</>}
                </div>
                {advicePanel(t)}
              </div>
            ))}
          </div>
        ))}
      </div>
      {splitting && (
        <SplitDialog task={splitting} projects={activeProjects} onClose={() => setSplitting(null)} onSaved={() => { setSplitting(null); reload(); }} />
      )}
      {startFor && <StartTimerDialog running={startFor.running} title={startFor.task.title} onConfirm={confirmStart} onCancel={() => setStartFor(null)} />}
    </>
  );
}
