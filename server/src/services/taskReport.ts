import { DB } from '../db';
import { allocateEntries, sliceSeconds } from './taskTimer';
import { addDays, localToUtc } from './time';

export interface TaskTimeRow {
  taskId: string;
  title: string;
  status: string;
  projectId: string | null;
  projectName: string | null;
  parentTitle: string | null;
  employeeId: string;
  employeeName: string;
  /** שניות שעובד זה מדד על המשימה בטווח התאריכים */
  seconds: number;
  /** הערכת הזמן של המשימה כולה, בדקות */
  estimateMin: number | null;
}

/**
 * זמן שנמדד בשעוני המשימות בטווח תאריכים (לפי שעון ירושלים), לכל צירוף של משימה ועובד.
 * רשומה שחוצה את גבול הטווח נספרת רק בחלק שבתוכו; שעון שרץ עכשיו נספר עד עכשיו.
 */
export function taskTimeReport(
  db: DB,
  q: { from: string; to: string; employeeId?: string; projectId?: string },
  now = new Date(),
): TaskTimeRow[] {
  const start = localToUtc(q.from, '00:00').toISOString();
  const end = localToUtc(addDays(q.to, 1), '00:00').toISOString();
  const where = ['e.start_at < ?'];
  const params: unknown[] = [end];
  if (q.employeeId) { where.push('e.employee_id = ?'); params.push(q.employeeId); }
  if (q.projectId) {
    if (q.projectId === 'none') where.push('t.project_id IS NULL');
    else { where.push('t.project_id = ?'); params.push(q.projectId); }
  }
  const entries = db.all(
    `SELECT e.*, t.title, t.status, t.project_id, t.estimate_min, p.name project_name, par.title parent_title, emp.name employee_name
     FROM task_time_entries e
     JOIN tasks t ON t.id = e.task_id
     JOIN employees emp ON emp.id = e.employee_id
     LEFT JOIN projects p ON p.id = t.project_id
     LEFT JOIN tasks par ON par.id = t.parent_id
     WHERE ${where.join(' AND ')}`,
    params,
  );
  const rows = new Map<string, TaskTimeRow>();
  const alloc = allocateEntries(db, entries, now);
  for (const e of entries) {
    const seconds = sliceSeconds(alloc.get(e.id), Date.parse(start), Date.parse(end));
    if (seconds <= 0) continue;
    const key = `${e.task_id}|${e.employee_id}`;
    const row = rows.get(key) ?? {
      taskId: e.task_id, title: e.title, status: e.status, projectId: e.project_id ?? null, projectName: e.project_name ?? null,
      parentTitle: e.parent_title ?? null, employeeId: e.employee_id, employeeName: e.employee_name, seconds: 0,
      estimateMin: e.estimate_min ?? null,
    };
    row.seconds += Math.round(seconds);
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => b.seconds - a.seconds);
}
