import { today } from '../../util';
import type { Attachment } from '../Files';
import type { TaskRef } from '../DependencyPicker';

// ---------- טיפוסים ----------
export interface Person { id: string; name: string }
export type Status = 'TODO' | 'DOING' | 'DONE';
export interface Task {
  id: string; code: string | null; title: string; description: string | null; status: Status; priority: number; pinned: boolean;
  dueDate: string | null; assigneeId: string | null; assignees: Person[]; open: boolean; color: string | null; showFrom: string | null; hidden: boolean; archived: boolean;
  doneAt: string | null; claimedAt: string | null; createdAt: string; createdById: string; createdByName: string | null; overdue: boolean; doneNote: string | null; source: string | null;
  projectId: string | null; projectName: string | null; parentId: string | null; parentTitle: string | null; subtasks: { total: number; done: number } | null;
  estimateMin: number | null; dependsOn: (TaskRef & { archived: boolean })[]; waitingFor: TaskRef[] | null;
  checks: { id: string; title: string; done: boolean }[]; commentCount: number; fileCount: number; unread: number;
  trackedSec: number; myRunningSince: string | null; myAutoStopAt: string | null;
}
export interface TaskComment {
  id: string; taskId: string; authorId: string; authorName: string; toId: string | null; toName: string | null; body: string; createdAt: string;
  attachments: Attachment[];
}
/** מה שאפשר לשנות במשימה (PATCH) */
export type Change = Partial<{
  title: string; description: string | null; status: Status; priority: number; dueDate: string | null; projectId: string | null; estimateMin: number | null; doneNote: string | null;
  color: string | null; showFrom: string | null; hidden: boolean; archived: boolean; assigneeIds: string[]; dependsOnIds: string[];
}>;
export type NewTaskDraft = Partial<{ title: string; description: string; dueDate: string | null; projectId: string | null; status: Status; assigneeIds: string[]; source: string }>;

/** הערך הנוכחי של שדה, באותה צורה שבה שולחים אותו */
export const valueOf = (t: Task, k: keyof Change): unknown =>
  k === 'assigneeIds' ? t.assignees.map(a => a.id) : k === 'dependsOnIds' ? t.dependsOn.map(d => d.id) : t[k];

// ---------- שמות ----------
export const STATUS: Record<Status, string> = { TODO: 'לביצוע', DOING: 'בתהליך', DONE: 'הושלם' };
export const PRIO: Record<number, string> = { 1: 'נמוכה', 2: 'רגילה', 3: 'גבוהה', 4: 'דחוף' };
export const COLORS: Record<string, string> = { red: 'אדום', orange: 'כתום', yellow: 'צהוב', green: 'ירוק', blue: 'כחול', purple: 'סגול' };
export const VIEWS = { list: 'רשימה', status: 'סטטוס', person: 'אחראי', project: 'פרויקט', time: 'ציר זמן', load: 'עומסים' } as const;
export type View = keyof typeof VIEWS;
export const SORTS = { manual: 'סדר ידני (גרירה)', due: 'תאריך יעד', prio: 'עדיפות', created: 'חדשות קודם' } as const;
export type Sort = keyof typeof SORTS;
export type Tab = 'board' | 'hidden' | 'archive';
export const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('');

