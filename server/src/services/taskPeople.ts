import { DB, Row } from '../db';

/**
 * האחראים על משימה, לפי הסדר. הראשון נשמר ב-tasks.assignee_id (דוחות, תחזית ומחבר Claude ממשיכים לקרוא אותו),
 * והנוספים בטבלת task_assignees. משימה בלי אחראי ראשון היא פתוחה לכולם, ואז אין גם נוספים.
 */
export const assigneesOf = (db: DB, t: Row): { id: string; name: string }[] =>
  t.assignee_id
    ? db.all(`SELECT e.id, e.name FROM employees e LEFT JOIN task_assignees x ON x.employee_id=e.id AND x.task_id=?
              WHERE e.id=? OR x.task_id IS NOT NULL ORDER BY e.id<>?, x.position`, [t.id, t.assignee_id, t.assignee_id]) as { id: string; name: string }[]
    : [];

export const isAssignee = (db: DB, t: Row, employeeId: string) =>
  t.assignee_id === employeeId ||
  (!!t.assignee_id && !!db.get('SELECT 1 x FROM task_assignees WHERE task_id=? AND employee_id=?', [t.id, employeeId]));

/** מחליף את כל רשימת האחראים. claimed_at מתעדכן רק כשהאחראי הראשון משתנה. */
export function setAssignees(db: DB, taskId: string, ids: string[]) {
  const first = ids[0] ?? null;
  db.run('UPDATE tasks SET claimed_at=CASE WHEN assignee_id IS ? THEN claimed_at ELSE ? END, assignee_id=? WHERE id=?', [
    first, first ? new Date().toISOString() : null, first, taskId,
  ]);
  db.run('DELETE FROM task_assignees WHERE task_id=?', [taskId]);
  ids.slice(1).forEach((id, i) => db.run('INSERT INTO task_assignees(task_id,employee_id,position) VALUES(?,?,?)', [taskId, id, i]));
}
