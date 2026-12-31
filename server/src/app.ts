import fs from 'fs';
import path from 'path';
import express, { NextFunction, Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import ExcelJS from 'exceljs';
import { z, ZodError } from 'zod';
import type { Server as IOServer } from 'socket.io';
import { DB, newId, Row } from './db';
import { assigneesOf, isAssignee, setAssignees } from './services/taskPeople';
import { diff, TASK_COLORS, taskHistoryOf } from './services/taskChanges';
import { HttpError } from './errors';
import type { MediaRuntime } from './media/runtime';
import { createMediaRouter, videoPermsForMe } from './media/routes';
import { createShareRouter } from './media/share';
import { createChatRouter, isChatMember } from './chat';
import { createIdeasRouter } from './ideas';
import { createSpecAgent, Mailer, SpecRateLimits } from './spec';
import { createAccessTokensRouter, findToken, tokenMayAccess } from './accessTokens';
import type { IdeaSuggester } from './services/aiIdeas';
import type { SpecAgent } from './services/aiSpec';
import { applyAction, ClockAction, ClockError, openShift, shiftTotals, stateOf } from './services/clock';
import { computePay } from './services/payroll';
import { getSettings, saveSettings, Settings } from './services/settings';
import { dayInfo } from './services/calendar';
import { Splitter, SplitError } from './services/aiSplit';
import { StatusUpdater, StatusError } from './services/aiStatus';
import { AssigneeSuggester, Candidate } from './services/aiAssign';
import { isInline, MAX_ATTACHMENT_BYTES, MAX_COMMENT_ATTACHMENTS, MAX_PROJECT_ATTACHMENTS, mimeFor, resolveUploadDir, uploadedFile } from './services/attachments';
import { taskTimeReport, TaskTimeRow } from './services/taskReport';
import { calibrate, doneTasks, historyFor } from './services/taskHistory';
import { DEFAULT_BUFFER_PCT, projectForecast } from './services/projectForecast';
import { allocateEntries, applyStopDecisions, sliceSeconds, runningTimers, startTimer, stopAllOnTask, stopTimer, taskTimeSummary, TimerError } from './services/taskTimer';
import { addDays, dayOfWeek, localDay, localMinutes, localToUtc, monthOf, monthRange, weekStart } from './services/time';

export interface AppConfig {
  db: DB;
  jwtSecret: string;
  io?: IOServer;
  production?: boolean;
  /** עוגיות שנשלחות רק ב-HTTPS. ברירת המחדל: כמו production. */
  secureCookies?: boolean;
  loginRateLimit?: number;
  clientDir?: string;
  /** תיקיית הקבצים המצורפים (בדיסק, ליד המסד). בלי תיקייה נוצרת תיקייה זמנית, למשל בבדיקות. */
  uploadDir?: string;
  /** פירוק משימות בעזרת AI. בלי splitter (אין ANTHROPIC_API_KEY) הכפתור מחזיר הודעה שהשירות לא הוגדר. */
  splitter?: Splitter | null;
  /** עדכון סיכום מצב הפרויקט בעזרת AI אחרי שמשימה הושלמה. בלי מעדכן הסטטוס המחושב (אחוזים) ממשיך לעבוד. */
  statusUpdater?: StatusUpdater | null;
  /** הצעת עובד מתאים למשימה בעזרת AI (גם היא דורשת ANTHROPIC_API_KEY) */
  assigner?: AssigneeSuggester | null;
  /** הצעת רעיונות לעתיד הפרויקט בעזרת AI (גם היא דורשת ANTHROPIC_API_KEY) */
  ideaSuggester?: IdeaSuggester | null;
  /** סוכן האפיון: מרעיון לאפיון מאושר, עם הלקוח (גם הוא דורש ANTHROPIC_API_KEY) */
  specAgent?: SpecAgent | null;
  /** שליחת מיילים ללקוחות. בלי שירות מייל הם נשמרים במערכת בלבד. */
  mailer?: Mailer | null;
  /** הכתובת הציבורית של המערכת, לקישורים האישיים של הלקוחות */
  clientBaseUrl?: string | null;
  /** מגבלות הקצב של סוכן האפיון ואזור הלקוח, לשינוי בבדיקות */
  specRateLimits?: SpecRateLimits;
  /** ספריית סרטונים. בלי runtime המודול לא נטען (למשל בבדיקות הישנות). */
  media?: MediaRuntime;
}
type User = { id: string; role: 'EMPLOYEE' | 'MANAGER'; name: string };

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'תאריך לא תקין');
const monthStr = z.string().regex(/^\d{4}-\d{2}$/, 'חודש לא תקין');
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'שעה לא תקינה');
const SPEC_MAX = 100_000;
/** הערכת זמן למשימה, בדקות: עד 100 שעות */
const estimateMin = z.number().int('הערכת הזמן צריכה להיות במספר שלם של דקות').min(1, 'הערכת זמן חייבת להיות חיובית').max(6000, 'הערכת זמן עד 100 שעות');
const round2 = (n: number) => Math.round(n * 100) / 100;
const hhmmFmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Jerusalem' });
const timeHHMM = (iso: string) => hhmmFmt.format(new Date(iso));
/** משימה עם שם האחראי ושם היוצר, כדי שגם עובד (שאין לו גישה לרשימת העובדים) יראה מי לקח ומי העלה */
const TASK_SELECT = `SELECT t.*, a.name assignee_name, c.name creator_name, p.name project_name, par.title parent_title,
  (SELECT COUNT(*) FROM tasks s WHERE s.parent_id=t.id AND (s.archived_at IS NULL OR s.status='DONE')) sub_total,
  (SELECT COUNT(*) FROM tasks s WHERE s.parent_id=t.id AND s.status='DONE') sub_done FROM tasks t
  LEFT JOIN employees a ON a.id=t.assignee_id LEFT JOIN employees c ON c.id=t.created_by_id
  LEFT JOIN projects p ON p.id=t.project_id LEFT JOIN tasks par ON par.id=t.parent_id`;

export function publicEmployee(e: Row) {
  return {
    id: e.id, name: e.name, email: e.email, role: e.role, jobTitle: e.job_title, payType: e.pay_type,
    rate: e.rate_agorot / 100, vacationDays: e.vacation_days, sickDays: e.sick_days, active: !!e.active,
  };
}