// ---------- תאריכים ----------
const at = (day: string) => new Date(day + 'T12:00:00Z');
export const addDays = (day: string, n: number) => new Date(+at(day) + n * 86400_000).toISOString().slice(0, 10);
export const greg = (day: string) => `${+day.slice(8)}.${+day.slice(5, 7)}`;
export const weekday = (day: string) => at(day).toLocaleDateString('he-IL', { weekday: 'long', timeZone: 'UTC' });
const parts = (day: string, locale: string) => {
  const p = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' }).formatToParts(at(day));
  return { day: p.find(x => x.type === 'day')!.value, month: p.find(x => x.type === 'month')!.value };
};
/** תאריך עברי קצר: כ״ה כסלו */
export const heb = (day: string) => {
  const p = parts(day, 'he-u-ca-hebrew'), n = +p.day;
  const l = n === 15 ? 'טו' : n === 16 ? 'טז' : ['', 'י', 'כ', 'ל'][Math.floor(n / 10)] + ['', 'א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט'][n % 10];
  return `${l.length > 1 ? `${l[0]}״${l[1]}` : `${l}׳`} ${p.month}`;
};
const YOM_TOV: Record<string, string> = {
  'Tishri 1': 'ראש השנה', 'Tishri 2': 'ראש השנה', 'Tishri 10': 'יום כיפור', 'Tishri 15': 'סוכות', 'Tishri 22': 'שמחת תורה',
  'Nisan 15': 'פסח', 'Nisan 21': 'שביעי של פסח', 'Sivan 6': 'שבועות',
};
/** שבת או יום טוב, או מחרוזת ריקה ביום עבודה */
export const restDay = (day: string | null | undefined) => {
  if (!day) return '';
  if (at(day).getUTCDay() === 6) return 'שבת';
  const p = parts(day, 'en-u-ca-hebrew');
  return YOM_TOV[`${p.month} ${p.day}`] ?? '';
};
/** שעות:דקות */
export const hm = (sec: number) => { const m = Math.max(0, Math.floor(sec / 60)); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
/** שדה ההערכה הוא בשעות (למשל 1.5); בשרת נשמר בדקות */
export const estimateOf = (h: string) => (h.trim() && +h > 0 ? Math.min(6000, Math.max(1, Math.round(+h * 60))) : null);

// ---------- מצב המשימה ----------
export const isLater = (t: Task) => !!t.showFrom && t.showFrom > today() && t.status !== 'DONE';
export const onBoard = (t: Task) => !t.archived && !t.hidden && !isLater(t) && !t.waitingFor;
export const tabOf = (t: Task): Tab => (t.archived ? 'archive' : onBoard(t) ? 'board' : 'hidden');
const STALE_DAYS = 14;
/** הושלמה לפני יותר משבועיים. למשימות מלפני השדרוג אין תאריך השלמה, ולכן נעזרים בתאריך שבו נלקחו או נוצרו. */
export const isStale = (t: Task) => t.status === 'DONE' && (t.doneAt ?? t.claimedAt ?? t.createdAt).slice(0, 10) < addDays(today(), -STALE_DAYS);

// ---------- סינון ----------
export const NO_FILTERS = { q: '', who: '', status: '', prio: '', due: '', project: '' };
export type Filters = typeof NO_FILTERS;
export const DUE: Record<string, string> = { late: 'באיחור', today: 'היום', week: 'השבוע', none: 'בלי תאריך' };
export const NO_PROJECT = '__none';
export function matches(t: Task, f: Filters, me: string) {
  const day = today();
  const words = f.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length) {
    const hay = [t.code, t.title, t.description, t.projectName, t.parentTitle, t.createdByName, ...t.assignees.map(a => a.name)].filter(Boolean).join(' ').toLowerCase();
    if (!words.every(w => hay.includes(w))) return false;
  }
  if (f.who === 'none' ? !t.open : f.who && !t.assignees.some(a => a.id === (f.who === 'me' ? me : f.who))) return false;
  if (f.status && t.status !== f.status) return false;
  if (f.prio && t.priority !== +f.prio) return false;
  if (f.project === NO_PROJECT ? t.projectId : f.project && t.projectId !== f.project) return false;
  if (f.due === 'late' && !t.overdue) return false;
  if (f.due === 'today' && t.dueDate !== day) return false;
  if (f.due === 'week' && !(t.dueDate && t.dueDate >= day && t.dueDate <= addDays(day, 7))) return false;
  return !(f.due === 'none' && t.dueDate);
}

// ---------- מיון ----------
/** הסדר הידני המלא: מה שהמשתמש סידר, ומעליו משימות שנוספו מאז. לפני הגרירה הראשונה: סדר השרת, והושלמו בסוף. */
export function manualOrder(tasks: Task[], saved: string[] | null): string[] {
  if (!saved) return [...tasks.filter(t => t.status !== 'DONE'), ...tasks.filter(t => t.status === 'DONE')].map(t => t.id);
  const known = new Set(saved);
  return [...tasks.filter(t => !known.has(t.id)).map(t => t.id), ...saved];
}
const byDue = (a: Task, b: Task) => (a.dueDate ?? '9').localeCompare(b.dueDate ?? '9');
const COMPARE = {
  due: byDue,
  prio: (a: Task, b: Task) => b.priority - a.priority || byDue(a, b),
  created: (a: Task, b: Task) => b.createdAt.localeCompare(a.createdAt),
};
export function sortTasks(list: Task[], sort: Sort, order: string[]) {
  const rank = new Map(order.map((id, i) => [id, i]));
  const cmp = sort === 'manual' ? (a: Task, b: Task) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0)
    : (a: Task, b: Task) => +b.pinned - +a.pinned || COMPARE[sort](a, b);
  // משימות שהושלמו מזמן יורדות לסוף בכל מיון, כדי שלא יסתירו את העבודה הפתוחה
  return [...list].sort((a, b) => +isStale(a) - +isStale(b) || cmp(a, b));
}

