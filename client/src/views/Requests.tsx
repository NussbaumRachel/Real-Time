import { FormEvent, useState } from 'react';
import { api } from '../api';
import { today, useLoad } from '../util';
import { useToast } from '../toast';
import type { Me } from '../App';

const TYPE: Record<string, string> = { VACATION: 'חופשה', SICK: 'מחלה', CORRECTION: 'תיקון דיווח' };
const STATUS: Record<string, [string, string]> = { PENDING: ['ממתינה', 'po'], APPROVED: ['אושרה', 'pg'], REJECTED: ['נדחתה', 'pr'] };

export default function Requests({ me, stamp }: { me: Me; stamp: number }) {
  const notify = useToast();
  const { data: list, error, reload } = useLoad<any[]>(() => api('/requests'), [stamp]);
  const [type, setType] = useState('VACATION');
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('17:00');
  const [note, setNote] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api('/requests', { body: { type, fromDate: from, toDate: type === 'CORRECTION' ? from : to, note: note || undefined, correction: type === 'CORRECTION' ? { start, end } : undefined } });
      notify('הבקשה נשלחה לאישור'); setNote(''); reload();
    } catch (err: any) { notify(err.message, true); }
  };
  const decide = async (id: string, approve: boolean) => {
    try { await api(`/requests/${id}/decide`, { body: { approve } }); reload(); } catch (err: any) { notify(err.message, true); }
  };

  if (error) return <p className="err-msg" role="alert">{error}</p>;
  return (
    <>
      <h1>בקשות</h1>
      <p className="sub">חופשה, מחלה ותיקון דיווח (למשל כששכחת להיכנס או לצאת).</p>
      <form className="card row2" onSubmit={submit}>
        <label>סוג<select value={type} onChange={e => setType(e.target.value)}>{Object.entries(TYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label>{type === 'CORRECTION' ? 'יום' : 'מתאריך'}<input type="date" value={from} onChange={e => { setFrom(e.target.value); if (to < e.target.value) setTo(e.target.value); }} required /></label>
        {type !== 'CORRECTION' && <label>עד תאריך<input type="date" value={to} min={from} onChange={e => setTo(e.target.value)} required /></label>}
        {type === 'CORRECTION' && <>
          <label>כניסה<input type="time" value={start} onChange={e => setStart(e.target.value)} required /></label>
          <label>יציאה<input type="time" value={end} onChange={e => setEnd(e.target.value)} required /></label>
        </>}
        <label style={{ flex: 1, minWidth: 180 }}>הערה<input value={note} onChange={e => setNote(e.target.value)} maxLength={1000} /></label>
        <button className="btn sm">שליחה</button>
      </form>
      <div className="card tablewrap">
        <table>
          <thead><tr>{me.role === 'MANAGER' && <th>עובד</th>}<th>סוג</th><th>תאריכים</th><th>פירוט</th><th>סטטוס</th>{me.role === 'MANAGER' && <th />}</tr></thead>
          <tbody>
            {list?.map(r => (
              <tr key={r.id}>
                {me.role === 'MANAGER' && <td>{r.employeeName}</td>}
                <td>{TYPE[r.type]}</td>
                <td>{r.fromDate === r.toDate ? r.fromDate : `${r.fromDate} – ${r.toDate}`}</td>
                <td>{r.payload ? `${r.payload.start}–${r.payload.end}` : ''} {r.note}</td>
                <td><span className={'pill ' + STATUS[r.status][1]}>{STATUS[r.status][0]}</span></td>
                {me.role === 'MANAGER' && <td>{r.status === 'PENDING' && <>
                  <button className="btn sm go" onClick={() => decide(r.id, true)}>אישור</button>{' '}
                  <button className="btn sm gh" onClick={() => decide(r.id, false)}>דחייה</button></>}</td>}
              </tr>
            ))}
            {list?.length === 0 && <tr><td colSpan={6} className="muted">אין בקשות.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
