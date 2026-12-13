import { useMemo, useState } from 'react';
import { api, download } from '../api';
import { fmtMin, thisMonth, today, useLoad } from '../util';
import { useToast } from '../toast';
import type { Me } from '../App';

interface Row {
  taskId: string; title: string; status: string; projectId: string | null; projectName: string | null; parentTitle: string | null;
  employeeId: string; employeeName: string; seconds: number; estimateMin: number | null; taskTotalSec: number;
}
type By = 'project' | 'employee' | 'task';
const STATUS: Record<string, string> = { TODO: 'לביצוע', DOING: 'בתהליך', DONE: 'הושלם' };
const lastDay = (m: string) => { const [y, mo] = m.split('-').map(Number); return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`; };
const hrs = (sec: number) => (sec > 0 && sec < 60 ? 'פחות מדקה' : fmtMin(sec / 60));

/** כמה זמן הושקע במשימות: לפי פרויקט, לפי עובד או לפי משימה (עם השוואה להערכה) */
export default function TaskTimeReport({ me }: { me: Me; stamp: number }) {
  const notify = useToast();
  const isM = me.role === 'MANAGER';
  const [from, setFrom] = useState(`${thisMonth()}-01`);
  const [to, setTo] = useState(today());
  const [emp, setEmp] = useState('');
  const [project, setProject] = useState('');
  const [by, setBy] = useState<By>('project');
  const qs = `from=${from}&to=${to}` + (emp ? `&employeeId=${emp}` : '') + (project ? `&projectId=${project}` : '');
  const { data, error } = useLoad<{ rows: Row[] }>(() => (from && to && from <= to ? api(`/reports/task-time?${qs}`) : Promise.resolve({ rows: [] })), [qs]);
  const { data: emps } = useLoad<any[]>(() => (isM ? api('/employees') : Promise.resolve([])), []);
  const { data: projects } = useLoad<any[]>(() => api('/projects'), []);

  const rows = data?.rows ?? [];
  const total = rows.reduce((s, r) => s + r.seconds, 0);
  const groups = useMemo(() => {
    const key = (r: Row) => (by === 'project' ? r.projectId ?? '' : by === 'employee' ? r.employeeId : r.taskId);
    const m = new Map<string, Row[]>();
    rows.forEach(r => m.set(key(r), [...(m.get(key(r)) ?? []), r]));
    return [...m.values()]
      .map(rs => ({ rs, sec: rs.reduce((s, r) => s + r.seconds, 0) }))
      .sort((a, b) => b.sec - a.sec);
  }, [rows, by]);
  const max = groups[0]?.sec ?? 0;

  const exportXlsx = () => download(`/reports/task-time?${qs}&format=xlsx`, `task-time-${from}_${to}.xlsx`).catch(e => notify(e.message, true));
  const label = (rs: Row[]) => {
    const r = rs[0];
    if (by === 'project') return r.projectName ?? 'ללא פרויקט';
    if (by === 'employee') return r.employeeName;
    return r.title;
  };
  const detail = (rs: Row[]) => {
    const tasks = new Set(rs.map(r => r.taskId)).size;
    const people = [...new Set(rs.map(r => r.employeeName))];
    if (by === 'project') return `${tasks} משימות · ${people.length} עובדים`;
    if (by === 'employee') return `${tasks} משימות`;
    const r = rs[0];
    return [r.projectName && `📁 ${r.projectName}`, r.parentTitle && `↳ ${r.parentTitle}`, STATUS[r.status], people.join(', ')].filter(Boolean).join(' · ');
  };
  // בתצוגה לפי משימה: הזמן הכולל שנמדד אי פעם מול ההערכה
  const estimate = (rs: Row[]) => {
    const r = rs[0];
    if (by !== 'task' || !r.estimateMin) return null;
    const over = r.taskTotalSec > r.estimateMin * 60;
    return (
      <span className={'est' + (over ? ' over' : '')}>
        סה״כ {hrs(r.taskTotalSec)} מתוך הערכה {fmtMin(r.estimateMin)}{over && ` · חריגה ${fmtMin(r.taskTotalSec / 60 - r.estimateMin)}`}
      </span>
    );
  };

  return (
    <>
      <h1>זמן על משימות</h1>
      <p className="sub">{isM ? 'כמה זמן הצוות השקיע בכל פרויקט, עובד ומשימה, לפי שעוני המשימות.' : 'כמה זמן השקעת בכל פרויקט ומשימה, לפי שעוני המשימות.'}</p>
      <div className="card filters">
        <div className="row2">
          <label>מתאריך<input type="date" value={from} max={to} onChange={e => setFrom(e.target.value)} /></label>
          <label>עד תאריך<input type="date" value={to} min={from} onChange={e => setTo(e.target.value)} /></label>
          <button className="btn sm gh" onClick={() => { setFrom(`${thisMonth()}-01`); setTo(lastDay(thisMonth())); }}>החודש</button>
          {isM && (
            <label>עובד
              <select value={emp} onChange={e => setEmp(e.target.value)}>
                <option value="">כל הצוות</option>
                {emps?.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
              </select>
            </label>
          )}
          {(projects?.length ?? 0) > 0 && (
            <label>פרויקט
              <select value={project} onChange={e => setProject(e.target.value)}>
                <option value="">הכול</option>
                <option value="none">ללא פרויקט</option>
                {projects!.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          )}
          <button className="btn sm gh" onClick={exportXlsx} disabled={!rows.length}>ייצוא לאקסל</button>
        </div>
      </div>

      {error && <p className="err-msg" role="alert">{error}</p>}
      <div className="card">
        <div className="row2 center">
          <div className="seg flat" role="radiogroup" aria-label="קיבוץ לפי">
            {([['project', '📁 לפי פרויקט'], ['employee', '👤 לפי עובד'], ['task', '✅ לפי משימה']] as [By, string][])
              .filter(([k]) => isM || k !== 'employee')
              .map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={by === k} className={by === k ? 'on' : ''} onClick={() => setBy(k)}>{l}</button>)}
          </div>
          <span className="grow" />
          <b>סה״כ {hrs(total)}</b>
        </div>
        {!rows.length && <p className="muted">לא נמדד זמן על משימות בטווח הזה.</p>}
        <ul className="time-list">
          {groups.map(g => (
            <li key={by + g.rs[0][by === 'project' ? 'projectId' : by === 'employee' ? 'employeeId' : 'taskId']}>
              <div className="tl-head">
                <b>{label(g.rs)}</b>
                <span>{hrs(g.sec)}{total > 0 && <small className="muted"> · {Math.round((g.sec / total) * 100)}%</small>}</span>
              </div>
              <div className="tl-bar" aria-hidden><i style={{ width: `${max ? (g.sec / max) * 100 : 0}%` }} /></div>
              <div className="tl-foot">
                <small className="muted">{detail(g.rs)}</small>
                {estimate(g.rs)}
              </div>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
