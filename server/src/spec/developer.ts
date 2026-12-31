import { Request, RequestHandler, Response, Router } from 'express';
import { z } from 'zod';
import { newId, Row } from '../db';
import { HttpError } from '../errors';
import type { QuestionDraft, SpecAgent } from '../services/aiSpec';
import type { Access } from './access';
import { parseAnswer } from './answers';
import { applyProposal, chatOut } from './chat';
import type { Content } from './content';
import type { SpecFiles } from './files';
import { NO_AI, Runs } from './runs';
import { draftOfRow, isAnswered, now, Store } from './store';

type User = { id: string; role: 'EMPLOYEE' | 'MANAGER'; name: string };
export interface DeveloperDeps {
  store: Store; content: Content; files: SpecFiles; runs: Runs; access: Access;
  agent: () => SpecAgent | null | undefined;
  mailEnabled: () => boolean;
  me: (res: Response) => User;
  visibleProject: (id: string, res: Response) => Row;
  aiLimiter: RequestHandler; uploadLimiter: RequestHandler; rawFile: RequestHandler;
}

const MAX_CLIENTS = 20;
const idea = z.string('חסר תיאור של הרעיון').trim().min(1, 'חסר תיאור של הרעיון').max(20_000, 'הרעיון ארוך מדי (עד 20,000 תווים)');
const guidance = z.string('ההנחיות לסוכן לא תקינות').trim().max(5000, 'ההנחיות ארוכות מדי (עד 5,000 תווים)');
const questionFields = z.object({
  topic: z.string('חסר נושא לשאלה').trim().min(1, 'חסר נושא לשאלה').max(100, 'הנושא ארוך מדי (עד 100 תווים)'),
  text: z.string('חסר נוסח השאלה').trim().min(1, 'חסר נוסח השאלה').max(2000, 'השאלה ארוכה מדי (עד 2,000 תווים)'),
  hint: z.string('ההסבר לא תקין').trim().max(1000, 'ההסבר ארוך מדי (עד 1,000 תווים)'),
  audience: z.enum(['CLIENT', 'DEVELOPER'], 'יש לבחור מי עונה על השאלה'),
  required: z.boolean('יש לציין אם השאלה חובה'),
  type: z.enum(['TEXT', 'SINGLE', 'MULTI', 'YESNO', 'NUMBER', 'DATE'], 'סוג התשובה לא מוכר'),
  options: z.array(z.string('אפשרות לא תקינה').trim().min(1, 'יש אפשרות ריקה ברשימה').max(200, 'אפשרות ארוכה מדי (עד 200 תווים)'), 'רשימת האפשרויות לא תקינה').max(12, 'אפשר להוסיף עד 12 אפשרויות'),
  allowOther: z.boolean('הבחירה "אחר" לא תקינה'),
});
const newQuestion = questionFields.extend({ hint: questionFields.shape.hint.default(''), options: questionFields.shape.options.default([]), allowOther: questionFields.shape.allowOther.default(false) });
const sectionTitle = z.string('חסרה כותרת לסעיף').trim().min(1, 'חסרה כותרת לסעיף').max(200, 'הכותרת ארוכה מדי (עד 200 תווים)');
const sectionBody = z.string('תוכן הסעיף לא תקין').max(50_000, 'הסעיף ארוך מדי (עד 50,000 תווים)');
const clientName = z.string('חסר שם').trim().min(1, 'חסר שם').max(100, 'השם ארוך מדי (עד 100 תווים)');

/** אפשרויות יש רק בשאלות בחירה, ושם צריך לפחות שתיים שונות */
const checkShape = (q: QuestionDraft): QuestionDraft => {
  if (q.type !== 'SINGLE' && q.type !== 'MULTI') return { ...q, options: [], allowOther: false };
  if (new Set(q.options).size !== q.options.length) throw new HttpError(400, 'יש אפשרות שמופיעה פעמיים.');
  if (q.options.length < 2) throw new HttpError(400, 'בשאלת בחירה צריך לפחות שתי אפשרויות.');
  return q;
};

