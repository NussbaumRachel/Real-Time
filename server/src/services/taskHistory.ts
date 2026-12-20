import { DB } from '../db';
import { allocateEntries, sliceSeconds } from './taskTimer';

/**
 * היסטוריה של משימות שהושלמו: כמה הוערך וכמה לקח בפועל (לפי שעוני המשימות).
 * ה-AI מקבל אותה בכל בקשה, וכך ההערכות שלו מתכיילות לקצב האמיתי של הצוות ככל שמצטברים נתונים.
 */
export interface DoneTask {
  id: string;
  title: string;
  projectId: string | null;
  projectName: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  estimateMin: number | null;
  actualMin: number;
}
/** כמה פעמים ההערכה, בחציון, לקחו המשימות בפועל. 1.5 = לוקח 50% יותר מההערכה. */
export interface Calibration { samples: number; medianRatio: number }

/** משימה שנמדדה פחות מזה לא נחשבת: כנראה השעון לא הופעל עליה באמת */
const MIN_ACTUAL_MIN = 5;

export function doneTasks(db: DB, opts: { assigneeId?: string } = {}, now = new Date()): DoneTask[] {
  const rows = db.all(
    `SELECT t.id, t.title, t.project_id, t.estimate_min, t.assignee_id, p.name project_name, a.name assignee_name
     FROM tasks t LEFT JOIN projects p ON p.id=t.project_id LEFT JOIN employees a ON a.id=t.assignee_id
     WHERE t.status='DONE' ${opts.assigneeId ? 'AND t.assignee_id=?' : ''}
     ORDER BY COALESCE(t.claimed_at, t.created_at) DESC LIMIT 300`,
    opts.assigneeId ? [opts.assigneeId] : [],
  );
  if (!rows.length) return [];
  const sec = new Map<string, number>();
  const entries = db.all(`SELECT * FROM task_time_entries WHERE task_id IN (${rows.map(() => '?').join(',')})`, rows.map(r => r.id));
  const alloc = allocateEntries(db, entries, now);
  for (const e of entries) sec.set(e.task_id, (sec.get(e.task_id) ?? 0) + sliceSeconds(alloc.get(e.id)));
  return rows
    .map(r => ({
      id: r.id, title: r.title, projectId: r.project_id ?? null, projectName: r.project_name ?? null, assigneeId: r.assignee_id ?? null,
      assigneeName: r.assignee_name ?? null, estimateMin: r.estimate_min ?? null, actualMin: Math.round((sec.get(r.id) ?? 0) / 60),
    }))
    .filter(r => r.actualMin >= MIN_ACTUAL_MIN);
}

/** חציון היחס בין זמן בפועל להערכה. חציון ולא ממוצע, כדי שמשימה אחת חריגה לא תעוות את הכול. */
export function calibrate(tasks: DoneTask[]): Calibration | null {
  const ratios = tasks
    .filter(t => t.estimateMin)
    .map(t => Math.min(10, Math.max(0.1, t.actualMin / t.estimateMin!)))
    .sort((a, b) => a - b);
  if (!ratios.length) return null;
  const mid = Math.floor(ratios.length / 2);
  const median = ratios.length % 2 ? ratios[mid] : (ratios[mid - 1] + ratios[mid]) / 2;
  return { samples: ratios.length, medianRatio: Math.round(median * 100) / 100 };
}

/** דוגמאות לשליחה ל-AI: קודם מאותו פרויקט, אחר כך מהשאר */
export function historyFor(tasks: DoneTask[], projectId: string | null, limit = 25): DoneTask[] {
  const same = tasks.filter(t => projectId && t.projectId === projectId);
  const other = tasks.filter(t => !(projectId && t.projectId === projectId));
  return [...same, ...other].slice(0, limit);
}

/** שורת היסטוריה קריאה ל-AI */
export const describeDone = (t: DoneTask) =>
  `${t.title}${t.projectName ? ` [${t.projectName}]` : ''}: לקח ${t.actualMin} דק׳ בפועל` +
  (t.estimateMin ? ` (הוערך ${t.estimateMin} דק׳)` : '') + (t.assigneeName ? ` · ${t.assigneeName}` : '');
