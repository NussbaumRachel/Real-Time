import { useState } from 'react';
import { api, download } from '../api';
import { hours, money, thisMonth, useLoad } from '../util';
import { useToast } from '../toast';

export default function Payroll() {
  const notify = useToast();
  const [month, setMonth] = useState(thisMonth());
  const { data: p, error, reload } = useLoad<any>(() => api(`/payroll?month=${month}`), [month]);
  const toggle = async () => {
    try { await api(`/payroll/${month}/lock`, { method: p.locked ? 'DELETE' : 'POST', body: p.locked ? undefined : {} }); notify(p.locked ? 'התקופה נפתחה מחדש' : 'התקופה ננעלה'); reload(); }
    catch (e: any) { notify(e.message, true); }
  };
  if (error) return <p className="err-msg" role="alert">{error}</p>;
  return (
    <>
      <h1>שכר</h1>
      <p className="sub">שכר ברוטו בלבד. ניכויים ומיסים מחוץ לתחום המערכת.</p>
      <div className="row2">
        <input type="month" value={month} onChange={e => e.target.value && setMonth(e.target.value)} aria-label="חודש" />
        {p && <span className={'pill ' + (p.locked ? 'pr' : 'pg')}>{p.locked ? '🔒 נעול' : 'פתוח'}</span>}
        <span className="right" />
        <button className="btn sm gh" onClick={toggle} disabled={!p}>{p?.locked ? 'פתיחה מחדש' : 'נעילת תקופה'}</button>
        <button className="btn sm gh" onClick={() => download(`/payroll?month=${month}&format=xlsx`, `payroll-${month}.xlsx`).catch(e => notify(e.message, true))}>ייצוא לאקסל</button>
      </div>
      <div className="card tablewrap">
        <table>
          <thead><tr><th>עובד</th><th>סוג</th><th>תעריף</th><th>ימים</th><th>שעות</th><th>125%</th><th>150%</th><th>בסיס</th><th>נוספות</th><th>ברוטו</th></tr></thead>
          <tbody>{p?.rows.map((r: any) => (
            <tr key={r.employeeId}><td>{r.name}</td><td>{r.payType === 'HOURLY' ? 'שעתי' : 'חודשי'}</td><td>{money(r.rate)}</td><td>{r.workedDays}</td><td>{hours(r.totalHours)}</td>
              <td>{hours(r.ot125Hours)}</td><td>{hours(r.ot150Hours)}</td><td>{money(r.base)}</td><td>{money(r.overtime)}</td><td><b>{money(r.gross)}</b></td></tr>
          ))}</tbody>
          {p && <tfoot><tr><td colSpan={9}><b>סה״כ ברוטו</b></td><td><b>{money(p.totalGross)}</b></td></tr></tfoot>}
        </table>
      </div>
    </>
  );
}
