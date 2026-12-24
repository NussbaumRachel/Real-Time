import { DB, newId, Row } from '../db';
import { isAssignee } from './taskPeople';
import { secondsBetween } from './time';

/**
 * שעוני משימות. עובד יכול להריץ כמה שעונים במקביל (עבודה על כמה משימות בו זמנית).
 * שעון פתוח הוא רשומה בלי end_at. auto_stop_at = עצירה מתוזמנת ("לעצור בעוד X דקות").
 * זמן המשימות נפרד מהנוכחות ואינו משפיע על השכר.
 */
export class TimerError extends Error {
  constructor(message: string, public status = 409) { super(message); }
}

/** סוף אפקטיבי של רשומה: הקודם מבין סיום בפועל, עצירה מתוזמנת שעברה, ועכשיו */
export function effectiveEnd(e: Row, now = new Date()): string {
  if (e.end_at) return e.end_at;
  if (e.auto_stop_at && e.auto_stop_at < now.toISOString()) return e.auto_stop_at;
  return now.toISOString();
}
export const entrySeconds = (e: Row, now = new Date()) => secondsBetween(e.start_at, effectiveEnd(e, now));

export interface Slice { from: number; to: number; sec: number }
/**
 * הקצאת זמן לרשומות כך שזמן חופף של שעונים מקבילים של אותו עובד לא נספר פעמיים:
 * כל קטע זמן מתחלק שווה בשווה בין השעונים שרצים בו. סך הזמן של עובד לעולם לא עולה על הזמן שעבר בפועל.
 * מחזיר לכל רשומה את הקטעים שהוקצו לה (מילישניות מוחלטות + שניות).
 */
export function allocateEntries(db: DB, entries: Row[], now = new Date()): Map<string, Slice[]> {
  const out = new Map<string, Slice[]>();
  const wanted = new Set(entries.map(e => e.id as string));
  for (const id of wanted) out.set(id, []);
  const employees = [...new Set(entries.map(e => e.employee_id as string))];
  for (const emp of employees) {
    const all = db.all('SELECT * FROM task_time_entries WHERE employee_id=?', [emp])
      .map(e => ({ id: e.id as string, from: Date.parse(e.start_at), to: Date.parse(effectiveEnd(e, now)) }))
      .filter(e => e.to > e.from);
    const points = [...new Set(all.flatMap(e => [e.from, e.to]))].sort((a, b) => a - b);
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i], b = points[i + 1];
      const active = all.filter(e => e.from <= a && e.to >= b);
      for (const e of active)
        if (wanted.has(e.id)) out.get(e.id)!.push({ from: a, to: b, sec: (b - a) / 1000 / active.length });
    }
  }
  return out;
}
/** סך השניות שהוקצו לרשומה, אפשר להגביל לטווח [from,to) במילישניות */
export const sliceSeconds = (slices: Slice[] | undefined, from = -Infinity, to = Infinity) =>
  (slices ?? []).reduce((s, x) => {
    const lo = Math.max(x.from, from), hi = Math.min(x.to, to);
    return hi > lo ? s + x.sec * ((hi - lo) / (x.to - x.from)) : s;
  }, 0);

const isRunning = (e: Row, now = new Date()) => !e.end_at && !(e.auto_stop_at && e.auto_stop_at <= now.toISOString());

export function runningTimers(db: DB, employeeId: string, now = new Date()) {
  return db
    .all(`SELECT e.*, t.title FROM task_time_entries e JOIN tasks t ON t.id=e.task_id
          WHERE e.employee_id=? AND e.end_at IS NULL ORDER BY e.start_at`, [employeeId])
    .filter(e => isRunning(e, now))
    .map(e => ({ taskId: e.task_id as string, title: e.title as string, startAt: e.start_at as string, autoStopAt: e.auto_stop_at as string | null }));
}

/** מתחיל שעון על משימה. pauseTaskIds: שעונים רצים של העובד שיש להשהות (השאר ממשיכים במקביל). */
export function startTimer(db: DB, employeeId: string, taskId: string, pauseTaskIds: string[] = [], now = new Date()) {
  const iso = now.toISOString();
  db.tx(() => {
    const t = db.get('SELECT * FROM tasks WHERE id=?', [taskId]);
    if (!t) throw new TimerError('המשימה לא נמצאה.', 404);
    if (!isAssignee(db, t, employeeId)) throw new TimerError(t.assignee_id ? 'אפשר להפעיל שעון רק על משימה שלך.' : 'יש לקחת את המשימה לפני הפעלת השעון.');
    if (t.archived_at) throw new TimerError('המשימה בארכיון.');
    if (t.status === 'DONE') throw new TimerError('המשימה כבר הושלמה.');
    closeDue(db, now);
    if (db.get('SELECT 1 x FROM task_time_entries WHERE task_id=? AND employee_id=? AND end_at IS NULL', [taskId, employeeId]))
      throw new TimerError('השעון של המשימה הזו כבר רץ.');
    for (const p of pauseTaskIds)
      db.run('UPDATE task_time_entries SET end_at=? WHERE task_id=? AND employee_id=? AND end_at IS NULL', [iso, p, employeeId]);
    db.run('INSERT INTO task_time_entries(id,task_id,employee_id,start_at) VALUES(?,?,?,?)', [newId(), taskId, employeeId, iso]);
    // משימה שמתחילים לעבוד עליה עוברת ל"בתהליך"
    if (t.status === 'TODO') db.run(`UPDATE tasks SET status='DOING' WHERE id=?`, [taskId]);
  });
}

