import crypto from 'crypto';
import { Router, Response } from 'express';
import { z } from 'zod';
import { DB, newId, Row } from './db';
import { HttpError } from './errors';

/**
 * מפתחות גישה אישיים לכלים חיצוניים (המחבר של Claude, תיקיית mcp/).
 * מפתח פועל בשם העובד שיצר אותו ובהרשאות שלו, אבל רק בנתיבים שברשימה כאן.
 */
const PREFIX = 'rt_';
const MAX_ACTIVE = 10;
const hash = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

/**
 * רשימת היתר: כל מה שלא מופיע כאן חסום, גם למנהל, וגם נתיב שיתווסף בעתיד.
 * בכוונה אין כאן ‎/me ו-‎/employees (כוללים תעריף שכר), שעון נוכחות, דוחות, שכר, הגדרות, מחיקות וניהול המפתחות עצמם.
 * שעוני משימות: רק הצגת השעונים של בעל המפתח, הפעלה ועצירה. הם נפרדים משעון הנוכחות ולא משפיעים על השכר.
 * ‎/task-timers/decide (החלטות ביציאה להפסקה ובסיום יום) נשאר חסום.
 */
const ALLOWED: [method: string, path: RegExp][] = [
  ['GET', /^\/tasks$/],
  ['GET', /^\/tasks\/[^/]+$/],
  ['GET', /^\/tasks\/[^/]+\/(subtasks|comments)$/],
  ['GET', /^\/projects$/],
  ['GET', /^\/colleagues$/],
  ['POST', /^\/tasks$/],
  ['PATCH', /^\/tasks\/[^/]+$/],
  ['POST', /^\/tasks\/[^/]+\/comments$/],
  ['GET', /^\/task-timers$/],
  ['POST', /^\/tasks\/[^/]+\/timer\/start$/],
  ['POST', /^\/tasks\/[^/]+\/timer\/stop$/],
];
export const tokenMayAccess = (method: string, path: string) => ALLOWED.some(([m, re]) => m === method && re.test(path));

/** מחזיר את המפתח ובעליו, או undefined אם המפתח לא קיים או בוטל. העובד עצמו נבדק (פעיל) באימות. */
export function findToken(db: DB, token: string): { id: string; employeeId: string } | undefined {
  const t = db.get('SELECT * FROM access_tokens WHERE token_hash=? AND revoked_at IS NULL', [hash(token)]);
  if (!t) return undefined;
  // עדכון "שימוש אחרון" לכל היותר פעם בדקה: כל כתיבה שומרת מחדש את כל קובץ המסד
  const now = new Date();
  if (!t.last_used_at || now.getTime() - Date.parse(t.last_used_at) > 60_000)
    db.run('UPDATE access_tokens SET last_used_at=? WHERE id=?', [now.toISOString(), t.id]);
  return { id: t.id, employeeId: t.employee_id };
}

type Audit = (actor: string, entity: string, entityId: string, action: string, before?: unknown, after?: unknown) => void;

/** ניהול המפתחות של המשתמש המחובר: כל אחד רואה ומבטל רק את שלו */
export function createAccessTokensRouter(db: DB, audit: Audit) {
  const router = Router();
  const userId = (res: Response) => res.locals.user.id as string;
  const out = (t: Row) => ({ id: t.id, name: t.name, createdAt: t.created_at, lastUsedAt: t.last_used_at ?? null });
  const active = (id: string) => db.all('SELECT * FROM access_tokens WHERE employee_id=? AND revoked_at IS NULL ORDER BY created_at DESC, rowid DESC', [id]);

  router.get('/', (_req, res) => res.json(active(userId(res)).map(out)));
  router.post('/', (req, res) => {
    const b = z.object({ name: z.string().trim().min(1, 'חסר שם למפתח').max(60) }).parse(req.body);
    if (active(userId(res)).length >= MAX_ACTIVE) throw new HttpError(409, `אפשר להחזיק עד ${MAX_ACTIVE} מפתחות פעילים. בטלו מפתח ישן ונסו שוב.`);
    const token = PREFIX + crypto.randomBytes(32).toString('base64url');
    const id = newId();
    db.run('INSERT INTO access_tokens(id,employee_id,name,token_hash,created_at) VALUES(?,?,?,?,?)', [id, userId(res), b.name, hash(token), new Date().toISOString()]);
    audit(userId(res), 'access_token', id, 'create', undefined, { name: b.name });
    // המפתח עצמו מוחזר רק כאן, פעם אחת. במסד יש רק גיבוב.
    res.status(201).json({ ...out(db.get('SELECT * FROM access_tokens WHERE id=?', [id])!), token });
  });
  router.delete('/:id', (req, res) => {
    const changed = db.run('UPDATE access_tokens SET revoked_at=? WHERE id=? AND employee_id=? AND revoked_at IS NULL', [new Date().toISOString(), req.params.id, userId(res)]);
    if (!changed) throw new HttpError(404, 'המפתח לא נמצא.');
    audit(userId(res), 'access_token', String(req.params.id), 'revoke');
    res.status(204).end();
  });
  return router;
}
