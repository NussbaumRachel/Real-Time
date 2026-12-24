import { DB } from '../db';
import { dayInfo } from './calendar';
import { getSettings } from './settings';
import { calibrate, doneTasks } from './taskHistory';
import { allocateEntries, sliceSeconds } from './taskTimer';
import { addDays, localDay } from './time';

/**
 * תחזית סיום לפרויקט.
 * לכל משימה פתוחה: ההערכה × הקצב האמיתי של הצוות (מהמשימות שהושלמו), פחות מה שכבר נמדד, ועוד מרווח ביטחון (ספייר).
 * את העבודה פורסים על ימי העבודה של כל עובד: בלי שבתות, חגים וחופשות מאושרות, שישי וערב חג כחצי יום.
 * עובד שיש לו עבודה פתוחה גם בפרויקטים אחרים מתחלק ביניהם, ולכן נספרת כל העבודה הפתוחה שלו.
 */

export interface ForecastTask {
  id: string;
  projectId: string | null;
  assigneeId: string | null;
  estimateMin: number | null;
  trackedMin: number;
}
export interface ForecastPerson { id: string | null; name: string; projectMin: number; otherMin: number; endDate: string }
export type ForecastStatus = 'done' | 'on_track' | 'tight' | 'late' | 'no_target';
export interface Forecast {
  openTasks: number;
  unestimated: number;
  fallbackEstimateMin: number;
  ratio: number;
  samples: number;
  bufferPct: number;
  /** דקות עבודה שנשארו בפרויקט, אחרי כיול ובלי מרווח */
  remainingMin: number;
  /** כולל מרווח הביטחון */
  remainingWithBufferMin: number;
  endDateNoBuffer: string | null;
  endDate: string | null;
  targetDate: string | null;
  status: ForecastStatus;
  people: ForecastPerson[];
}

export interface PlanInput {
  projectId: string;
  /** משימות־עלה פתוחות בכל הפרויקטים (משימת־אב עם תתי־משימות לא נספרת, כדי לא לספור פעמיים) */
  openLeaves: ForecastTask[];
  /** מי עבד או שויך לפרויקט אי־פעם: ביניהם מתחלקות משימות פתוחות שאין להן אחראי */
  team: { id: string; name: string }[];
  names: Map<string, string>;
  ratio: number;
  samples: number;
  bufferPct: number;
  targetDate: string | null;
  dailyMin: number;
  today: string;
  useHebrew: boolean;
  onLeave: (employeeId: string, day: string) => boolean;
}

const DEFAULT_ESTIMATE_MIN = 60;
/** משימה שכבר עברה את ההערכה המכוילת עדיין לא גמורה: מניחים שנשארו לפחות רבע שעה */
const MIN_LEFT_MIN = 15;
/** עד כמה רחוק מחפשים ימי עבודה (הגנה מלולאה אינסופית) */
const MAX_DAYS = 3 * 366;

/** הערכה לשימוש כשאין: חציון ההערכות בפרויקט, ואם אין אף אחת, שעה */
export function fallbackEstimate(tasks: ForecastTask[]): number {
  const e = tasks.map(t => t.estimateMin).filter((x): x is number => !!x).sort((a, b) => a - b);
  if (!e.length) return DEFAULT_ESTIMATE_MIN;
  const mid = Math.floor(e.length / 2);
  return Math.round(e.length % 2 ? e[mid] : (e[mid - 1] + e[mid]) / 2);
}

/** כמה דקות נשארו למשימה, אחרי כיול לקצב האמיתי */
export function remainingOf(t: ForecastTask, ratio: number, fallback: number): number {
  const adjusted = (t.estimateMin ?? fallback) * ratio;
  return Math.max(adjusted - t.trackedMin, Math.min(adjusted, MIN_LEFT_MIN));
}

/** היום שבו עובד מסיים כמות עבודה, כשהוא מתחיל היום */
export function finishDay(loadMin: number, p: Pick<PlanInput, 'dailyMin' | 'today' | 'useHebrew'>, isOff: (day: string) => boolean): string {
  let left = loadMin;
  let day = p.today;
  for (let i = 0; i < MAX_DAYS; i++, day = addDays(day, 1)) {
    const info = dayInfo(day, p.useHebrew);
    if (info.blocked || isOff(day)) continue;
    left -= info.short ? p.dailyMin / 2 : p.dailyMin;
    if (left <= 0) return day;
  }
  return day;
}