// ---------- קיבוץ ----------
export interface Group {
  key: string; title: string; items: Task[]; sub?: string; off?: string; late?: boolean; ratio?: boolean;
  /** מה משתנה במשימה שנגררה לקבוצה, או הסבר למה אי אפשר */
  change?: (t: Task) => Change | string;
  /** ערכים התחלתיים למשימה חדשה מתוך הקבוצה */
  preset?: NewTaskDraft;
}
export function groupTasks(list: Task[], view: View, ctx: { isM: boolean; me: Person; people: Person[]; projects: { id: string; name: string; active: boolean }[] }): Group[] {
  const by = (key: string, title: string, test: (t: Task) => boolean, extra: Partial<Group> = {}): Group => ({ key, title, items: list.filter(test), ...extra });
  if (view === 'status')
    return (Object.keys(STATUS) as Status[]).map(s => by(s, STATUS[s], t => t.status === s, { change: () => ({ status: s }), preset: { status: s } }));
  if (view === 'project') {
    const shown = ctx.projects.filter(p => p.active || list.some(t => t.projectId === p.id));
    return [
      ...shown.map(p => by(p.id, p.name, t => t.projectId === p.id, { ratio: true, change: () => ({ projectId: p.id }), preset: p.active ? { projectId: p.id } : undefined })),
      by('none', 'בלי פרויקט', t => !t.projectId || !shown.some(p => p.id === t.projectId), { ratio: true, change: () => ({ projectId: null }), preset: { projectId: null } }),
    ];
  }
  if (view === 'person') {
    // עובד רואה את עצמו ואת מי שאחראי על משימות שהוא רואה; גם אחראי שכבר לא פעיל מוצג כל עוד יש לו משימות
    const all = new Map(ctx.people.map(p => [p.id, p]));
    list.forEach(t => t.assignees[0] && !all.has(t.assignees[0].id) && all.set(t.assignees[0].id, t.assignees[0]));
    const people = [...all.values()].filter(p => p.id === ctx.me.id || (ctx.isM && ctx.people.includes(p)) || list.some(t => t.assignees[0]?.id === p.id));
    const change = (first: string | null) => (t: Task) => ctx.isM
      ? { assigneeIds: first ? [first, ...t.assignees.slice(1).map(a => a.id).filter(x => x !== first)] : [] }
      : 'רק מנהל יכול להעביר משימה לעובד אחר';
    return [
      ...people.map(p => by(p.id, p.name, t => t.assignees[0]?.id === p.id, { change: change(p.id), preset: ctx.isM || p.id === ctx.me.id ? { assigneeIds: [p.id] } : undefined })),
      by('open', 'פתוחות לכולם', t => t.open, { change: change(null), preset: { assigneeIds: [] } }),
    ];
  }
  if (view === 'time') {
    const day = today(), end = addDays(day, 14);
    list = list.filter(t => t.status !== 'DONE' || (t.dueDate ?? '') >= day);
    const out: Group[] = [];
    const late = by('late', 'באיחור', t => t.overdue, { late: true, change: () => 'אי אפשר לגרור לתאריך שעבר' });
    if (late.items.length) out.push(late);
    for (let i = 0; i <= 14; i++) {
      const d = addDays(day, i);
      const g = by(d, i === 0 ? 'היום' : i === 1 ? 'מחר' : weekday(d), t => t.dueDate === d, { sub: `${heb(d)} · ${greg(d)}`, off: restDay(d), change: () => ({ dueDate: d }), preset: { dueDate: d } });
      if (g.items.length || i < 2) out.push(g);
    }
    const later = by('later', 'בהמשך', t => (t.dueDate ?? '') > end, { change: () => 'כדי לדחות לתאריך רחוק, פותחים את המשימה ובוחרים תאריך' });
    if (later.items.length) out.push(later);
    out.push(by('nodate', 'בלי תאריך יעד', t => !t.dueDate, { change: () => ({ dueDate: null }), preset: { dueDate: null } }));
    return out;
  }
  return [by('all', '', () => true)];
}

/** ציון עומס: דחוף 3, גבוה 2, אחר 1, ועוד 2 לכל משימה באיחור */
export const loadOf = (tasks: Task[]) => tasks.reduce((s, t) => s + (t.priority === 4 ? 3 : t.priority === 3 ? 2 : 1) + (t.overdue ? 2 : 0), 0);