/** עוצר את השעון של העובד על משימה. מחזיר אם היה שעון לעצור. */
export function stopTimer(db: DB, employeeId: string, taskId: string, now = new Date()) {
  closeDue(db, now);
  return db.run('UPDATE task_time_entries SET end_at=? WHERE task_id=? AND employee_id=? AND end_at IS NULL', [now.toISOString(), taskId, employeeId]) > 0;
}

/** עוצר את כל השעונים על משימה (כשהיא הושלמה, הוחזרה ללוח או הועברה לעובד אחר) */
export function stopAllOnTask(db: DB, taskId: string, now = new Date()) {
  closeDue(db, now);
  db.run('UPDATE task_time_entries SET end_at=? WHERE task_id=? AND end_at IS NULL', [now.toISOString(), taskId]);
}

export type StopDecision = { taskId: string; action: 'now' | 'later' | 'keep'; minutes?: number };
/** החלטות על שעונים רצים, למשל ביציאה להפסקה: לעצור עכשיו, לעצור בעוד X דקות, או להשאיר לרוץ */
export function applyStopDecisions(db: DB, employeeId: string, items: StopDecision[], now = new Date()) {
  db.tx(() => {
    for (const d of items) {
      if (d.action === 'now') stopTimer(db, employeeId, d.taskId, now);
      else {
        const at = d.action === 'later' ? new Date(now.getTime() + (d.minutes ?? 0) * 60_000).toISOString() : null;
        db.run('UPDATE task_time_entries SET auto_stop_at=? WHERE task_id=? AND employee_id=? AND end_at IS NULL', [at, d.taskId, employeeId]);
      }
    }
  });
}

/** סוגר שעונים שהגיע זמן העצירה המתוזמנת שלהם. מחזיר את הרשומות שנסגרו. */
export function closeDue(db: DB, now = new Date()) {
  const due = db.all('SELECT * FROM task_time_entries WHERE end_at IS NULL AND auto_stop_at IS NOT NULL AND auto_stop_at<=?', [now.toISOString()]);
  for (const e of due) db.run('UPDATE task_time_entries SET end_at=auto_stop_at WHERE id=?', [e.id]);
  return due;
}

/** רשת ביטחון: שעון שנשכח פתוח יותר מ-maxHours נסגר ומסומן. מחזיר את הרשומות שנסגרו. */
export function autoCloseStaleTimers(db: DB, maxHours: number, now = new Date()) {
  const cutoff = new Date(now.getTime() - maxHours * 3600_000).toISOString();
  const stale = db.all('SELECT * FROM task_time_entries WHERE end_at IS NULL AND start_at<?', [cutoff]);
  for (const e of stale) {
    const closeAt = new Date(Date.parse(e.start_at) + maxHours * 3600_000).toISOString();
    db.run('UPDATE task_time_entries SET end_at=?, auto_closed=1 WHERE id=?', [closeAt, e.id]);
  }
  return stale;
}

/** סך הזמן לכל משימה (כל העובדים), והאם השעון של העובד רץ עליה כרגע */
export function taskTimeSummary(db: DB, taskIds: string[], employeeId: string, now = new Date()) {
  const out = new Map<string, { trackedSec: number; myRunningSince: string | null; myAutoStopAt: string | null }>();
  if (!taskIds.length) return out;
  const rows = db.all(`SELECT * FROM task_time_entries WHERE task_id IN (${taskIds.map(() => '?').join(',')})`, taskIds);
  for (const id of taskIds) out.set(id, { trackedSec: 0, myRunningSince: null, myAutoStopAt: null });
  const alloc = allocateEntries(db, rows, now);
  for (const e of rows) {
    const s = out.get(e.task_id)!;
    s.trackedSec += sliceSeconds(alloc.get(e.id));
    if (e.employee_id === employeeId && isRunning(e, now)) { s.myRunningSince = e.start_at; s.myAutoStopAt = e.auto_stop_at; }
  }
  return out;
}
