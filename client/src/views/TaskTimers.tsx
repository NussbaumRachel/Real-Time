import { useEffect, useState } from 'react';
import { api } from '../api';
import { fmtHMS, timeOf } from '../util';
import { useToast } from '../toast';

export interface RunningTimer { taskId: string; title: string; startAt: string; autoStopAt: string | null }

/** רענון כל שנייה, לשעונים חיים */
export function useTick() {
  const [, tick] = useState(0);
  useEffect(() => { const i = setInterval(() => tick(x => x + 1), 1000); return () => clearInterval(i); }, []);
}

export function Modal({ title, children, onClose, wide }: { title: string; children: React.ReactNode; onClose: () => void; wide?: boolean }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className={'modal card' + (wide ? ' wide' : '')} role="dialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()}>
        <h3>{title}</h3>
        {children}
      </div>
    </div>
  );
}

/** הפעלת שעון כשכבר רצים שעונים אחרים: לכל אחד בוחרים להשהות או להמשיך במקביל */
export function StartTimerDialog({ running, title, onConfirm, onCancel }: {
  running: RunningTimer[]; title: string; onConfirm: (pauseTaskIds: string[]) => void; onCancel: () => void;
}) {
  const [pause, setPause] = useState<Record<string, boolean>>(() => Object.fromEntries(running.map(r => [r.taskId, true])));
  useTick();
  return (
    <Modal title={`מתחילים לעבוד על "${title}"`} onClose={onCancel}>
      <p className="muted" style={{ marginBottom: 12 }}>יש שעונים שרצים כרגע. מה לעשות איתם?</p>
      {running.map(r => (
        <div key={r.taskId} className="task">
          <b>{r.title}</b> <span className="muted">· {fmtHMS((Date.now() - Date.parse(r.startAt)) / 1000)}</span>
          <div className="seg" role="radiogroup" aria-label={`מה לעשות עם ${r.title}`}>
            <button type="button" className={pause[r.taskId] ? 'on' : ''} onClick={() => setPause(p => ({ ...p, [r.taskId]: true }))}>⏸ להשהות</button>
            <button type="button" className={!pause[r.taskId] ? 'on' : ''} onClick={() => setPause(p => ({ ...p, [r.taskId]: false }))}>▶ להמשיך במקביל</button>
          </div>
        </div>
      ))}
      <div className="btns">
        <button className="btn sm go" onClick={() => onConfirm(running.filter(r => pause[r.taskId]).map(r => r.taskId))}>התחל שעון</button>
        <button className="btn sm gh" onClick={onCancel}>ביטול</button>
      </div>
    </Modal>
  );
}

type Action = 'now' | 'later' | 'keep';
/** ביציאה להפסקה או בסיום יום, כששעוני משימות עדיין רצים: לעצור עכשיו, בעוד X דקות, או להשאיר */
export function StopTimersDialog({ running, reason, onDone }: { running: RunningTimer[]; reason: string; onDone: () => void }) {
  const notify = useToast();
  const [choice, setChoice] = useState<Record<string, { action: Action; minutes: number }>>(
    () => Object.fromEntries(running.map(r => [r.taskId, { action: 'keep' as Action, minutes: 30 }])),
  );
  const [busy, setBusy] = useState(false);
  const set = (id: string, patch: Partial<{ action: Action; minutes: number }>) => setChoice(c => ({ ...c, [id]: { ...c[id], ...patch } }));
  const save = async (all?: Action) => {
    setBusy(true);
    try {
      const items = running.map(r => ({ taskId: r.taskId, action: all ?? choice[r.taskId].action, minutes: choice[r.taskId].minutes }));
      await api('/task-timers/decide', { body: { items: items.map(i => (i.action === 'later' ? i : { taskId: i.taskId, action: i.action })) } });
      onDone();
    } catch (e: any) { notify(e.message, true); }
    finally { setBusy(false); }
  };
  useTick();
  return (
    <Modal title={`${reason}: שעוני משימות עדיין רצים`} onClose={onDone}>
      <p className="muted" style={{ marginBottom: 12 }}>אפשר להשאיר שעון לרוץ, למשל כשמשימה ממשיכה להתבצע בלעדייך.</p>
      {running.map(r => {
        const c = choice[r.taskId];
        return (
          <div key={r.taskId} className="task">
            <b>{r.title}</b> <span className="muted">· {fmtHMS((Date.now() - Date.parse(r.startAt)) / 1000)}</span>
            {r.autoStopAt && <span className="muted"> · ייעצר ב-{timeOf(r.autoStopAt)}</span>}
            <div className="seg" role="radiogroup" aria-label={`מה לעשות עם ${r.title}`}>
              <button type="button" className={c.action === 'now' ? 'on' : ''} onClick={() => set(r.taskId, { action: 'now' })}>⏹ לעצור עכשיו</button>
              <button type="button" className={c.action === 'later' ? 'on' : ''} onClick={() => set(r.taskId, { action: 'later' })}>⏲ לעצור בעוד</button>
              <button type="button" className={c.action === 'keep' ? 'on' : ''} onClick={() => set(r.taskId, { action: 'keep' })}>▶ לא לעצור כרגע</button>
            </div>
            {c.action === 'later' && (
              <label style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 }}>
                <input type="number" min={1} max={1440} value={c.minutes} onChange={e => set(r.taskId, { minutes: Math.max(1, +e.target.value || 1) })} style={{ width: 90 }} /> דקות
              </label>
            )}
          </div>
        );
      })}
      <div className="btns">
        <button className="btn sm go" disabled={busy} onClick={() => save()}>שמירה</button>
        <button className="btn sm stop" disabled={busy} onClick={() => save('now')}>לעצור הכול עכשיו</button>
      </div>
    </Modal>
  );
}
