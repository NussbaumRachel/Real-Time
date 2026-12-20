import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, download } from '../api';
import { fmtMin, today, timeOf, useLoad, useSocketEvent } from '../util';
import { useToast } from '../toast';

/**
 * רישומי נוכחות לכל העובדים (מנהלים): מתי כל אחד נכנס, יצא, כמה הפסקות ומה המצב.
 * ימי עבודה בלי כניסה מופיעים כ"לא הגיע/ה" או "חופשה / מחלה". מתעדכן בזמן אמת.
 */

type Status = 'WORKING' | 'ON_BREAK' | 'DONE' | 'AUTO_CLOSED' | 'NEEDS_FIX' | 'ABSENT' | 'LEAVE';
interface Row {
  id: string; employeeId: string; name: string; jobTitle: string | null; day: string; startAt: string | null; endAt: string | null;
  breakSec: number; netSec: number; breaks: number; status: Status; late: boolean; location: string | null; open: boolean;
}
interface Summary { arrivedToday: number; working: number; onBreak: number; absentToday: number; late: number; needsFix: number; netSec: number; includesToday: boolean }

const ST: Record<Status, { label: string; cls: string; icon: string }> = {
  WORKING: { label: 'בעבודה', cls: 'pg', icon: 'work' },
  ON_BREAK: { label: 'בהפסקה', cls: 'po', icon: 'coffee' },
  DONE: { label: 'הסתיים', cls: 'pd', icon: 'check_circle' },
  AUTO_CLOSED: { label: 'נסגר אוטומטית', cls: 'po', icon: 'schedule' },
  NEEDS_FIX: { label: 'דורש תיקון', cls: 'pr', icon: 'error' },
  ABSENT: { label: 'לא הגיע/ה', cls: 'pr', icon: 'person_off' },
  LEAVE: { label: 'חופשה / מחלה', cls: 'pm', icon: 'beach_access' },
};
const FILTERS: { id: string; label: string }[] = [
  { id: 'ALL', label: 'הכול' }, { id: 'WORKING', label: 'בעבודה' }, { id: 'ON_BREAK', label: 'בהפסקה' }, { id: 'DONE', label: 'הסתיים' },
  { id: 'LATE', label: 'איחורים' }, { id: 'NEEDS_FIX', label: 'דורש תיקון' }, { id: 'AUTO_CLOSED', label: 'נסגר אוטומטית' },
  { id: 'ABSENT', label: 'לא הגיעו' }, { id: 'LEAVE', label: 'חופשה / מחלה' },
];

const addDays = (d: string, n: number) => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const dow = (d: string) => new Date(d + 'T12:00:00Z').getUTCDay();
const dayTitle = (d: string) => new Date(d + 'T12:00:00Z').toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
type Preset = 'today' | 'yesterday' | 'week' | 'month' | 'custom';
function presetRange(p: Preset, t = today()): [string, string] {
  switch (p) {
    case 'yesterday': return [addDays(t, -1), addDays(t, -1)];
    case 'week': return [addDays(t, -dow(t)), t];
    case 'month': return [t.slice(0, 8) + '01', t];
    default: return [t, t];
  }
}
const hm = (sec: number) => fmtMin(Math.round(sec / 60));

