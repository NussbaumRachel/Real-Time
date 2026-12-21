import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { fmtHMS, timeOf, useLoad, useSocketEvent } from '../util';
import { useToast } from '../toast';
import { RunningTimer, StopTimersDialog } from './TaskTimers';
import AnalogClock, { Seg } from './AnalogClock';

const LABEL: Record<string, string> = { OFF: 'לא במשמרת', WORKING: 'בעבודה', ON_BREAK: 'בהפסקה' };

export default function Clock({ stamp }: { stamp: number }) {
  const notify = useToast();
  const { data: s, error, setData, reload } = useLoad<any>(() => api('/clock/state'), [stamp]);
  const [, tick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [home, setHome] = useState(false);
  const [manual, setManual] = useState(false);
  const [startTime, setStartTime] = useState('');
  const [askTimers, setAskTimers] = useState<{ running: RunningTimer[]; reason: string } | null>(null);
  const fetchedAt = useRef(Date.now());
  useEffect(() => { fetchedAt.current = Date.now(); }, [s]);
  useEffect(() => { const i = setInterval(() => tick(x => x + 1), 1000); return () => clearInterval(i); }, []);
  useSocketEvent('connect', reload);

  const act = async (action: string) => {
    setBusy(true);
    try {
      const body: Record<string, string> = action === 'in' ? { location: home ? 'HOME' : 'OFFICE' } : {};
      if (action === 'in' && manual && startTime) body.startTime = startTime;
      if (action === 'resume' && manual && startTime) body.endTime = startTime;
      const next = await api(`/clock/${action}`, { body });
      setData(next);
      setManual(false);
      setStartTime('');
      // יציאה להפסקה או סיום יום כששעוני משימות רצים: שואלים מה לעשות איתם
      if ((action === 'break' || action === 'out') && next.taskTimers?.length)
        setAskTimers({ running: next.taskTimers, reason: action === 'break' ? 'יצאת להפסקה' : 'סיימת את היום' });
    }
    catch (e: any) { notify(e.message, true); reload(); }
    finally { setBusy(false); }
  };

  if (error) return <p className="err-msg" role="alert">{error}</p>;
  if (!s) return <p className="muted">טוען…</p>;
  const el = (Date.now() - fetchedAt.current) / 1000;
  const net = s.todayNetSec + (s.state === 'WORKING' ? el : 0);
  const brk = s.todayBreakSec + (s.state === 'ON_BREAK' ? el : 0);
  const weekSec = s.weekNetSec + (s.state === 'WORKING' ? el : 0);
  const pct = Math.min(100, (weekSec / s.weeklyTargetSec) * 100);

  // ציר זמן יומי
  const now = Date.now();
  const segs: Seg[] = [];
  for (const sh of s.todayShifts) {
    const end = sh.endAt ? Date.parse(sh.endAt) : now;
    let cur = Date.parse(sh.startAt);
    for (const b of sh.breaks) {
      segs.push({ from: cur, to: Date.parse(b.startAt), kind: 'w' });
      const be = b.endAt ? Date.parse(b.endAt) : now;
      segs.push({ from: Date.parse(b.startAt), to: be, kind: 'b' });
      cur = be;
    }
    segs.push({ from: cur, to: end, kind: 'w' });
  }
  const firstToday = s.state === 'OFF' && s.todayShifts.length === 0;
  const nowHm = new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const openBreakStart = s.todayShifts.flatMap((x: any) => x.breaks).find((b: any) => !b.endAt)?.startAt as string | undefined;
  const openBreakHm = openBreakStart ? new Date(openBreakStart).toLocaleTimeString('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : undefined;
  const t0 = segs.length ? Math.min(...segs.map(x => x.from)) : now;
  const span = Math.max(1, now - t0);

  return (
    <>
      <h1>שעון נוכחות</h1>
      <p className="sub">דיווח בלחיצה אחת. השעה נקבעת בשרת.</p>
      <div className="card clock">
       <div className="clock-grid">
        <div className="clock-main">
        <div className={'st ' + (s.state === 'WORKING' ? 'work' : s.state === 'ON_BREAK' ? 'brk' : '')}>
          <span className="dot" /> <b>{LABEL[s.state]}</b>
          {s.shiftStartedAt && <span className="muted">· מאז {timeOf(s.shiftStartedAt)}</span>}
        </div>
        <div className="time" aria-label="זמן עבודה נטו היום" role="timer">{fmtHMS(net)}</div>
        <div className="muted">עבודה נטו היום · הפסקות: {fmtHMS(brk)}</div>
        <div className="btns">
          {s.state === 'OFF' && <>
            <button className="btn go" disabled={busy} onClick={() => act('in')}>התחלת עבודה</button>
            <label className="inline">
              <input type="checkbox" checked={home} onChange={e => setHome(e.target.checked)} /> עבודה מהבית
            </label>
            {firstToday && (
              <label className="inline">
                <input type="checkbox" checked={manual} onChange={e => { setManual(e.target.checked); if (e.target.checked && !startTime) setStartTime(nowHm); }} /> עדכון שעת כניסה ידני
                {manual && <input type="time" value={startTime} max={nowHm} onChange={e => setStartTime(e.target.value)} aria-label="שעת כניסה בפועל" />}
              </label>
            )}
          </>}
          {s.state === 'WORKING' && <>
            <button className="btn br" disabled={busy} onClick={() => act('break')}>הפסקה</button>
            <button className="btn stop" disabled={busy} onClick={() => act('out')}>סיום יום</button>
          </>}
          {s.state === 'ON_BREAK' && <>
            <button className="btn go" disabled={busy} onClick={() => act('resume')}>חזרה לעבודה</button>
            <button className="btn stop" disabled={busy} onClick={() => act('out')}>סיום יום</button>
            <label className="inline">
              <input type="checkbox" checked={manual} onChange={e => { setManual(e.target.checked); if (e.target.checked && !startTime) setStartTime(nowHm); }} /> עדכון שעת חזרה ידני
              {manual && <input type="time" value={startTime} min={openBreakHm} max={nowHm} onChange={e => setStartTime(e.target.value)} aria-label="שעת חזרה בפועל" />}
            </label>
          </>}
        </div>
        {segs.length > 0 && (
          <div className="tl" aria-hidden>
            {segs.map((x, i) => <i key={i} style={{ width: `${((x.to - x.from) / span) * 100}%`, background: x.kind === 'w' ? 'var(--g)' : 'var(--o)' }} />)}
          </div>
        )}
        </div>
        <AnalogClock now={now} segs={segs} />
       </div>
      </div>
      <div className="card">
        <h3><span>יעד שבועי</span><span>{(weekSec / 3600).toFixed(1)} / {s.weeklyTargetSec / 3600} שעות</span></h3>
        <div className="bar" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}><i style={{ width: pct + '%' }} /></div>
      </div>
      {askTimers && <StopTimersDialog running={askTimers.running} reason={askTimers.reason} onDone={() => { setAskTimers(null); reload(); }} />}
      {s.todayShifts.some((x: any) => x.needsFix) && <p className="err-msg">משמרת קודמת נסגרה אוטומטית. יש להגיש בקשת תיקון דיווח בלשונית "בקשות".</p>}
    </>
  );
}
