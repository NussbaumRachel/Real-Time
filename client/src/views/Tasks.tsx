import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../api';
import { useLoad, useSocketEvent } from '../util';
import { useToast } from '../toast';
import type { Me } from '../App';
import { RunningTimer, StartTimerDialog } from './TaskTimers';
import SplitDialog from './SplitDialog';
import NewTask from './tasks/NewTask';
import TaskRow, { Board, Conflict } from './tasks/TaskRow';
import { Icon } from './tasks/parts';
import { Over, useRowDrag } from './tasks/useRowDrag';
import {
  Change, DUE, Filters, groupTasks, isStale, loadOf, manualOrder, matches, NewTaskDraft, NO_FILTERS, NO_PROJECT, onBoard, Person, PRIO, Sort, SORTS, sortTasks,
  STATUS, Tab, tabOf, Task, valueOf, View, VIEWS,
} from './tasks/model';
import '../tasks.css';

const TABS: [Tab, string][] = [['board', 'בלוח'], ['hidden', 'מוסתרות וממתינות'], ['archive', 'ארכיון']];
const viewKey = (id: string) => `rt-tasks-view:${id}`;
const savedView = (id: string): View => {
  try { const v = localStorage.getItem(viewKey(id)); return v && v in VIEWS ? (v as View) : 'list'; } catch { return 'list'; }
};

