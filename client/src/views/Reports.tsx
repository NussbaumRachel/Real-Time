import { useState } from 'react';
import { api, download } from '../api';
import { DAY_NAMES, hours, thisMonth, timeOf, useLoad } from '../util';
import { useToast } from '../toast';
import type { Me } from '../App';

const LEGEND: [string, string, string][] = [['absent', 'היעדרות', 'var(--r)'], ['h0_4', 'עד 4', 'var(--o)'], ['h4_7', '4–7', 'var(--a)'], ['h7_9', '7–9', 'var(--g)'], ['h9plus', '9+', 'var(--a2)']];
const shiftMonth = (m: string, d: number) => { const [y, mo] = m.split('-').map(Number); const x = new Date(Date.UTC(y, mo - 1 + d, 1)); return x.toISOString().slice(0, 7); };
const lastDay = (m: string) => { const [y, mo] = m.split('-').map(Number); return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`; };

export default function Reports({ me }: { me: Me }) {
  const notify = useToast();
  const isM = me.role === 'MANAGER';
  const [month, setMonth] = useState(thisMonth());
  const [empId, setEmpId] = useState(me.id);
  const [view, setView] = useState<'cal' | 'table'>('cal');
  const [sel, setSel] = useState<string | null>(null);
  const { data: emps } = useLoad<any[]>(() => (isM ? api('/employees') : Promise.resolve([])), []);
  const { data: cal, error } = useLoad<any>(() => api(`/attendance/calendar?month=${month}&employeeId=${empId}`), [month, empId]);
  const { data: shifts } = useLoad<any[]>(() => api(`/attendance?employeeId=${empId}&from=${month}-01&to=${lastDay(month)}`), [month, empId]);

  const exportXlsx = () => download(`/reports/export?employeeId=${empId}&from=${month}-01&to=${lastDay(month)}&format=xlsx`, `attendance-${month}.xlsx`).catch(e => notify(e.message, true));
  const exportPdf = () => window.print(); // הדפסה לקובץ PDF דרך הדפדפן
  const first = cal ? new Date(cal.days[0].day + 'T00:00:00Z').getUTCDay() : 0;
  const worked = cal?.days.filter((d: any) => d.hours > 0) ?? [];
  const total = worked.reduce((a: number, d: any) => a + d.hours, 0);
  const dayShifts = sel ? shifts?.filter(s => s.day === sel) : [];
  const dayRow = cal?.days.find((d: any) => d.day === sel);

  if (error) return <p className="err-msg" role="alert">{error}</p>;
  return (
    <>
      <h1>דוחות</h1>
      <p className="sub">{isM ? 'בחר עובד וחודש.' : 'הנוכחות שלך לפי חודש.'}</p>
      <div className="row2">
        <button className="btn sm gh" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="חודש קודם">→</button>
        <input type="month" value={month} onChange={e => e.target.value && setMonth(e.target.value)} aria-label="חודש" />
        <button className="btn sm gh" onClick={() => setMonth(shiftMonth(month, 1))} aria-label="חודש הבא">←</button>
        <button className="btn sm gh" onClick={() => setMonth(thisMonth())}>החודש</button>
        {isM && <select value={empId} onChange={e => { setEmpId(e.target.value); setSel(null); }} aria-label="עובד">{emps?.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}</select>}
        <span className="right" />
        <button className={'btn sm ' + (view === 'cal' ? '' : 'gh')} onClick={() => setView('cal')}>לוח שנה</button>
        <button className={'btn sm ' + (view === 'table' ? '' : 'gh')} onClick={() => setView('table')}>טבלה</button>
        <button className="btn sm gh" onClick={exportXlsx}>אקסל</button>
        <button className="btn sm gh" onClick={exportPdf}>PDF (הדפסה)</button>
      </div>
      {cal && view === 'cal' && (
        <div className="card">
          <div className="cal">
            {DAY_NAMES.map(n => <div key={n} className="h">{n}</div>)}
            {Array.from({ length: first }, (_, i) => <span key={'e' + i} />)}
            {cal.days.map((d: any) => (
              <button key={d.day} className={(d.blocked ? 'blocked' : d.bucket) + (sel === d.day ? ' sel' : '')} disabled={d.blocked}
                onClick={() => setSel(d.day)} title={d.holiday ?? (d.shabbat ? 'שבת' : d.hebrewDate)}>
                <b>{+d.day.slice(8)}</b>
                <small>{d.hebrewDate.split(' ').slice(0, 2).join(' ')}</small>
                {d.blocked ? <small>{d.holiday ?? 'שבת'}</small> : d.hours > 0 ? <span>{hours(d.hours)}</span> : d.leave ? <small>חופשה/מחלה</small> : null}
              </button>
            ))}
          </div>
          <div className="legend">{LEGEND.map(([k, l, c]) => <span key={k}><i style={{ background: c }} />{l}</span>)}<span><i style={{ background: 'var(--b)' }} />שבת/חג</span></div>
          {sel && (
            <div style={{ marginTop: 16 }}>
              <h3>{sel} {dayRow?.hebrewDate} · {hours(dayRow?.hours ?? 0)} שעות</h3>
              {dayShifts?.length === 0 && <p className="muted">אין דיווחים ביום זה.</p>}
              {dayShifts?.map(s => (
                <p key={s.id}>כניסה {timeOf(s.startAt)} · יציאה {s.endAt ? timeOf(s.endAt) : 'פתוחה'} · הפסקות {Math.round(s.breakSec / 60)} דק׳
                  {s.needsFix && <span className="pill pr" style={{ marginInlineStart: 8 }}>דורשת תיקון</span>}
                  {s.location === 'HOME' && <span className="pill pb" style={{ marginInlineStart: 8 }}>מהבית</span>}</p>
              ))}
            </div>
          )}
        </div>
      )}
      {cal && view === 'table' && (
        <div className="card tablewrap">
          <div className="grid g4" style={{ marginBottom: 16 }}>
            <div className="kpi"><small>ימי עבודה</small><b>{worked.length}</b></div>
            <div className="kpi"><small>סך שעות</small><b>{hours(total)}</b></div>
            <div className="kpi"><small>ממוצע יומי</small><b>{worked.length ? hours(total / worked.length) : '0.0'}</b></div>
            <div className="kpi"><small>היעדרויות</small><b>{cal.days.filter((d: any) => d.bucket === 'absent').length}</b></div>
          </div>
          <table>
            <thead><tr><th>תאריך</th><th>תאריך עברי</th><th>הערה</th><th>שעות</th></tr></thead>
            <tbody>{cal.days.map((d: any) => (
              <tr key={d.day}><td>{d.day}</td><td>{d.hebrewDate}</td><td>{d.holiday ?? (d.shabbat ? 'שבת' : d.bucket === 'absent' ? 'היעדרות' : d.leave ? 'חופשה/מחלה' : '')}</td><td>{d.hours ? hours(d.hours) : ''}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </>
  );
}
