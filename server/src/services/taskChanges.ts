import { DB, Row } from '../db';

export const TASK_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'] as const;
const COLOR_NAMES: Record<string, string> = { red: 'אדום', orange: 'כתום', yellow: 'צהוב', green: 'ירוק', blue: 'כחול', purple: 'סגול' };
const STATUS: Record<string, string> = { TODO: 'לביצוע', DOING: 'בתהליך', DONE: 'הושלם' };
const PRIORITY = ['', 'נמוכה', 'רגילה', 'גבוהה', 'דחוף'];
const FIELDS: Record<string, string> = {
  title: 'כותרת', description: 'תיאור', status: 'סטטוס', priority: 'עדיפות', dueDate: 'תאריך יעד', projectId: 'פרויקט',
  estimateMin: 'הערכת זמן', doneNote: 'מה בוצע', color: 'צבע', showFrom: 'הצגה מתאריך',
};
type Bag = Record<string, any>;

/** השדות שהשתנו בין שני מצבים של משימה, לרישום ביומן */
export function diff(before: Bag, after: Bag) {
  const b: Bag = {}, a: Bag = {};
  for (const k of Object.keys(after)) if (JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null)) { b[k] = before[k] ?? null; a[k] = after[k] ?? null; }
  return Object.keys(a).length ? { before: b, after: a } : null;
}

/** היסטוריית השינויים של משימה, מהחדש לישן, מתוך יומן הביקורת */
export function taskHistoryOf(db: DB, t: Row) {
  const person = (id: string) => db.get('SELECT name FROM employees WHERE id=?', [id])?.name ?? 'עובד שהוסר';
  const codes = (ids: string[]) => ids.map(id => `RT-${db.get('SELECT seq FROM tasks WHERE id=?', [id])?.seq ?? '?'}`).join(', ') || 'אין';
  const people = (x: Bag) => ((x.assigneeIds ?? (x.assigneeId ? [x.assigneeId] : [])) as string[]).map(person).join(', ') || 'פתוחה לכולם';
  const day = (d: string) => `${+d.slice(8)}.${+d.slice(5, 7)}.${d.slice(0, 4)}`;
  const show = (k: string, v: any): string =>
    k === 'color' ? COLOR_NAMES[v] ?? 'בלי'
    : v === null || v === '' ? 'ריק'
    : k === 'status' ? STATUS[v]
    : k === 'priority' ? PRIORITY[v]
    : k === 'projectId' ? db.get('SELECT name FROM projects WHERE id=?', [v])?.name ?? 'פרויקט שהוסר'
    : k === 'dueDate' || k === 'showFrom' ? day(v)
    : k === 'estimateMin' ? `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')} שעות`
    : String(v);
  const describe = (action: string, b: Bag, a: Bag): string[] => {
    switch (action) {
      case 'claim': return ['לקח/ה את המשימה'];
      case 'release': return ['החזיר/ה את המשימה ללוח הפתוח'];
      case 'leave': return ['יצא/ה מהמשימה'];
      case 'pin': return [a.pinned ? 'הקפצת המשימה' : 'ביטול ההקפצה'];
      case 'split': return [`פירוק ל־${a.subtasks} תתי־משימות`];
      case 'reassign': return [`אחראים: ${people(b)} ← ${people(a)}`];
      case 'dependency': return [`תלות: ${codes(b.dependsOnIds ?? [])} ← ${codes(a.dependsOnIds ?? [])}`];
      case 'create-from-video': return ['נפתחה מהערה בסרטון'];
      case 'check': return [`סעיף "${a.title}": ${a.what}`];
      case 'update': return Object.keys(a).flatMap(k =>
        k === 'hidden' ? [a.hidden ? 'הוסתרה עד שתהיה רלוונטית' : 'הוחזרה ללוח']
        : k === 'archived' ? [a.archived ? 'הועברה לארכיון' : 'שוחזרה מהארכיון']
        : k === 'description' || k === 'doneNote' ? [`${FIELDS[k]}: עודכן`]
        : FIELDS[k] ? [`${FIELDS[k]}: ${show(k, b[k])} ← ${show(k, a[k])}`] : []);
      default: return [];
    }
  };
  const parse = (s: unknown): Bag => { try { return JSON.parse(String(s ?? '{}')) ?? {}; } catch { return {}; } };
  const rows = db.all(`SELECT l.*, e.name actor FROM audit_log l LEFT JOIN employees e ON e.id=l.actor_id
    WHERE l.entity='task' AND l.entity_id=? ORDER BY l.created_at DESC, l.rowid DESC LIMIT 200`, [t.id]);
  return [
    ...rows.flatMap(r => describe(r.action, parse(r.before), parse(r.after)).map(text => ({ at: r.created_at as string, byName: (r.actor ?? 'עובד שהוסר') as string, text }))),
    { at: t.created_at as string, byName: person(t.created_by_id), text: 'פתיחת המשימה' },
  ];
}
