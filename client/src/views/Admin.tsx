import { FormEvent, useState } from 'react';
import { api } from '../api';
import { useLoad } from '../util';
import { useToast } from '../toast';
import type { Me } from '../App';
import { Modal } from './TaskTimers';

type Field = [string, string, 'text' | 'number' | 'bool'];
const SET_GROUPS: { title: string; icon: string; fields: Field[] }[] = [
  { title: 'שעות עבודה', icon: 'schedule', fields: [
    ['workdayStart', 'שעת התחלה רגילה', 'text'], ['lateThresholdMin', 'סף איחור (דקות)', 'number'], ['weeklyTargetHours', 'יעד שעות שבועי', 'number'],
    ['regularDailyHours', 'שעות רגילות ליום', 'number'], ['maxOpenShiftHours', 'משך מקסימלי למשמרת פתוחה (שעות)', 'number'] ] },
  { title: 'שעות נוספות', icon: 'more_time', fields: [
    ['overtime1Factor', 'מקדם שעות נוספות ראשונות', 'number'], ['overtime1Hours', 'כמות שעות במדרגה הראשונה', 'number'],
    ['overtime2Factor', 'מקדם שעות נוספות מדרגה שנייה', 'number'] ] },
  { title: 'לוח שנה', icon: 'calendar_month', fields: [['hebrewCalendar', 'לוח עברי (שבת וחגים)', 'bool']] },
];
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('');
const Icon = ({ n }: { n: string }) => <span className="material-symbols-outlined" aria-hidden>{n}</span>;

