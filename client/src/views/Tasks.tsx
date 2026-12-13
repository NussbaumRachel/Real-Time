import { FormEvent, useState } from 'react';
import { api } from '../api';
import { useLoad, useSocketEvent } from '../util';
import { useToast } from '../toast';
import type { Me } from '../App';

const COLS = [['TODO', 'לביצוע'], ['DOING', 'בתהליך'], ['DONE', 'הושלם']] as const;
const PRIO = ['', 'נמוכה', 'רגילה', 'גבוהה'];
const OPEN = '__open'; // ערך בבוררים: "פתוחה לכולם"
const ALL = '__all';

export default function Tasks({ me, stamp }: { me: Me; stamp: number }) {
  const notify = useToast();
  const isM = me.role === 'MANAGER';
  const { data: tasks, error, reload } = useLoad<any[]>(() => api('/tasks'), [stamp]);
  const { data: emps } = useLoad<any[]>(() => (isM ? api('/employees') : Promise.resolve([])), []);
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [prio, setPrio] = useState(2);
  const [target, setTarget] = useState<string>(me.id); // למי המשימה: אני, עובד אחר (מנהל) או פתוחה לכולם
  const [who, setWho] = useState<string>(ALL); // סינון הקנבן לפי עובד (מנהל)

  // משימה פתוחה נוספה, נלקחה או הוחזרה ללוח, אצל מישהו אחר בצוות
  useSocketEvent('task:open', reload);
  useSocketEvent('task:claimed', reload);

  const activeEmps = emps?.filter(e => e.active) ?? [];
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); if (ok) notify(ok); } catch (e: any) { notify(e.message, true); }
    reload();
  };
  const add = (e: FormEvent) => {
    e.preventDefault();
    const open = target === OPEN;
    run(async () => {
      await api('/tasks', { body: { title, priority: prio, dueDate: due || null, open, assigneeId: isM && !open ? target : undefined } });
      setTitle(''); setDue('');
    }, open ? 'המשימה נוספה ללוח הפתוח' : undefined);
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
  const pinBtn = (t: any) => (
    <button className="btn sm gh" onClick={() => run(() => api(`/tasks/${t.id}/pin`, { body: { pinned: !t.pinned } }))}>{t.pinned ? 'בטל הקפצה' : '🔥 הקפץ'}</button>
  );
  const dueTag = (t: any) => t.dueDate && <span className={t.overdue ? 'dn' : ''}>{t.dueDate}{t.overdue && ' ⚠ באיחור'}</span>;

  if (error) return <p className="err-msg" role="alert">{error}</p>;
  const open = tasks?.filter(t => t.open && t.status !== 'DONE') ?? [];
  const mine = tasks?.filter(t => !t.open && (who === ALL || t.assigneeId === who)) ?? [];

  // בעברית (RTL) "ימינה" הוא קדימה בתהליך
  return (
    <>
      <h1>משימות</h1>
      <p className="sub">{isM ? 'כל משימות הצוות. אפשר להקצות, להעביר, להקפיץ ולפתוח משימות לכולם.' : 'המשימות שלך, ומשימות פתוחות שאפשר לקחת.'}</p>
      <form className="card row2" onSubmit={add} style={{ alignItems: 'flex-end' }}>
        <label style={{ flex: 1, minWidth: 200 }}>משימה חדשה<input value={title} onChange={e => setTitle(e.target.value)} required maxLength={200} /></label>
        <label>תאריך יעד<input type="date" value={due} onChange={e => setDue(e.target.value)} /></label>
        <label>עדיפות<select value={prio} onChange={e => setPrio(+e.target.value)}>{[1, 2, 3].map(p => <option key={p} value={p}>{PRIO[p]}</option>)}</select></label>
        <label>למי
          <select value={target} onChange={e => setTarget(e.target.value)}>
            <option value={me.id}>אליי</option>
            <option value={OPEN}>🙋 פתוחה לכולם</option>
            {isM && activeEmps.filter(e => e.id !== me.id).map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
        </label>
        <button className="btn sm">הוספה</button>
      </form>

      <div className="card">
        <h3>🙋 פתוחות לכולם ({open.length})</h3>
        {open.length === 0 && <p className="muted">אין כרגע משימות פתוחות.</p>}
        <div className="open-grid">
          {open.map(t => (
            <div key={t.id} className={'task' + (t.pinned ? ' hot' : '')}>
              <b>{t.pinned && '🔥 '}{t.title}</b>
              <div className="row">
                <span>{t.createdByName && `העלה/תה: ${t.createdByName}`} · {PRIO[t.priority]}</span>
                {dueTag(t)}
              </div>
              <div className="row">
                <button className="btn sm go" onClick={() => claim(t)}>✋ אני לוקח/ת</button>
                {isM && <>{pinBtn(t)}{assignSelect(t)}</>}
              </div>
            </div>
          ))}
        </div>
      </div>

      {isM && (
        <div className="row2">
          <label>הצג משימות של
            <select value={who} onChange={e => setWho(e.target.value)}>
              <option value={ALL}>כל הצוות</option>
              {activeEmps.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
            </select>
          </label>
        </div>
      )}
      <div className="kan">
        {COLS.map(([st, label]) => (
          <div className="col" key={st}>
            <h4>{label} ({mine.filter(t => t.status === st).length})</h4>
            {mine.filter(t => t.status === st).map(t => (
              <div key={t.id} className={'task' + (t.pinned ? ' hot' : '')}>
                <b>{t.pinned && '🔥 '}{t.title}</b>
                <div className="row">
                  <span>{isM && t.assigneeName && `${t.assigneeName} · `}{PRIO[t.priority]}</span>
                  {dueTag(t)}
                </div>
                <div className="row">
                  <span>
                    <button className="btn sm gh" disabled={st === 'DONE'} onClick={() => move(t, 1)} aria-label="העבר לשלב הבא">→</button>{' '}
                    <button className="btn sm gh" disabled={st === 'TODO'} onClick={() => move(t, -1)} aria-label="העבר לשלב הקודם">←</button>
                  </span>
                  {st !== 'DONE' && <button className="btn sm gh" onClick={() => release(t)} title="המשימה תחזור ללוח הפתוח וכל אחד יוכל לקחת אותה">↩ החזר ללוח</button>}
                  {isM && <>{pinBtn(t)}{assignSelect(t)}</>}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}
