import { DB, newId, Row } from '../db';
import { secondsBetween } from './time';

export type ClockState = 'OFF' | 'WORKING' | 'ON_BREAK';
export type ClockAction = 'in' | 'break' | 'resume' | 'out';

export class ClockError extends Error {
  constructor(message: string, public status = 409) { super(message); }
}

export function openShift(db: DB, employeeId: string): Row | undefined {
  return db.get('SELECT * FROM shifts WHERE employee_id=? AND end_at IS NULL ORDER BY start_at DESC LIMIT 1', [employeeId]);
}
export function openBreak(db: DB, shiftId: string): Row | undefined {
  return db.get('SELECT * FROM breaks WHERE shift_id=? AND end_at IS NULL', [shiftId]);
}

export function stateOf(db: DB, employeeId: string): ClockState {
  const sh = openShift(db, employeeId);
  if (!sh) return 'OFF';
  return openBreak(db, sh.id) ? 'ON_BREAK' : 'WORKING';
}

/** מכונת המצבים. השעה נקבעת בשרת בלבד. */
export function applyAction(db: DB, employeeId: string, action: ClockAction, now = new Date(), location?: string): ClockState {
  const iso = now.toISOString();
  return db.tx(() => {
    const sh = openShift(db, employeeId);
    const br = sh ? openBreak(db, sh.id) : undefined;
    switch (action) {
      case 'in':
        if (sh) throw new ClockError('כבר התחלת משמרת. יש לסיים אותה לפני התחלה חדשה.');
        db.run('INSERT INTO shifts(id,employee_id,start_at,location) VALUES(?,?,?,?)', [newId(), employeeId, iso, location ?? null]);
        return 'WORKING';
      case 'break':
        if (!sh) throw new ClockError('אי אפשר לצאת להפסקה כשאינך במשמרת.');
        if (br) throw new ClockError('אתה כבר בהפסקה.');
        db.run('INSERT INTO breaks(id,shift_id,start_at) VALUES(?,?,?)', [newId(), sh.id, iso]);
        return 'ON_BREAK';
      case 'resume':
        if (!sh || !br) throw new ClockError('אין הפסקה פעילה לחזור ממנה.');
        db.run('UPDATE breaks SET end_at=? WHERE id=?', [iso, br.id]);
        return 'WORKING';
      case 'out':
        if (!sh) throw new ClockError('אי אפשר לסיים יום כשאינך במשמרת.');
        if (br) db.run('UPDATE breaks SET end_at=? WHERE id=?', [iso, br.id]); // הפסקה פתוחה נסגרת עם היציאה
        db.run('UPDATE shifts SET end_at=? WHERE id=?', [iso, sh.id]);
        return 'OFF';
    }
  });
}

/** זמני עבודה והפסקה במשמרת, בשניות. משמרת פתוחה נמדדת עד `now`. */
export function shiftTotals(db: DB, shift: Row, now = new Date()) {
  const end = shift.end_at ?? now.toISOString();
  const brs = db.all('SELECT * FROM breaks WHERE shift_id=?', [shift.id]);
  const breakSec = brs.reduce((a, b) => a + secondsBetween(b.start_at, b.end_at ?? end), 0);
  const gross = secondsBetween(shift.start_at, end);
  return { grossSec: gross, breakSec, netSec: Math.max(0, gross - breakSec), breaks: brs };
}

/** סגירה אוטומטית של משמרות שנשכחו פתוחות. מחזיר את מזהי העובדים שהושפעו. */
export function autoCloseStale(db: DB, maxHours: number, now = new Date()): string[] {
  const cutoff = new Date(now.getTime() - maxHours * 3600_000).toISOString();
  const stale = db.all('SELECT * FROM shifts WHERE end_at IS NULL AND start_at < ?', [cutoff]);
  for (const sh of stale) {
    const closeAt = new Date(Date.parse(sh.start_at) + maxHours * 3600_000).toISOString();
    db.tx(() => {
      db.run('UPDATE breaks SET end_at=? WHERE shift_id=? AND end_at IS NULL', [closeAt, sh.id]);
      db.run('UPDATE shifts SET end_at=?, auto_closed=1, needs_fix=1 WHERE id=?', [closeAt, sh.id]);
    });
  }
  return stale.map(s => s.employee_id);
}