/** עריכת פרטי עובד. הרשאה, סטטוס וסיסמה נשארים בכפתורים הנפרדים בטבלה. */
function EditEmployee({ emp, onClose, onSaved }: { emp: any; onClose: () => void; onSaved: () => void }) {
  const notify = useToast();
  const [f, setF] = useState({
    name: emp.name, email: emp.email, jobTitle: emp.jobTitle ?? '', payType: emp.payType,
    rate: String(emp.rate), vacationDays: String(emp.vacationDays ?? 0), sickDays: String(emp.sickDays ?? 0),
  });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/employees/${emp.id}`, { method: 'PATCH', body: {
        name: f.name.trim(), email: f.email.trim(), jobTitle: f.jobTitle.trim() || null, payType: f.payType,
        rate: +f.rate, vacationDays: +f.vacationDays, sickDays: +f.sickDays,
      } });
      notify('פרטי העובד עודכנו');
      onSaved();
    } catch (err: any) { notify(err.message, true); setBusy(false); }
  };
  return (
    <Modal title={`עריכת עובד — ${emp.name}`} onClose={onClose}>
      <form onSubmit={save}>
        <div className="grid g2">
          <label>שם<input value={f.name} onChange={set('name')} required autoFocus /></label>
          <label>אימייל<input type="email" dir="ltr" value={f.email} onChange={set('email')} required /></label>
          <label>תפקיד<input value={f.jobTitle} onChange={set('jobTitle')} /></label>
          <label>סוג שכר<select value={f.payType} onChange={set('payType')}><option value="HOURLY">שעתי</option><option value="MONTHLY">חודשי</option></select></label>
          <label>{f.payType === 'HOURLY' ? 'תעריף לשעה (₪)' : 'שכר חודשי (₪)'}<input type="number" min={0} step="0.01" value={f.rate} onChange={set('rate')} required /></label>
          <label>ימי חופשה<input type="number" step="0.5" value={f.vacationDays} onChange={set('vacationDays')} required /></label>
          <label>ימי מחלה<input type="number" step="0.5" value={f.sickDays} onChange={set('sickDays')} required /></label>
        </div>
        <div className="btns start">
          <button className="btn sm" disabled={busy}>{busy ? 'שומר…' : 'שמירה'}</button>
          <button type="button" className="btn sm gh" onClick={onClose}>ביטול</button>
        </div>
      </form>
    </Modal>
  );
}

export default function Admin({ me }: { me: Me }) {
  const notify = useToast();
  const { data: emps, error, reload } = useLoad<any[]>(() => api('/employees'), []);
  const { data: settings, setData: setSettings } = useLoad<any>(() => api('/settings'), []);
  const { data: log } = useLoad<any[]>(() => api('/audit?limit=30'), []);
  const [editing, setEditing] = useState<any>(null);
  const [form, setForm] = useState<any>({ name: '', email: '', password: '', role: 'EMPLOYEE', jobTitle: '', payType: 'HOURLY', rate: 0 });

  const run = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); notify(ok); reload(); } catch (e: any) { notify(e.message, true); } };
  const add = (e: FormEvent) => { e.preventDefault(); run(async () => { await api('/employees', { body: { ...form, rate: +form.rate, jobTitle: form.jobTitle || null } }); setForm({ ...form, name: '', email: '', password: '' }); }, 'העובד נוסף'); };
  const patch = (id: string, body: object, ok: string) => run(() => api(`/employees/${id}`, { method: 'PATCH', body }), ok);
  const saveSettings = async (e: FormEvent) => {
    e.preventDefault();
    try { setSettings(await api('/settings', { method: 'PUT', body: settings })); notify('ההגדרות נשמרו'); } catch (err: any) { notify(err.message, true); }
  };
  if (error) return <p className="err-msg" role="alert">{error}</p>;
  const active = emps?.filter(e => e.active).length ?? 0;
  const managers = emps?.filter(e => e.role === 'MANAGER' && e.active).length ?? 0;
  return (
    <>
      <h1>ניהול</h1>
      <p className="sub">עובדים, הגדרות ויומן ביקורת.</p>
      {emps && <div className="grid g3 mb">
        <div className="card kpi"><h3>עובדים במערכת</h3><b>{emps.length}</b></div>
        <div className="card kpi"><h3>פעילים</h3><b className="up">{active}</b></div>
        <div className="card kpi"><h3>מנהלים</h3><b>{managers}</b></div>
      </div>}

      <div className="card tablewrap">
        <div className="card-head"><h3><Icon n="groups" />עובדים</h3></div>
        <table>
          <thead><tr><th>עובד</th><th>תפקיד</th><th>הרשאה</th><th>שכר</th><th>סטטוס</th><th>פעולות</th></tr></thead>
          <tbody>{emps?.map(e => (
            <tr key={e.id} className={e.active ? '' : 'off'}>
              <td><div className="emp"><span className="avatar sm" aria-hidden>{initials(e.name)}</span><div><b>{e.name}</b><small dir="ltr">{e.email}</small></div></div></td>
              <td>{e.jobTitle || <span className="muted">—</span>}</td>
              <td><span className={'pill ' + (e.role === 'MANAGER' ? 'pb' : 'pm')}>{e.role === 'MANAGER' ? 'מנהל' : 'עובד'}</span></td>
              <td>{e.payType === 'HOURLY' ? `₪${e.rate} לשעה` : `₪${e.rate} לחודש`}</td>
              <td><span className={'pill ' + (e.active ? 'pg' : 'pr')}>{e.active ? 'פעיל' : 'מושבת'}</span></td>
              <td>
                <div className="acts">
                  <button className="icon-btn" disabled={e.id === me.id} title={e.active ? 'השבתה' : 'הפעלה'} aria-label={e.active ? 'השבתה' : 'הפעלה'}
                    onClick={() => patch(e.id, { active: !e.active }, e.active ? 'העובד הושבת' : 'העובד הופעל')}><Icon n={e.active ? 'block' : 'check_circle'} /></button>
                  <button className="icon-btn" title="עריכת פרטים" aria-label="עריכת פרטים" onClick={() => setEditing(e)}><Icon n="edit" /></button>
                  <button className="icon-btn" title="איפוס סיסמה" aria-label="איפוס סיסמה"
                    onClick={() => { const pw = prompt('סיסמה חדשה (לפחות 8 תווים)'); if (pw) patch(e.id, { password: pw }, 'הסיסמה אופסה'); }}><Icon n="lock_reset" /></button>
                  <button className="icon-btn" disabled={e.id === me.id} title={e.role === 'MANAGER' ? 'הפוך לעובד' : 'הפוך למנהל'} aria-label={e.role === 'MANAGER' ? 'הפוך לעובד' : 'הפוך למנהל'}
                    onClick={() => patch(e.id, { role: e.role === 'MANAGER' ? 'EMPLOYEE' : 'MANAGER' }, 'ההרשאה עודכנה')}><Icon n={e.role === 'MANAGER' ? 'person' : 'shield_person'} /></button>
                  <button className="icon-btn" disabled={e.id === me.id} title="מחיקה" aria-label="מחיקה"
                    onClick={() => { if (confirm(`למחוק את ${e.name}? הפעולה אינה הפיכה.`)) run(() => api(`/employees/${e.id}`, { method: 'DELETE' }), 'העובד נמחק'); }}><Icon n="delete" /></button>
                </div>
              </td>
            </tr>
          ))}</tbody>
        </table>
      </div>

      {editing && <EditEmployee emp={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}

      <details className="card fold">
        <summary><Icon n="person_add" />הוספת עובד חדש<Icon n="expand_more" /></summary>
        <form onSubmit={add}>
          <div className="grid g3">
            <label>שם<input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} required /></label>
            <label>אימייל<input type="email" dir="ltr" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} required /></label>
            <label>סיסמה ראשונית<input type="password" dir="ltr" minLength={8} value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} required /></label>
            <label>תפקיד<input value={form.jobTitle} onChange={e => setForm({ ...form, jobTitle: e.target.value })} /></label>
            <label>סוג שכר<select value={form.payType} onChange={e => setForm({ ...form, payType: e.target.value })}><option value="HOURLY">שעתי</option><option value="MONTHLY">חודשי</option></select></label>
            <label>תעריף (₪)<input type="number" min={0} step="0.01" value={form.rate} onChange={e => setForm({ ...form, rate: e.target.value })} /></label>
          </div>
          <div className="btns start"><button className="btn sm">הוספת עובד</button></div>
        </form>
      </details>

      {settings && <form className="card" onSubmit={saveSettings}>
        <div className="card-head"><h3><Icon n="tune" />הגדרות</h3></div>
        {SET_GROUPS.map(g => (
          <section key={g.title} className="set-group">
            <h4><Icon n={g.icon} />{g.title}</h4>
            <div className="grid g3">{g.fields.map(([k, label, kind]) => kind === 'bool'
              ? <label key={k} className="inline"><input type="checkbox" checked={settings[k]} onChange={e => setSettings({ ...settings, [k]: e.target.checked })} />{label}</label>
              : <label key={k}>{label}<input type={kind === 'number' ? 'number' : 'time'} step="any" value={settings[k]} onChange={e => setSettings({ ...settings, [k]: kind === 'number' ? +e.target.value : e.target.value })} /></label>)}
            </div>
          </section>
        ))}
        <div className="btns start"><button className="btn sm">שמירת הגדרות</button></div>
      </form>}

      <details className="card fold tablewrap">
        <summary><Icon n="history" />יומן ביקורת (אחרונים)<Icon n="expand_more" /></summary>
        <table><thead><tr><th>זמן</th><th>ישות</th><th>פעולה</th><th>לפני</th><th>אחרי</th></tr></thead>
          <tbody>{log?.map(l => <tr key={l.id}><td>{new Date(l.created_at).toLocaleString('he-IL')}</td><td>{l.entity}</td><td><span className="pill pm">{l.action}</span></td>
            <td dir="ltr" className="muted">{l.before?.slice(0, 60)}</td><td dir="ltr" className="muted">{l.after?.slice(0, 60)}</td></tr>)}</tbody></table>
      </details>
    </>
  );
}
