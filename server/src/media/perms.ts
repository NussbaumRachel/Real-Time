import type { DB, Row } from '../db';

/**
 * הרשאות וידאו. במערכת יש שני תפקידים (EMPLOYEE / MANAGER), ולכן:
 * - לכל תפקיד ברירת מחדל;
 * - מנהל יכול לקבוע לעובד מסוים רשימת הרשאות משלו (employees.video_perms, JSON). NULL = ברירת המחדל.
 * מנהל מקבל תמיד את כל ההרשאות.
 */
export const VIDEO_PERMS = [
  'videos:view', 'videos:upload', 'videos:edit', 'videos:download', 'videos:delete', 'videos:approve',
  'videos:share', 'videos:manage', 'videos:view_sources', 'videos:manage_sources',
] as const;
export type VideoPerm = (typeof VIDEO_PERMS)[number];

export const EMPLOYEE_DEFAULT: VideoPerm[] = ['videos:view', 'videos:upload', 'videos:edit', 'videos:download', 'videos:view_sources', 'videos:manage_sources'];

export function videoPermsOf(e: Row): Set<VideoPerm> {
  if (e.role === 'MANAGER') return new Set(VIDEO_PERMS);
  if (e.video_perms) {
    try {
      const list = JSON.parse(e.video_perms);
      if (Array.isArray(list)) return new Set(list.filter((p): p is VideoPerm => (VIDEO_PERMS as readonly string[]).includes(p)));
    } catch { /* ערך פגום: חוזרים לברירת המחדל */ }
  }
  return new Set(EMPLOYEE_DEFAULT);
}

export function loadVideoPerms(db: DB, employeeId: string) {
  const e = db.get('SELECT role, video_perms FROM employees WHERE id=?', [employeeId]);
  return e ? videoPermsOf(e) : new Set<VideoPerm>();
}

/**
 * מי רואה סרטון: בעל videos:view, ובנוסף —
 * סרטון "מוגבל" (RESTRICTED) רק למנהלים, ליוצר ולאחראי; סרטון של פרויקט לא פעיל רק למנהלים ולמי שמעורב בו.
 */
export function canSeeVideo(v: Row, user: { id: string; role: string }, perms: Set<VideoPerm>, projectActive: boolean | null) {
  if (!perms.has('videos:view')) return false;
  if (user.role === 'MANAGER') return true;
  const involved = v.created_by_id === user.id || v.responsible_id === user.id;
  if (v.visibility === 'RESTRICTED' && !involved) return false;
  if (projectActive === false && !involved) return false;
  return true;
}