export function planForecast(p: PlanInput): Forecast {
  const mine = p.openLeaves.filter(t => t.projectId === p.projectId);
  const fallback = fallbackEstimate(mine);
  const factor = 1 + p.bufferPct / 100;
  const rem = (t: ForecastTask) => remainingOf(t, p.ratio, fallback);

  // עומס לכל עובד: מה ששויך אליו בפרויקט הזה ומה ששויך אליו בפרויקטים אחרים
  type Load = { id: string | null; name: string; projectMin: number; otherMin: number };
  const loads = new Map<string | null, Load>();
  const loadOf = (id: string | null) => {
    let l = loads.get(id);
    if (!l) loads.set(id, (l = { id, name: id ? p.names.get(id) ?? '—' : 'הצוות', projectMin: 0, otherMin: 0 }));
    return l;
  };
  for (const t of mine) if (t.assigneeId) loadOf(t.assigneeId).projectMin += rem(t);
  const involved = new Set([...loads.keys()]);
  for (const t of p.openLeaves)
    if (t.projectId !== p.projectId && t.assigneeId && involved.has(t.assigneeId)) loadOf(t.assigneeId).otherMin += rem(t);

  // משימות בלי אחראי: כל אחת למי שיתפנה ראשון מבין צוות הפרויקט. בלי צוות בכלל, "הצוות" כעובד אחד.
  const unassigned = mine.filter(t => !t.assigneeId).map(rem).sort((a, b) => b - a);
  if (unassigned.length) {
    const pool = p.team.length ? p.team.map(m => loadOf(m.id)) : [loadOf(null)];
    for (const min of unassigned) {
      const least = pool.reduce((a, b) => (a.projectMin + a.otherMin <= b.projectMin + b.otherMin ? a : b));
      least.projectMin += min;
    }
  }

  const people = [...loads.values()]
    .filter(l => l.projectMin > 0)
    .map(l => {
      const isOff = (day: string) => !!l.id && p.onLeave(l.id, day);
      return {
        ...l,
        endNoBuffer: finishDay(l.projectMin + l.otherMin, p, isOff),
        endDate: finishDay((l.projectMin + l.otherMin) * factor, p, isOff),
      };
    })
    .sort((a, b) => b.endDate.localeCompare(a.endDate));

  const remainingMin = Math.round(mine.reduce((s, t) => s + rem(t), 0));
  const endDate = people.length ? people[0].endDate : null;
  const endDateNoBuffer = people.length ? people.map(x => x.endNoBuffer).sort().at(-1)! : null;
  const status: ForecastStatus = !mine.length ? 'done'
    : !p.targetDate ? 'no_target'
    : endDate! <= p.targetDate ? 'on_track'
    : endDateNoBuffer! <= p.targetDate ? 'tight' : 'late';

  return {
    openTasks: mine.length,
    unestimated: mine.filter(t => !t.estimateMin).length,
    fallbackEstimateMin: fallback,
    ratio: p.ratio,
    samples: p.samples,
    bufferPct: p.bufferPct,
    remainingMin,
    remainingWithBufferMin: Math.round(remainingMin * factor),
    endDateNoBuffer,
    endDate,
    targetDate: p.targetDate,
    status,
    people: people.map(({ endNoBuffer: _e, ...x }) => ({ ...x, projectMin: Math.round(x.projectMin), otherMin: Math.round(x.otherMin) })),
  };
}

/** אוסף את הנתונים מהמסד ומחשב את התחזית */
export function projectForecast(db: DB, projectId: string, now = new Date()): Forecast {
  const project = db.get('SELECT * FROM projects WHERE id=?', [projectId])!;
  const settings = getSettings(db);
  const rows = db.all(
    `SELECT t.id, t.project_id, t.assignee_id, t.estimate_min FROM tasks t
     WHERE t.status<>'DONE' AND t.archived_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parent_id=t.id AND (c.archived_at IS NULL OR c.status='DONE'))`,
  );
  const tracked = new Map<string, number>();
  if (rows.length) {
    const entries = db.all(`SELECT * FROM task_time_entries WHERE task_id IN (${rows.map(() => '?').join(',')})`, rows.map(r => r.id));
    const alloc = allocateEntries(db, entries, now);
    for (const e of entries) tracked.set(e.task_id, (tracked.get(e.task_id) ?? 0) + sliceSeconds(alloc.get(e.id)) / 60);
  }
  const openLeaves: ForecastTask[] = rows.map(r => ({
    id: r.id, projectId: r.project_id ?? null, assigneeId: r.assignee_id ?? null,
    estimateMin: r.estimate_min ?? null, trackedMin: tracked.get(r.id) ?? 0,
  }));

  const team = db.all(
    `SELECT DISTINCT e.id, e.name FROM employees e
     WHERE e.active=1 AND (e.id IN (SELECT assignee_id FROM tasks WHERE project_id=?)
       OR e.id IN (SELECT x.employee_id FROM task_time_entries x JOIN tasks t ON t.id=x.task_id WHERE t.project_id=?))`,
    [projectId, projectId],
  ).map(r => ({ id: r.id as string, name: r.name as string }));
  const names = new Map(db.all('SELECT id, name FROM employees').map(r => [r.id as string, r.name as string]));

  const today = localDay(now);
  const leaves = db.all(
    `SELECT employee_id, from_date, to_date FROM requests
     WHERE status='APPROVED' AND type IN ('VACATION','SICK') AND to_date>=?`, [today],
  );
  const onLeave = (emp: string, day: string) => leaves.some(l => l.employee_id === emp && l.from_date <= day && l.to_date >= day);

  const cal = calibrate(doneTasks(db, {}, now));
  return planForecast({
    projectId, openLeaves, team, names,
    ratio: cal?.medianRatio ?? 1, samples: cal?.samples ?? 0,
    bufferPct: project.buffer_pct ?? DEFAULT_BUFFER_PCT, targetDate: project.target_date ?? null,
    dailyMin: settings.regularDailyHours * 60, today, useHebrew: settings.hebrewCalendar, onLeave,
  });
}

export const DEFAULT_BUFFER_PCT = 15;