export default function AttendanceLog({ stamp }: { stamp: number }) {
  const notify = useToast();
  const [preset, setPreset] = useState<Preset>('today');
  const [range, setRange] = useState<[string, string]>(() => presetRange('today'));
  const [emp, setEmp] = useState('');
  const [status, setStatus] = useState('ALL');
  const [q, setQ] = useState('');
  const [tick, setTick] = useState(0);
  const [from, to] = range;
  const qs = `from=${from}&to=${to}&status=${status}${emp ? `&employeeId=${emp}` : ''}`;
  const { data, error, loading, reload } = useLoad<{ summary: Summary; rows: Row[] }>(() => api(`/attendance/log?${qs}`), [qs, stamp, tick]);
  const { data: emps } = useLoad<{ id: string; name: string; active: boolean }[]>(() => api('/employees'), []);

  // עדכון חי: כל כניסה/יציאה/הפסקה משנה את הטבלה מיד; משמרות פתוחות מתעדכנות פעם בדקה
  useSocketEvent('presence:update', useCallback(() => reload(), [reload]));
  useEffect(() => {
    if (!data?.summary.includesToday) return;
    const i = setInterval(() => setTick(x => x + 1), 60_000);
    return () => clearInterval(i);
  }, [data?.summary.includesToday]);

  const pick = (p: Preset) => { setPreset(p); if (p !== 'custom') setRange(presetRange(p)); };
  const rows = useMemo(() => {
    const s = q.trim();
    return (data?.rows ?? []).filter(r => !s || r.name.includes(s) || (r.jobTitle ?? '').includes(s));
  }, [data, q]);
  const byDay = useMemo(() => {
    const m = new Map<string, Row[]>();
    for (const r of rows) m.set(r.day, [...(m.get(r.day) ?? []), r]);
    return [...m.entries()];
  }, [rows]);
  const exportXlsx = () => download(`/attendance/log?${qs}&format=xlsx`, `attendance-log-${from}_${to}.xlsx`).catch(e => notify(e.message, true));
  const s = data?.summary;
  const single = from === to;

  return (
    <div className="al">
      <div className="al-head">
        <div>
          <h1>רישומי נוכחות</h1>
          <p className="sub">כל העובדים במקום אחד: מתי נכנסו, מתי יצאו ומה המצב עכשיו. מתעדכן בזמן אמת.</p>
        </div>
        <button className="btn sm gh" onClick={exportXlsx} disabled={!rows.length}>
          <span className="material-symbols-outlined" aria-hidden>download</span>ייצוא לאקסל
        </button>
      </div>

      {s && (
        <div className="al-kpis">
          {s.includesToday && <Kpi icon="login" label="נכנסו היום" value={s.arrivedToday} tone="a" onClick={() => setStatus('ALL')} />}
          <Kpi icon="work" label="בעבודה עכשיו" value={s.working} tone="g" on={status === 'WORKING'} onClick={() => setStatus(status === 'WORKING' ? 'ALL' : 'WORKING')} />
          <Kpi icon="coffee" label="בהפסקה" value={s.onBreak} tone="o" on={status === 'ON_BREAK'} onClick={() => setStatus(status === 'ON_BREAK' ? 'ALL' : 'ON_BREAK')} />
          {s.includesToday && <Kpi icon="person_off" label="לא הגיעו היום" value={s.absentToday} tone="r" on={status === 'ABSENT'} onClick={() => setStatus(status === 'ABSENT' ? 'ALL' : 'ABSENT')} />}
          <Kpi icon="alarm" label="איחורים" value={s.late} tone="o" on={status === 'LATE'} onClick={() => setStatus(status === 'LATE' ? 'ALL' : 'LATE')} />
          <Kpi icon="error" label="דורשים תיקון" value={s.needsFix} tone="r" on={status === 'NEEDS_FIX'} onClick={() => setStatus(status === 'NEEDS_FIX' ? 'ALL' : 'NEEDS_FIX')} />
        </div>
      )}

      <div className="card al-filters">
        <div className="seg flat" role="group" aria-label="טווח תאריכים">
          {([['today', 'היום'], ['yesterday', 'אתמול'], ['week', 'השבוע'], ['month', 'החודש'], ['custom', 'טווח אחר']] as [Preset, string][]).map(([id, l]) => (
            <button key={id} className={preset === id ? 'on' : ''} aria-pressed={preset === id} onClick={() => pick(id)}>{l}</button>
          ))}
        </div>
        {preset === 'custom' && (
          <div className="al-range">
            <label>מתאריך<input type="date" value={from} max={to} onChange={e => e.target.value && setRange([e.target.value, to])} /></label>
            <label>עד תאריך<input type="date" value={to} min={from} onChange={e => e.target.value && setRange([from, e.target.value])} /></label>
          </div>
        )}
        <div className="al-row">
          <label className="al-search">
            <span className="material-symbols-outlined" aria-hidden>search</span>
            <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="חיפוש עובד/ת…" aria-label="חיפוש עובד" />
          </label>
          <label>עובד/ת<select value={emp} onChange={e => setEmp(e.target.value)}>
            <option value="">כל העובדים</option>
            {emps?.filter(e => e.active).map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select></label>
          <label>סטטוס<select value={status} onChange={e => setStatus(e.target.value)}>
            {FILTERS.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select></label>
        </div>
      </div>

      {error && <p className="err-msg" role="alert">{error}</p>}
      {!data && loading && <div className="card"><p className="muted">טוען…</p></div>}
      {data && rows.length === 0 && (
        <div className="card al-empty"><span className="material-symbols-outlined" aria-hidden>event_busy</span><p>אין רישומים בטווח ובסינון שנבחרו.</p></div>
      )}

      {byDay.map(([day, list]) => {
        const arrived = new Set(list.filter(r => r.startAt).map(r => r.employeeId)).size;
        return (
          <section key={day} className="card tablewrap al-day" aria-label={dayTitle(day)}>
            <h3 className="al-day-h">{dayTitle(day)}{day === today() && <span className="tag">היום</span>}<small className="muted">{arrived} נכנסו{!single && ` · ${list.length} רשומות`}</small></h3>
            <table className="al-table">
              <thead><tr><th>עובד/ת</th><th>כניסה</th><th>יציאה</th><th>הפסקות</th><th>שעות נטו</th><th>סטטוס</th><th>מיקום</th></tr></thead>
              <tbody>
                {list.map(r => (
                  <tr key={r.id} className={r.status === 'ABSENT' || r.status === 'LEAVE' ? 'al-off' : ''}>
                    <td><b>{r.name}</b>{r.jobTitle && <small className="muted d-block">{r.jobTitle}</small>}</td>
                    <td className="al-time">{r.startAt ? <>{timeOf(r.startAt)}{r.late && <span className="tag al-late" title="כניסה אחרי שעת תחילת העבודה">איחור</span>}</> : '—'}</td>
                    <td className="al-time">{r.open ? <span className="al-live"><i aria-hidden />עדיין במשמרת</span> : r.endAt ? timeOf(r.endAt) : '—'}</td>
                    <td>{r.breaks ? `${r.breaks} · ${hm(r.breakSec)}` : '—'}</td>
                    <td className="al-num">{r.startAt ? hm(r.netSec) : '—'}</td>
                    <td><span className={'pill ' + ST[r.status].cls}><span className="material-symbols-outlined" aria-hidden>{ST[r.status].icon}</span>{ST[r.status].label}</span></td>
                    <td className="muted">{r.location ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        );
      })}
      {s && rows.length > 0 && <p className="muted al-foot">סך הכול שעות נטו בטווח: <b>{hm(s.netSec)}</b></p>}
    </div>
  );
}

function Kpi({ icon, label, value, tone, on, onClick }: { icon: string; label: string; value: number; tone: string; on?: boolean; onClick: () => void }) {
  return (
    <button className={`al-kpi t-${tone}` + (on ? ' on' : '')} onClick={onClick} aria-pressed={!!on}>
      <span className="material-symbols-outlined" aria-hidden>{icon}</span>
      <span><b>{value}</b><small>{label}</small></span>
    </button>
  );
}
