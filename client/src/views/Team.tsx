import { useCallback, useState } from 'react';
import { api } from '../api';
import { hours, useLoad, useSocketEvent } from '../util';
import { useToast } from '../toast';

const ST: Record<string, [string, string]> = { WORKING: ['בעבודה', 'pg'], ON_BREAK: ['בהפסקה', 'po'], OFF: ['לא במשמרת', 'pm'] };

export default function Team({ stamp }: { stamp: number }) {
  const notify = useToast();
  const [status, setStatus] = useState('ALL');
  const [sort, setSort] = useState('name');
  const { data: t, error, reload } = useLoad<any>(() => api(`/dashboard/team?status=${status}&sort=${sort}`), [status, sort, stamp]);
  const { data: pending, reload: reloadPending } = useLoad<any[]>(() => api('/requests?status=PENDING'), [stamp]);
  useSocketEvent('presence:update', useCallback(() => { reload(); }, [reload]));

  const decide = async (id: string, approve: boolean) => {
    try { await api(`/requests/${id}/decide`, { body: { approve } }); reloadPending(); reload(); } catch (e: any) { notify(e.message, true); }
  };
  if (error) return <p className="err-msg" role="alert">{error}</p>;
  return (
    <>
      <h1>דשבורד צוות</h1>
      <p className="sub">מתעדכן בזמן אמת, בלי רענון.</p>
      {t && <div className="grid g4" style={{ marginBottom: 16 }}>
        <div className="card kpi"><h3>בעבודה</h3><b className="up">{t.counts.WORKING}</b></div>
        <div className="card kpi"><h3>בהפסקה</h3><b>{t.counts.ON_BREAK}</b></div>
        <div className="card kpi"><h3>לא במשמרת</h3><b>{t.counts.OFF}</b></div>
        <div className="card kpi"><h3>ממתינות לאישור</h3><b className={t.pendingRequests ? 'dn' : ''}>{t.pendingRequests}</b></div>
      </div>}
      <div className="card tablewrap">
        <div className="row2">
          <label>סינון<select value={status} onChange={e => setStatus(e.target.value)}>
            <option value="ALL">הכל</option><option value="WORKING">בעבודה</option><option value="ON_BREAK">בהפסקה</option><option value="OFF">לא במשמרת</option></select></label>
          <label>מיון<select value={sort} onChange={e => setSort(e.target.value)}>
            <option value="name">שם</option><option value="hours">שעות היום</option><option value="late">איחורים</option><option value="role">תפקיד</option></select></label>
        </div>
        <table>
          <thead><tr><th>עובד</th><th>תפקיד</th><th>מצב</th><th>שעות היום</th><th>איחורים החודש</th></tr></thead>
          <tbody>{t?.employees.map((e: any) => (
            <tr key={e.id}><td>{e.name}</td><td>{e.jobTitle}</td><td><span className={'pill ' + ST[e.state][1]}>{ST[e.state][0]}</span></td><td>{hours(e.todayHours)}</td><td>{e.lateCount}</td></tr>
          ))}</tbody>
        </table>
      </div>
      <div className="card tablewrap"><h3>תור אישורים</h3>
        {pending?.length === 0 && <p className="muted">אין בקשות ממתינות.</p>}
        <table><tbody>{pending?.map(r => (
          <tr key={r.id}><td>{r.employeeName}</td><td>{{ VACATION: 'חופשה', SICK: 'מחלה', CORRECTION: 'תיקון דיווח' }[r.type as 'SICK']}</td>
            <td>{r.fromDate}{r.toDate !== r.fromDate && ` – ${r.toDate}`} {r.payload && `${r.payload.start}–${r.payload.end}`}</td><td>{r.note}</td>
            <td><button className="btn sm go" onClick={() => decide(r.id, true)}>אישור</button>{' '}<button className="btn sm gh" onClick={() => decide(r.id, false)}>דחייה</button></td></tr>
        ))}</tbody></table>
      </div>
    </>
  );
}
