import { FormEvent, useState } from 'react';
import { api } from '../api';
import { useLoad } from '../util';
import { useToast } from '../toast';
import type { Me } from '../App';

const SET_LABELS: [string, string, 'text' | 'number' | 'bool'][] = [
  ['workdayStart', 'שעת התחלה רגילה', 'text'], ['lateThresholdMin', 'סף איחור (דקות)', 'number'], ['weeklyTargetHours', 'יעד שעות שבועי', 'number'],
  ['maxOpenShiftHours', 'משך מקסימלי למשמרת פתוחה (שעות)', 'number'], ['regularDailyHours', 'שעות רגילות ליום', 'number'],
  ['overtime1Factor', 'מקדם שעות נוספות ראשונות', 'number'], ['overtime1Hours', 'כמות שעות במדרגה הראשונה', 'number'],
  ['overtime2Factor', 'מקדם שעות נוספות מדרגה שנייה', 'number'], ['hebrewCalendar', 'לוח עברי (שבת וחגים)', 'bool'],
];

export default function Admin({ me }: { me: Me }) {
  const notify = useToast();
  const { data: emps, error, reload } = useLoad<any[]>(() => api('/employees'), []);
  const { data: settings, setData: setSettings } = useLoad<any>(() => api('/settings'), []);
  const { data: log } = useLoad<any[]>(() => api('/audit?limit=30'), []);
  const [form, setForm] = useState<any>({ name: '', email: '', password: '', role: 'EMPLOYEE', jobTitle: '', payType: 'HOURLY', rate: 0 });

  const run = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); notify(ok); reload(); } catch (e: any) { notify(e.message, true); } };
  const add = (e: FormEvent) => { e.preventDefault(); run(async () => { await api('/employees', { body: { ...form, rate: +form.rate, jobTitle: form.jobTitle || null } }); setForm({ ...form, name: '', email: '', password: '' }); }, 'העובד נוסף'); };
  const patch = (id: string, body: object, ok: string) => run(() => api(`/employees/${id}`, { method: 'PATCH', body }), ok);
  const saveSettings = async (e: FormEvent) => {
    e.preventDefault();
    try { setSettings(await api('/settings', { method: 'PUT', body: settings })); notify('ההגדרות נשמרו'); } catch (err: any) { notify(err.message, true); }
  };
  if (error) return <p className="err-msg" role="alert">{error}</p>;
  return (
    <>
      <h1>ניהול</h1>
      <p className="sub">עובדים, הגדרות ויומן ביקורת.</p>
      <div className="card tablewrap"><h3>עובדים</h3>
        <table>
          <thead><tr><th>שם</th><th>אימייל</th><th>תפקיד</th><th>הרשאה</th><th>שכר</th><th>סטטוס</th><th /></tr></thead>
          <tbody>{emps?.map(e => (
            <tr key={e.id} style={{ opacity: e.active ? 1 : 0.5 }}>
              <td>{e.name}</td><td dir="ltr">{e.email}</td><td>{e.jobTitle}</td><td>{e.role === 'MANAGER' ? 'מנהל' : 'עובד'}</td>
              <td>{e.payType === 'HOURLY' ? `₪${e.rate} לשעה` : `₪${e.rate} לחודש`}</td><td>{e.active ? 'פעיל' : 'מושבת'}</td>
              <td>
                <button className="btn sm gh" disabled={e.id === me.id} onClick={() => patch(e.id, { active: !e.active }, e.active ? 'העובד הושבת' : 'העובד הופעל')}>{e.active ? 'השבתה' : 'הפעלה'}</button>{' '}
                <button className="btn sm gh" onClick={() => { const rate = prompt('תעריף חדש (₪)', String(e.rate)); if (rate !== null && !isNaN(+rate)) patch(e.id, { rate: +rate }, 'התעריף עודכן'); }}>תעריף</button>{' '}
                <button className="btn sm gh" onClick={() => { const pw = prompt('סיסמה חדשה (לפחות 8 תווים)'); if (pw) patch(e.id, { password: pw }, 'הסיסמה אופסה'); }}>איפוס סיסמה</button>{' '}
                {e.id !== me.id && <button className="btn sm gh" onClick={() => patch(e.id, { role: e.role === 'MANAGER' ? 'EMPLOYEE' : 'MANAGER' }, 'ההרשאה עודכנה')}>{e.role === 'MANAGER' ? 'הפוך לעובד' : 'הפוך למנהל'}</button>}
              </td>
            </tr>
          ))}</tbody>
        </table>
        <form className="row2" onSubmit={add} style={{ marginTop: 16 }}>
          <label>שם<input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} required /></label>
          <label>אימייל<input type="email" dir="ltr" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} required /></label>
          <label>סיסמה ראשונית<input type="password" dir="ltr" minLength={8} value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} required /></label>
          <label>תפקיד<input value={form.jobTitle} onChange={e => setForm({ ...form, jobTitle: e.target.value })} /></label>
          <label>סוג שכר<select value={form.payType} onChange={e => setForm({ ...form, payType: e.target.value })}><option value="HOURLY">שעתי</option><option value="MONTHLY">חודשי</option></select></label>
          <label>תעריף (₪)<input type="number" min={0} step="0.01" value={form.rate} onChange={e => setForm({ ...form, rate: e.target.value })} /></label>
          <button className="btn sm">הוספת עובד</button>
        </form>
      </div>
      {settings && <form className="card" onSubmit={saveSettings}><h3>הגדרות</h3>
        <div className="grid g3">{SET_LABELS.map(([k, label, kind]) => (
          <label key={k}>{label}{kind === 'bool'
            ? <input type="checkbox" checked={settings[k]} onChange={e => setSettings({ ...settings, [k]: e.target.checked })} style={{ minHeight: 0, width: 20 }} />
            : <input type={kind === 'number' ? 'number' : 'time'} step="any" value={settings[k]} onChange={e => setSettings({ ...settings, [k]: kind === 'number' ? +e.target.value : e.target.value })} />}</label>
        ))}</div>
        <button className="btn sm" style={{ marginTop: 14 }}>שמירה</button>
      </form>}
      <div className="card tablewrap"><h3>יומן ביקורת (אחרונים)</h3>
        <table><thead><tr><th>זמן</th><th>ישות</th><th>פעולה</th><th>לפני</th><th>אחרי</th></tr></thead>
          <tbody>{log?.map(l => <tr key={l.id}><td>{new Date(l.created_at).toLocaleString('he-IL')}</td><td>{l.entity}</td><td>{l.action}</td>
            <td dir="ltr" className="muted">{l.before?.slice(0, 60)}</td><td dir="ltr" className="muted">{l.after?.slice(0, 60)}</td></tr>)}</tbody></table>
      </div>
    </>
  );
}
