import { FormEvent, useState } from 'react';
import { api } from '../api';
import { useLoad } from '../util';
import { useToast } from '../toast';
import type { Me } from '../App';

const COLS = [['TODO', 'לביצוע'], ['DOING', 'בתהליך'], ['DONE', 'הושלם']] as const;
const PRIO = ['', 'נמוכה', 'רגילה', 'גבוהה'];

export default function Tasks({ me, stamp }: { me: Me; stamp: number }) {
  const notify = useToast();
  const isM = me.role === 'MANAGER';
  const { data: tasks, error, reload } = useLoad<any[]>(() => api('/tasks'), [stamp]);
  const { data: emps } = useLoad<any[]>(() => (isM ? api('/employees') : Promise.resolve([])), []);
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [prio, setPrio] = useState(2);
  const [assignee, setAssignee] = useState(me.id);
  const name = (id: string) => emps?.find(e => e.id === id)?.name ?? (id === me.id ? 'אני' : '');

  const run = async (fn: () => Promise<unknown>) => { try { await fn(); reload(); } catch (e: any) { notify(e.message, true); } };
  const add = (e: FormEvent) => {
    e.preventDefault();
    run(async () => { await api('/tasks', { body: { title, priority: prio, dueDate: due || null, assigneeId: isM ? assignee : undefined } }); setTitle(''); setDue(''); });
  };
  const move = (t: any, dir: number) => {
    const i = COLS.findIndex(c => c[0] === t.status) + dir;
    if (i >= 0 && i < COLS.length) run(() => api(`/tasks/${t.id}`, { method: 'PATCH', body: { status: COLS[i][0] } }));
  };

  if (error) return <p className="err-msg" role="alert">{error}</p>;
  // בעברית (RTL) "ימינה" הוא קדימה בתהליך
  return (
    <>
      <h1>משימות</h1>
      <p className="sub">{isM ? 'כל משימות הצוות. אפשר להקצות, להעביר ולהקפיץ.' : 'המשימות שלך.'}</p>
      <form className="card row2" onSubmit={add} style={{ alignItems: 'flex-end' }}>
        <label style={{ flex: 1, minWidth: 200 }}>משימה חדשה<input value={title} onChange={e => setTitle(e.target.value)} required maxLength={200} /></label>
        <label>תאריך יעד<input type="date" value={due} onChange={e => setDue(e.target.value)} /></label>
        <label>עדיפות<select value={prio} onChange={e => setPrio(+e.target.value)}>{[1, 2, 3].map(p => <option key={p} value={p}>{PRIO[p]}</option>)}</select></label>
        {isM && <label>אחראי<select value={assignee} onChange={e => setAssignee(e.target.value)}>{emps?.filter(e => e.active).map(e => <option key={e.id} value={e.id}>{e.name}</option>)}</select></label>}
        <button className="btn sm">הוספה</button>
      </form>
      <div className="kan">
        {COLS.map(([st, label]) => (
          <div className="col" key={st}>
            <h4>{label} ({tasks?.filter(t => t.status === st).length ?? 0})</h4>
            {tasks?.filter(t => t.status === st).map(t => (
              <div key={t.id} className={'task' + (t.pinned ? ' hot' : '')}>
                <b>{t.pinned && '🔥 '}{t.title}</b>
                <div className="row">
                  <span>{isM && name(t.assigneeId)} · {PRIO[t.priority]}</span>
                  {t.dueDate && <span className={t.overdue ? 'dn' : ''}>{t.dueDate}{t.overdue && ' ⚠ באיחור'}</span>}
                </div>
                <div className="row">
                  <span>
                    <button className="btn sm gh" disabled={st === 'DONE'} onClick={() => move(t, 1)} aria-label="העבר לשלב הבא">→</button>{' '}
                    <button className="btn sm gh" disabled={st === 'TODO'} onClick={() => move(t, -1)} aria-label="העבר לשלב הקודם">←</button>
                  </span>
                  {isM && <>
                    <button className="btn sm gh" onClick={() => run(() => api(`/tasks/${t.id}/pin`, { body: { pinned: !t.pinned } }))}>{t.pinned ? 'בטל הקפצה' : '🔥 הקפץ'}</button>
                    <select aria-label="העבר לעובד אחר" value={t.assigneeId} onChange={e => run(() => api(`/tasks/${t.id}`, { method: 'PATCH', body: { assigneeId: e.target.value } }))}>
                      {emps?.filter(e => e.active).map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
                    </select>
                  </>}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}