export function createApp(cfg: AppConfig) {
  const { db } = cfg;
  const secureCookies = cfg.secureCookies ?? !!cfg.production;
  const app = express();
  app.disable('x-powered-by');
  // מאחורי הפרוקסי של Render (ושירותים דומים) כדי ש-req.ip ו-rate-limit יזהו כל משתמש בנפרד
  if (cfg.production) app.set('trust proxy', 1);
  // 400kb: אפיון פרויקט של עד 100,000 תווים בעברית (2 בתים לתו)
  app.use(express.json({ limit: '400kb' }));
  app.use(cookieParser());

  const audit = (actor: string, entity: string, entityId: string, action: string, before?: unknown, after?: unknown) =>
    db.run('INSERT INTO audit_log(id,actor_id,entity,entity_id,action,before,after,created_at) VALUES(?,?,?,?,?,?,?,?)', [
      newId(), actor, entity, entityId, action,
      before === undefined ? null : JSON.stringify(before),
      after === undefined ? null : JSON.stringify(after),
      new Date().toISOString(),
    ]);

  const emitPresence = (employeeId: string) => {
    const emp = db.get('SELECT name FROM employees WHERE id=?', [employeeId]);
    cfg.io?.to('team').emit('presence:update', { employeeId, name: emp?.name, state: stateOf(db, employeeId), at: new Date().toISOString() });
  };

  // ---------- אימות והרשאות ----------
  const auth = (req: Request, res: Response, next: NextFunction) => {
    // כלי חיצוני עם מפתח גישה. בקשה עם Authorization לעולם לא נופלת בחזרה לעוגייה.
    if (req.headers.authorization !== undefined) return tokenAuth(req, res, next);
    try {
      const p = jwt.verify(req.cookies?.token ?? '', cfg.jwtSecret) as { sub: string };
      const e = db.get('SELECT id,role,name,active FROM employees WHERE id=?', [p.sub]);
      if (!e || !e.active) throw new Error('inactive');
      res.locals.user = { id: e.id, role: e.role, name: e.name } as User;
      next();
    } catch {
      next(new HttpError(401, 'יש להתחבר למערכת.'));
    }
  };
  const tokenAuth = (req: Request, res: Response, next: NextFunction) => {
    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    const found = token ? findToken(db, token) : undefined;
    const e = found && db.get('SELECT id,role,name,active FROM employees WHERE id=?', [found.employeeId]);
    if (!found || !e?.active) return next(new HttpError(401, 'מפתח הגישה לא תקין או שבוטל.'));
    if (!tokenMayAccess(req.method, req.path)) return next(new HttpError(403, 'הפעולה הזו לא זמינה דרך מפתח גישה.'));
    res.locals.user = { id: e.id, role: e.role, name: e.name } as User;
    // כל כתיבה דרך מפתח נרשמת ביומן, כדי שאפשר יהיה להבחין בין מה שעשה העובד לבין מה שעשה הכלי בשמו
    if (req.method !== 'GET') {
      const action = `${req.method} ${req.path}`;
      res.on('finish', () => { if (res.statusCode < 400) audit(e.id, 'access_token', found.id, action); });
    }
    next();
  };
  const manager = (_req: Request, res: Response, next: NextFunction) =>
    res.locals.user.role === 'MANAGER' ? next() : next(new HttpError(403, 'אין לך הרשאה לפעולה זו.'));
  const me = (res: Response) => res.locals.user as User;
  /** עובד רגיל מוגבל לעצמו; מנהל יכול לבחור עובד */
  const targetEmployee = (res: Response, requested?: string) => (me(res).role === 'MANAGER' && requested ? requested : me(res).id);
  const isLocked = (day: string) => !!db.get('SELECT 1 x FROM payroll_periods WHERE month=? AND locked_at IS NOT NULL', [monthOf(day)]);

  const api = express.Router();

  api.post(
    '/auth/login',
    rateLimit({
      windowMs: 60_000, limit: cfg.loginRateLimit ?? 10, standardHeaders: true, legacyHeaders: false,
      message: { error: 'יותר מדי ניסיונות כניסה. נסה שוב בעוד דקה.' },
    }),
    (req, res) => {
      const b = z.object({ email: z.string().email('כתובת אימייל לא תקינה'), password: z.string().min(1, 'חסרה סיסמה') }).parse(req.body);
      const e = db.get('SELECT * FROM employees WHERE email=?', [b.email.toLowerCase()]);
      if (!e || !e.active || !bcrypt.compareSync(b.password, e.password_hash)) throw new HttpError(401, 'אימייל או סיסמה שגויים.');
      const token = jwt.sign({ sub: e.id }, cfg.jwtSecret, { expiresIn: '12h' });
      res.cookie('token', token, { httpOnly: true, sameSite: 'lax', secure: secureCookies, maxAge: 12 * 3600_000 });
      res.json(publicEmployee(e));
    },
  );
  // דף שיתוף ללקוח חיצוני: ציבורי, לפני האימות. כבוי כל עוד MEDIA_SHARING_ENABLED לא הופעל.
  if (cfg.media) api.use('/share', createShareRouter(cfg.media, cfg.jwtSecret, secureCookies));
  api.post('/auth/logout', (_req, res) => {
    res.clearCookie('token');
    res.json({ ok: true });
  });

  // סוכן האפיון. אזור הלקוח מותקן לפני האימות של העובדים: יש לו עוגייה משלו, והוא לא ממשיך לשום נתיב אחר.
  const uploadDir = resolveUploadDir(cfg.uploadDir);
  const specAgent = createSpecAgent({
    db, io: () => cfg.io, audit, uploadDir, jwtSecret: cfg.jwtSecret, production: secureCookies, clientBaseUrl: cfg.clientBaseUrl === undefined ? 'http://localhost:3000' : cfg.clientBaseUrl,
    agent: () => cfg.specAgent, mailer: () => cfg.mailer, limits: cfg.specRateLimits ?? {},
  });
  api.use('/client', specAgent.clientRouter);

  api.use(auth);

  api.get('/me', (_req, res) => {
    const e = db.get('SELECT * FROM employees WHERE id=?', [me(res).id])!;
    res.json({ ...publicEmployee(e), clock: clockState(me(res).id), videoPerms: cfg.media ? videoPermsForMe(e) : [] });
  });
  api.use('/access-tokens', createAccessTokensRouter(db, audit));
  const media = cfg.media ? createMediaRouter(cfg.media, audit) : null;
  if (media) api.use('/media', media.router);

  // ---------- חישובי עזר ----------
  /** סך שניות נטו לכל יום מקומי בטווח */
  function shiftsByDay(employeeId: string, from: string, to: string, now = new Date()) {
    const rows = db.all('SELECT * FROM shifts WHERE employee_id=? AND start_at>=? AND start_at<? ORDER BY start_at', [
      employeeId, addDays(from, -1) + 'T00:00:00Z', addDays(to, 2) + 'T00:00:00Z',
    ]);
    const m = new Map<string, number>();
    for (const s of rows) {
      const d = localDay(s.start_at);
      if (d < from || d > to) continue;
      m.set(d, (m.get(d) ?? 0) + shiftTotals(db, s, now).netSec);
    }
    return m;
  }
  const isWorkday = (d: string, hebrew: boolean) => dayOfWeek(d) <= 5 && !dayInfo(d, hebrew).blocked; // א׳–ו׳ ללא חגים
  const workdaysBetween = (from: string, to: string, hebrew: boolean) => {
    let n = 0;
    for (let d = from; d <= to; d = addDays(d, 1)) if (isWorkday(d, hebrew)) n++;
    return n;
  };
  function approvedLeaveDaySet(employeeId: string, from: string, to: string) {
    const set = getSettings(db);
    const out = new Set<string>();
    const rows = db.all(
      `SELECT * FROM requests WHERE employee_id=? AND status='APPROVED' AND type IN ('VACATION','SICK') AND to_date>=? AND from_date<=?`,
      [employeeId, from, to],
    );
    for (const r of rows)
      for (let d = r.from_date; d <= r.to_date; d = addDays(d, 1))
        if (d >= from && d <= to && isWorkday(d, set.hebrewCalendar)) out.add(d);
    return out;
  }
  function lateCount(employeeId: string, from: string, to: string) {
    const set = getSettings(db);
    const [h, m] = set.workdayStart.split(':').map(Number);
    const limit = h * 60 + m + set.lateThresholdMin;
    const first = new Map<string, string>();
    const rows = db.all('SELECT start_at FROM shifts WHERE employee_id=? AND start_at>=? AND start_at<? ORDER BY start_at', [
      employeeId, addDays(from, -1) + 'T00:00:00Z', addDays(to, 2) + 'T00:00:00Z',
    ]);
    for (const s of rows) {
      const d = localDay(s.start_at);
      if (d >= from && d <= to && !first.has(d)) first.set(d, s.start_at);
    }
    return [...first.values()].filter(iso => localMinutes(iso) > limit).length;
  }

  // ---------- שעון ----------
  const clockState = (employeeId: string) => {
    const now = new Date();
    const sh = openShift(db, employeeId);
    const today = localDay(now);
    const todayShifts = db
      .all('SELECT * FROM shifts WHERE employee_id=? AND start_at>=? ORDER BY start_at', [employeeId, addDays(today, -1) + 'T00:00:00Z'])
      .filter(s => localDay(s.start_at) === today);
    let net = 0, brk = 0;
    for (const s of todayShifts) {
      const t = shiftTotals(db, s, now);
      net += t.netSec;
      brk += t.breakSec;
    }
    const set = getSettings(db);
    const wk = weekStart(today);
    const weekSec = [...shiftsByDay(employeeId, wk, addDays(wk, 6), now).values()].reduce((a, b) => a + b, 0);
    return {
      state: stateOf(db, employeeId), shiftStartedAt: sh?.start_at ?? null, serverNow: now.toISOString(),
      taskTimers: runningTimers(db, employeeId, now), // לשאלה "מה לעשות עם שעוני המשימות" ביציאה להפסקה או בסיום יום
      todayNetSec: net, todayBreakSec: brk, weekNetSec: weekSec, weeklyTargetSec: set.weeklyTargetHours * 3600,
      todayShifts: todayShifts.map(s => ({
        id: s.id, startAt: s.start_at, endAt: s.end_at, needsFix: !!s.needs_fix,
        breaks: db.all('SELECT start_at startAt, end_at endAt FROM breaks WHERE shift_id=? ORDER BY start_at', [s.id]),
      })),
    };
  };
  api.get('/clock/state', (_req, res) => res.json(clockState(me(res).id)));
  api.post('/clock/:action', (req, res) => {
    const action = z.enum(['in', 'break', 'resume', 'out'], { message: 'פעולה לא מוכרת.' }).parse(req.params.action) as ClockAction;
    const body = z.object({
      location: z.enum(['OFFICE', 'HOME']).optional(),
      startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'שעת כניסה לא תקינה.').optional(),
      endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'שעת חזרה לא תקינה.').optional(),
    }).parse(req.body ?? {});
    const nowDate = new Date();
    if (action === 'in' && isLocked(localDay(nowDate))) throw new HttpError(409, 'התקופה נעולה לעריכה.');
    // כניסה ראשונה ביום: אפשר לדווח ידנית על שעת הכניסה האמיתית (כשהמערכת לא הייתה זמינה)
    let startAt = nowDate;
    if (action === 'in' && body.startTime) {
      const today = localDay(nowDate);
      const hadShiftToday = db
        .all('SELECT start_at FROM shifts WHERE employee_id=? AND start_at>=?', [me(res).id, addDays(today, -1) + 'T00:00:00Z'])
        .some(s => localDay(s.start_at) === today);
      if (hadShiftToday) throw new HttpError(409, 'אפשר לעדכן שעת כניסה ידנית רק בהפעלה הראשונה של היום.');
      startAt = localToUtc(today, body.startTime);
      if (startAt.getTime() > nowDate.getTime()) throw new HttpError(400, 'שעת הכניסה לא יכולה להיות בעתיד.');
    }
    // חזרה מהפסקה: אפשר לדווח ידנית מתי באמת חזרו (למי ששכח ללחוץ ונזכר מאוחר)
    let manualResume: { breakId: string; breakStart: string } | null = null;
    if (action === 'resume' && body.endTime) {
      const sh = openShift(db, me(res).id);
      const br = sh ? db.get('SELECT * FROM breaks WHERE shift_id=? AND end_at IS NULL', [sh.id]) : undefined;
      if (br) {
        startAt = localToUtc(localDay(nowDate), body.endTime);
        if (startAt.getTime() > nowDate.getTime()) throw new HttpError(400, 'שעת החזרה לא יכולה להיות בעתיד.');
        if (startAt.getTime() < Date.parse(br.start_at)) throw new HttpError(400, 'שעת החזרה לא יכולה להיות לפני תחילת ההפסקה.');
        manualResume = { breakId: br.id, breakStart: br.start_at };
      }
    }
    applyAction(db, me(res).id, action, startAt, body.location);
    if (manualResume) {
      audit(me(res).id, 'break', manualResume.breakId, 'manual-resume', { clickedAt: nowDate.toISOString() }, { endAt: startAt.toISOString() });
    } else if (startAt !== nowDate) {
      const sh = openShift(db, me(res).id)!;
      audit(me(res).id, 'shift', sh.id, 'manual-start', { clickedAt: nowDate.toISOString() }, { startAt: startAt.toISOString() });
    }
    emitPresence(me(res).id);
    res.json(clockState(me(res).id));
  });

  // ---------- נוכחות ----------
  const rangeQ = z.object({ employeeId: z.string().optional(), from: isoDate, to: isoDate });

  api.get('/attendance', (req, res) => {
    const q = rangeQ.parse(req.query);
    const emp = targetEmployee(res, q.employeeId);
    const rows = db
      .all('SELECT * FROM shifts WHERE employee_id=? AND start_at>=? AND start_at<? ORDER BY start_at', [
        emp, addDays(q.from, -1) + 'T00:00:00Z', addDays(q.to, 2) + 'T00:00:00Z',
      ])
      .filter(s => localDay(s.start_at) >= q.from && localDay(s.start_at) <= q.to);
    res.json(
      rows.map(s => {
        const t = shiftTotals(db, s);
        return {
          id: s.id, day: localDay(s.start_at), startAt: s.start_at, endAt: s.end_at, netSec: t.netSec, breakSec: t.breakSec,
          autoClosed: !!s.auto_closed, needsFix: !!s.needs_fix, location: s.location,
          breaks: t.breaks.map(b => ({ startAt: b.start_at, endAt: b.end_at })),
        };
      }),
    );
  });

  // ---------- רישומי נוכחות לכל העובדים (מנהלים) ----------
  // שורה לכל משמרת, ולימי עבודה בלי משמרת: "לא הגיע/ה" או "בחופשה/מחלה". הסטטוס מחושב מהנתונים, לא נשמר.
  type LogStatus = 'WORKING' | 'ON_BREAK' | 'DONE' | 'AUTO_CLOSED' | 'NEEDS_FIX' | 'ABSENT' | 'LEAVE';
  const LOG_STATUS_HE: Record<LogStatus, string> = {
    WORKING: 'בעבודה', ON_BREAK: 'בהפסקה', DONE: 'הסתיים', AUTO_CLOSED: 'נסגר אוטומטית', NEEDS_FIX: 'דורש תיקון', ABSENT: 'לא הגיע/ה', LEAVE: 'חופשה / מחלה',
  };
  const logQ = z
    .object({
      from: isoDate, to: isoDate, employeeId: z.string().optional(),
      status: z.enum(['ALL', 'WORKING', 'ON_BREAK', 'DONE', 'AUTO_CLOSED', 'NEEDS_FIX', 'ABSENT', 'LEAVE', 'LATE']).default('ALL'),
      format: z.enum(['json', 'xlsx']).default('json'),
    })
    .refine(q => q.from <= q.to, 'טווח התאריכים אינו תקין.')
    .refine(q => q.to <= addDays(q.from, 92), 'אפשר להציג עד 93 ימים בבת אחת.');
  function attendanceLog(q: { from: string; to: string; employeeId?: string }) {
    const now = new Date();
    const today = localDay(now);
    const set = getSettings(db);
    const [wh, wm] = set.workdayStart.split(':').map(Number);
    const lateLimit = wh * 60 + wm + set.lateThresholdMin;
    const emps = db.all(`SELECT id,name,job_title,active FROM employees ${q.employeeId ? 'WHERE id=?' : ''} ORDER BY name`, q.employeeId ? [q.employeeId] : []);
    const rows: {
      id: string; employeeId: string; name: string; jobTitle: string | null; day: string; startAt: string | null; endAt: string | null;
      breakSec: number; netSec: number; breaks: number; status: LogStatus; late: boolean; location: string | null; open: boolean;
    }[] = [];
    // ימים שבהם אף אחד בחברה לא נכנס (שישי, חג, משרד סגור) לא נחשבים יום היעדרות לכולם. היום תמיד נבדק.
    const activeDays = new Set(
      db.all('SELECT start_at FROM shifts WHERE start_at>=? AND start_at<?', [addDays(q.from, -1) + 'T00:00:00Z', addDays(q.to, 2) + 'T00:00:00Z']).map(s => localDay(s.start_at)),
    );
    activeDays.add(today);
    for (const e of emps) {
      const shifts = db
        .all('SELECT * FROM shifts WHERE employee_id=? AND start_at>=? AND start_at<? ORDER BY start_at', [e.id, addDays(q.from, -1) + 'T00:00:00Z', addDays(q.to, 2) + 'T00:00:00Z'])
        .filter(s => localDay(s.start_at) >= q.from && localDay(s.start_at) <= q.to);
      const days = new Set<string>();
      for (const s of shifts) {
        const day = localDay(s.start_at);
        const firstOfDay = !days.has(day);
        days.add(day);
        const t = shiftTotals(db, s, now);
        const openBr = !s.end_at && t.breaks.some(b => !b.end_at);
        const status: LogStatus = !s.end_at ? (openBr ? 'ON_BREAK' : 'WORKING') : s.needs_fix ? 'NEEDS_FIX' : s.auto_closed ? 'AUTO_CLOSED' : 'DONE';
        rows.push({
          id: s.id, employeeId: e.id, name: e.name, jobTitle: e.job_title ?? null, day, startAt: s.start_at, endAt: s.end_at ?? null,
          breakSec: t.breakSec, netSec: t.netSec, breaks: t.breaks.length, status, late: firstOfDay && localMinutes(s.start_at) > lateLimit,
          location: s.location ?? null, open: !s.end_at,
        });
      }
      // ימי עבודה עד היום בלי שום משמרת (רק לעובדים פעילים)
      if (!e.active) continue;
      const leave = approvedLeaveDaySet(e.id, q.from, q.to);
      for (let d = q.from; d <= q.to && d <= today; d = addDays(d, 1)) {
        if (days.has(d) || !isWorkday(d, set.hebrewCalendar) || !activeDays.has(d)) continue;
        rows.push({
          id: `${e.id}:${d}`, employeeId: e.id, name: e.name, jobTitle: e.job_title ?? null, day: d, startAt: null, endAt: null,
          breakSec: 0, netSec: 0, breaks: 0, status: leave.has(d) ? 'LEAVE' : 'ABSENT', late: false, location: null, open: false,
        });
      }
    }
    // החדש ביותר למעלה; בתוך יום — לפי שעת כניסה, ומי שלא הגיע בסוף
    rows.sort((a, b) => {
      if (a.day !== b.day) return a.day < b.day ? 1 : -1;
      if (!a.startAt !== !b.startAt) return a.startAt ? -1 : 1; // מי שלא הגיע בסוף היום
      if (a.startAt && b.startAt && a.startAt !== b.startAt) return a.startAt < b.startAt ? -1 : 1;
      return a.name.localeCompare(b.name, 'he');
    });
    return { rows, today };
  }
  api.get('/attendance/log', manager, async (req, res) => {
    const q = logQ.parse(req.query);
    const { rows: all, today } = attendanceLog(q);
    const rows = q.status === 'ALL' ? all : q.status === 'LATE' ? all.filter(r => r.late) : all.filter(r => r.status === q.status);
    const todayRows = all.filter(r => r.day === today);
    const summary = {
      arrivedToday: new Set(todayRows.filter(r => r.startAt).map(r => r.employeeId)).size,
      working: all.filter(r => r.status === 'WORKING').length,
      onBreak: all.filter(r => r.status === 'ON_BREAK').length,
      absentToday: todayRows.filter(r => r.status === 'ABSENT').length,
      late: all.filter(r => r.late).length,
      needsFix: all.filter(r => r.status === 'NEEDS_FIX').length,
      netSec: all.reduce((a, r) => a + r.netSec, 0),
      includesToday: q.from <= today && today <= q.to,
    };
    if (q.format === 'xlsx') {
      const t = (iso: string | null) => (iso ? timeHHMM(iso) : '');
      return sendXlsx(
        res, `attendance-log-${q.from}_${q.to}`,
        ['תאריך', 'עובד/ת', 'תפקיד', 'כניסה', 'יציאה', 'הפסקות (דק׳)', 'שעות נטו', 'סטטוס', 'איחור', 'מיקום'],
        rows.map(r => [r.day, r.name, r.jobTitle ?? '', t(r.startAt), r.open ? '' : t(r.endAt), Math.round(r.breakSec / 60), round2(r.netSec / 3600), LOG_STATUS_HE[r.status], r.late ? 'כן' : '', r.location ?? '']),
      );
    }
    res.json({ summary, rows });
  });

  const bucket = (hours: number, absent: boolean) =>
    absent ? 'absent' : hours >= 9 ? 'h9plus' : hours >= 7 ? 'h7_9' : hours >= 4 ? 'h4_7' : 'h0_4';

  api.get('/attendance/calendar', (req, res) => {
    const q = z.object({ employeeId: z.string().optional(), month: monthStr }).parse(req.query);
    const emp = targetEmployee(res, q.employeeId);
    const set = getSettings(db);
    const { from, to } = monthRange(q.month);
    const byDay = shiftsByDay(emp, from, to);
    const leave = approvedLeaveDaySet(emp, from, to);
    const today = localDay(new Date());
    const days = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const info = dayInfo(d, set.hebrewCalendar);
      const hours = (byDay.get(d) ?? 0) / 3600;
      const absent = !info.blocked && dayOfWeek(d) <= 4 && d < today && hours === 0 && !leave.has(d);
      days.push({ day: d, hours: round2(hours), bucket: bucket(hours, absent), leave: leave.has(d), ...info });
    }
    res.json({ month: q.month, days });
  });

  // ---------- דשבורדים ----------
  api.get('/dashboard/me', (_req, res) => {
    const id = me(res).id;
    const today = localDay(new Date());
    const wk = weekStart(today), prev = addDays(wk, -7);
    const sumSec = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
    const thisWeek = shiftsByDay(id, wk, addDays(wk, 6));
    const lastWeek = shiftsByDay(id, prev, addDays(prev, 6));
    const { from, to } = monthRange(monthOf(today));
    const month = shiftsByDay(id, from, to);
    const workedDays = [...month.values()].filter(v => v > 0).length;
    const byDay = [];
    for (let i = 0; i < 7; i++) {
      const d = addDays(wk, i);
      byDay.push({ day: d, hours: round2((thisWeek.get(d) ?? 0) / 3600) });
    }
    res.json({
      weekHours: round2(sumSec(thisWeek) / 3600), lastWeekHours: round2(sumSec(lastWeek) / 3600), monthHours: round2(sumSec(month) / 3600),
      avgDailyHours: workedDays ? round2(sumSec(month) / 3600 / workedDays) : 0, lateCount: lateCount(id, from, to),
      weeklyTargetHours: getSettings(db).weeklyTargetHours, byDay,
      openTasks: db
        .all(`${TASK_SELECT} WHERE ${MINE} AND t.status<>'DONE' ORDER BY t.pinned DESC, t.priority DESC, t.due_date`, [id, id])
        .filter(onBoard)
        .map(t => taskOut(t)),
      unclaimedTasks: db.all(`SELECT * FROM tasks WHERE assignee_id IS NULL AND status<>'DONE'`).filter(onBoard).length,
    });
  });

  api.get('/dashboard/team', manager, (req, res) => {
    const q = z
      .object({
        status: z.enum(['ALL', 'WORKING', 'ON_BREAK', 'OFF']).default('ALL'),
        sort: z.enum(['name', 'hours', 'late', 'role']).default('name'),
      })
      .parse(req.query);
    const today = localDay(new Date());
    const { from, to } = monthRange(monthOf(today));
    let rows = db.all('SELECT * FROM employees WHERE active=1').map(e => ({
      id: e.id, name: e.name as string, jobTitle: e.job_title as string | null, state: stateOf(db, e.id),
      todayHours: round2((shiftsByDay(e.id, today, today).get(today) ?? 0) / 3600), lateCount: lateCount(e.id, from, to),
    }));
    const counts = { WORKING: 0, ON_BREAK: 0, OFF: 0 };
    rows.forEach(r => counts[r.state]++);
    if (q.status !== 'ALL') rows = rows.filter(r => r.state === q.status);
    const cmp: Record<string, (a: (typeof rows)[0], b: (typeof rows)[0]) => number> = {
      name: (a, b) => a.name.localeCompare(b.name, 'he'),
      hours: (a, b) => b.todayHours - a.todayHours,
      late: (a, b) => b.lateCount - a.lateCount,
      role: (a, b) => (a.jobTitle ?? '').localeCompare(b.jobTitle ?? '', 'he'),
    };
    rows.sort(cmp[q.sort]);
    const pending = db.get(`SELECT COUNT(*) n FROM requests WHERE status='PENDING'`)!.n;
    res.json({ counts, pendingRequests: pending, employees: rows });
  });

  // ---------- משימות ----------
  // משימה בלי אחראי (assignee_id ריק) היא "פתוחה לכולם": כל עובד רואה אותה ויכול לקחת אותה לאחריותו.
  /** המשימות שמשימה תלויה בהן, לפי סדר יצירתן */
  const depsOf = (taskId: string) =>
    db.all('SELECT d.* FROM task_dependencies x JOIN tasks d ON d.id=x.depends_on_id WHERE x.task_id=? ORDER BY d.seq', [taskId]);
  const setDeps = (taskId: string, ids: string[]) => {
    db.run('DELETE FROM task_dependencies WHERE task_id=?', [taskId]);
    for (const d of ids) db.run('INSERT INTO task_dependencies(task_id,depends_on_id) VALUES(?,?)', [taskId, d]);
  };
  /**
   * תלות בין משימות: מחזיר את כל המשימות שעוד מחכים להן, או null אם אפשר לעבוד (כולן הושלמו).
   * מחושב תמיד לפי המצב הנוכחי ולא נשמר, כך שאין דגל שיכול לצאת מסנכרון.
   * משימה שכבר התחילו (לא "לביצוע") לא נעלמת גם אם המשימה הקודמת נפתחה מחדש. תת־משימה ממתינה יחד עם משימת־האב שלה.
   */
  function blockersOf(t: Row, deps: Row[] = depsOf(t.id)): Row[] | null {
    if (t.status !== 'TODO') return null;
    // משימה שהועברה לארכיון כבר לא תושלם, ולכן לא מחכים לה
    const unfinished = deps.filter(d => d.status !== 'DONE' && !d.archived_at);
    if (unfinished.length) return unfinished;
    const parent = t.parent_id ? db.get('SELECT * FROM tasks WHERE id=?', [t.parent_id]) : undefined;
    return parent && !parent.archived_at ? blockersOf(parent) : null;
  }
  /** המשימה בלוח עכשיו: לא ממתינה, לא בארכיון, לא הוסתרה, והגיע תאריך ההצגה שלה */
  const onBoard = (t: Row) =>
    !t.archived_at && !t.hidden && !(t.show_from && t.status !== 'DONE' && t.show_from > localDay(new Date())) && !blockersOf(t);
  /** תנאי SQL: העובד הוא אחד האחראים (שני פרמטרים, מזהה העובד בשניהם) */
  const MINE = '(t.assignee_id=? OR t.id IN (SELECT task_id FROM task_assignees WHERE employee_id=?))';
  const taskCode = (seq: unknown) => (seq ? `RT-${seq}` : null);
  type TaskExtras = { assignees: { id: string; name: string }[]; checks: { id: string; title: string; done: boolean }[]; comments: number; files: number; unread: number };
  /** פרטים מטבלאות נוספות לכמה משימות בבת אחת, כדי שרשימה ארוכה לא תריץ שאילתות לכל משימה בנפרד */
  function extrasOf(rows: Row[], userId = ''): Map<string, TaskExtras> {
    const m = new Map<string, TaskExtras>(rows.map(t => [t.id, { assignees: t.assignee_id ? [{ id: t.assignee_id, name: t.assignee_name }] : [], checks: [], comments: 0, files: 0, unread: 0 }]));
    const ids = rows.map(t => t.id);
    const each = (sql: string, params: unknown[], fn: (x: TaskExtras, r: Row) => void) => {
      for (let i = 0; i < ids.length; i += 500) {
        const part = ids.slice(i, i + 500);
        db.all(sql.replace('$IDS', part.map(() => '?').join(',')), [...params, ...part]).forEach(r => fn(m.get(r.task_id)!, r));
      }
    };
    each('SELECT x.task_id, e.id, e.name FROM task_assignees x JOIN employees e ON e.id=x.employee_id WHERE x.task_id IN ($IDS) ORDER BY x.position', [],
      (x, r) => x.assignees.push({ id: r.id, name: r.name }));
    each('SELECT * FROM task_checks WHERE task_id IN ($IDS) ORDER BY created_at, rowid', [], (x, r) => x.checks.push({ id: r.id, title: r.title, done: !!r.done }));
    each('SELECT task_id, COUNT(*) n FROM attachments WHERE comment_id IS NOT NULL AND task_id IN ($IDS) GROUP BY task_id', [], (x, r) => { x.files = r.n; });
    // "לא נקרא" רק למי שמעורב: אחראי, מי שפתח את המשימה, מי שכתב בה ומי ששאלו אותו
    const involved = new Set(rows.filter(t => t.created_by_id === userId || m.get(t.id)!.assignees.some(a => a.id === userId)).map(t => t.id));
    each(`SELECT c.task_id, COUNT(*) n, SUM(c.author_id=? OR c.to_id=?) mine,
        SUM(c.author_id<>? AND c.created_at > COALESCE((SELECT read_at FROM task_reads r WHERE r.task_id=c.task_id AND r.employee_id=?), '')) fresh
      FROM task_comments c WHERE c.task_id IN ($IDS) GROUP BY c.task_id`, [userId, userId, userId, userId],
      (x, r) => { x.comments = r.n; x.unread = userId && (r.mine || involved.has(r.task_id)) ? r.fresh : 0; });
    return m;
  }
  function taskOut(t: Row, x: TaskExtras = extrasOf([t]).get(t.id)!) {
    const deps = depsOf(t.id);
    const blockers = blockersOf(t, deps);
    const overdue = !!t.due_date && t.status !== 'DONE' && t.due_date < localDay(new Date());
    return {
      id: t.id, code: t.seq ? `RT-${t.seq}` : null, title: t.title, description: t.description, status: t.status, priority: t.priority, pinned: !!t.pinned,
      dueDate: t.due_date, assigneeId: t.assignee_id, assigneeName: t.assignee_name ?? null, assignees: x.assignees, open: !t.assignee_id,
      color: t.color ?? null, showFrom: t.show_from ?? null, hidden: !!t.hidden, archived: !!t.archived_at, doneAt: t.done_at ?? null, source: t.source ?? null,
      checks: x.checks, commentCount: x.comments, fileCount: x.files, unread: x.unread,
      claimedAt: t.claimed_at, createdById: t.created_by_id, createdByName: t.creator_name ?? null, createdAt: t.created_at, overdue,
      doneNote: t.done_note ?? null,
      projectId: t.project_id ?? null, projectName: t.project_name ?? null, parentId: t.parent_id ?? null, parentTitle: t.parent_title ?? null,
      subtasks: t.sub_total ? { total: t.sub_total as number, done: t.sub_done as number } : null,
      estimateMin: t.estimate_min ?? null,
      dependsOn: deps.map(d => ({ id: d.id as string, code: taskCode(d.seq), title: d.title as string, done: d.status === 'DONE', archived: !!d.archived_at })),
      waitingFor: blockers?.map(d => ({ id: d.id as string, code: taskCode(d.seq), title: d.title as string })) ?? null,
    };
  }
  const getTask = (id: string) => db.get(`${TASK_SELECT} WHERE t.id=?`, [id]);
  /** משימות עם זמן מצטבר ומצב השעון של המשתמש המחובר */
  const withTime = (rows: Row[], userId: string) => {
    const sum = taskTimeSummary(db, rows.map(r => r.id), userId);
    const extras = extrasOf(rows, userId);
    return rows.map(r => ({ ...taskOut(r, extras.get(r.id)), ...sum.get(r.id)! }));
  };
  const taskFor = (id: string, res: Response) => withTime([getTask(id)!], me(res).id)[0];
  /** עדכון לכל הצוות: משימה נפתחה, נלקחה או הוחזרה ללוח */
  const emitTask = (event: 'task:open' | 'task:claimed', out: { id: string; waitingFor: unknown }) =>
    // משימה ממתינה מוסתרת: שולחים רק מזהה, כדי שהמסכים יתרעננו בלי לחשוף את תוכנה
    out.waitingFor ? cfg.io?.to('all').emit('task:claimed', { id: out.id }) : cfg.io?.to('all').emit(event, out);

  /** משהו במשימה השתנה: המסכים הפתוחים מתרעננים. נשלח רק מזהה, וכל אחד טוען לפי ההרשאות שלו. */
  const touched = (id: string) => cfg.io?.to('all').emit('task:changed', { id });
  const checkTitle = z.string().trim().min(1, 'הסעיף ריק').max(200, 'סעיף יכול להיות עד 200 תווים');
  const MAX_CHECKS = 100;

  const taskBody = z.object({
    title: z.string().trim().min(1, 'חסרה כותרת').max(200),
    description: z.string().max(2000).nullable().optional(),
    status: z.enum(['TODO', 'DOING', 'DONE']).optional(),
    priority: z.number().int().min(1).max(4).optional(), // 4 = דחוף
    dueDate: isoDate.nullable().optional(),
    assigneeId: z.string().nullable().optional(), // מנהל בלבד; null = פתוחה לכולם
    assigneeIds: z.array(z.string()).max(30).transform(a => [...new Set(a)]).optional(), // מנהל בלבד; כמה אחראים, הראשון הוא הראשי
    open: z.boolean().optional(), // כל עובד יכול ליצור משימה פתוחה לכולם
    projectId: z.string().nullable().optional(),
    doneNote: z.string().trim().max(2000).nullable().optional(), // "מה בוצע": תקציר אופציונלי בסיום משימה
    estimateMin: estimateMin.nullable().optional(),
    dependsOnIds: z.array(z.string()).max(20, 'משימה יכולה להיות תלויה בעד 20 משימות').transform(a => [...new Set(a)]).optional(), // המשימה תופיע לעובדים רק כשכולן יושלמו
    color: z.enum(TASK_COLORS).nullable().optional(),
    showFrom: isoDate.nullable().optional(),
    hidden: z.boolean().optional(),
    source: z.string().trim().max(600).nullable().optional(), // הודעת הצ'אט שממנה נפתחה
    checks: z.array(checkTitle).max(MAX_CHECKS).optional(), // ביצירה בלבד; אחר כך מנהלים כל סעיף בנפרד
  });
  const activeEmployees = (ids: string[]) => {
    for (const id of ids) if (!db.get('SELECT 1 x FROM employees WHERE id=? AND active=1', [id])) throw new HttpError(400, 'העובד לא נמצא.');
  };
  /** בודק שאפשר לקבוע תלות: המשימה קיימת וגלויה למשתמש, ואין מעגל שבו משימות מחכות זו לזו לנצח */
  const checkDependency = (depId: string, u: User, taskId?: string) => {
    const dep = db.get('SELECT * FROM tasks WHERE id=?', [depId]);
    if (!dep || !canSeeTask(dep, u)) throw new HttpError(400, 'המשימה שבחרתם כתנאי לא נמצאה.');
    if (!taskId) return;
    if (depId === taskId) throw new HttpError(400, 'משימה לא יכולה להיות תלויה בעצמה.');
    for (let p = db.get('SELECT * FROM tasks WHERE id=?', [taskId])?.parent_id; p; p = db.get('SELECT * FROM tasks WHERE id=?', [p])?.parent_id)
      if (p === depId) throw new HttpError(400, 'תת־משימה לא יכולה להיות תלויה במשימת־האב שלה.');
    const seen = new Set<string>();
    const walk = (id: string | null) => {
      if (!id || seen.has(id)) return;
      if (id === taskId) throw new HttpError(400, 'אי אפשר ליצור תלות מעגלית: המשימה שבחרתם כבר מחכה למשימה הזו.');
      seen.add(id);
      depsOf(id).forEach(d => walk(d.id));
      walk(db.get('SELECT parent_id FROM tasks WHERE id=?', [id])?.parent_id ?? null);
    };
    walk(depId);
  };
  /** מזהי כל המשימות שממתינות כרגע */
  const waitingIds = () => new Set<string>(
    db.all(`SELECT * FROM tasks WHERE status='TODO' AND (parent_id IS NOT NULL OR id IN (SELECT task_id FROM task_dependencies))`).filter(t => blockersOf(t)).map(t => t.id));
  /** אחרי שינוי: משימות ששוחררו מופיעות אצל העובדים עם התראה; משימות שחזרו להמתין נעלמות מהמסכים */
  const announceWaitingChanges = (before: Set<string>, res: Response, skipId?: string) => {
    const after = waitingIds();
    for (const id of before) {
      if (after.has(id) || id === skipId) continue;
      const out = taskFor(id, res);
      if (out.status !== 'TODO' || out.archived) continue;
      emitTask(out.open ? 'task:open' : 'task:claimed', out);
      out.assignees.forEach(a => cfg.io?.to(`user:${a.id}`).emit('task:assigned', out));
    }
    for (const id of after) if (!before.has(id) && id !== skipId) emitTask('task:claimed', taskFor(id, res));
  };
  const checkProject = (id: string | null | undefined) => {
    if (id && !db.get('SELECT 1 x FROM projects WHERE id=?', [id])) throw new HttpError(400, 'הפרויקט לא נמצא.');
  };
  const ORDER = 'ORDER BY t.pinned DESC, t.priority DESC, t.created_at DESC';
  api.get('/tasks', (req, res) => {
    // משימות בארכיון נשלחות רק כשמבקשים (all=1): מסכים אחרים ומחבר Claude לא צריכים אותן
    const q = z.object({ assigneeId: z.string().optional(), all: z.literal('1').optional() }).parse(req.query);
    const u = me(res);
    res.json(withTime(listedTasks(u, !!q.all, q.assigneeId), u.id));
  });
  /** המשימות שמופיעות ברשימה של המשתמש */
  const listedTasks = (u: User, all: boolean, assigneeId?: string) => {
    const live = all ? '1=1' : 't.archived_at IS NULL';
    return u.role === 'MANAGER'
      ? db.all(`${TASK_SELECT} WHERE ${live} ${assigneeId ? `AND ${MINE}` : ''} ${ORDER}`, assigneeId ? [assigneeId, assigneeId] : [])
      : db.all(`${TASK_SELECT} WHERE ${live} AND (${MINE} OR t.created_by_id=? OR (t.assignee_id IS NULL AND t.status<>'DONE')) ${ORDER}`, [u.id, u.id, u.id]).filter(t => canSeeTask(t, u));
  };
  /** בכמה משימות מחכות לי הודעות שלא נקראו, למונה בתפריט */
  api.get('/task-unread', (_req, res) => {
    const u = me(res);
    res.json({ total: [...extrasOf(listedTasks(u, false), u.id).values()].filter(x => x.unread > 0).length });
  });
  /** הסדר הידני (גרירה) האישי של המשתמש המחובר. ids ריק (null) = עוד לא גרר, ומוצג סדר ברירת המחדל. */
  const readOrder = (employeeId: string): string[] | null => {
    const r = db.get('SELECT ids FROM task_orders WHERE employee_id=?', [employeeId]);
    return r ? JSON.parse(r.ids) : null;
  };
  const saveOrder = (employeeId: string, ids: string[]) =>
    db.run('INSERT INTO task_orders(employee_id,ids) VALUES(?,?) ON CONFLICT(employee_id) DO UPDATE SET ids=excluded.ids', [employeeId, JSON.stringify(ids)]);
  api.get('/task-order', (_req, res) => { res.json({ ids: readOrder(me(res).id) }); });
  api.put('/task-order', (req, res) => {
    const { ids } = z.object({ ids: z.array(z.string()).max(20_000).nullable() }).parse(req.body);
    if (!ids) db.run('DELETE FROM task_orders WHERE employee_id=?', [me(res).id]);
    else {
      const exists = new Set(db.all('SELECT id FROM tasks').map(t => t.id));
      saveOrder(me(res).id, [...new Set(ids)].filter(id => exists.has(id)));
    }
    res.json({ ok: true });
  });
  /** דברים שדורשים טיפול מחוץ למשימות, לשורה שבראש מסך המשימות */
  api.get('/attention', (_req, res) => {
    const u = me(res);
    const isM = u.role === 'MANAGER';
    res.json({
      pendingRequests: isM ? db.get(`SELECT COUNT(*) n FROM requests WHERE status='PENDING'`)!.n : 0,
      unclosedShifts: db.get(`SELECT COUNT(*) n FROM shifts WHERE needs_fix=1 ${isM ? '' : 'AND employee_id=?'}`, isM ? [] : [u.id])!.n,
    });
  });
  /** מי רואה משימה: מנהל, האחראים, מי שפתח אותה, כל עובד כשהיא פתוחה, ומי ששאלו אותו שאלה או כתב בה הערה */
  const canSeeTask = (t: Row, u: User) => {
    if (u.role === 'MANAGER') return true;
    // משימה שממתינה למשימה אחרת מוסתרת מכולם חוץ ממי שיצר אותה (וממנהלים), גם מהאחראי עליה
    if (t.created_by_id === u.id) return true;
    if (blockersOf(t)) return false;
    return isAssignee(db, t, u.id) || (!t.assignee_id && t.status !== 'DONE') ||
      !!db.get('SELECT 1 x FROM task_comments WHERE task_id=? AND (author_id=? OR to_id=?)', [t.id, u.id, u.id]);
  };
  /** מי עורך משימה: מנהל, האחראים ומי שפתח אותה. משימה פתוחה של מישהו אחר צריך קודם לקחת. */
  const canEditTask = (t: Row, u: User) => u.role === 'MANAGER' || t.created_by_id === u.id || isAssignee(db, t, u.id);
  const editableTask = (id: string, res: Response) => {
    const t = db.get('SELECT * FROM tasks WHERE id=?', [id]);
    if (!t || !canSeeTask(t, me(res)) || !canEditTask(t, me(res))) throw new HttpError(404, 'המשימה לא נמצאה.');
    return t;
  };
  const archivedError = () => new HttpError(409, 'המשימה בארכיון. כדי לשנות אותה צריך קודם לשחזר אותה.');
  const waitingError = (b: Row[]) => new HttpError(409, `המשימה ממתינה לסיום ${b.map(x => `"${x.title}"`).join(', ')}, ולכן אי אפשר להתחיל בה עדיין.`);
  const visibleTask = (id: string, res: Response) => {
    const t = db.get('SELECT * FROM tasks WHERE id=?', [id]);
    if (!t || !canSeeTask(t, me(res))) throw new HttpError(404, 'המשימה לא נמצאה.');
    return t;
  };
  /** תתי־המשימות של משימה, עם הזמן שהושקע בכל אחת */
  api.get('/tasks/:id/subtasks', (req, res) => {
    const t = visibleTask(String(req.params.id), res);
    res.json(withTime(db.all(`${TASK_SELECT} WHERE t.parent_id=? AND (t.archived_at IS NULL OR t.status='DONE') ORDER BY t.created_at, t.rowid`, [t.id]).filter(s => !blockersOf(s) || s.created_by_id === me(res).id || me(res).role === 'MANAGER'), me(res).id));
  });
  /**
   * כשתת־המשימה האחרונה הושלמה: מי שאחראי על משימת־האב (ואם היא פתוחה, מי שהעלה אותה)
   * מקבל הצעה לסמן גם אותה כהושלמה. לא סוגרים אוטומטית, כי לפעמים נשאר עוד משהו לעשות.
   */
  const notifyIfSubtasksDone = (parentId: string) => {
    const p = db.get(`${TASK_SELECT} WHERE t.id=?`, [parentId]);
    if (!p || p.status === 'DONE' || p.archived_at || !p.sub_total || p.sub_done !== p.sub_total) return;
    const people = assigneesOf(db, p).map(a => a.id);
    (people.length ? people : [p.created_by_id]).forEach(id => cfg.io?.to(`user:${id}`).emit('task:subtasks-done', { taskId: p.id, title: p.title, total: p.sub_total }));
  };
  api.get('/tasks/:id', (req, res) => {
    visibleTask(String(req.params.id), res);
    res.json(taskFor(String(req.params.id), res));
  });
  api.get('/tasks/:id/history', (req, res) => { res.json(taskHistoryOf(db, visibleTask(String(req.params.id), res))); });
  /** המשתמש פתח את המשימה: ההודעות שבה נקראו */
  api.post('/tasks/:id/read', (req, res) => {
    const t = visibleTask(String(req.params.id), res);
    db.run('INSERT INTO task_reads(task_id,employee_id,read_at) VALUES(?,?,?) ON CONFLICT(task_id,employee_id) DO UPDATE SET read_at=excluded.read_at', [t.id, me(res).id, new Date().toISOString()]);
    cfg.io?.to(`user:${me(res).id}`).emit('task:read', { id: t.id }); // לעדכון המונה גם בלשוניות אחרות
    res.json({ ok: true });
  });

  // ---------- סעיפים קטנים בתוך משימה ----------
  const checklistTask = (id: string, res: Response) => {
    const t = editableTask(id, res);
    if (t.archived_at) throw archivedError();
    return t;
  };
  const addChecks = (taskId: string, titles: string[], done = false) =>
    titles.forEach(title => db.run('INSERT INTO task_checks(id,task_id,title,done,created_at) VALUES(?,?,?,?,?)', [newId(), taskId, title, done ? 1 : 0, new Date().toISOString()]));
  const checkChanged = (t: Row, title: string, what: string, res: Response) => {
    audit(me(res).id, 'task', t.id, 'check', undefined, { title, what });
    touched(t.id);
    res.json(taskFor(t.id, res));
  };
  api.post('/tasks/:id/checks', (req, res) => {
    const t = checklistTask(String(req.params.id), res);
    const b = z.object({ title: checkTitle, done: z.boolean().default(false) }).parse(req.body);
    if (db.get('SELECT COUNT(*) n FROM task_checks WHERE task_id=?', [t.id])!.n >= MAX_CHECKS) throw new HttpError(400, `אפשר להוסיף עד ${MAX_CHECKS} סעיפים למשימה.`);
    addChecks(t.id, [b.title], b.done);
    checkChanged(t, b.title, 'נוסף', res);
  });
  const checkRow = (t: Row, id: string) => {
    const c = db.get('SELECT * FROM task_checks WHERE id=? AND task_id=?', [id, t.id]);
    if (!c) throw new HttpError(404, 'הסעיף לא נמצא. ייתכן שנמחק.');
    return c;
  };
  api.patch('/tasks/:id/checks/:checkId', (req, res) => {
    const t = checklistTask(String(req.params.id), res);
    const c = checkRow(t, String(req.params.checkId));
    const { done } = z.object({ done: z.boolean() }).parse(req.body);
    db.run('UPDATE task_checks SET done=? WHERE id=?', [done ? 1 : 0, c.id]);
    checkChanged(t, c.title, done ? 'בוצע' : 'הסימון בוטל', res);
  });
  api.delete('/tasks/:id/checks/:checkId', (req, res) => {
    const t = checklistTask(String(req.params.id), res);
    const c = checkRow(t, String(req.params.checkId));
    db.run('DELETE FROM task_checks WHERE id=?', [c.id]);
    checkChanged(t, c.title, 'נמחק', res);
  });

  // ---------- הערות ושאלות על משימה (צ'אט פנימי) ----------
  // הערה רגילה גלויה לכל מי שרואה את המשימה. הערה עם toId היא שאלה לעובד מסוים: הוא מקבל חלונית קופצת.
  const attachmentOut = (a: Row) => ({ id: a.id, name: a.name, size: a.size, inline: isInline(a.name), createdAt: a.created_at });
  const attachmentsOfComments = (ids: string[]) => {
    const m = new Map<string, ReturnType<typeof attachmentOut>[]>();
    if (!ids.length) return m;
    for (const a of db.all(`SELECT * FROM attachments WHERE comment_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at, rowid`, ids))
      m.set(a.comment_id, [...(m.get(a.comment_id) ?? []), attachmentOut(a)]);
    return m;
  };
  const commentOut = (c: Row, files: ReturnType<typeof attachmentOut>[] = []) => ({
    id: c.id, taskId: c.task_id, authorId: c.author_id, authorName: c.author_name, toId: c.to_id ?? null, toName: c.to_name ?? null,
    body: c.body, createdAt: c.created_at, attachments: files,
  });
  const COMMENT_SELECT = `SELECT c.*, a.name author_name, r.name to_name FROM task_comments c
    JOIN employees a ON a.id=c.author_id LEFT JOIN employees r ON r.id=c.to_id`;
  api.get('/colleagues', (_req, res) =>
    res.json(db.all('SELECT id,name FROM employees WHERE active=1 ORDER BY name').filter(e => e.id !== me(res).id)));
  api.get('/tasks/:id/comments', (req, res) => {
    const t = visibleTask(String(req.params.id), res);
    const rows = db.all(`${COMMENT_SELECT} WHERE c.task_id=? ORDER BY c.created_at, c.rowid`, [t.id]);
    const files = attachmentsOfComments(rows.map(r => r.id));
    res.json(rows.map(r => commentOut(r, files.get(r.id))));
  });

  // ---------- קבצים מצורפים ----------
  // הקובץ נשלח כגוף הבקשה (בלי multipart), והשם בכותרת X-File-Name מקודד ב-encodeURIComponent.
  const filePath = (id: string) => path.join(uploadDir, id);
  const uploadLimiter = rateLimit({
    windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (_req, res) => (res as Response).locals.user.id,
    message: { error: 'יותר מדי קבצים בדקה האחרונה. נסו שוב בעוד רגע.' },
  });
  const rawFile = express.raw({ type: () => true, limit: MAX_ATTACHMENT_BYTES });
  /** שומר את הקובץ שבגוף הבקשה בדיסק וברשומה חדשה */
  const storeUpload = (req: Request, res: Response, owner: { projectId?: string; taskId?: string; chatId?: string }) => {
    const { name, data } = uploadedFile(req);
    const id = newId();
    fs.writeFileSync(filePath(id), data);
    db.run('INSERT INTO attachments(id,project_id,task_id,chat_id,name,size,uploaded_by,created_at) VALUES(?,?,?,?,?,?,?,?)', [
      id, owner.projectId ?? null, owner.taskId ?? null, owner.chatId ?? null, name, data.length, me(res).id, new Date().toISOString(),
    ]);
    return db.get('SELECT * FROM attachments WHERE id=?', [id])!;
  };
  const removeFile = (id: string) => fs.rm(filePath(id), { force: true }, () => {});
  /** פרויקט שהמשתמש רשאי לראות: מנהל רואה הכול, עובד רק פרויקטים פעילים */
  const visibleProject = (id: string, res: Response) => {
    const p = db.get('SELECT * FROM projects WHERE id=?', [id]);
    if (!p || (!p.active && me(res).role !== 'MANAGER')) throw new HttpError(404, 'הפרויקט לא נמצא.');
    return p;
  };

  api.get('/projects/:id/attachments', (req, res) => {
    const p = visibleProject(String(req.params.id), res);
    res.json(db.all('SELECT * FROM attachments WHERE project_id=? ORDER BY created_at, rowid', [p.id]).map(attachmentOut));
  });
  api.post('/projects/:id/attachments', manager, uploadLimiter, rawFile, (req, res) => {
    const p = visibleProject(String(req.params.id), res);
    if (db.get('SELECT COUNT(*) n FROM attachments WHERE project_id=?', [p.id])!.n >= MAX_PROJECT_ATTACHMENTS)
      throw new HttpError(400, `אפשר לצרף עד ${MAX_PROJECT_ATTACHMENTS} קבצים לפרויקט.`);
    const a = storeUpload(req, res, { projectId: p.id });
    audit(me(res).id, 'project', p.id, 'attach', undefined, { name: a.name, size: a.size });
    res.status(201).json(attachmentOut(a));
  });
  /** העלאת קובץ להודעה בשיחה על משימה. הקובץ "ממתין" עד ששולחים את ההודעה (attachmentIds). */
  api.post('/tasks/:id/attachments', uploadLimiter, rawFile, (req, res) => {
    const t = visibleTask(String(req.params.id), res);
    if (db.get('SELECT COUNT(*) n FROM attachments WHERE task_id=? AND comment_id IS NULL AND uploaded_by=?', [t.id, me(res).id])!.n >= MAX_COMMENT_ATTACHMENTS)
      throw new HttpError(400, `אפשר לצרף עד ${MAX_COMMENT_ATTACHMENTS} קבצים להודעה.`);
    res.status(201).json(attachmentOut(storeUpload(req, res, { taskId: t.id })));
  });
  /** מחיקה: מנהל מוחק קובץ של פרויקט; מי שהעלה קובץ שעוד לא נשלח בהודעה יכול לבטל אותו */
  api.delete('/attachments/:id', (req, res) => {
    const a = db.get('SELECT * FROM attachments WHERE id=?', [String(req.params.id)]);
    const u = me(res);
    const ok = a && (a.project_id ? u.role === 'MANAGER' : a.uploaded_by === u.id && !a.comment_id && !a.chat_message_id);
    if (!a || !ok) throw new HttpError(404, 'הקובץ לא נמצא.');
    db.run('DELETE FROM attachments WHERE id=?', [a.id]);
    removeFile(a.id);
    if (a.project_id) audit(u.id, 'project', a.project_id, 'detach', { name: a.name, size: a.size });
    res.json({ ok: true });
  });
  /**
   * הצגה או הורדה. קבצי HTML של משתמשים רצים בארגז חול (CSP sandbox) בלי גישה לאתר ולעוגיות,
   * כך שדמו שמועלה לא יכול לפעול בשם המשתמש שפותח אותו. ‎?download=1 מכריח הורדה.
   */
  api.get('/attachments/:id', (req, res) => {
    const a = db.get('SELECT * FROM attachments WHERE id=?', [String(req.params.id)]);
    if (!a) throw new HttpError(404, 'הקובץ לא נמצא.');
    if (a.project_id) visibleProject(a.project_id, res);
    else if (a.chat_id) {
      // קובץ בצ'אט: רק חברי השיחה; קובץ שעוד לא נשלח — רק מי שהעלה אותו
      if (!isChatMember(db, a.chat_id, me(res).id) || (!a.chat_message_id && a.uploaded_by !== me(res).id)) throw new HttpError(404, 'הקובץ לא נמצא.');
    } else {
      const t = db.get('SELECT * FROM tasks WHERE id=?', [a.task_id]);
      if (!t || !canSeeTask(t, me(res)) || (!a.comment_id && a.uploaded_by !== me(res).id)) throw new HttpError(404, 'הקובץ לא נמצא.');
    }
    if (!fs.existsSync(filePath(a.id))) throw new HttpError(404, 'הקובץ לא נמצא בשרת.');
    const asInline = isInline(a.name) && req.query.download !== '1';
    res.setHeader('Content-Type', mimeFor(a.name));
    res.setHeader('Content-Disposition', `${asInline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.name)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', 'sandbox allow-scripts allow-forms allow-modals allow-popups');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.sendFile(filePath(a.id), err => { if (err && !res.headersSent) res.status(404).json({ error: 'הקובץ לא נמצא בשרת.' }); });
  });
  const commentLimiter = rateLimit({
    windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (_req, res) => (res as Response).locals.user.id,
    message: { error: 'יותר מדי הודעות בדקה האחרונה. נסו שוב בעוד רגע.' },
  });
  // ---------- צ'אט כללי (שיחות אישיות וקבוצות) ----------
  api.use('/chat', createChatRouter({
    db, io: () => cfg.io, me, audit, removeFile, storeUpload, attachmentOut, uploadLimiter, rawFile,
    messageLimiter: rateLimit({
      windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false,
      keyGenerator: (_req, res) => (res as Response).locals.user.id,
      message: { error: 'יותר מדי הודעות בדקה האחרונה. נסו שוב בעוד רגע.' },
    }),
  }));
  api.post('/tasks/:id/comments', commentLimiter, (req, res) => {
    const t = visibleTask(String(req.params.id), res);
    const b = z.object({
      body: z.string().trim().max(2000, 'ההודעה ארוכה מדי (עד 2000 תווים)').default(''),
      toId: z.string().nullable().optional(),
      attachmentIds: z.array(z.string()).max(MAX_COMMENT_ATTACHMENTS).default([]),
    }).parse(req.body);
    if (!b.body && !b.attachmentIds.length) throw new HttpError(400, 'ההודעה ריקה');
    // רק קבצים שהמשתמש עצמו העלה לשיחה הזו ועוד לא נשלחו
    const files = [...new Set(b.attachmentIds)].map(aid => db.get('SELECT * FROM attachments WHERE id=? AND task_id=? AND uploaded_by=? AND comment_id IS NULL', [aid, t.id, me(res).id]));
    if (files.some(f => !f)) throw new HttpError(400, 'אחד הקבצים לא נמצא. יש להעלות אותו שוב.');
    if (b.toId) {
      if (b.toId === me(res).id) throw new HttpError(400, 'אי אפשר לשלוח שאלה לעצמך.');
      if (!db.get('SELECT 1 x FROM employees WHERE id=? AND active=1', [b.toId])) throw new HttpError(400, 'העובד לא נמצא.');
      const to = db.get('SELECT id,role,name FROM employees WHERE id=?', [b.toId]) as User;
      if (blockersOf(t) && to.role !== 'MANAGER' && t.created_by_id !== to.id) throw new HttpError(400, 'המשימה עדיין ממתינה ומוסתרת מהעובד הזה, ולכן אי אפשר לשאול אותו עליה.');
    }
    const id = newId();
    db.run('INSERT INTO task_comments(id,task_id,author_id,to_id,body,created_at) VALUES(?,?,?,?,?,?)', [
      id, t.id, me(res).id, b.toId ?? null, b.body, new Date().toISOString(),
    ]);
    for (const f of files) db.run('UPDATE attachments SET comment_id=? WHERE id=?', [id, f!.id]);
    const out = commentOut(db.get(`${COMMENT_SELECT} WHERE c.id=?`, [id])!, files.map(f => attachmentOut(f!)));
    // מעדכנים את מי שמעורב במשימה: האחראי, מי שהעלה אותה, מי שכבר השתתף בשיחה ומי ששאלו אותו
    const people = new Set<string>([...assigneesOf(db, t).map(a => a.id), t.created_by_id, b.toId, ...db.all('SELECT DISTINCT author_id a FROM task_comments WHERE task_id=?', [t.id]).map(r => r.a)]
      .filter((x): x is string => !!x && x !== me(res).id)
      .filter(x => !blockersOf(t) || canSeeTask(t, db.get('SELECT id,role,name FROM employees WHERE id=?', [x]) as User)));
    people.forEach(uid => cfg.io?.to(`user:${uid}`).emit('task:comment', { ...out, taskTitle: t.title }));
    if (b.toId) cfg.io?.to(`user:${b.toId}`).emit('task:question', { ...out, taskTitle: t.title });
    touched(t.id);
    res.status(201).json(out);
  });

  const createTask = (b: z.infer<typeof taskBody>, res: Response) => {
    const isManager = me(res).role === 'MANAGER';
    const people: string[] = b.open ? [] : !isManager ? [me(res).id] : b.assigneeIds ?? (b.assigneeId === null ? [] : [b.assigneeId ?? me(res).id]);
    activeEmployees(people);
    checkProject(b.projectId);
    const dependsOnIds = b.dependsOnIds ?? [];
    dependsOnIds.forEach(d => checkDependency(d, me(res)));
    const unfinished = dependsOnIds.map(d => db.get('SELECT * FROM tasks WHERE id=?', [d])!).filter(d => d.status !== 'DONE' && !d.archived_at);
    if (unfinished.length && b.status && b.status !== 'TODO') throw waitingError(unfinished);
    const id = newId();
    const now = new Date().toISOString();
    db.run('INSERT INTO tasks(id,title,description,status,priority,due_date,assignee_id,created_by_id,created_at,claimed_at,project_id,estimate_min,color,show_from,hidden,source,done_at,seq) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,(SELECT COALESCE(MAX(seq),0)+1 FROM tasks))', [
      id, b.title, b.description ?? null, b.status ?? 'TODO', b.priority ?? 2, b.dueDate ?? null, people[0] ?? null, me(res).id, now, people.length ? now : null,
      b.projectId ?? null, b.estimateMin ?? null, b.color ?? null, b.showFrom ?? null, b.hidden ? 1 : 0, b.source || null, b.status === 'DONE' ? now : null,
    ]);
    if (people.length > 1) setAssignees(db, id, people);
    addChecks(id, b.checks ?? []);
    setDeps(id, dependsOnIds);
    const out = taskFor(id, res);
    // משימה ממתינה: האחראי יקבל התראה רק כשהיא תשתחרר
    if (out.waitingFor) emitTask('task:claimed', out);
    else if (out.open) emitTask('task:open', out);
    else people.filter(x => x !== me(res).id).forEach(x => cfg.io?.to(`user:${x}`).emit('task:assigned', out));
    touched(id);
    return out;
  };
  api.post('/tasks', (req, res) => { res.status(201).json(createTask(taskBody.parse(req.body), res)); });
  /** השדות שאפשר לערוך, כפי שהם נשלחים ללקוח. משמש להשוואה מול base ולרישום ביומן. */
  const editable = (t: Row): Record<string, unknown> => ({
    title: t.title, description: t.description ?? null, status: t.status, priority: t.priority, dueDate: t.due_date ?? null, projectId: t.project_id ?? null,
    estimateMin: t.estimate_min ?? null, doneNote: t.done_note ?? null, color: t.color ?? null, showFrom: t.show_from ?? null, hidden: !!t.hidden, archived: !!t.archived_at,
  });
  const FIELD_NAMES: Record<string, string> = {
    title: 'הכותרת', description: 'התיאור', status: 'הסטטוס', priority: 'העדיפות', dueDate: 'תאריך היעד', projectId: 'הפרויקט', estimateMin: 'הערכת הזמן',
    doneNote: 'השדה "מה בוצע"', color: 'הצבע', showFrom: 'תאריך ההצגה', assigneeIds: 'האחראים', dependsOnIds: 'התלות',
  };
  const taskPatch = taskBody.omit({ checks: true, open: true, source: true }).partial().extend({
    archived: z.boolean().optional(),
    /** מה המשתמש ראה בשדות שהוא משנה. אם מישהו אחר שינה בינתיים, לא דורסים אלא מחזירים 409. */
    base: z.record(z.string(), z.unknown()).optional(),
  });
  api.patch('/tasks/:id', (req, res) => {
    const u = me(res);
    const t = editableTask(String(req.params.id), res);
    const { base, assigneeId, assigneeIds, dependsOnIds, ...b } = taskPatch.parse(req.body);
    if (t.archived_at && b.archived !== false) throw archivedError();
    // בלי אחראי לא היה ידוע מי ביצע. מי שפתח משימה לכולם יכול לערוך את פרטיה, אבל כדי לעבוד עליה הוא לוקח אותה.
    if (u.role !== 'MANAGER' && !t.assignee_id && b.status && b.status !== t.status && !blockersOf(t)) throw new HttpError(409, 'המשימה פתוחה לכולם. כדי להתחיל לעבוד עליה צריך קודם לקחת אותה.');
    const oldPeople = assigneesOf(db, t).map(a => a.id);
    // assigneeId (מחבר Claude וגרסאות קודמות) מחליף את כל האחראים באחד. שיוך הוא של מנהל בלבד.
    const people = u.role !== 'MANAGER' ? oldPeople : assigneeIds ?? (assigneeId === undefined ? oldPeople : assigneeId ? [assigneeId] : []);
    const oldDeps = depsOf(t.id).map(d => d.id as string);
    const newDeps = dependsOnIds ?? oldDeps;
    if (base) {
      const same = (x: unknown, y: unknown) => JSON.stringify(x ?? null) === JSON.stringify(y ?? null);
      const now: Record<string, unknown> = { ...editable(t), assigneeIds: oldPeople, dependsOnIds: oldDeps };
      const wanted: Record<string, unknown> = { ...b, assigneeIds, dependsOnIds };
      for (const field of Object.keys(FIELD_NAMES)) {
        if (wanted[field] === undefined || !(field in base) || same(base[field], now[field]) || same(wanted[field], now[field])) continue;
        const by = db.get(`SELECT e.name FROM audit_log l JOIN employees e ON e.id=l.actor_id WHERE l.entity='task' AND l.entity_id=? ORDER BY l.created_at DESC, l.rowid DESC LIMIT 1`, [t.id])?.name ?? 'מישהו אחר';
        throw new HttpError(409, `${by} שינה/תה בינתיים את ${FIELD_NAMES[field]}. שום דבר לא נדרס.`, { conflict: { field, value: now[field], by } });
      }
    }
    const added = newDeps.filter(d => !oldDeps.includes(d));
    const depChanged = added.length > 0 || newDeps.length !== oldDeps.length;
    if (depChanged) {
      // האחראי שלא יצר את המשימה לא קובע תלות: היא הייתה נעלמת לו ולא היה יכול לבטל
      if (u.role !== 'MANAGER' && t.created_by_id !== u.id) throw new HttpError(403, 'רק מנהל או מי שיצר את המשימה יכולים לשנות במה היא תלויה.');
      added.forEach(d => checkDependency(d, u, t.id));
    }
    if ((b.status ?? t.status) !== 'TODO' && (depChanged || t.status === 'TODO')) {
      const blockers = blockersOf({ ...t, status: 'TODO' }, newDeps.map(d => db.get('SELECT * FROM tasks WHERE id=?', [d])!));
      if (blockers) throw waitingError(blockers);
    }
    const newcomers = people.filter(p => !oldPeople.includes(p));
    activeEmployees(newcomers);
    checkProject(b.projectId);
    const peopleChanged = people.join() !== oldPeople.join();
    const waitingBefore = waitingIds();
    const finished = b.status === 'DONE' && t.status !== 'DONE';
    // משימה שהושלמה או עברה לארכיון: כל השעונים שרצים עליה נעצרים. אחראי שהוסר: השעון שלו נעצר.
    if (finished || b.archived) stopAllOnTask(db, t.id);
    else oldPeople.filter(p => !people.includes(p)).forEach(p => stopTimer(db, p, t.id));
    const before = editable(t);
    const next: Record<string, any> = { ...before, ...Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)) };
    next.doneNote ||= null;
    const nowIso = new Date().toISOString();
    db.tx(() => {
      db.run('UPDATE tasks SET title=?,description=?,status=?,priority=?,due_date=?,project_id=?,estimate_min=?,done_note=?,color=?,show_from=?,hidden=?,archived_at=?,done_at=? WHERE id=?', [
        next.title, next.description, next.status, next.priority, next.dueDate, next.projectId, next.estimateMin, next.doneNote, next.color, next.showFrom, next.hidden ? 1 : 0,
        next.archived ? t.archived_at ?? nowIso : null, next.status !== 'DONE' ? null : finished ? nowIso : t.done_at, t.id,
      ]);
      if (peopleChanged) setAssignees(db, t.id, people);
      if (depChanged) setDeps(t.id, newDeps);
      const changes = diff(before, next);
      if (changes) audit(u.id, 'task', t.id, 'update', changes.before, changes.after);
      if (peopleChanged) audit(u.id, 'task', t.id, 'reassign', { assigneeId: t.assignee_id, assigneeIds: oldPeople }, { assigneeId: people[0] ?? null, assigneeIds: people });
      if (depChanged) audit(u.id, 'task', t.id, 'dependency', { dependsOnIds: oldDeps }, { dependsOnIds: newDeps });
    });
    const out = taskFor(t.id, res);
    // משימה שהושלמה: מעדכנים ברקע את סיכום מצב הפרויקט, בלי להעכב את התשובה
    if (finished && out.projectId) requestStatusUpdate(out.projectId, t.id);
    if (peopleChanged) {
      emitTask(people.length ? 'task:claimed' : 'task:open', out);
      if (!out.waitingFor) newcomers.filter(p => p !== u.id).forEach(p => cfg.io?.to(`user:${p}`).emit('task:assigned', out));
    }
    if (t.parent_id && (finished || b.archived)) notifyIfSubtasksDone(t.parent_id);
    // המשימה שהאחראים שלה הוחלפו עכשיו כבר דווחה למעלה
    announceWaitingChanges(waitingBefore, res, peopleChanged ? t.id : undefined);
    // משימה שאחרים מחכים לה הושלמה או נפתחה מחדש: מרעננים את רשימת ההמתנה גם אם נשארו עוד משימות לחכות להן
    if ((out.status === 'DONE') !== (t.status === 'DONE') && db.get('SELECT 1 x FROM task_dependencies WHERE depends_on_id=?', [t.id]))
      cfg.io?.to('all').emit('task:claimed', { id: t.id });
    touched(t.id);
    res.json(out);
  });
  api.post('/tasks/:id/claim', (req, res) => {
    const t = db.get('SELECT * FROM tasks WHERE id=?', [req.params.id]);
    if (!t || (blockersOf(t) && !canSeeTask(t, me(res)))) throw new HttpError(404, 'המשימה לא נמצאה.');
    if (t.archived_at) throw archivedError();
    if (t.status === 'DONE') throw new HttpError(409, 'המשימה כבר הושלמה.');
    const blocker = blockersOf(t);
    if (blocker) throw waitingError(blocker);
    // עדכון מותנה: רק אם המשימה עדיין פתוחה. מי שלחץ שני מקבל הודעה ולא דורס את הראשון.
    const changed = db.run('UPDATE tasks SET assignee_id=?, claimed_at=? WHERE id=? AND assignee_id IS NULL', [
      me(res).id, new Date().toISOString(), t.id,
    ]);
    if (!changed) {
      const owner = db.get('SELECT name FROM employees WHERE id=?', [t.assignee_id]);
      throw new HttpError(409, owner ? `המשימה כבר נלקחה על ידי ${owner.name}.` : 'המשימה כבר נלקחה.');
    }
    audit(me(res).id, 'task', t.id, 'claim', { assigneeId: null }, { assigneeId: me(res).id });
    const out = taskFor(t.id, res);
    emitTask('task:claimed', out);
    touched(t.id);
    res.json(out);
  });
  api.post('/tasks/:id/release', (req, res) => {
    const t = db.get('SELECT * FROM tasks WHERE id=?', [req.params.id]);
    if (!t || !canSeeTask(t, me(res)) || (me(res).role !== 'MANAGER' && !isAssignee(db, t, me(res).id))) throw new HttpError(404, 'המשימה לא נמצאה.');
    if (!t.assignee_id) throw new HttpError(409, 'המשימה כבר פתוחה לכולם.');
    if (t.archived_at) throw archivedError();
    if (t.status === 'DONE') throw new HttpError(409, 'אי אפשר להחזיר ללוח משימה שהושלמה.');
    // עובד שמחזיר משימה משותפת יוצא ממנה בלבד; היא נשארת אצל שאר האחראים
    const rest = assigneesOf(db, t).map(a => a.id).filter(x => x !== me(res).id);
    if (me(res).role !== 'MANAGER' && rest.length) {
      stopTimer(db, me(res).id, t.id);
      setAssignees(db, t.id, rest);
      audit(me(res).id, 'task', t.id, 'leave');
      const left = taskFor(t.id, res);
      emitTask('task:claimed', left);
      touched(t.id);
      return void res.json(left);
    }
    // משימה שחוזרת ללוח מתחילה מחדש ב"לביצוע"
    stopAllOnTask(db, t.id);
    setAssignees(db, t.id, []);
    db.run(`UPDATE tasks SET status='TODO' WHERE id=?`, [t.id]);
    audit(me(res).id, 'task', t.id, 'release', { assigneeId: t.assignee_id, status: t.status }, { assigneeId: null, status: 'TODO' });
    const out = taskFor(t.id, res);
    emitTask('task:open', out);
    touched(t.id);
    res.json(out);
  });
  api.post('/tasks/:id/pin', manager, (req, res) => {
    const t = db.get('SELECT * FROM tasks WHERE id=?', [req.params.id]);
    if (!t) throw new HttpError(404, 'המשימה לא נמצאה.');
    if (t.archived_at) throw archivedError();
    const pinned = z.object({ pinned: z.boolean().default(true) }).parse(req.body ?? {}).pinned;
    db.run('UPDATE tasks SET pinned=? WHERE id=?', [pinned ? 1 : 0, t.id]);
    if (pinned !== !!t.pinned) audit(me(res).id, 'task', t.id, 'pin', { pinned: !!t.pinned }, { pinned });
    // הקפצה מעלה את המשימה לראש הרשימה גם אצל מי שכבר סידר לעצמו סדר ידני
    if (pinned) for (const o of db.all('SELECT * FROM task_orders')) saveOrder(o.employee_id, [t.id, ...(JSON.parse(o.ids) as string[]).filter(x => x !== t.id)]);
    const out = taskFor(t.id, res);
    // משימה פתוחה שהוקפצה: כל הצוות מקבל התראה
    if (pinned && !out.waitingFor) (out.open ? ['all'] : out.assignees.map(a => `user:${a.id}`)).forEach(room => cfg.io?.to(room).emit('task:pinned', out));
    touched(t.id);
    res.json(out);
  });

  // ---------- פרויקטים ופירוק משימות בעזרת AI ----------
  // ----- מצב הפרויקט: אחוזים מחושבים מהמשימות, וסיכום מילולי ש-AI מעדכן אחרי כל משימה שהושלמה -----
  /** סופרים רק משימות־עלה: משימת אב שפורקה לא נספרת פעם נוספת מעל תתי־המשימות שלה */
  // משימה שלא הושלמה ונשלחה לארכיון ירדה מהתוכנית; משימה שהושלמה ונשלחה לארכיון עדיין נחשבת כעבודה שנעשתה
  const LEAF = `(t.archived_at IS NULL OR t.status='DONE')
    AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parent_id=t.id AND (c.archived_at IS NULL OR c.status='DONE'))`;
  function projectProgress(id: string) {
    const today = localDay(new Date());
    const rows = db.all(`SELECT t.status, t.due_date FROM tasks t WHERE t.project_id=? AND ${LEAF}`, [id]);
    const done = rows.filter(r => r.status === 'DONE').length;
    const doing = rows.filter(r => r.status === 'DOING').length;
    const overdue = rows.filter(r => r.status !== 'DONE' && r.due_date && r.due_date < today).length;
    const total = rows.length;
    const health = total === 0 ? 'EMPTY' : done === total ? 'DONE' : overdue > 0 ? 'OVERDUE' : done + doing > 0 ? 'IN_PROGRESS' : 'NOT_STARTED';
    return { total, done, doing, todo: total - done - doing, overdue, percent: total ? Math.round((done / total) * 100) : 0, health };
  }
  type StatusJob = { running: boolean; queue: Set<string>; force: boolean };
  const statusJobs = new Map<string, StatusJob>();
  const statusRuns = new Set<Promise<void>>();
  const parseRemaining = (raw: unknown): string[] => {
    try { const v = JSON.parse(String(raw ?? '[]')); return Array.isArray(v) ? v.map(String) : []; } catch { return []; }
  };
  const projectOut = (p: Row) => ({
    id: p.id, name: p.name, spec: p.spec, active: !!p.active, updatedAt: p.updated_at,
    bufferPct: p.buffer_pct, targetDate: p.target_date ?? null,
    progress: projectProgress(p.id),
    aiStatus: {
      summary: p.status_summary ?? null, remaining: parseRemaining(p.status_remaining), updatedAt: p.status_updated_at ?? null,
      error: p.status_error ?? null, updating: !!statusJobs.get(p.id)?.running, enabled: !!cfg.statusUpdater,
    },
  });
  const emitProject = (id: string) => {
    const p = db.get('SELECT * FROM projects WHERE id=?', [id]);
    if (p) cfg.io?.to('all').emit('project:status', projectOut(p));
  };
  /** מבקשים עדכון סטטוס. השלמות שמגיעות בזמן שעדכון רץ מצטברות לסבב אחד נוסף, כך שיש קריאה אחת ל-AI לכל גל משימות */
  function requestStatusUpdate(projectId: string, taskId?: string) {
    if (!cfg.statusUpdater) return;
    const job = statusJobs.get(projectId) ?? { running: false, queue: new Set<string>(), force: false };
    statusJobs.set(projectId, job);
    if (taskId) job.queue.add(taskId); else job.force = true;
    if (job.running) return;
    job.running = true;
    const run = (async () => {
      emitProject(projectId);
      while (job.queue.size || job.force) {
        const ids = [...job.queue];
        job.queue.clear();
        job.force = false;
        try { await updateProjectStatus(projectId, ids); }
        catch (e) {
          const msg = e instanceof StatusError ? e.message : 'עדכון הסטטוס נכשל.';
          if (!(e instanceof StatusError)) console.error('project status update failed', e);
          db.run('UPDATE projects SET status_error=? WHERE id=?', [msg, projectId]);
        }
      }
    })().finally(() => { job.running = false; statusRuns.delete(run); emitProject(projectId); });
    statusRuns.add(run);
  }
  async function updateProjectStatus(projectId: string, taskIds: string[]) {
    const p = db.get('SELECT * FROM projects WHERE id=?', [projectId]);
    if (!p || !cfg.statusUpdater) return;
    const completed = taskIds
      .map(id => db.get('SELECT * FROM tasks WHERE id=? AND project_id=? AND status=\'DONE\'', [id, projectId]))
      .filter((t): t is Row => !!t)
      .map(t => ({
        id: t.id as string, title: t.title as string, description: t.description as string | null, doneNote: (t.done_note as string | null) ?? null,
        comments: db.all(`${COMMENT_SELECT} WHERE c.task_id=? ORDER BY c.created_at, c.rowid`, [t.id]).map(c => ({ author: c.author_name as string, body: c.body as string })),
      }));
    const skip = new Set(completed.map(c => c.id));
    const doneTitles = db.all(`SELECT t.id, t.title FROM tasks t WHERE t.project_id=? AND t.status='DONE' AND ${LEAF} ORDER BY t.created_at DESC LIMIT 60`, [projectId])
      .filter(r => !skip.has(r.id)).map(r => r.title as string);
    const today = localDay(new Date());
    const openTasks = db.all(`SELECT t.title, t.status, t.due_date FROM tasks t WHERE t.project_id=? AND t.status<>'DONE' AND ${LEAF} ORDER BY t.priority DESC, t.created_at LIMIT 40`, [projectId])
      .map(r => ({ title: r.title as string, status: r.status as string, overdue: !!r.due_date && r.due_date < today }));
    const result = await cfg.statusUpdater({
      projectName: p.name, spec: p.spec, previousSummary: p.status_summary ?? null, previousRemaining: parseRemaining(p.status_remaining),
      completed: completed.map(({ id: _id, ...c }) => c), doneTitles, openTasks,
    });
    db.run('UPDATE projects SET status_summary=?,status_remaining=?,status_updated_at=?,status_error=NULL WHERE id=?', [
      result.summary, JSON.stringify(result.remaining), new Date().toISOString(), projectId,
    ]);
  }
  const projectBody = z.object({
    name: z.string().trim().min(1, 'חסר שם לפרויקט').max(120),
    spec: z.string().max(SPEC_MAX, 'האפיון ארוך מדי (עד 100,000 תווים)').default(''),
    active: z.boolean().optional(),
    bufferPct: z.number().int('מרווח הביטחון צריך להיות מספר שלם').min(0, 'מרווח הביטחון לא יכול להיות שלילי').max(200, 'מרווח הביטחון עד 200%').optional(),
    targetDate: isoDate.nullable().optional(),
  });
  api.get('/projects', (_req, res) => {
    const rows = db.all(`SELECT * FROM projects ${me(res).role === 'MANAGER' ? '' : 'WHERE active=1'} ORDER BY active DESC, name`);
    res.json(rows.map(projectOut));
  });
  api.post('/projects', manager, (req, res) => {
    const b = projectBody.parse(req.body);
    const id = newId();
    const now = new Date().toISOString();
    db.run('INSERT INTO projects(id,name,spec,active,created_at,updated_at,buffer_pct,target_date) VALUES(?,?,?,?,?,?,?,?)', [
      id, b.name, b.spec, b.active === false ? 0 : 1, now, now, b.bufferPct ?? DEFAULT_BUFFER_PCT, b.targetDate ?? null,
    ]);
    audit(me(res).id, 'project', id, 'create', undefined, { name: b.name });
    res.status(201).json(projectOut(db.get('SELECT * FROM projects WHERE id=?', [id])!));
  });
  api.put('/projects/:id', manager, (req, res) => {
    const p = db.get('SELECT * FROM projects WHERE id=?', [req.params.id]);
    if (!p) throw new HttpError(404, 'הפרויקט לא נמצא.');
    const b = projectBody.partial().parse(req.body);
    const next = {
      name: b.name ?? p.name, spec: b.spec ?? p.spec, active: b.active === undefined ? p.active : b.active ? 1 : 0,
      bufferPct: b.bufferPct ?? p.buffer_pct, targetDate: b.targetDate === undefined ? p.target_date : b.targetDate,
    };
    db.run('UPDATE projects SET name=?,spec=?,active=?,buffer_pct=?,target_date=?,updated_at=? WHERE id=?', [
      next.name, next.spec, next.active, next.bufferPct, next.targetDate, new Date().toISOString(), p.id,
    ]);
    audit(me(res).id, 'project', p.id, 'update',
      { name: p.name, specLength: p.spec.length, active: !!p.active, bufferPct: p.buffer_pct, targetDate: p.target_date ?? null },
      { name: next.name, specLength: next.spec.length, active: !!next.active, bufferPct: next.bufferPct, targetDate: next.targetDate ?? null });
    res.json(projectOut(db.get('SELECT * FROM projects WHERE id=?', [p.id])!));
  });
  /** תחזית סיום: כל מי שרואה את הפרויקט רואה גם אותה */
  api.get('/projects/:id/forecast', (req, res) => {
    const p = db.get('SELECT * FROM projects WHERE id=?', [req.params.id]);
    if (!p || (!p.active && me(res).role !== 'MANAGER')) throw new HttpError(404, 'הפרויקט לא נמצא.');
    res.json(projectForecast(db, p.id));
  });

  api.post('/projects/:id/status/refresh', manager, (req, res) => {
    const p = db.get('SELECT id FROM projects WHERE id=?', [req.params.id]);
    if (!p) throw new HttpError(404, 'הפרויקט לא נמצא.');
    if (!cfg.statusUpdater) throw new HttpError(503, 'עדכון סטטוס בעזרת AI עדיין לא הוגדר בשרת (חסר ANTHROPIC_API_KEY).');
    requestStatusUpdate(p.id);
    res.status(202).json(projectOut(db.get('SELECT * FROM projects WHERE id=?', [p.id])!));
  });

  /** מי רשאי לפרק משימה: מנהל, האחראי עליה, או מי שהעלה משימה שעדיין פתוחה לכולם */
  const splittableTask = (id: string, res: Response) => {
    const t = db.get('SELECT * FROM tasks WHERE id=?', [id]);
    const u = me(res);
    if (!t || !canSeeTask(t, u) || !canEditTask(t, u)) throw new HttpError(404, 'המשימה לא נמצאה.');
    if (t.archived_at) throw archivedError();
    if (t.status === 'DONE') throw new HttpError(409, 'אי אפשר לפרק משימה שהושלמה.');
    return t;
  };
  const splitLimiter = rateLimit({
    windowMs: 60_000, limit: 10, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (_req, res) => (res as Response).locals.user.id,
    message: { error: 'יותר מדי בקשות פירוק. נסו שוב בעוד דקה.' },
  });
  const aiLimiter = (limit: number) => rateLimit({
    windowMs: 60_000, limit, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (_req, res) => (res as Response).locals.user.id,
    message: { error: 'יותר מדי בקשות ל-AI. נסו שוב בעוד דקה.' },
  });
  // ---------- רעיונות לעתיד בכרטיס הפרויקט ----------
  api.use(createIdeasRouter({
    db, io: () => cfg.io, me, visibleProject, audit, createTask, suggester: () => cfg.ideaSuggester,
    // משימה ממתינה מוסתרת מהעובדים, ולכן לא נשלחת ל-AI בשמם: ההצעה עלולה לחשוף אותה
    taskTitles: (projectId, u) => db.all('SELECT * FROM tasks WHERE project_id=? ORDER BY created_at DESC LIMIT 80', [projectId])
      .filter(t => !t.archived_at && (canSeeTask(t, u) || !blockersOf(t))).map(t => ({ title: t.title as string, done: t.status === 'DONE' })),
    aiLimiter: aiLimiter(10),
  }));
  // ---------- סוכן האפיון בכרטיס הפרויקט ----------
  api.use(specAgent.developerRouter({ me, visibleProject, aiLimiter: aiLimiter(cfg.specRateLimits?.ai ?? 10), uploadLimiter, rawFile }));

  api.post('/tasks/:id/split/suggest', splitLimiter, async (req, res) => {
    const t = splittableTask(String(req.params.id), res);
    const { projectId } = z.object({ projectId: z.string().optional() }).parse(req.body ?? {});
    const pid = projectId ?? t.project_id;
    if (!pid) throw new HttpError(400, 'יש לבחור פרויקט כדי שה-AI יפרק לפי האפיון שלו.');
    const project = db.get('SELECT * FROM projects WHERE id=? AND active=1', [pid]);
    if (!project) throw new HttpError(400, 'הפרויקט לא נמצא.');
    if (!project.spec.trim()) throw new HttpError(400, 'לפרויקט הזה עדיין אין אפיון. מנהל צריך להוסיף אותו קודם.');
    if (!cfg.splitter) throw new HttpError(503, 'פירוק בעזרת AI עדיין לא הוגדר בשרת (חסר ANTHROPIC_API_KEY).');
    // שומרים את הפרויקט על המשימה, כדי שבפעם הבאה לא יצטרכו לבחור שוב
    if (t.project_id !== pid) db.run('UPDATE tasks SET project_id=? WHERE id=?', [pid, t.id]);
    // לומדים מהעבר: משימות שהושלמו וכמה זמן לקחו בפועל, וכמה הצוות חורג בדרך כלל מההערכות
    const done = doneTasks(db);
    const calibration = calibrate(done);
    const subtasks = await cfg.splitter({
      projectName: project.name, spec: project.spec, title: t.title, description: t.description,
      history: historyFor(done, pid), calibration,
    });
    res.json({ projectId: pid, subtasks, learnedFrom: done.length, calibration });
  });
  /** מנהל: ה-AI מציע מי מתאים לקחת משימה, לפי ניסיון במשימות דומות, תפקיד ועומס נוכחי. לא משנה כלום בעצמו. */
  api.post('/tasks/:id/suggest-assignee', manager, splitLimiter, async (req, res) => {
    const t = db.get(`${TASK_SELECT} WHERE t.id=?`, [req.params.id]);
    if (!t) throw new HttpError(404, 'המשימה לא נמצאה.');
    if (t.status === 'DONE') throw new HttpError(409, 'המשימה כבר הושלמה.');
    if (!cfg.assigner) throw new HttpError(503, 'הצעות AI עדיין לא הוגדרו בשרת (חסר ANTHROPIC_API_KEY).');
    const candidates = buildCandidates();
    if (!candidates.length) throw new HttpError(400, 'אין עובדים פעילים להציע.');
    const out = await cfg.assigner({
      task: { title: t.title, description: t.description, projectName: t.project_name ?? null, estimateMin: t.estimate_min ?? null },
      candidates,
    });
    const name = (id: string) => candidates.find(c => c.id === id)!.name;
    res.json({
      best: { ...out.best, name: name(out.best.employeeId) },
      alternatives: out.alternatives.map(a => ({ ...a, name: name(a.employeeId) })),
    });
  });
  /** תמונת מצב של כל עובד פעיל: עומס, שעות על משימות בחודש האחרון ומשימות שסיים */
  const buildCandidates = (now = new Date()): Candidate[] => {
    const today = localDay(now);
    const since = new Date(now.getTime() - 30 * 86400_000).toISOString();
    return db.all('SELECT id,name,job_title FROM employees WHERE active=1 ORDER BY name').map(e => {
      const open = db.get(`SELECT COUNT(*) n, COALESCE(SUM(estimate_min),0) m FROM tasks t WHERE ${MINE} AND t.status<>'DONE' AND t.archived_at IS NULL`, [e.id, e.id])!;
      const mine = db.all('SELECT * FROM task_time_entries WHERE employee_id=? AND start_at>=?', [e.id, since]);
      const alloc = allocateEntries(db, mine, now);
      const tracked = mine.reduce((s, x) => s + sliceSeconds(alloc.get(x.id)), 0);
      // משימות שסיים, עם הזמן שלקחו לו בפועל. משימות שלא נמדדו מופיעות בלי זמן.
      const measured = doneTasks(db, { assigneeId: e.id }, now);
      const recent = db.all(
        `SELECT t.id, t.title, p.name project FROM tasks t LEFT JOIN projects p ON p.id=t.project_id
         WHERE t.assignee_id=? AND t.status='DONE' ORDER BY COALESCE(t.claimed_at,t.created_at) DESC LIMIT 12`, [e.id]);
      const timed = new Map(measured.map(m => [m.id, m]));
      const away = !!db.get(
        `SELECT 1 x FROM requests WHERE employee_id=? AND status='APPROVED' AND type IN ('VACATION','SICK') AND from_date<=? AND to_date>=?`,
        [e.id, today, today]);
      return {
        id: e.id, name: e.name, jobTitle: e.job_title ?? null, openTasks: open.n, openEstimateMin: open.m,
        trackedHours30d: Math.round((tracked / 3600) * 10) / 10,
        recentDone: recent.map(r => {
          const m = timed.get(r.id);
          const base = r.project ? `${r.title} [${r.project}]` : r.title;
          return m ? `${base} — ${m.actualMin} דק׳ בפועל${m.estimateMin ? ` (הוערך ${m.estimateMin})` : ''}` : base;
        }),
        pace: calibrate(measured), away,
      };
    });
  };
  api.post('/tasks/:id/subtasks', (req, res) => {
    const t = splittableTask(String(req.params.id), res);
    // כל תת־משימה הולכת ללוח הפתוח (open) או לאחריות מי שפירק (me)
    const { items } = z
      .object({
        items: z.array(z.object({
          title: z.string().trim().min(1, 'לכל תת־משימה צריכה להיות כותרת').max(200),
          description: z.string().max(2000).nullable().optional(),
          priority: z.number().int().min(1).max(4).default(2),
          estimateMin: estimateMin.nullable().optional(),
          target: z.enum(['me', 'open']),
        })).min(1, 'לא נבחרו תתי־משימות לשמירה').max(30),
      })
      .parse(req.body);
    const now = new Date().toISOString();
    const ids = db.tx(() =>
      items.map(i => {
        const id = newId();
        const assignee = i.target === 'me' ? me(res).id : null;
        db.run('INSERT INTO tasks(id,title,description,status,priority,due_date,assignee_id,created_by_id,created_at,claimed_at,project_id,parent_id,estimate_min,seq) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,(SELECT COALESCE(MAX(seq),0)+1 FROM tasks))', [
          id, i.title, i.description?.trim() || null, 'TODO', i.priority, t.due_date, assignee, me(res).id, now, assignee ? now : null, t.project_id, t.id,
          i.estimateMin ?? null,
        ]);
        return id;
      }),
    );
    audit(me(res).id, 'task', t.id, 'split', undefined, { subtasks: ids.length, open: items.filter(i => i.target === 'open').length });
    const created = withTime(ids.map(id => getTask(id)!), me(res).id);
    created.filter(c => c.open).forEach(c => emitTask('task:open', c));
    touched(t.id);
    res.status(201).json(created);
  });

  // ---------- שעוני משימות ----------
  api.get('/task-timers', (_req, res) => res.json({ running: runningTimers(db, me(res).id) }));
  api.post('/tasks/:id/timer/start', (req, res) => {
    // pause: שעונים רצים שהמשתמש בחר להשהות. שעונים שלא ברשימה ממשיכים לרוץ במקביל.
    const { pause } = z.object({ pause: z.array(z.string()).max(50).default([]) }).parse(req.body ?? {});
    const t = db.get('SELECT * FROM tasks WHERE id=?', [String(req.params.id)]);
    const blocker = t && blockersOf(t);
    if (blocker) throw canSeeTask(t, me(res)) ? waitingError(blocker) : new HttpError(404, 'המשימה לא נמצאה.');
    startTimer(db, me(res).id, String(req.params.id), pause);
    touched(String(req.params.id));
    res.json({ running: runningTimers(db, me(res).id), task: taskFor(String(req.params.id), res) });
  });
  api.post('/tasks/:id/timer/stop', (req, res) => {
    if (!stopTimer(db, me(res).id, String(req.params.id))) throw new HttpError(409, 'השעון של המשימה הזו לא רץ.');
    touched(String(req.params.id));
    res.json({ running: runningTimers(db, me(res).id), task: taskFor(String(req.params.id), res) });
  });
  api.post('/task-timers/decide', (req, res) => {
    // ביציאה להפסקה או בסיום יום: לכל שעון רץ - לעצור עכשיו, לעצור בעוד X דקות, או להשאיר לרוץ
    const { items } = z
      .object({
        items: z.array(z.object({
          taskId: z.string(),
          action: z.enum(['now', 'later', 'keep']),
          minutes: z.number().int().min(1, 'יש לבחור לפחות דקה אחת').max(24 * 60).optional(),
        })).max(50),
      })
      .parse(req.body);
    if (items.some(i => i.action === 'later' && !i.minutes)) throw new HttpError(400, 'יש לבחור בעוד כמה דקות לעצור.');
    applyStopDecisions(db, me(res).id, items);
    res.json({ running: runningTimers(db, me(res).id) });
  });

  // ---------- בקשות ----------
  const reqOut = (r: Row) => ({
    id: r.id, employeeId: r.employee_id, type: r.type, fromDate: r.from_date, toDate: r.to_date,
    payload: r.payload ? JSON.parse(r.payload) : null, note: r.note, status: r.status, decidedAt: r.decided_at, createdAt: r.created_at,
  });
  api.get('/requests', (req, res) => {
    const q = z.object({ status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional() }).parse(req.query);
    const where: string[] = [], args: any[] = [];
    if (me(res).role !== 'MANAGER') { where.push('r.employee_id=?'); args.push(me(res).id); }
    if (q.status) { where.push('r.status=?'); args.push(q.status); }
    const rows = db.all(
      `SELECT r.*, e.name employee_name FROM requests r JOIN employees e ON e.id=r.employee_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY r.created_at DESC`,
      args,
    );
    res.json(rows.map(r => ({ ...reqOut(r), employeeName: r.employee_name })));
  });
  api.post('/requests', (req, res) => {
    const b = z
      .object({
        type: z.enum(['VACATION', 'SICK', 'CORRECTION']), fromDate: isoDate, toDate: isoDate.optional(), note: z.string().max(1000).optional(),
        correction: z.object({ start: hhmm, end: hhmm }).optional(),
      })
      .parse(req.body);
    const to = b.toDate ?? b.fromDate;
    if (to < b.fromDate) throw new HttpError(400, 'תאריך הסיום קודם לתאריך ההתחלה.');
    if (b.type === 'CORRECTION') {
      if (!b.correction || b.fromDate !== to) throw new HttpError(400, 'בתיקון דיווח יש לציין יום אחד ושעות כניסה ויציאה.');
      if (b.correction.end <= b.correction.start) throw new HttpError(400, 'שעת היציאה חייבת להיות אחרי שעת הכניסה.');
    }
    const id = newId();
    db.run('INSERT INTO requests(id,employee_id,type,from_date,to_date,payload,note,created_at) VALUES(?,?,?,?,?,?,?,?)', [
      id, me(res).id, b.type, b.fromDate, to, b.correction ? JSON.stringify(b.correction) : null, b.note ?? null, new Date().toISOString(),
    ]);
    res.status(201).json(reqOut(db.get('SELECT * FROM requests WHERE id=?', [id])!));
  });
  api.post('/requests/:id/decide', manager, (req, res) => {
    const { approve } = z.object({ approve: z.boolean() }).parse(req.body);
    const r = db.get('SELECT * FROM requests WHERE id=?', [req.params.id]);
    if (!r) throw new HttpError(404, 'הבקשה לא נמצאה.');
    if (r.status !== 'PENDING') throw new HttpError(409, 'הבקשה כבר טופלה.');
    db.tx(() => {
      if (approve) applyApproval(r, me(res).id);
      db.run('UPDATE requests SET status=?, decided_by_id=?, decided_at=? WHERE id=?', [
        approve ? 'APPROVED' : 'REJECTED', me(res).id, new Date().toISOString(), r.id,
      ]);
      audit(me(res).id, 'request', r.id, approve ? 'approve' : 'reject', { status: 'PENDING' }, { status: approve ? 'APPROVED' : 'REJECTED' });
    });
    const out = reqOut(db.get('SELECT * FROM requests WHERE id=?', [r.id])!);
    cfg.io?.to(`user:${r.employee_id}`).emit('request:decided', out);
    res.json(out);
  });
  function applyApproval(r: Row, actor: string) {
    if (r.type === 'CORRECTION') {
      if (isLocked(r.from_date)) throw new HttpError(409, 'התקופה נעולה, אי אפשר לעדכן דיווחים בה.');
      const c = JSON.parse(r.payload) as { start: string; end: string };
      const startAt = localToUtc(r.from_date, c.start).toISOString();
      const endAt = localToUtc(r.from_date, c.end).toISOString();
      // התיקון האחרון מכריע: אם כבר אושר תיקון חדש יותר לאותו יום, הבקשה הישנה לא דורסת אותו
      const newer = db.all(
        `SELECT payload FROM requests WHERE employee_id=? AND type='CORRECTION' AND status='APPROVED' AND from_date=? AND created_at>? AND id<>?`,
        [r.employee_id, r.from_date, r.created_at, r.id]);
      if (newer.length) return;
      const dayShifts = db
        .all('SELECT * FROM shifts WHERE employee_id=? AND start_at>=? AND start_at<? ORDER BY start_at', [
          r.employee_id, addDays(r.from_date, -1) + 'T00:00:00Z', addDays(r.from_date, 2) + 'T00:00:00Z',
        ])
        .filter(s => localDay(s.start_at) === r.from_date);
      const existing = dayShifts[0];
      // התיקון מחליף את כל היום: משמרות סגורות נוספות באותו יום נמחקות כדי שלא יצטרפו לשעות
      for (const extra of dayShifts.slice(1).filter(s => s.end_at)) {
        db.run('DELETE FROM breaks WHERE shift_id=?', [extra.id]);
        db.run('DELETE FROM shifts WHERE id=?', [extra.id]);
        audit(actor, 'shift', extra.id, 'replaced-by-correction', { startAt: extra.start_at, endAt: extra.end_at }, null);
      }
      if (existing) {
        db.run('UPDATE shifts SET start_at=?, end_at=?, needs_fix=0 WHERE id=?', [startAt, endAt, existing.id]);
        db.run('UPDATE breaks SET end_at=? WHERE shift_id=? AND end_at IS NULL', [endAt, existing.id]);
        // הפסקות שנשארו מחוץ לחלון המתוקן לא נספרות
        db.run('DELETE FROM breaks WHERE shift_id=? AND (start_at<? OR start_at>=?)', [existing.id, startAt, endAt]);
        db.run('UPDATE breaks SET end_at=? WHERE shift_id=? AND end_at>?', [endAt, existing.id, endAt]);
        audit(actor, 'shift', existing.id, 'correct', { startAt: existing.start_at, endAt: existing.end_at }, { startAt, endAt });
      } else {
        const id = newId();
        db.run('INSERT INTO shifts(id,employee_id,start_at,end_at) VALUES(?,?,?,?)', [id, r.employee_id, startAt, endAt]);
        audit(actor, 'shift', id, 'create-by-correction', null, { startAt, endAt });
      }
    } else {
      const days = workdaysBetween(r.from_date, r.to_date, getSettings(db).hebrewCalendar);
      const col = r.type === 'VACATION' ? 'vacation_days' : 'sick_days';
      const emp = db.get('SELECT * FROM employees WHERE id=?', [r.employee_id])!;
      db.run(`UPDATE employees SET ${col}=? WHERE id=?`, [emp[col] - days, emp.id]);
      audit(actor, 'employee', emp.id, `balance-${col}`, { [col]: emp[col] }, { [col]: emp[col] - days });
    }
  }

  // ---------- שכר ----------
  function payrollRows(month: string) {
    const set = getSettings(db);
    const { from, to } = monthRange(month);
    const wd = workdaysBetween(from, to, set.hebrewCalendar);
    return db.all('SELECT * FROM employees WHERE active=1 ORDER BY name').map(e => {
      const byDay = shiftsByDay(e.id, from, to);
      const pay = computePay(
        {
          payType: e.pay_type, rateAgorot: e.rate_agorot, days: [...byDay].map(([day, netSeconds]) => ({ day, netSeconds })),
          workdaysInMonth: wd, approvedLeaveDays: approvedLeaveDaySet(e.id, from, to).size,
        },
        set,
      );
      return {
        employeeId: e.id, name: e.name as string, payType: e.pay_type as string, rate: e.rate_agorot / 100, workedDays: pay.workedDays,
        totalHours: round2(pay.totalHours), regularHours: round2(pay.regularHours), ot125Hours: round2(pay.ot125Hours),
        ot150Hours: round2(pay.ot150Hours), base: pay.baseAgorot / 100, overtime: pay.overtimeAgorot / 100, gross: pay.grossAgorot / 100,
      };
    });
  }
  // ---------- דוח זמן על משימות ----------
  // עובד רואה רק את הזמן שלו; מנהל רואה את כולם ויכול לסנן לפי עובד ופרויקט.
  api.get('/reports/task-time', async (req, res) => {
    const q = rangeQ
      .extend({ projectId: z.string().optional(), format: z.enum(['json', 'xlsx']).default('json') })
      .parse(req.query);
    if (q.from > q.to) throw new HttpError(400, 'תאריך ההתחלה אחרי תאריך הסיום.');
    const employeeId = me(res).role === 'MANAGER' ? q.employeeId || undefined : me(res).id;
    const rows = taskTimeReport(db, { from: q.from, to: q.to, employeeId, projectId: q.projectId || undefined });
    // הזמן הכולל שנמדד על כל משימה מאז ומעולם, להשוואה מול ההערכה
    const allTime = taskTimeSummary(db, [...new Set(rows.map(r => r.taskId))], me(res).id);
    const totalSec = (id: string) => allTime.get(id)?.trackedSec ?? 0;
    if (q.format === 'json') return void res.json({ rows: rows.map(r => ({ ...r, taskTotalSec: totalSec(r.taskId) })) });
    await sendTaskTimeXlsx(res, `task-time-${q.from}_${q.to}`, rows, totalSec);
  });
  async function sendTaskTimeXlsx(res: Response, name: string, rows: TaskTimeRow[], totalSec: (taskId: string) => number) {
    const h = (sec: number) => Math.round((sec / 3600) * 100) / 100;
    const group = (key: (r: TaskTimeRow) => string) => {
      const m = new Map<string, TaskTimeRow[]>();
      rows.forEach(r => m.set(key(r), [...(m.get(key(r)) ?? []), r]));
      return [...m.entries()].map(([k, rs]) => ({ k, rs, sec: rs.reduce((s, r) => s + r.seconds, 0) })).sort((a, b) => b.sec - a.sec);
    };
    const wb = new ExcelJS.Workbook();
    const sheet = (title: string, header: string[], data: (string | number | null)[][]) => {
      const ws = wb.addWorksheet(title, { views: [{ rightToLeft: true }] });
      ws.addRow(header).font = { bold: true };
      data.forEach(r => ws.addRow(r));
      ws.columns.forEach((c, i) => { c.width = i === 0 ? 34 : 16; });
    };
    sheet('לפי פרויקט', ['פרויקט', 'שעות', 'משימות', 'עובדים'],
      group(r => r.projectName ?? 'ללא פרויקט').map(g => [g.k, h(g.sec), new Set(g.rs.map(r => r.taskId)).size, new Set(g.rs.map(r => r.employeeId)).size]));
    sheet('לפי עובד', ['עובד', 'שעות', 'משימות'],
      group(r => r.employeeName).map(g => [g.k, h(g.sec), new Set(g.rs.map(r => r.taskId)).size]));
    sheet('לפי משימה', ['משימה', 'פרויקט', 'משימת־אב', 'סטטוס', 'שעות בטווח', 'שעות מאז ומעולם', 'הערכה (שעות)', 'חריגה (שעות)'],
      group(r => r.taskId).map(g => {
        const t = g.rs[0];
        const est = t.estimateMin ? Math.round((t.estimateMin / 60) * 100) / 100 : null;
        const all = h(totalSec(t.taskId));
        return [t.title, t.projectName ?? '', t.parentTitle ?? '', ({ TODO: 'לביצוע', DOING: 'בתהליך', DONE: 'הושלם' } as Record<string, string>)[t.status] ?? t.status,
          h(g.sec), all, est, est !== null && all > est ? Math.round((all - est) * 100) / 100 : null];
      }));
    sheet('פירוט', ['משימה', 'פרויקט', 'עובד', 'שעות'], rows.map(r => [r.title, r.projectName ?? '', r.employeeName, h(r.seconds)]));
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`);
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  }

  async function sendXlsx(res: Response, name: string, header: string[], rows: (string | number)[][]) {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('דוח', { views: [{ rightToLeft: true }] });
    ws.addRow(header).font = { bold: true };
    rows.forEach(r => ws.addRow(r));
    ws.columns.forEach(c => { c.width = 16; });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`);
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  }
  api.get('/payroll', manager, async (req, res) => {
    const q = z.object({ month: monthStr, format: z.enum(['json', 'xlsx']).default('json') }).parse(req.query);
    const rows = payrollRows(q.month);
    const lock = db.get('SELECT * FROM payroll_periods WHERE month=?', [q.month]);
    if (q.format === 'xlsx')
      return sendXlsx(
        res, `payroll-${q.month}`,
        ['עובד', 'סוג שכר', 'ימי עבודה', 'שעות', 'שעות 125%', 'שעות 150%', 'בסיס', 'שעות נוספות', 'ברוטו'],
        rows.map(r => [r.name, r.payType === 'HOURLY' ? 'שעתי' : 'חודשי', r.workedDays, r.totalHours, r.ot125Hours, r.ot150Hours, r.base, r.overtime, r.gross]),
      );
    res.json({ month: q.month, locked: !!lock?.locked_at, rows, totalGross: round2(rows.reduce((a, r) => a + r.gross, 0)) });
  });
  api.post('/payroll/:month/lock', manager, (req, res) => {
    const month = monthStr.parse(req.params.month);
    db.run(
      'INSERT INTO payroll_periods(month,locked_at,locked_by_id) VALUES(?,?,?) ON CONFLICT(month) DO UPDATE SET locked_at=excluded.locked_at, locked_by_id=excluded.locked_by_id',
      [month, new Date().toISOString(), me(res).id],
    );
    audit(me(res).id, 'payroll', month, 'lock');
    res.json({ month, locked: true });
  });
  api.delete('/payroll/:month/lock', manager, (req, res) => {
    const month = monthStr.parse(req.params.month);
    db.run('UPDATE payroll_periods SET locked_at=NULL WHERE month=?', [month]);
    audit(me(res).id, 'payroll', month, 'unlock');
    res.json({ month, locked: false });
  });

  // ---------- ייצוא דוחות ----------
  api.get('/reports/export', async (req, res) => {
    const q = rangeQ.extend({ format: z.enum(['xlsx', 'pdf']).default('xlsx') }).parse(req.query);
    if (q.format === 'pdf') throw new HttpError(501, 'ייצוא ל-PDF עדיין לא נתמך. אפשר להדפיס לקובץ PDF מהדפדפן, או לייצא לאקסל.');
    const emp = targetEmployee(res, q.employeeId);
    const byDay = shiftsByDay(emp, q.from, q.to);
    const set = getSettings(db);
    const rows: (string | number)[][] = [];
    for (let d = q.from; d <= q.to; d = addDays(d, 1)) {
      const info = dayInfo(d, set.hebrewCalendar);
      rows.push([d, info.hebrewDate, info.holiday ?? (info.shabbat ? 'שבת' : ''), round2((byDay.get(d) ?? 0) / 3600)]);
    }
    await sendXlsx(res, `attendance-${q.from}_${q.to}`, ['תאריך', 'תאריך עברי', 'הערה', 'שעות'], rows);
  });

  // ---------- ניהול ----------
  api.get('/employees', manager, (_req, res) => res.json(db.all('SELECT * FROM employees ORDER BY name').map(publicEmployee)));
  const empBody = z.object({
    name: z.string().trim().min(1, 'חסר שם'),
    email: z.string().email('כתובת אימייל לא תקינה'),
    password: z.string().min(8, 'הסיסמה חייבת להכיל לפחות 8 תווים'),
    role: z.enum(['EMPLOYEE', 'MANAGER']),
    jobTitle: z.string().nullable(),
    payType: z.enum(['HOURLY', 'MONTHLY']),
    rate: z.number().min(0),
    vacationDays: z.number(),
    sickDays: z.number(),
    active: z.boolean(),
  });
  api.post('/employees', manager, (req, res) => {
    const b = empBody.partial({ role: true, jobTitle: true, payType: true, rate: true, vacationDays: true, sickDays: true, active: true }).parse(req.body);
    if (db.get('SELECT 1 x FROM employees WHERE email=?', [b.email.toLowerCase()])) throw new HttpError(409, 'כתובת האימייל כבר קיימת במערכת.');
    const id = newId();
    db.run(
      'INSERT INTO employees(id,name,email,password_hash,role,job_title,pay_type,rate_agorot,vacation_days,sick_days,active,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      [
        id, b.name, b.email.toLowerCase(), bcrypt.hashSync(b.password, 10), b.role ?? 'EMPLOYEE', b.jobTitle ?? null, b.payType ?? 'HOURLY',
        Math.round((b.rate ?? 0) * 100), b.vacationDays ?? 0, b.sickDays ?? 0, b.active === false ? 0 : 1, new Date().toISOString(),
      ],
    );
    audit(me(res).id, 'employee', id, 'create', null, { name: b.name, role: b.role ?? 'EMPLOYEE' });
    res.status(201).json(publicEmployee(db.get('SELECT * FROM employees WHERE id=?', [id])!));
  });
  api.patch('/employees/:id', manager, (req, res) => {
    const e = db.get('SELECT * FROM employees WHERE id=?', [req.params.id]);
    if (!e) throw new HttpError(404, 'העובד לא נמצא.');
    const b = empBody.partial().parse(req.body);
    if (b.active === false && e.id === me(res).id) throw new HttpError(400, 'אי אפשר להשבית את עצמך.');
    if (b.role === 'EMPLOYEE' && e.id === me(res).id) throw new HttpError(400, 'אי אפשר להוריד את ההרשאה של עצמך.');
    if (b.email && db.get('SELECT 1 x FROM employees WHERE email=? AND id<>?', [b.email.toLowerCase(), e.id]))
      throw new HttpError(409, 'כתובת האימייל כבר קיימת במערכת.');
    db.run(
      'UPDATE employees SET name=?,email=?,password_hash=?,role=?,job_title=?,pay_type=?,rate_agorot=?,vacation_days=?,sick_days=?,active=? WHERE id=?',
      [
        b.name ?? e.name, b.email?.toLowerCase() ?? e.email, b.password ? bcrypt.hashSync(b.password, 10) : e.password_hash, b.role ?? e.role,
        b.jobTitle === undefined ? e.job_title : b.jobTitle, b.payType ?? e.pay_type, b.rate === undefined ? e.rate_agorot : Math.round(b.rate * 100),
        b.vacationDays ?? e.vacation_days, b.sickDays ?? e.sick_days, b.active === undefined ? e.active : b.active ? 1 : 0, e.id,
      ],
    );
    const { password: _pw, ...logged } = b;
    audit(me(res).id, 'employee', e.id, 'update', publicEmployee(e), { ...logged, passwordChanged: !!b.password });
    res.json(publicEmployee(db.get('SELECT * FROM employees WHERE id=?', [e.id])!));
  });
  // מחיקה מותרת רק לעובד בלי היסטוריה (למשל נוסף בטעות). נתוני נוכחות ושכר לא נמחקים — לעובד עם היסטוריה משביתים.
  const EMPLOYEE_HISTORY = [
    'SELECT 1 x FROM shifts WHERE employee_id=?',
    'SELECT 1 x FROM task_time_entries WHERE employee_id=?',
    'SELECT 1 x FROM task_comments WHERE author_id=? OR to_id=?',
    'SELECT 1 x FROM chat_messages WHERE author_id=?',
    'SELECT 1 x FROM chat_conversations WHERE created_by=?',
    'SELECT 1 x FROM tasks WHERE created_by_id=?',
    'SELECT 1 x FROM requests WHERE employee_id=? OR decided_by_id=?',
    'SELECT 1 x FROM payroll_periods WHERE locked_by_id=?',
    'SELECT 1 x FROM audit_log WHERE actor_id=?',
    // ספריית סרטונים: מי שהעלה, כתב, אישר או יצר משהו בספרייה נחשב בעל היסטוריה
    'SELECT 1 x FROM media_videos WHERE created_by_id=? OR deleted_by_id=?',
    'SELECT 1 x FROM media_versions WHERE uploaded_by_id=?',
    'SELECT 1 x FROM media_comments WHERE author_id=? OR resolved_by_id=?',
    'SELECT 1 x FROM media_approvals WHERE actor_id=?',
    'SELECT 1 x FROM media_assets WHERE uploaded_by_id=?',
    'SELECT 1 x FROM media_prompts WHERE created_by_id=?',
    'SELECT 1 x FROM media_prompt_versions WHERE author_id=?',
    'SELECT 1 x FROM media_share_links WHERE created_by_id=? OR revoked_by_id=?',
    // סוכן האפיון
    'SELECT 1 x FROM project_specs WHERE created_by_id=? OR approved_by_id=?',
    'SELECT 1 x FROM spec_questions WHERE answered_by=?',
    'SELECT 1 x FROM spec_versions WHERE created_by_id=?',
    'SELECT 1 x FROM spec_requests WHERE decided_by_id=?',
    'SELECT 1 x FROM spec_messages WHERE author_id=?',
    'SELECT 1 x FROM spec_files WHERE employee_id=?',
  ];
  api.delete('/employees/:id', manager, (req, res) => {
    const e = db.get('SELECT * FROM employees WHERE id=?', [req.params.id]);
    if (!e) throw new HttpError(404, 'העובד לא נמצא.');
    if (e.id === me(res).id) throw new HttpError(400, 'אי אפשר למחוק את עצמך.');
    if (EMPLOYEE_HISTORY.some(sql => db.get(`${sql} LIMIT 1`, Array(sql.split('?').length - 1).fill(e.id))))
      throw new HttpError(409, 'לעובד יש היסטוריה במערכת (נוכחות, משימות או בקשות), ולכן אי אפשר למחוק אותו. אפשר להשבית אותו במקום.');
    db.tx(() => {
      // משימות שהוקצו לו חוזרות ללוח הפתוח
      // משימה משותפת נשארת אצל שאר האחראים
      for (const t of db.all(`SELECT * FROM tasks t WHERE ${MINE}`, [e.id, e.id])) {
        const rest = assigneesOf(db, t).map(a => a.id).filter(x => x !== e.id);
        setAssignees(db, t.id, rest);
        if (!rest.length && t.status !== 'DONE') db.run(`UPDATE tasks SET status='TODO' WHERE id=?`, [t.id]);
      }
      db.run('DELETE FROM task_reads WHERE employee_id=?', [e.id]);
      db.run('DELETE FROM task_orders WHERE employee_id=?', [e.id]);
      // סרטונים שהוא היה אחראי עליהם נשארים בלי אחראי; העלאות פתוחות שלו מבוטלות
      db.run('UPDATE media_videos SET responsible_id=NULL WHERE responsible_id=?', [e.id]);
      db.run(`UPDATE media_uploads SET state='CANCELLED' WHERE user_id=? AND state='OPEN'`, [e.id]);
      // חברות בשיחות צ'אט שלא כתב בהן (לפי הבדיקה למעלה אין לו הודעות)
      db.run('DELETE FROM chat_members WHERE employee_id=?', [e.id]);
      db.run('DELETE FROM access_tokens WHERE employee_id=?', [e.id]);
      db.run('DELETE FROM employees WHERE id=?', [e.id]);
    });
    audit(me(res).id, 'employee', e.id, 'delete', publicEmployee(e));
    res.status(204).end();
  });

  const settingsSchema = z
    .object({
      workdayStart: hhmm, lateThresholdMin: z.number().int().min(0), weeklyTargetHours: z.number().min(0).max(168),
      maxOpenShiftHours: z.number().min(1).max(48), regularDailyHours: z.number().min(1).max(24), overtime1Factor: z.number().min(1),
      overtime1Hours: z.number().min(0), overtime2Factor: z.number().min(1), hebrewCalendar: z.boolean(), breaksCountAsWork: z.boolean(),
    })
    .partial();
  api.get('/settings', manager, (_req, res) => res.json(getSettings(db)));
  api.put('/settings', manager, (req, res) => {
    const before = getSettings(db);
    const after: Settings = { ...before, ...settingsSchema.parse(req.body) };
    saveSettings(db, after);
    audit(me(res).id, 'settings', '1', 'update', before, after);
    res.json(after);
  });
  api.get('/audit', manager, (req, res) => {
    const limit = z.coerce.number().int().min(1).max(500).default(100).parse(req.query.limit);
    res.json(db.all('SELECT * FROM audit_log ORDER BY created_at DESC LIMIT ?', [limit]));
  });

  app.use('/api', api);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'הנתיב לא נמצא.')));

  if (cfg.clientDir) {
    // אזור הלקוח הוא דף נפרד. הקישור האישי נמצא אחרי #, ולא אמור לצאת לשום אתר אחר.
    app.get('/client', (_req, res, next) => {
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      res.sendFile('client.html', { root: cfg.clientDir }, err => { if (err && !res.headersSent) next(new HttpError(404, 'הדף לא נמצא.')); });
    });
    app.use(express.static(cfg.clientDir));
    app.use((req, res, next) =>
      req.method === 'GET' && !req.path.startsWith('/api') ? res.sendFile('index.html', { root: cfg.clientDir }) : next(),
    );
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    // שגיאות של קריאת גוף הבקשה (express.json / express.raw). לכל נתיב העלאה יש גבול משלו, והוא מגיע עם השגיאה.
    const body = err as { type?: string; limit?: number } | null;
    const MB = 1024 * 1024;
    if (body?.type === 'entity.too.large')
      return void res.status(413).json({ error: (body.limit ?? 0) >= MB ? `הקובץ גדול מדי (עד ${Math.floor(body.limit! / MB)}MB).` : 'הבקשה גדולה מהמותר.' });
    if (body?.type === 'entity.parse.failed') return void res.status(400).json({ error: 'הבקשה לא תקינה.' });
    if (err instanceof ZodError) return void res.status(400).json({ error: err.issues[0]?.message ?? 'קלט לא תקין', issues: err.issues });
    if (err instanceof HttpError) return void res.status(err.status).json({ error: err.message, ...(err.extra ?? {}) });
    if (err instanceof ClockError || err instanceof TimerError || err instanceof SplitError) return void res.status(err.status).json({ error: err.message });
    console.error('שגיאה לא צפויה:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'אירעה שגיאה בשרת.' });
  });

  /** מחכה שכל עדכוני הסטטוס שרצים ברקע יסתיימו (לבדיקות ולכיבוי מסודר) */
  const statusIdle = async () => { while (statusRuns.size) await Promise.allSettled([...statusRuns]); };
  return Object.assign(app, { statusIdle, specIdle: specAgent.idle, mediaMaintenance: media?.maintenance });
}