/** הנתיבים של הצוות. כל עובד שרואה את הפרויקט רשאי לקרוא ולפעול. */
export function createDeveloperRouter({ store, content, files, runs, access, agent, mailEnabled, me, visibleProject, aiLimiter, uploadLimiter, rawFile }: DeveloperDeps) {
  const { db, audit } = store;
  const router = Router();
  const BASE = '/projects/:id/spec-agent';

  /** כלל ההרשאה היחיד של הסוכן */
  const project = (req: Request, res: Response) => visibleProject(String(req.params.id), res);
  const spec = (req: Request, res: Response) => {
    const s = store.byProject(project(req, res).id);
    if (!s) throw new HttpError(404, 'עדיין אין אפיון של הסוכן בפרויקט הזה.');
    return s;
  };
  const reply = (res: Response, s: Row, status = 200) => {
    store.changed(s.project_id);
    res.status(status).json(store.specOut(store.byId(s.id)));
  };
  /** עריכת תוכן: רק לפני אישור, בטרנזקציה, ועם revision חדש אם משהו השתנה */
  const edit = (s: Row, res: Response, action: string, fn: () => boolean | void, entityId?: string) => {
    store.assertEditable(s);
    db.tx(() => {
      if (fn() === false) return;
      store.settleStage(s.id);
      store.bump(s.id);
      audit(me(res).id, 'project_spec', s.id, action, undefined, entityId ? { id: entityId } : undefined);
    });
  };
  const requireAgent = () => {
    const a = agent();
    if (!a) throw new HttpError(503, NO_AI);
    return a;
  };
  const row = (table: 'spec_clients' | 'spec_requests' | 'spec_messages' | 'spec_files' | 'spec_versions', s: Row, id: unknown, missing: string) => {
    const r = db.get(`SELECT * FROM ${table} WHERE id=? AND spec_id=?`, [String(id), s.id]);
    if (!r) throw new HttpError(404, missing);
    return r;
  };

  // ---------- האפיון ----------
  router.get(BASE, (req, res) => {
    const s = store.byProject(project(req, res).id);
    res.json({ aiEnabled: !!agent(), mailEnabled: mailEnabled(), spec: s ? store.specOut(s) : null });
  });
  router.post(BASE, aiLimiter, (req, res) => {
    const p = project(req, res);
    const b = z.object({ idea, guidance: guidance.default('') }).parse(req.body ?? {});
    if (store.byProject(p.id)) throw new HttpError(409, 'כבר קיים אפיון של הסוכן בפרויקט הזה.');
    const id = newId(), at = now(), a = agent();
    db.tx(() => {
      db.run('INSERT INTO project_specs(id,project_id,idea,guidance,run_error,created_by_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
        [id, p.id, b.idea, b.guidance, a ? null : `הרעיון נשמר, אבל ${NO_AI}`, me(res).id, at, at]);
      audit(me(res).id, 'project_spec', id, 'create', undefined, { projectId: p.id, ideaLength: b.idea.length, guidanceLength: b.guidance.length });
    });
    if (a) runs.start(id, 'ANALYZE', a, me(res).id);
    reply(res, store.byId(id), 201);
  });
  router.patch(BASE, (req, res) => {
    const s = spec(req, res);
    const b = z.object({ idea: idea.optional(), guidance: guidance.optional(), shareStatus: z.boolean('הבחירה לא תקינה').optional() }).parse(req.body ?? {});
    const newIdea = b.idea !== undefined && b.idea !== s.idea;
    if (newIdea) {
      if (s.run_id) throw new HttpError(409, 'אי אפשר לשנות את הרעיון בזמן שהסוכן עובד.');
      store.assertEditable(s);
    }
    const next = { idea: b.idea ?? s.idea, guidance: b.guidance ?? s.guidance, share: b.shareStatus === undefined ? s.share_status : b.shareStatus ? 1 : 0 };
    db.tx(() => {
      db.run('UPDATE project_specs SET idea=?, guidance=?, share_status=?, idea_changed=?, updated_at=? WHERE id=?',
        [next.idea, next.guidance, next.share, newIdea && s.stage !== 'IDEA' ? 1 : s.idea_changed, now(), s.id]);
      audit(me(res).id, 'project_spec', s.id, 'update', undefined, { ideaChanged: newIdea, guidanceChanged: next.guidance !== s.guidance, shareStatus: !!next.share });
    });
    reply(res, s);
  });
  router.post(`${BASE}/analyze`, aiLimiter, (req, res) => {
    const s = spec(req, res);
    store.assertEditable(s);
    if (s.run_id) throw new HttpError(409, 'הסוכן כבר עובד על האפיון.');
    if (s.stage === 'CLIENT') throw new HttpError(409, 'האפיון נמצא אצל הלקוח. חזרו לשלב העריכה כדי לנתח שוב.');
    runs.start(s.id, 'ANALYZE', requireAgent(), me(res).id);
    reply(res, s, 202);
  });
  router.post(`${BASE}/update`, aiLimiter, (req, res) => {
    const s = spec(req, res);
    if (s.run_id) throw new HttpError(409, 'הסוכן כבר עובד על האפיון.');
    if (!store.hasPending(s.id)) throw new HttpError(409, 'אין תשובות או בקשות שמחכות לשילוב.');
    if (s.stage === 'IDEA') throw new HttpError(409, 'קודם צריך ניתוח של הרעיון. המידע שמחכה ישולב מיד אחריו.');
    runs.start(s.id, 'UPDATE', requireAgent(), me(res).id);
    reply(res, s, 202);
  });

  // ---------- שאלות ----------
  const qid = (req: Request) => String(req.params.qid);
  router.post(`${BASE}/questions`, (req, res) => {
    const s = spec(req, res);
    const q = checkShape(newQuestion.parse(req.body ?? {}));
    edit(s, res, 'question_add', () => { content.addQuestion(s.id, q, { edited: true }); });
    reply(res, s, 201);
  });
  router.patch(`${BASE}/questions/:qid`, (req, res) => {
    const s = spec(req, res), q = content.question(s.id, qid(req));
    const next = checkShape({ ...draftOfRow(q), ...questionFields.partial().parse(req.body ?? {}) });
    edit(s, res, 'question_update', () => content.updateQuestion(q, next), q.id);
    reply(res, s);
  });
  router.delete(`${BASE}/questions/:qid`, (req, res) => {
    const s = spec(req, res), q = content.question(s.id, qid(req));
    edit(s, res, 'question_delete', () => { content.deleteQuestion(q); }, q.id);
    reply(res, s);
  });
  router.post(`${BASE}/questions/:qid/restore`, (req, res) => {
    const s = spec(req, res), q = content.question(s.id, qid(req), true);
    edit(s, res, 'question_restore', () => { content.restoreQuestion(q); }, q.id);
    reply(res, s);
  });
  router.post(`${BASE}/questions/:qid/move`, (req, res) => {
    const s = spec(req, res), q = content.question(s.id, qid(req));
    const { direction } = z.object({ direction: z.union([z.literal(1), z.literal(-1)], 'כיוון לא תקין') }).parse(req.body ?? {});
    edit(s, res, 'question_move', () => content.moveQuestion(q, direction), q.id);
    reply(res, s);
  });
  router.post(`${BASE}/questions/:qid/unskip`, (req, res) => {
    const s = spec(req, res), q = content.question(s.id, qid(req));
    edit(s, res, 'question_unskip', () => content.unskipQuestion(q), q.id);
    reply(res, s);
  });
  router.put(`${BASE}/topics`, (req, res) => {
    const s = spec(req, res);
    const b = z.object({ topic: questionFields.shape.topic, direct: z.boolean('הבחירה לא תקינה') }).parse(req.body ?? {});
    store.assertEditable(s);
    if (!store.questions(s.id).some(q => q.topic === b.topic)) throw new HttpError(404, 'הנושא לא נמצא.');
    db.tx(() => {
      store.setDirect(s.id, b.topic, b.direct);
      store.touch(s.id);
      audit(me(res).id, 'project_spec', s.id, 'topic_direct', undefined, { topic: b.topic, direct: b.direct });
    });
    reply(res, s);
  });
  router.put(`${BASE}/questions/:qid/answer`, (req, res) => {
    const s = spec(req, res), q = content.question(s.id, qid(req));
    store.assertEditable(s);
    if (q.audience !== 'DEVELOPER') throw new HttpError(409, 'על השאלה הזו עונה הלקוח.');
    if (q.submitted_at) throw new HttpError(409, 'התשובה כבר הוגשה. אפשר להוסיף שאלה חדשה.');
    const a = parseAnswer(draftOfRow(q), req.body);
    db.run('UPDATE spec_questions SET answer=?, answered_by=?, is_new=0, updated_at=? WHERE id=?', [a && JSON.stringify(a), a ? me(res).id : null, now(), q.id]);
    store.touch(s.id);
    reply(res, s);
  });
  router.post(`${BASE}/answers/submit`, (req, res) => {
    const s = spec(req, res);
    store.assertEditable(s);
    if (s.stage === 'IDEA') throw new HttpError(409, 'קודם צריך ניתוח של הרעיון.');
    const list = store.questions(s.id).filter(q => q.audience === 'DEVELOPER' && !q.submitted_at && isAnswered(q, []));
    if (!list.length) throw new HttpError(409, 'אין תשובות חדשות להגשה.');
    db.tx(() => store.submit(s.id, list, me(res).id));
    runs.kick(s.id, me(res).id);
    reply(res, s);
  });

  // ---------- סעיפים וגרסאות ----------
  const sid = (req: Request) => String(req.params.sid);
  router.post(`${BASE}/sections`, (req, res) => {
    const s = spec(req, res);
    const b = z.object({ title: sectionTitle, body: sectionBody.default('') }).parse(req.body ?? {});
    edit(s, res, 'section_add', () => { content.addSection(s.id, b.title, b.body); });
    reply(res, s, 201);
  });
  router.patch(`${BASE}/sections/:sid`, (req, res) => {
    const s = spec(req, res), x = content.section(s.id, sid(req));
    const b = z.object({ title: sectionTitle.optional(), body: sectionBody.optional(), revision: z.number('חסר מספר הגרסה של הסעיף').int() }).parse(req.body ?? {});
    store.assertEditable(s);
    if (b.revision !== x.revision) throw new HttpError(409, 'הסעיף השתנה בינתיים. העתיקו את מה שכתבתם, רעננו ונסו שוב.');
    edit(s, res, 'section_update', () => content.updateSection(x, b.title ?? x.title, b.body ?? x.body), x.id);
    reply(res, s);
  });
  router.delete(`${BASE}/sections/:sid`, (req, res) => {
    const s = spec(req, res), x = content.section(s.id, sid(req));
    edit(s, res, 'section_delete', () => { content.deleteSection(x); }, x.id);
    reply(res, s);
  });
  router.post(`${BASE}/sections/:sid/restore`, (req, res) => {
    const s = spec(req, res), x = content.section(s.id, sid(req), true);
    edit(s, res, 'section_restore', () => { content.restoreSection(x); }, x.id);
    reply(res, s);
  });
  const VERSION_SELECT = 'SELECT v.*, e.name creator_name FROM spec_versions v LEFT JOIN employees e ON e.id=v.created_by_id WHERE v.spec_id=?';
  const versionOut = (v: Row) => ({ id: v.id, number: v.number, reason: v.reason, approved: !!v.approved, createdByName: v.creator_name ?? null, createdAt: v.created_at });
  router.get(`${BASE}/versions`, (req, res) => {
    res.json(db.all(`${VERSION_SELECT} ORDER BY v.number DESC`, [spec(req, res).id]).map(versionOut));
  });
  router.get(`${BASE}/versions/:vid`, (req, res) => {
    const v = db.get(`${VERSION_SELECT} AND v.id=?`, [spec(req, res).id, String(req.params.vid)]);
    if (!v) throw new HttpError(404, 'הגרסה לא נמצאה.');
    res.json({ ...versionOut(v), content: JSON.parse(v.content) });
  });

  // ---------- מעבר בין שלבים ----------
  router.post(`${BASE}/send`, async (req, res) => {
    const s = spec(req, res);
    store.assertEditable(s);
    if (s.stage === 'IDEA') throw new HttpError(409, 'קודם צריך ניתוח של הרעיון.');
    const list = store.questions(s.id).filter(q => q.audience === 'CLIENT' && !q.sent_at && !q.submitted_at && q.skip_note === null);
    if (!list.length) throw new HttpError(409, 'אין שאלות חדשות לשליחה.');
    const clients = db.all('SELECT * FROM spec_clients WHERE spec_id=? AND active=1', [s.id]);
    if (!clients.length) throw new HttpError(409, 'צריך להוסיף קודם מישהו מהלקוח שיקבל את השאלות.');
    access.requireBase();
    const at = now();
    db.tx(() => {
      for (const q of list) db.run('UPDATE spec_questions SET sent_at=?, is_new=0 WHERE id=?', [at, q.id]);
      db.run('UPDATE spec_clients SET invited_at=? WHERE spec_id=? AND active=1', [at, s.id]);
      db.run(`UPDATE project_specs SET stage='CLIENT' WHERE id=?`, [s.id]);
      store.bump(s.id);
      audit(me(res).id, 'project_spec', s.id, 'send', undefined, { questions: list.length, clients: clients.length });
    });
    store.changed(s.project_id);
    // כישלון של מייל לא מבטל את השליחה. הוא מופיע ברשימת המיילים.
    await Promise.all(clients.map(c => access.sendQuestions(c, s.project_name)));
    reply(res, s);
  });
  router.post(`${BASE}/back`, (req, res) => {
    const s = spec(req, res);
    if (s.stage !== 'CLIENT' && s.stage !== 'APPROVED') throw new HttpError(409, 'האפיון כבר בשלב העריכה.');
    db.tx(() => {
      db.run('UPDATE spec_questions SET sent_at=NULL WHERE spec_id=? AND submitted_at IS NULL', [s.id]);
      db.run(`UPDATE project_specs SET stage='REVIEW', approved_at=NULL, approved_by_id=NULL WHERE id=?`, [s.id]);
      store.dropFollowUps(s.id);
      store.bump(s.id);
      audit(me(res).id, 'project_spec', s.id, 'back', { stage: s.stage });
    });
    reply(res, s);
  });
  router.post(`${BASE}/approve`, (req, res) => {
    const s = spec(req, res);
    const b = z.object({ revision: z.number('חסר מספר הגרסה שמאשרים').int() }).parse(req.body ?? {});
    if (s.stage !== 'REVIEW') throw new HttpError(409, s.stage === 'APPROVED' ? 'האפיון כבר אושר.' : 'אפשר לאשר רק משלב הבדיקה והעריכה.');
    if (s.revision !== b.revision) throw new HttpError(409, 'האפיון השתנה בינתיים. עברו על התוצאה המעודכנת ואשרו שוב.');
    const [blocker] = store.blockers(s);
    if (blocker) throw new HttpError(409, blocker);
    db.tx(() => {
      store.saveVersion(s, 'אפיון מאושר', true, me(res).id);
      db.run(`UPDATE project_specs SET stage='APPROVED', approved_at=?, approved_by_id=?, updated_at=? WHERE id=?`, [now(), me(res).id, now(), s.id]);
      audit(me(res).id, 'project_spec', s.id, 'approve', undefined, { revision: b.revision });
    });
    reply(res, s);
  });

  // ---------- בקשות של הלקוח ----------
  const request = (s: Row, req: Request) => row('spec_requests', s, req.params.rid, 'הבקשה לא נמצאה.');
  router.post(`${BASE}/requests/:rid/accept`, (req, res) => {
    const s = spec(req, res), r = request(s, req);
    const { text } = z.object({ text: z.string('חסר נוסח הבקשה').trim().min(1, 'חסר נוסח הבקשה').max(5000, 'הבקשה ארוכה מדי (עד 5,000 תווים)') }).parse(req.body ?? {});
    if (r.status !== 'WAITING') throw new HttpError(409, 'הבקשה כבר טופלה.');
    db.tx(() => {
      db.run(`UPDATE spec_requests SET status='ACCEPTED', final_text=?, decided_by_id=?, decided_at=? WHERE id=?`, [text, me(res).id, now(), r.id]);
      if (s.stage === 'APPROVED') {
        db.run(`UPDATE project_specs SET stage='REVIEW', approved_at=NULL, approved_by_id=NULL WHERE id=?`, [s.id]);
        store.bump(s.id);
      }
      audit(me(res).id, 'project_spec', s.id, 'request_accept', undefined, { id: r.id, changed: text !== r.text });
    });
    runs.kick(s.id, me(res).id);
    reply(res, s);
  });
  router.post(`${BASE}/requests/:rid/reject`, (req, res) => {
    const s = spec(req, res), r = request(s, req);
    if (r.status !== 'WAITING' && r.status !== 'NEEDS_INFO') throw new HttpError(409, 'הבקשה כבר טופלה.');
    db.tx(() => {
      db.run(`UPDATE spec_requests SET status='REJECTED', decided_by_id=?, decided_at=? WHERE id=?`, [me(res).id, now(), r.id]);
      if (db.run('UPDATE spec_questions SET deleted_at=? WHERE request_id=? AND submitted_at IS NULL AND deleted_at IS NULL', [now(), r.id])) {
        store.settleStage(s.id);
        store.bump(s.id);
      }
      audit(me(res).id, 'project_spec', s.id, 'request_reject', { status: r.status }, { id: r.id });
    });
    reply(res, s);
  });
  router.post(`${BASE}/requests/:rid/reopen`, (req, res) => {
    const s = spec(req, res), r = request(s, req);
    if (r.status !== 'REJECTED') throw new HttpError(409, 'אפשר להחזיר רק בקשה שנדחתה.');
    db.run(`UPDATE spec_requests SET status='WAITING', final_text=NULL, note=NULL, decided_by_id=NULL, decided_at=NULL WHERE id=?`, [r.id]);
    audit(me(res).id, 'project_spec', s.id, 'request_reopen', undefined, { id: r.id });
    reply(res, s);
  });

  // ---------- אנשי הקשר אצל הלקוח ----------
  const client = (s: Row, req: Request) => row('spec_clients', s, req.params.cid, 'איש הקשר לא נמצא.');
  router.post(`${BASE}/clients`, (req, res) => {
    const s = spec(req, res);
    const b = z.object({ name: clientName, email: z.string('חסרה כתובת אימייל').trim().toLowerCase().max(200, 'כתובת האימייל ארוכה מדי').email('כתובת אימייל לא תקינה') }).parse(req.body ?? {});
    if (db.get('SELECT 1 x FROM spec_clients WHERE spec_id=? AND email=?', [s.id, b.email])) throw new HttpError(409, 'הכתובת הזו כבר נמצאת ברשימה.');
    if (db.get('SELECT COUNT(*) n FROM spec_clients WHERE spec_id=?', [s.id])!.n >= MAX_CLIENTS) throw new HttpError(409, `אפשר להוסיף עד ${MAX_CLIENTS} אנשי קשר.`);
    const id = newId();
    db.run('INSERT INTO spec_clients(id,spec_id,name,email,created_at) VALUES(?,?,?,?,?)', [id, s.id, b.name, b.email, now()]);
    audit(me(res).id, 'project_spec', s.id, 'client_add', undefined, { id });
    reply(res, s, 201);
  });
  router.patch(`${BASE}/clients/:cid`, (req, res) => {
    const s = spec(req, res), c = client(s, req);
    const b = z.object({ name: clientName.optional(), active: z.boolean('הבחירה לא תקינה').optional() }).parse(req.body ?? {});
    db.tx(() => {
      if (b.name !== undefined) db.run('UPDATE spec_clients SET name=? WHERE id=?', [b.name, c.id]);
      if (b.active === false) access.revoke(c.id);
      if (b.active === true) db.run('UPDATE spec_clients SET active=1 WHERE id=?', [c.id]);
      audit(me(res).id, 'project_spec', s.id, 'client_update', { active: !!c.active }, { id: c.id, active: b.active ?? !!c.active });
    });
    reply(res, s);
  });
  router.post(`${BASE}/clients/:cid/invite`, async (req, res) => {
    const s = spec(req, res), c = client(s, req);
    if (!c.active) throw new HttpError(409, 'הגישה של איש הקשר הזה מבוטלת.');
    access.requireBase();
    db.run('UPDATE spec_clients SET invited_at=? WHERE id=?', [now(), c.id]);
    audit(me(res).id, 'project_spec', s.id, 'client_invite', undefined, { id: c.id });
    await access.sendInvite(c, s.project_name);
    reply(res, s);
  });
  router.get(`${BASE}/mails`, (req, res) => {
    res.json(db.all('SELECT * FROM spec_outbox WHERE spec_id=? ORDER BY created_at DESC, rowid DESC LIMIT 50', [spec(req, res).id]).map(m => ({
      id: m.id, to: m.to_email, subject: m.subject, body: m.body, status: m.status, error: m.error ?? null, createdAt: m.created_at,
    })));
  });

  // ---------- קבצים וקישורים ----------
  router.post(`${BASE}/files`, uploadLimiter, (req, res, next) => { spec(req, res); next(); }, rawFile, (req, res) => {
    const s = spec(req, res);
    const f = files.save(req, s.id, { employeeId: me(res).id });
    audit(me(res).id, 'project_spec', s.id, 'share_file', undefined, f);
    reply(res, s, 201);
  });
  router.post(`${BASE}/links`, (req, res) => {
    const s = spec(req, res);
    const b = z.object({
      title: z.string('חסר שם לקישור').trim().min(1, 'חסר שם לקישור').max(200, 'השם ארוך מדי (עד 200 תווים)'),
      url: z.string('חסרה כתובת').trim().max(2000, 'הכתובת ארוכה מדי').refine(u => /^https?:\/\//i.test(u) && URL.canParse(u), 'הכתובת צריכה להתחיל ב-http או ב-https'),
    }).parse(req.body ?? {});
    files.addLink(s.id, me(res).id, b.title, b.url);
    audit(me(res).id, 'project_spec', s.id, 'share_link', undefined, { title: b.title });
    reply(res, s, 201);
  });
  router.delete(`${BASE}/files/:fid`, (req, res) => {
    const s = spec(req, res), f = row('spec_files', s, req.params.fid, 'הקובץ לא נמצא.');
    if (!f.employee_id) throw new HttpError(404, 'הקובץ לא נמצא.');
    files.remove(f);
    audit(me(res).id, 'project_spec', s.id, 'unshare', { name: f.name });
    reply(res, s);
  });
  router.get(`${BASE}/files/:fid`, (req, res) => {
    const s = spec(req, res), f = row('spec_files', s, req.params.fid, 'הקובץ לא נמצא.');
    // קובץ שהלקוח צירף מוצג למפתח רק אחרי ההגשה, כמו התשובה עצמה
    if (f.question_id && !db.get('SELECT 1 x FROM spec_questions WHERE id=? AND submitted_at IS NOT NULL', [f.question_id])) throw new HttpError(404, 'הקובץ לא נמצא.');
    files.send(f, req, res);
  });

  // ---------- שיחה עם הסוכן ----------
  router.get(`${BASE}/chat`, (req, res) => res.json(chatOut(store, spec(req, res))));
  router.post(`${BASE}/chat`, aiLimiter, (req, res) => {
    const s = spec(req, res);
    const b = z.object({
      text: z.string('ההודעה ריקה').trim().min(1, 'ההודעה ריקה').max(4000, 'ההודעה ארוכה מדי (עד 4,000 תווים)'), questionId: z.string().nullable().optional(),
    }).parse(req.body ?? {});
    if (b.questionId) content.question(s.id, b.questionId);
    if (s.chat_run_id) throw new HttpError(409, 'הסוכן עדיין עונה על ההודעה הקודמת.');
    runs.chat(s, requireAgent(), me(res).id, b.text, b.questionId ?? null);
    store.changed(s.project_id);
    res.status(202).json(chatOut(store, store.byId(s.id)));
  });
  const proposal = (s: Row, req: Request) => {
    const m = row('spec_messages', s, req.params.mid, 'ההצעה לא נמצאה.');
    if (m.proposal_status !== 'PENDING') throw new HttpError(409, 'ההצעה כבר טופלה.');
    return m;
  };
  router.post(`${BASE}/chat/:mid/apply`, (req, res) => {
    const s = spec(req, res), m = proposal(s, req);
    edit(s, res, 'proposal_apply', () => {
      applyProposal(content, s.id, m.proposal);
      db.run(`UPDATE spec_messages SET proposal_status='APPLIED' WHERE id=?`, [m.id]);
    }, m.id);
    reply(res, s);
  });
  router.post(`${BASE}/chat/:mid/dismiss`, (req, res) => {
    const s = spec(req, res), m = proposal(s, req);
    db.run(`UPDATE spec_messages SET proposal_status='DISMISSED' WHERE id=?`, [m.id]);
    audit(me(res).id, 'project_spec', s.id, 'proposal_dismiss', undefined, { id: m.id });
    reply(res, s);
  });

  // ---------- מה מחכה לטיפול ----------
  router.get('/spec-agent/attention', (_req, res) => {
    const count = (n: number, one: string, many: string) => (n === 0 ? [] : [n === 1 ? one : `${n} ${many}`]);
    res.json(db.all(`SELECT s.id, s.project_id, s.run_error,
        (SELECT COUNT(*) FROM spec_requests r WHERE r.spec_id=s.id AND r.status='WAITING') waiting,
        (SELECT COUNT(*) FROM spec_questions q WHERE q.spec_id=s.id AND q.audience='DEVELOPER' AND q.required=1 AND q.submitted_at IS NULL AND q.deleted_at IS NULL) open
      FROM project_specs s JOIN projects p ON p.id=s.project_id ${me(res).role === 'MANAGER' ? '' : 'WHERE p.active=1'}`).flatMap(s => {
      const texts = [
        ...count(s.waiting, 'בקשה מהלקוח מחכה להחלטה', 'בקשות מהלקוח מחכות להחלטה'), ...(s.run_error ? ['הפעולה האחרונה של הסוכן נכשלה'] : []),
        ...count(s.open, 'שאלת חובה מחכה לתשובה שלך', 'שאלות חובה מחכות לתשובה שלך'),
      ];
      return texts.length ? [{ projectId: s.project_id, text: texts.join(', ') }] : [];
    }));
  });
  return router;
}
