import crypto from 'crypto';
import express, { NextFunction, Request, Response, Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { newId, Row } from '../db';
import { HttpError } from '../errors';
import { Access, SESSION_MS } from './access';
import { parseAnswer } from './answers';
import { MAX_CLIENT_FILE_BYTES, MAX_FILES_PER_ANSWER, SpecFiles } from './files';
import type { Runs } from './runs';
import { answerOf, clientActor, draftOfRow, fileOut, isAnswered, now, Store } from './store';

export interface ClientDeps {
  store: Store; files: SpecFiles; runs: Runs; access: Access; production: boolean;
  limits: { auth?: number; write?: number; upload?: number };
}
const COOKIE = 'client_token';
const COOKIE_PATH = '/api/client';
const MAX_WAITING = 50;
const REQUEST_STATUS: Record<string, string> = { WAITING: 'RECEIVED', ACCEPTED: 'IN_PROGRESS', NEEDS_INFO: 'IN_PROGRESS', INTEGRATED: 'INTEGRATED', REJECTED: 'REJECTED' };

/**
 * האזור של הלקוח. מותקן לפני האימות של העובדים, עם עוגייה משלו, ולא נופל אליו בשום נתיב.
 * כל שאילתה מוגבלת לאפיון של הלקוח המחובר. חוזרים רק השדות שמפורטים כאן: בלי רעיון, הנחיות, אפיון,
 * שאלות פנימיות, שאלות שלא נשלחו, שיחה או שגיאות של הסוכן.
 */
export function createClientRouter({ store, files, runs, access, production, limits }: ClientDeps) {
  const { db, audit } = store;
  const router = Router();
  const cookie = { httpOnly: true, sameSite: 'strict', secure: production, path: COOKIE_PATH } as const;
  const me = (res: Response) => res.locals.client as Row;

  const limiter = (limit: number, windowMs: number, message: string, perClient: boolean) => rateLimit({
    windowMs, limit, standardHeaders: true, legacyHeaders: false, message: { error: message },
    ...(perClient ? { keyGenerator: (_req: unknown, res: unknown) => me(res as Response).id as string } : {}),
  });
  const authLimiter = limiter(limits.auth ?? 20, 10 * 60_000, 'יותר מדי ניסיונות כניסה. נסו שוב בעוד כמה דקות.', false);
  const writeLimiter = limiter(limits.write ?? 120, 60_000, 'יותר מדי פעולות בדקה האחרונה. נסו שוב בעוד רגע.', true);
  const uploadLimiter = limiter(limits.upload ?? 30, 60_000, 'יותר מדי קבצים בדקה האחרונה. נסו שוב בעוד רגע.', true);

  // כל קריאה יכולה להפעיל את הסוכן, ולכן המגבלה נמוכה. מי שעבר אותה פשוט ממשיך לנושא הבא.
  const interviewLimiter = limiter(20, 10 * 60_000, 'יותר מדי פעולות בדקות האחרונות. נסו שוב בעוד רגע.', true);

  const auth = (req: Request, res: Response, next: NextFunction) => {
    const c = access.bySession(req.cookies?.[COOKIE]);
    if (!c) return next(new HttpError(401, 'צריך להיכנס שוב דרך הקישור האישי.'));
    res.locals.client = c;
    next();
  };

  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  const invite = z.string('הקישור לא תקין').max(200, 'הקישור לא תקין');
  router.post('/auth/request-code', authLimiter, async (req, res) => {
    const b = z.object({ invite }).parse(req.body ?? {});
    const { client, emailHint } = await access.requestCode(b.invite);
    audit(clientActor(client.id), 'spec_client', client.id, 'request_code');
    res.json({ emailHint, name: client.name });
  });
  router.post('/auth/verify', authLimiter, (req, res) => {
    const b = z.object({ invite, code: z.string('חסר קוד').max(20, 'הקוד לא תקין') }).parse(req.body ?? {});
    const { client, token } = access.verify(b.invite, b.code);
    audit(clientActor(client.id), 'spec_client', client.id, 'login');
    store.changed(client.project_id);
    res.cookie(COOKIE, token, { ...cookie, maxAge: SESSION_MS });
    res.json({ ok: true });
  });
  router.post('/auth/logout', (req, res) => {
    access.logout(req.cookies?.[COOKIE]);
    res.clearCookie(COOKIE, cookie);
    res.json({ ok: true });
  });

  router.use(auth);

  const sentQuestions = (specId: string) => store.questions(specId).filter(q => q.audience === 'CLIENT' && q.sent_at);
  const openQuestions = (specId: string) => sentQuestions(specId).filter(q => !q.submitted_at);
  /** מה שהלקוח ראה בשאלה. אם הוא השתנה, התשובה אולי כבר לא מתאימה ולכן לא מגישים אותה. */
  const stampOf = (q: Row) => {
    const { text, hint, required, type, options, allowOther } = draftOfRow(q);
    return crypto.createHash('sha256').update(JSON.stringify([text, hint, required, type, options, allowOther])).digest('base64url').slice(0, 16);
  };
  const questionOut = (q: Row, own: Row[]) => {
    const { topic, text, hint, required, type, options, allowOther } = draftOfRow(q);
    return { id: q.id, stamp: stampOf(q), topic, text, hint, required, type, options, allowOther, answer: answerOf(q), answered: isAnswered(q, own), files: own.map(fileOut) };
  };
  const projectOut = (c: Row) => {
    const s = store.byId(c.spec_id), sent = sentQuestions(s.id), open = sent.filter(q => !q.submitted_at), of = store.answerFiles(s.id);
    const topics = [...new Set(open.map(q => q.topic as string))].map(t => store.topicOf(s.id, t));
    return {
      projectName: s.project_name, clientName: c.name,
      statusText: !s.share_status ? null : s.stage === 'APPROVED' ? 'האפיון אושר, מתחילים לבנות.' : open.length ? 'מחכים לתשובות שלכם.' : 'אנחנו עוברים על המידע.',
      questions: open.map(q => questionOut(q, of(q.id))), submittedCount: sent.length - open.length,
      liveTopics: topics.filter(t => t.direct).map(t => t.topic as string), thinking: topics.filter(t => t.run_id).map(t => t.topic as string),
      requests: store.requests(s.id).map(r => ({
        id: r.id, text: r.text, finalText: ['ACCEPTED', 'NEEDS_INFO', 'INTEGRATED'].includes(r.status) && r.final_text !== r.text ? r.final_text ?? null : null,
        status: REQUEST_STATUS[r.status], createdAt: r.created_at,
      })),
      files: store.sharedFiles(s.id).map(fileOut),
    };
  };
  /** שאלה שפתוחה לתשובה. שאלה פנימית או של פרויקט אחר לא קיימת מבחינת הלקוח. */
  const openQuestion = (c: Row, id: unknown) => {
    const q = db.get(`SELECT * FROM spec_questions WHERE id=? AND spec_id=? AND audience='CLIENT'`, [String(id), c.spec_id]);
    if (!q) throw new HttpError(404, 'השאלה לא נמצאה.');
    // שאלה שהסוכן דילג עליה בזמן שהלקוח ענה: התשובה שלו גוברת, ולכן היא עדיין מתקבלת
    const skippedNow = q.skip_note !== null && store.byId(c.spec_id).stage === 'CLIENT';
    if ((!q.sent_at && !skippedNow) || q.submitted_at || q.deleted_at) throw new HttpError(409, 'השאלה הזו כבר לא פתוחה לתשובה.');
    return q;
  };
  const saved = (c: Row, questionId: string) => {
    if (db.run('UPDATE spec_questions SET skip_note=NULL, sent_at=? WHERE id=? AND skip_note IS NOT NULL', [now(), questionId])) store.bump(c.spec_id);
    store.touch(c.spec_id);
    store.changed(c.project_id);
    return questionOut(db.get('SELECT * FROM spec_questions WHERE id=?', [questionId])!, store.filesOf(questionId));
  };

  router.get('/project', (_req, res) => res.json(projectOut(me(res))));
  router.put('/answers/:qid', writeLimiter, (req, res) => {
    const c = me(res), q = openQuestion(c, req.params.qid);
    const a = parseAnswer(draftOfRow(q), req.body);
    if (!a && q.skip_note !== null) throw new HttpError(409, 'השאלה הזו כבר לא פתוחה לתשובה.');
    db.run('UPDATE spec_questions SET answer=?, answered_by=?, updated_at=? WHERE id=?', [a && JSON.stringify(a), a ? clientActor(c.id) : null, now(), q.id]);
    res.json(saved(c, q.id));
  });
  router.post('/answers/:qid/files', uploadLimiter, (req, res, next) => { openQuestion(me(res), req.params.qid); next(); },
    express.raw({ type: () => true, limit: MAX_CLIENT_FILE_BYTES }),
    auth, // ההעלאה יכולה לקחת זמן, ובינתיים הגישה אולי בוטלה
    (req, res) => {
      const c = me(res), q = openQuestion(c, req.params.qid);
      if (store.filesOf(q.id).length >= MAX_FILES_PER_ANSWER) throw new HttpError(409, `אפשר לצרף עד ${MAX_FILES_PER_ANSWER} קבצים לתשובה.`);
      const f = files.save(req, c.spec_id, { clientId: c.id, questionId: q.id });
      audit(clientActor(c.id), 'project_spec', c.spec_id, 'client_file_add', undefined, f);
      res.status(201).json(saved(c, q.id));
    });
  const file = (c: Row, id: unknown) => {
    const f = db.get('SELECT * FROM spec_files WHERE id=? AND spec_id=?', [String(id), c.spec_id]);
    if (!f) throw new HttpError(404, 'הקובץ לא נמצא.');
    return f;
  };
  router.delete('/files/:fid', writeLimiter, (req, res) => {
    const c = me(res), f = file(c, req.params.fid);
    if (!f.question_id) throw new HttpError(404, 'הקובץ לא נמצא.');
    const q = openQuestion(c, f.question_id);
    files.remove(f);
    audit(clientActor(c.id), 'project_spec', c.spec_id, 'client_file_delete', { id: f.id, name: f.name });
    res.json(saved(c, q.id));
  });
  router.get('/files/:fid', (req, res) => {
    const c = me(res), f = file(c, req.params.fid);
    if (f.question_id && !sentQuestions(c.spec_id).some(q => q.id === f.question_id)) throw new HttpError(404, 'הקובץ לא נמצא.');
    files.send(f, req, res);
  });
  /** הלקוח סיים נושא וממשיך. התשובות נשארות פתוחות לתיקון; הסוכן קורא אותן ואולי מוסיף שאלות המשך. */
  router.post('/topics/continue', interviewLimiter, (req, res) => {
    const c = me(res);
    const { topic } = z.object({ topic: z.string('חסר נושא').min(1, 'חסר נושא').max(100, 'הנושא לא תקין') }).parse(req.body ?? {});
    if (runs.interview(c.spec_id, topic, clientActor(c.id))) store.changed(c.project_id);
    res.json(projectOut(c));
  });
  router.post('/submit', writeLimiter, (req, res) => {
    const c = me(res), open = openQuestions(c.spec_id), of = store.answerFiles(c.spec_id);
    if (!open.length) throw new HttpError(409, 'אין שאלות פתוחות להגשה.');
    // מגישים רק את מה שהלקוח ראה: אם המפתח הוסיף, הוריד או שינה שאלה בינתיים, שום דבר לא מוגש
    const { questions } = z.object({ questions: z.array(z.object({ id: z.string(), stamp: z.string() }), 'חסרה רשימת השאלות שמוגשות') }).parse(req.body ?? {});
    const shown = new Map(questions.map(q => [q.id, q.stamp]));
    if (shown.size !== open.length || open.some(q => shown.get(q.id) !== stampOf(q))) throw new HttpError(409, 'השאלות השתנו בינתיים. עברו עליהן ושלחו שוב.', { changed: true });
    const missing = open.filter(q => q.required && !isAnswered(q, of(q.id))).map(q => q.id);
    if (missing.length) throw new HttpError(400, 'יש שאלות חובה שעוד לא נענו.', { missing });
    const actor = clientActor(c.id);
    db.tx(() => {
      store.submit(c.spec_id, open, actor);
      // שאלה שנמחקה בזמן שהייתה אצל הלקוח לא תחזור אליו אם ישחזרו אותה, אלא רק בשליחה הבאה
      db.run('UPDATE spec_questions SET sent_at=NULL WHERE spec_id=? AND submitted_at IS NULL', [c.spec_id]);
      db.run(`UPDATE project_specs SET stage='REVIEW' WHERE id=? AND stage='CLIENT'`, [c.spec_id]);
      // הסבב נגמר: שאלות המשך שעוד בהכנה נזרקות, והעדכון של האפיון יקרא את כל התשובות
      db.run('UPDATE spec_topics SET run_id=NULL, runs=0, asked_hash=NULL WHERE spec_id=?', [c.spec_id]);
    });
    runs.kick(c.spec_id, actor);
    store.changed(c.project_id);
    store.notice(store.byId(c.spec_id), `התקבלו תשובות מ${c.name} בפרויקט "${c.project_name}".`);
    res.json(projectOut(c));
  });
  router.post('/requests', writeLimiter, (req, res) => {
    const c = me(res);
    const { text } = z.object({ text: z.string('הבקשה ריקה').trim().min(1, 'הבקשה ריקה').max(5000, 'הבקשה ארוכה מדי (עד 5,000 תווים)') }).parse(req.body ?? {});
    if (db.get(`SELECT COUNT(*) n FROM spec_requests WHERE spec_id=? AND status='WAITING'`, [c.spec_id])!.n >= MAX_WAITING)
      throw new HttpError(409, 'יש כבר הרבה בקשות שמחכות לתשובה. אפשר לשלוח עוד אחרי שהן יטופלו.');
    const id = newId();
    db.run('INSERT INTO spec_requests(id,spec_id,client_id,text,created_at) VALUES(?,?,?,?,?)', [id, c.spec_id, c.id, text, now()]);
    store.touch(c.spec_id);
    audit(clientActor(c.id), 'project_spec', c.spec_id, 'client_request', undefined, { id });
    store.changed(c.project_id);
    store.notice(store.byId(c.spec_id), `בקשה חדשה מ${c.name} בפרויקט "${c.project_name}".`);
    res.status(201).json(projectOut(c));
  });
  // נתיב לא מוכר נעצר כאן, ולא ממשיך לנתיבים של העובדים
  router.use((_req, _res, next) => next(new HttpError(404, 'הנתיב לא נמצא.')));
  return router;
}
