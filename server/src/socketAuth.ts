import jwt from 'jsonwebtoken';
import type { DB } from './db';

/**
 * העובד שמתחבר ל-Socket.IO, לפי עוגיית העובדים בלבד. העוגייה של אזור הלקוח (client_token) היא מחרוזת
 * אקראית ולא JWT, ולכן לא תתקבל כאן גם אם ישלחו אותה בשם token.
 */
export function socketEmployee(db: DB, jwtSecret: string, cookieHeader: string | undefined): { id: string; role: string } | null {
  try {
    const token = /(?:^|;\s*)token=([^;]+)/.exec(cookieHeader ?? '')?.[1];
    const p = jwt.verify(decodeURIComponent(token ?? ''), jwtSecret) as { sub?: string };
    const e = p.sub ? db.get('SELECT id,role,active FROM employees WHERE id=?', [p.sub]) : undefined;
    return e?.active ? { id: e.id, role: e.role } : null;
  } catch { return null; }
}
