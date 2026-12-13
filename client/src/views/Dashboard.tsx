import { api } from '../api';
import { DAY_NAMES, hours, useLoad } from '../util';

export default function Dashboard({ stamp }: { stamp: number }) {
  const { data: d, error } = useLoad<any>(() => api('/dashboard/me'), [stamp]);
  if (error) return <p className="err-msg" role="alert">{error}</p>;
  if (!d) return <p className="muted">טוען…</p>;
  const max = Math.max(1, ...d.byDay.map((x: any) => x.hours));
  const diff = d.weekHours - d.lastWeekHours;
  return (
    <>
      <h1>הדשבורד שלי</h1>
      <p className="sub">מה שאתה רואה כאן הוא מה שהמנהל רואה עליך.</p>
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <div className="card kpi"><h3>שעות השבוע</h3><b>{hours(d.weekHours)}</b><small className={diff >= 0 ? 'up' : 'dn'}>{diff >= 0 ? '▲' : '▼'} {hours(Math.abs(diff))} מול שבוע קודם</small></div>
        <div className="card kpi"><h3>סך שעות החודש</h3><b>{hours(d.monthHours)}</b><small>יעד שבועי: {d.weeklyTargetHours}</small></div>
        <div className="card kpi"><h3>ממוצע יומי</h3><b>{hours(d.avgDailyHours)}</b><small>בימי עבודה</small></div>
        <div className="card kpi"><h3>איחורים החודש</h3><b className={d.lateCount ? 'dn' : ''}>{d.lateCount}</b><small>&nbsp;</small></div>
      </div>
      <div className="grid g2">
        <div className="card"><h3>שעות לפי יום (השבוע)</h3>
          <div className="chart" role="img" aria-label="גרף שעות לפי יום">
            {d.byDay.map((x: any, i: number) => (
              <div key={x.day}><span>{x.hours ? hours(x.hours) : ''}</span><i style={{ height: `${(x.hours / max) * 100}%` }} /><span>{DAY_NAMES[i]}</span></div>
            ))}
          </div>
        </div>
        <div className="card"><h3>המשימות שלי</h3>
          {d.openTasks.length === 0 && <p className="muted">אין משימות שמחכות לך 🎉</p>}
          {d.unclaimedTasks > 0 && <p className="muted" style={{ marginBottom: 10 }}>🙋 בלוח הפתוח מחכות {d.unclaimedTasks} משימות שאפשר לקחת.</p>}
          {d.openTasks.map((t: any) => (
            <div key={t.id} className={'task' + (t.pinned ? ' hot' : '')}>
              {t.pinned && '🔥 '}{t.title}
              {t.dueDate && <div className="row"><span className={t.overdue ? 'dn' : ''}>יעד: {t.dueDate}{t.overdue ? ' (באיחור)' : ''}</span></div>}
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