export default function Tasks({ me, stamp, focusTaskId, onFocusHandled, taskDraft, onDraftHandled, onNavigate }: {
  me: Me; stamp: number; focusTaskId?: string | null; onFocusHandled?: () => void;
  taskDraft?: NewTaskDraft | null; onDraftHandled?: () => void; onNavigate?: (tab: string) => void;
}) {
  const notify = useToast();
  const isM = me.role === 'MANAGER';
  const fetchedAt = useRef(Date.now()); // מתי הגיעו הנתונים מהשרת, לחישוב שעונים חיים
  const { data, error, reload, setData: setTasks } = useLoad<Task[]>(() => api<Task[]>('/tasks?all=1').then(d => { fetchedAt.current = Date.now(); return d; }), [stamp]);
  const tasks = useMemo(() => data ?? [], [data]);
  const { data: orderData, setData: setOrderData } = useLoad<{ ids: string[] | null }>(() => api('/task-order'), [stamp]);
  const { data: projectData } = useLoad<Board['projects']>(() => api('/projects'), [stamp]);
  const { data: colleagues } = useLoad<Person[]>(() => api('/colleagues'), []);
  const { data: attention } = useLoad<{ pendingRequests: number; unclosedShifts: number }>(() => api('/attention'), [stamp]);
  const projects = projectData ?? [];
  const people = useMemo<Person[]>(() => [{ id: me.id, name: me.name }, ...(colleagues ?? [])], [me.id, me.name, colleagues]);

  const [f, setF] = useState<Filters>(NO_FILTERS);
  const [sort, setSort] = useState<Sort>('manual');
  const [tab, setTab] = useState<Tab>('board');
  const [view, setViewState] = useState<View>(() => savedView(me.id));
  const setView = (v: View) => { setViewState(v); try { localStorage.setItem(viewKey(me.id), v); } catch { /* אחסון חסום: הבחירה תישמר עד לרענון */ } };
  const [openIds, setOpenIds] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState<NewTaskDraft | null>(null);
  const [splitting, setSplitting] = useState<Task | null>(null);
  const [startFor, setStartFor] = useState<{ task: Task; running: RunningTimer[] } | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [extra, setExtra] = useState<Task | null>(null); // משימה שלא ברשימה שלי, למשל כזו ששאלו אותי עליה
  const drafts = useRef(new Map<string, string>()).current;

  // ---------- עדכונים חיים: כמה אירועים סמוכים גורמים לטעינה אחת ----------
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined);
  const refresh = useCallback(() => { clearTimeout(pending.current); pending.current = setTimeout(reload, 200); }, [reload]);
  useEffect(() => () => clearTimeout(pending.current), []);
  useSocketEvent('task:changed', refresh);
  useSocketEvent('task:open', refresh);
  useSocketEvent('task:claimed', refresh);
  useSocketEvent('task-timer:stopped', refresh);
  const extraId = extra?.id;
  useEffect(() => { if (extraId) api<Task>(`/tasks/${extraId}`).then(setExtra).catch(() => setExtra(null)); }, [extraId, data]);

  // ---------- שינויים ----------
  const undoable = (msg: string, undo?: () => void) => notify(msg, false, undo && { label: 'ביטול', run: undo });
  const act: Board['act'] = async (fn, msg) => {
    try {
      const undo = await fn();
      if (msg) undoable(msg, typeof undo === 'function' ? () => { act(async () => { await (undo as () => Promise<unknown>)(); }, 'השינוי בוטל'); } : undefined);
    } catch (e: any) { notify(e.message, true); }
    reload();
  };
  const patch = async (t: Task, change: Change, o: { msg?: string; base?: Record<string, unknown>; onUndo?: () => void } = {}) => {
    const keys = Object.keys(change) as (keyof Change)[];
    const before = Object.fromEntries(keys.map(k => [k, valueOf(t, k)])) as Change;
    // מציגים את השינוי מיד, והשרת מאשר או מחזיר למצב הקודם
    const { assigneeIds, dependsOnIds: _deps, ...plain } = change;
    setTasks(l => l && l.map(x => (x.id === t.id ? {
      ...x, ...plain, ...(assigneeIds && { open: !assigneeIds.length, assignees: assigneeIds.map(id => [...people, ...x.assignees].find(p => p.id === id)!).filter(Boolean) }),
    } as Task : x)));
    try {
      const out = await api<Task>(`/tasks/${t.id}`, { method: 'PATCH', body: { ...change, base: o.base ?? before } });
      setTasks(l => l && l.map(x => (x.id === t.id ? out : x)));
      setConflict(c => (c?.id === t.id ? null : c));
      const opened = change.status === 'DONE' && tasks.find(x => x.waitingFor?.length === 1 && x.waitingFor[0].id === t.id);
      undoable([o.msg ?? 'נשמר', opened && `נפתחה המשימה "${opened.title}"`].filter(Boolean).join('. '), () => { o.onUndo?.(); patch(out, before, { msg: 'השינוי בוטל' }); });
    } catch (e: any) {
      const c = e instanceof ApiError && e.data?.conflict;
      if (c && openIds.has(t.id)) setConflict({ id: t.id, field: c.field, value: c.value, message: e.message, mine: change });
      else notify(e.message, true);
    }
    reload();
  };
  const claim = (t: Task) => act(async () => { await api(`/tasks/${t.id}/claim`, { body: {} }); return () => api(`/tasks/${t.id}/release`, { body: {} }); }, 'המשימה עברה לאחריותך');
  const release = (t: Task) => act(async () => {
    await api(`/tasks/${t.id}/release`, { body: {} });
    if (isM) return () => api(`/tasks/${t.id}`, { method: 'PATCH', body: { assigneeIds: t.assignees.map(a => a.id), status: t.status } });
    // עובד יכול לחזור רק למשימה שהוחזרה לכולם; למשימה משותפת רק מנהל מחזיר אותו
    return t.assignees.length === 1 ? () => api(`/tasks/${t.id}/claim`, { body: {} }) : undefined;
  }, !isM && t.assignees.length > 1 ? 'יצאת מהמשימה' : 'המשימה פתוחה שוב לכולם');

  const order = useMemo(() => manualOrder(tasks, orderData?.ids ?? null), [tasks, orderData]);
  const putOrder = (ids: string[] | null) => {
    setOrderData({ ids });
    return api('/task-order', { method: 'PUT', body: { ids } }).catch(e => notify(e.message, true));
  };
  const pin = async (t: Task) => {
    const prev = orderData?.ids ?? null;
    if (!t.pinned && prev) setOrderData({ ids: [t.id, ...prev.filter(x => x !== t.id)] }); // השרת עושה את אותו הדבר לכולם
    act(async () => {
      await api(`/tasks/${t.id}/pin`, { body: { pinned: !t.pinned } });
      return async () => { await api(`/tasks/${t.id}/pin`, { body: { pinned: t.pinned } }); if (!t.pinned) await putOrder(prev); };
    }, t.pinned ? 'ההקפצה בוטלה' : 'המשימה הוקפצה לראש הרשימה');
  };

  // ---------- שעונים ----------
  const seconds = (t: Task) => {
    if (!t.myRunningSince) return t.trackedSec ?? 0;
    const stopAt = t.myAutoStopAt ? (Date.parse(t.myAutoStopAt) - fetchedAt.current) / 1000 : Infinity;
    return t.trackedSec + Math.max(0, Math.min((Date.now() - fetchedAt.current) / 1000, stopAt));
  };
  const start = (t: Task, pause: string[]) => act(() => api(`/tasks/${t.id}/timer/start`, { body: { pause } }).then(() => undefined), 'השעון רץ');
  const toggleTimer = async (t: Task) => {
    if (t.myRunningSince) return act(() => api(`/tasks/${t.id}/timer/stop`, { body: {} }).then(() => undefined), 'השעון נעצר');
    try {
      const { running } = await api<{ running: RunningTimer[] }>('/task-timers');
      // שעונים אחרים רצים: שואלים אם להשהות אותם או להמשיך במקביל
      if (running.length) setStartFor({ task: t, running }); else start(t, []);
    } catch (e: any) { notify(e.message, true); }
  };

  const popover = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (popover.current?.open && !popover.current.contains(e.target as Node)) popover.current.open = false; };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, []);

  // ---------- פתיחת משימות ----------
  const root = useRef<HTMLDivElement>(null);
  const [scrollTo, setScrollTo] = useState<string | null>(null);
  const goto = useCallback(async (id: string) => {
    const t = data?.find(x => x.id === id);
    if (t) {
      setTab(tabOf(t));
      setF(NO_FILTERS);
      setViewState(v => (v === 'load' || (t.status === 'DONE' && v !== 'list') ? 'list' : v));
    } else {
      try { setExtra(await api<Task>(`/tasks/${id}`)); } catch (e: any) { notify(e.message, true); return; }
    }
    setOpenIds(s => new Set(s).add(id));
    setScrollTo(id);
  }, [data, notify]);
  useEffect(() => {
    const el = scrollTo && root.current?.querySelector(`[data-task="${CSS.escape(scrollTo)}"]`);
    if (el) { el.scrollIntoView({ block: 'center' }); setScrollTo(null); }
  }, [scrollTo, tasks, extra, tab, view]);
  // פתיחה ישירה של משימה, למשל מחלונית שאלה או מהתראה
  useEffect(() => { if (focusTaskId && data) { goto(focusTaskId); onFocusHandled?.(); } }, [focusTaskId, data, goto, onFocusHandled]);
  useEffect(() => { if (taskDraft) { setCreating(taskDraft); onDraftHandled?.(); } }, [taskDraft, onDraftHandled]);
  const toggle = (id: string) => setOpenIds(s => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });
  const markRead = (id: string) => setTasks(l => l && l.map(x => (x.id === id && x.unread ? { ...x, unread: 0 } : x)));

  // ---------- הרשימה ----------
  const grouped: View = tab === 'board' ? view : 'list';
  const list = useMemo(() => sortTasks(tasks.filter(t => tabOf(t) === tab && matches(t, f, me.id) && !(grouped !== 'list' && isStale(t))), sort, order), [tasks, tab, f, me.id, grouped, sort, order]);
  const groups = grouped === 'load' ? [] : groupTasks(list, grouped, { isM, me, people, projects });

  // ---------- גרירה ----------
  const drop = (over: Over, crossed: boolean) => {
    const t = tasks.find(x => x.id === over.id), group = groups.find(g => g.key === over.group);
    if (!t || !group) return;
    const change = crossed ? group.change?.(t) : undefined;
    if (typeof change === 'string') return notify(change, true);
    if (change && !board.canEdit(t)) return notify('אפשר לשנות רק משימות שלך.', true);
    const prev = { ids: orderData?.ids ?? null, sort };
    // גרירה בזמן מיון אחר: הסדר שרואים עכשיו הופך לבסיס של הסדר הידני
    const ids = (sort === 'manual' ? order : sortTasks(tasks, sort, order).map(x => x.id)).filter(x => x !== t.id);
    const last = group.items.filter(x => x.id !== t.id).at(-1)?.id;
    ids.splice(over.before ? ids.indexOf(over.before) : last ? ids.indexOf(last) + 1 : 0, 0, t.id);
    setSort('manual');
    const saved = putOrder(ids);
    const back = () => { setSort(prev.sort); return putOrder(prev.ids); };
    if (change) patch(t, change, { msg: `הועברה אל "${group.title}"`, onUndo: back });
    else saved.then(ok => { if (ok) undoable('הסדר נשמר', () => { back().then(() => notify('השינוי בוטל')); }); });
  };
  const over = useRowDrag(root, drop);
  const shown = over ? groups.map(g => {
    const items = g.items.filter(t => t.id !== over.id);
    const dragged = list.find(t => t.id === over.id);
    if (g.key === over.group && dragged) { const i = over.before ? items.findIndex(t => t.id === over.before) : -1; items.splice(i < 0 ? items.length : i, 0, dragged); }
    return { ...g, items };
  }) : groups;
  const step = (items: Task[], i: number, group: string) => (dir: -1 | 1) => {
    if (!items[i + dir]) return;
    drop({ id: items[i].id, group, before: (dir < 0 ? items[i - 1] : items[i + 2])?.id ?? null }, false);
  };

  const board: Board = {
    me, isM, people, projects, tasks, patch, act, claim, release, pin, split: setSplitting, toggleTimer, goto, markRead, seconds, conflict, clearConflict: () => setConflict(null), drafts,
    canEdit: t => isM || t.createdById === me.id || t.assignees.some(a => a.id === me.id),
  };

  if (error && !data) return <p className="err-msg" role="alert">{error}</p>;
  if (!data) return <><h1>משימות</h1><p className="muted">טוען…</p></>;

  const set = (patch: Partial<Filters>) => setF(x => ({ ...x, ...patch }));
  const personName = (id: string) => people.find(p => p.id === id)?.name ?? '';
  const chips = ([
    ['q', f.q.trim() && `"${f.q.trim()}"`], ['who', f.who && ({ me: 'שלי', none: 'לא משויך' }[f.who] ?? personName(f.who))], ['status', STATUS[f.status as Task['status']]],
    ['prio', f.prio && `עדיפות ${PRIO[+f.prio]}`], ['due', DUE[f.due]], ['project', f.project && (f.project === NO_PROJECT ? 'בלי פרויקט' : projects.find(p => p.id === f.project)?.name)],
  ] as [keyof Filters, string][]).filter(([, l]) => l);
  const more = [f.status, f.prio, f.due, f.project].filter(Boolean).length;
  const unread = tasks.filter(t => t.unread > 0 && !openIds.has(t.id));
  const count = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);
  const alerts = [
    attention?.pendingRequests ? { icon: 'event_note', text: count(attention.pendingRequests, 'בקשה אחת מחכה לאישור', 'בקשות מחכות לאישור'), go: () => onNavigate?.('requests') } : null,
    attention?.unclosedShifts ? { icon: 'schedule', text: count(attention.unclosedShifts, 'משמרת אחת לא נסגרה', 'משמרות לא נסגרו'), go: () => onNavigate?.(isM ? 'attendance-log' : 'requests') } : null,
    unread.length ? { icon: 'mark_chat_unread', text: count(unread.length, 'הודעה חדשה במשימה', 'משימות עם הודעות חדשות'), go: () => goto(unread[0].id) } : null,
  ].filter(x => x !== null);

  const tiles = () => {
    const open = list.filter(t => t.status !== 'DONE');
    const all = [...people.filter(p => isM || p.id === me.id).map(p => ({ id: p.id, name: p.name, items: open.filter(t => t.assignees.some(a => a.id === p.id)) })),
      { id: 'none', name: 'פתוחות לכולם', items: open.filter(t => t.open) }];
    const max = Math.max(12, ...all.map(x => loadOf(x.items)));
    return (
      <>
        <p className="muted tk-hint">רק משימות פתוחות. משימה דחופה שווה 3, גבוהה 2, אחרת 1, ועוד 2 אם היא באיחור. לחיצה מציגה את המשימות.</p>
        <div className="tk-tiles">
          {all.map(x => {
            const level = Math.ceil(loadOf(x.items) / max * 5), urgent = x.items.filter(t => t.priority === 4).length, late = x.items.filter(t => t.overdue).length;
            return (
              <button key={x.id} type="button" className={'tk-tile' + (level > 2 ? ' dk' : '')} style={{ '--l': level } as React.CSSProperties} onClick={() => { setView('list'); set({ who: x.id }); }}>
                <b>{x.name}</b><strong>{x.items.length}</strong><span>פתוחות{urgent > 0 && ` · ${urgent} דחופות`}{late > 0 && ` · ${late} באיחור`}</span>
              </button>
            );
          })}
        </div>
      </>
    );
  };

  return (
    <div className="tk" ref={root}>
      <div className="tk-top">
        <div><h1>משימות</h1><p className="sub">לחיצה פותחת משימה. לחיצה וגרירה מעבירה אותה למקום אחר.</p></div>
        <button type="button" className="btn sm" onClick={() => setCreating({ projectId: projects.some(p => p.active && p.id === f.project) ? f.project : null })}><Icon n="add" />משימה חדשה</button>
      </div>
      {alerts.length > 0 && <div className="tk-auto"><span>דורש טיפול:</span>{alerts.map(a => <button key={a.icon} type="button" onClick={a.go}><Icon n={a.icon} />{a.text}</button>)}</div>}
      {creating && (
        <NewTask key={JSON.stringify(creating)} preset={creating} isM={isM} meId={me.id} people={people} projects={projects.filter(p => p.active)} tasks={tasks}
          onClose={() => setCreating(null)} onCreated={() => { setCreating(null); setTab('board'); reload(); }} />
      )}

      <div className="tk-bar" role="search" aria-label="סינון משימות">
        <div className="q"><Icon n="search" /><input type="search" value={f.q} onChange={e => set({ q: e.target.value })} placeholder="חיפוש בכותרת, תיאור, פרויקט או שם" aria-label="חיפוש" /></div>
        <select value={f.who} onChange={e => set({ who: e.target.value })} aria-label="אחראי">
          <option value="">כל האחראים</option><option value="me">שלי</option><option value="none">לא משויך</option>
          {people.filter(p => p.id !== me.id).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <details className="tk-pop" ref={popover}>
          <summary className="btn sm gh"><Icon n="tune" />סינון נוסף{more > 0 && <span className="n1">{more}</span>}</summary>
          <div className="tk-popb">
            <label>סטטוס<select value={f.status} onChange={e => set({ status: e.target.value })}><option value="">הכול</option>{Object.entries(STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            <label>עדיפות<select value={f.prio} onChange={e => set({ prio: e.target.value })}><option value="">הכול</option>{[4, 3, 2, 1].map(v => <option key={v} value={v}>{PRIO[v]}</option>)}</select></label>
            <label>תאריך יעד<select value={f.due} onChange={e => set({ due: e.target.value })}><option value="">הכול</option>{Object.entries(DUE).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
            <label>פרויקט<select value={f.project} onChange={e => set({ project: e.target.value })}><option value="">הכול</option><option value={NO_PROJECT}>בלי פרויקט</option>{projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          </div>
        </details>
        <label className="sort">מיון<select value={sort} onChange={e => setSort(e.target.value as Sort)}>{Object.entries(SORTS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      </div>
      {chips.length > 0 && (
        <div className="tk-chips" aria-live="polite">
          {chips.map(([k, l]) => <button key={k} type="button" onClick={() => set({ [k]: '' })} title="הסרת הסינון">{l} ✕</button>)}
          <button type="button" onClick={() => setF(NO_FILTERS)}>ניקוי הכול</button>
        </div>
      )}

      <div className="tk-tabs" role="tablist">
        {TABS.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}<small>{tasks.filter(t => tabOf(t) === k).length}</small></button>)}
        {tab === 'board' && <div className="tk-views"><span>קיבוץ:</span>{(Object.keys(VIEWS) as View[]).map(v => <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)}>{VIEWS[v]}</button>)}</div>}
      </div>

      {extra && !tasks.some(t => t.id === extra.id) && (
        <section className="tk-grp">
          <header><h2>משימה שאינה ברשימה שלך</h2><button type="button" className="link" onClick={() => setExtra(null)}>סגירה ✕</button></header>
          <div className="tk-rows"><TaskRow t={extra} board={board} open={openIds.has(extra.id)} onToggle={() => toggle(extra.id)} /></div>
        </section>
      )}
      {grouped === 'load' ? tiles() : shown.map(g => (
        <section key={g.key} className="tk-grp" data-group={g.key}>
          {g.title && (
            <header className={g.late ? 'late' : ''}>
              <h2>{g.title}</h2>{g.sub && <small>{g.sub}</small>}{g.off && <span className="off">{g.off}</span>}
              <span className="c">{g.ratio ? `${g.items.filter(t => t.status === 'DONE').length}/${g.items.length} הושלמו` : g.items.length}</span>
              {g.preset && <button type="button" onClick={() => { setCreating(g.preset!); window.scrollTo({ top: 0 }); }} aria-label={`משימה חדשה ב${g.title}`} title="משימה חדשה כאן"><Icon n="add" /></button>}
            </header>
          )}
          <div className="tk-rows">
            {g.items.map((t, i) => <TaskRow key={t.id} t={t} board={board} open={openIds.has(t.id)} dragging={over?.id === t.id} onToggle={() => toggle(t.id)} onMove={step(g.items, i, g.key)} />)}
            {!g.items.length && <p className="tk-empty">{g.key !== 'all' ? 'אין משימות. אפשר לגרור לכאן.' : chips.length ? 'אין משימות שמתאימות לסינון.' : 'אין משימות כאן.'}</p>}
          </div>
        </section>
      ))}
      {grouped !== 'list' && <p className="muted tk-hint">משימות שהושלמו לפני יותר מ־14 ימים מוצגות רק ב"רשימה".</p>}

      {splitting && <SplitDialog task={splitting} projects={projects.filter(p => p.active)} onClose={() => setSplitting(null)} onSaved={() => { setSplitting(null); reload(); }} />}
      {startFor && <StartTimerDialog running={startFor.running} title={startFor.task.title} onConfirm={pause => { setStartFor(null); start(startFor.task, pause); }} onCancel={() => setStartFor(null)} />}
    </div>
  );
}
