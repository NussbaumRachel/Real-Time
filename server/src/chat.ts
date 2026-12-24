import express, { Request, RequestHandler, Response } from 'express';
import type { Server as IOServer } from 'socket.io';
import { z } from 'zod';
import { DB, newId, Row } from './db';
import { HttpError } from './errors';
import { MAX_COMMENT_ATTACHMENTS } from './services/attachments';

/**
 * צ'אט כללי בין עובדים, לא קשור למשימה: שיחות אישיות (DM) וקבוצות.
 * פרטיות: רק חברי שיחה רואים אותה ואת הקבצים שבה, גם לא מנהל.
 * זמן אמת: כל הודעה נשלחת ב-Socket.IO לחדר user:<id> של כל חבר, וכך מגיעה לכל הלשוניות והמכשירים שלו.
 */

export const MAX_GROUP_MEMBERS = 50;
export const MAX_CHAT_BODY = 4000;
const PAGE = 50;

type Me = { id: string; name: string; role: string };
type AttachmentOut = { id: string; name: string; size: number; inline: boolean; createdAt: string };

export interface ChatDeps {
  db: DB;
  io: () => IOServer | undefined;
  me: (res: Response) => Me;
  storeUpload: (req: Request, res: Response, owner: { chatId: string }) => Row;
  attachmentOut: (a: Row) => AttachmentOut;
  /** מוחק את הקובץ עצמו מהדיסק (הרשומה נמחקת בנפרד) */
  removeFile: (id: string) => void;
  audit: (actor: string, entity: string, entityId: string, action: string, before?: unknown, after?: unknown) => void;
  uploadLimiter: RequestHandler;
  messageLimiter: RequestHandler;
  rawFile: RequestHandler;
}

/** האם העובד חבר בשיחה. משמש גם להרשאת צפייה בקבצים מצורפים של הצ'אט. */
export const isChatMember = (db: DB, conversationId: string, employeeId: string) =>
  !!db.get('SELECT 1 x FROM chat_members WHERE conversation_id=? AND employee_id=?', [conversationId, employeeId]);

/** מפתח שיחה אישית: שני המזהים ממוינים, כך שלכל זוג עובדים יש שיחה אחת בלבד */
const dmKey = (a: string, b: string) => [a, b].sort().join(':');

export function createChatRouter(d: ChatDeps) {
  const { db, me } = d;
  const r = express.Router();
  const now = () => new Date().toISOString();

  const membersOf = (cid: string) =>
    db.all(`SELECT e.id, e.name, e.active FROM chat_members m JOIN employees e ON e.id=m.employee_id
            WHERE m.conversation_id=? ORDER BY e.name`, [cid]).map(e => ({ id: e.id as string, name: e.name as string, active: !!e.active }));
  const memberIds = (cid: string) => db.all('SELECT employee_id id FROM chat_members WHERE conversation_id=?', [cid]).map(r => r.id as string);

  const filesOf = (ids: string[]) => {
    const m = new Map<string, AttachmentOut[]>();
    if (!ids.length) return m;
    for (const a of db.all(`SELECT * FROM attachments WHERE chat_message_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at, rowid`, ids))
      m.set(a.chat_message_id, [...(m.get(a.chat_message_id) ?? []), d.attachmentOut(a)]);
    return m;
  };
  const MSG_SELECT = 'SELECT m.*, e.name author_name FROM chat_messages m JOIN employees e ON e.id=m.author_id';
  const messageOut = (m: Row, files: AttachmentOut[] = []) => ({
    id: m.id as string, conversationId: m.conversation_id as string, authorId: m.author_id as string, authorName: m.author_name as string,
    kind: m.kind as 'TEXT' | 'SYSTEM', body: m.body as string, createdAt: m.created_at as string, attachments: files,
    deletedFiles: (m.deleted_files ?? 0) as number,
  });

  /** סיכום שיחה לרשימת השיחות של עובד מסוים: שם תצוגה, משתתפים, הודעה אחרונה ומספר שלא נקראו */
  const conversationOut = (c: Row, userId: string) => {
    const members = membersOf(c.id);
    const other = c.kind === 'DM' ? members.find(m => m.id !== userId) : undefined;
    const mine = db.get('SELECT last_read_at, cleared_at FROM chat_members WHERE conversation_id=? AND employee_id=?', [c.id, userId]);
    const cleared = (mine?.cleared_at ?? '') as string;
    const last = db.get(`${MSG_SELECT} WHERE m.conversation_id=? AND m.created_at>? ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1`, [c.id, cleared]);
    const lastFiles = last ? (db.get('SELECT COUNT(*) n FROM attachments WHERE chat_message_id=?', [last.id])!.n as number) : 0;
    const unread = db.get(
      `SELECT COUNT(*) n FROM chat_messages WHERE conversation_id=? AND author_id<>? AND kind='TEXT' AND created_at>? AND created_at>?`,
      [c.id, userId, mine?.last_read_at ?? '', cleared],
    )!.n as number;
    return {
      id: c.id as string, kind: c.kind as 'DM' | 'GROUP',
      // בשיחה אישית השם הוא שם העובד השני (ואם עזב/נמחק: "שיחה אישית")
      name: c.kind === 'DM' ? (other?.name ?? 'שיחה אישית') : (c.name as string),
      otherId: other?.id ?? null,
      createdBy: c.created_by as string, createdAt: c.created_at as string, lastMessageAt: (c.last_message_at ?? c.created_at) as string,
      members,
      lastMessage: last ? { authorId: last.author_id, authorName: last.author_name, body: last.body, kind: last.kind, files: lastFiles, deletedFiles: last.deleted_files, createdAt: last.created_at } : null,
      unread,
    };
  };

  /** שיחה שהמשתמש חבר בה, אחרת 404 (לא חושפים שהשיחה קיימת) */
  const myConversation = (res: Response, id: string) => {
    const c = db.get('SELECT * FROM chat_conversations WHERE id=?', [id]);
    if (!c || !isChatMember(db, c.id, me(res).id)) throw new HttpError(404, 'השיחה לא נמצאה.');
    return c;
  };
  const myGroup = (res: Response, id: string) => {
    const c = myConversation(res, id);
    if (c.kind !== 'GROUP') throw new HttpError(400, 'הפעולה אפשרית רק בקבוצה.');
    return c;
  };
  const activeEmployees = (ids: string[]) => {
    const uniq = [...new Set(ids)];
    const found = uniq.length ? db.all(`SELECT id FROM employees WHERE active=1 AND id IN (${uniq.map(() => '?').join(',')})`, uniq) : [];
    if (found.length !== uniq.length) throw new HttpError(400, 'אחד העובדים לא נמצא או שאינו פעיל.');
    return uniq;
  };

  /** שולח לכל חברי השיחה שהשיחה השתנתה (נוצרה, שם, משתתפים), כדי שיטענו את הרשימה מחדש */
  const emitConversation = (cid: string, extra: string[] = []) => {
    for (const uid of new Set([...memberIds(cid), ...extra])) d.io()?.to(`user:${uid}`).emit('chat:conversation', { id: cid });
  };
  /** הודעת מערכת בקבוצה ("X הוסיף את Y") */
  const systemMessage = (cid: string, authorId: string, body: string) => {
    const id = newId();
    const at = now();
    db.run('INSERT INTO chat_messages(id,conversation_id,author_id,kind,body,created_at) VALUES(?,?,?,?,?,?)', [id, cid, authorId, 'SYSTEM', body, at]);
    db.run('UPDATE chat_conversations SET last_message_at=? WHERE id=?', [at, cid]);
    const out = messageOut(db.get(`${MSG_SELECT} WHERE m.id=?`, [id])!);
    for (const uid of memberIds(cid)) d.io()?.to(`user:${uid}`).emit('chat:message', out);
  };
  const nameOf = (id: string) => db.get('SELECT name FROM employees WHERE id=?', [id])?.name as string;

  // ---------- רשימת שיחות ----------
  r.get('/conversations', (_req, res) => {
    const u = me(res).id;
    const rows = db.all(`SELECT c.* FROM chat_conversations c JOIN chat_members m ON m.conversation_id=c.id AND m.employee_id=? AND m.hidden=0
                         ORDER BY COALESCE(c.last_message_at, c.created_at) DESC`, [u]);
    // שיחה אישית שנפתחה ועוד אין בה הודעות מוצגת רק למי שפתח אותה, כדי לא להציף את השני בשיחות ריקות
    res.json(rows.filter(c => c.kind !== 'DM' || c.last_message_at || c.created_by === u).map(c => conversationOut(c, u)));
  });
  /** סך ההודעות שלא נקראו, לתג שבתפריט ולכותרת הלשונית בדפדפן */
  r.get('/unread', (_req, res) => {
    const u = me(res).id;
    const n = db.get(
      `SELECT COUNT(*) n FROM chat_messages x JOIN chat_members m ON m.conversation_id=x.conversation_id AND m.employee_id=?
       WHERE x.author_id<>? AND x.kind='TEXT' AND x.created_at>COALESCE(m.last_read_at,'')
         AND x.created_at>COALESCE(m.cleared_at,'')`, [u, u])!.n;
    res.json({ total: n });
  });
  r.get('/conversations/:id', (req, res) => res.json(conversationOut(myConversation(res, String(req.params.id)), me(res).id)));

  /** פתיחת שיחה: אישית (מחזירה את הקיימת אם יש) או קבוצה חדשה */
  r.post('/conversations', (req, res) => {
    const u = me(res);
    const b = z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('DM'), userId: z.string().min(1) }),
      z.object({
        kind: z.literal('GROUP'),
        name: z.string().trim().min(1, 'חסר שם לקבוצה').max(80, 'שם הקבוצה ארוך מדי (עד 80 תווים)'),
        memberIds: z.array(z.string()).min(1, 'יש לבחור לפחות עובד אחד').max(MAX_GROUP_MEMBERS - 1, `עד ${MAX_GROUP_MEMBERS} משתתפים בקבוצה`),
      }),
    ]).parse(req.body);

    if (b.kind === 'DM') {
      if (b.userId === u.id) throw new HttpError(400, 'אי אפשר לפתוח שיחה עם עצמך.');
      activeEmployees([b.userId]);
      const key = dmKey(u.id, b.userId);
      const existing = db.get('SELECT * FROM chat_conversations WHERE dm_key=?', [key]);
      if (existing) {
        // שיחה שנמחקה אצלי ונפתחת שוב חוזרת לרשימה, ריקה מההודעות הישנות
        db.run('UPDATE chat_members SET hidden=0 WHERE conversation_id=? AND employee_id=?', [existing.id, u.id]);
        return void res.json(conversationOut(existing, u.id));
      }
      const id = newId();
      db.tx(() => {
        db.run('INSERT INTO chat_conversations(id,kind,dm_key,created_by,created_at) VALUES(?,?,?,?,?)', [id, 'DM', key, u.id, now()]);
        for (const m of [u.id, b.userId]) db.run('INSERT INTO chat_members(conversation_id,employee_id,joined_at) VALUES(?,?,?)', [id, m, now()]);
      });
      return void res.status(201).json(conversationOut(db.get('SELECT * FROM chat_conversations WHERE id=?', [id])!, u.id));
    }

    const members = activeEmployees(b.memberIds.filter(x => x !== u.id));
    if (!members.length) throw new HttpError(400, 'יש לבחור לפחות עובד אחד מלבדך.');
    const id = newId();
    db.tx(() => {
      db.run('INSERT INTO chat_conversations(id,kind,name,created_by,created_at) VALUES(?,?,?,?,?)', [id, 'GROUP', b.name, u.id, now()]);
      for (const m of [u.id, ...members]) db.run('INSERT INTO chat_members(conversation_id,employee_id,joined_at) VALUES(?,?,?)', [id, m, now()]);
    });
    systemMessage(id, u.id, `${u.name} יצר/ה את הקבוצה "${b.name}"`);
    emitConversation(id);
    res.status(201).json(conversationOut(db.get('SELECT * FROM chat_conversations WHERE id=?', [id])!, u.id));
  });

  // ---------- ניהול קבוצה: כל חבר יכול לשנות שם, להוסיף משתתפים ולעזוב (כמו ערוץ צוות) ----------
  r.patch('/conversations/:id', (req, res) => {
    const c = myGroup(res, String(req.params.id));
    const b = z.object({ name: z.string().trim().min(1, 'חסר שם לקבוצה').max(80, 'שם הקבוצה ארוך מדי (עד 80 תווים)') }).parse(req.body);
    if (b.name !== c.name) {
      db.run('UPDATE chat_conversations SET name=? WHERE id=?', [b.name, c.id]);
      systemMessage(c.id, me(res).id, `${me(res).name} שינה/תה את שם הקבוצה ל"${b.name}"`);
      emitConversation(c.id);
    }
    res.json(conversationOut(db.get('SELECT * FROM chat_conversations WHERE id=?', [c.id])!, me(res).id));
  });
  r.post('/conversations/:id/members', (req, res) => {
    const c = myGroup(res, String(req.params.id));
    const b = z.object({ memberIds: z.array(z.string()).min(1).max(MAX_GROUP_MEMBERS) }).parse(req.body);
    const current = new Set(memberIds(c.id));
    const added = activeEmployees(b.memberIds).filter(x => !current.has(x));
    if (current.size + added.length > MAX_GROUP_MEMBERS) throw new HttpError(400, `עד ${MAX_GROUP_MEMBERS} משתתפים בקבוצה.`);
    if (added.length) {
      db.tx(() => { for (const m of added) db.run('INSERT INTO chat_members(conversation_id,employee_id,joined_at) VALUES(?,?,?)', [c.id, m, now()]); });
      systemMessage(c.id, me(res).id, `${me(res).name} הוסיף/ה את ${added.map(nameOf).join(', ')}`);
      emitConversation(c.id);
    }
    res.json(conversationOut(db.get('SELECT * FROM chat_conversations WHERE id=?', [c.id])!, me(res).id));
  });
  /** עזיבת קבוצה. מי שעזב כבר לא רואה את השיחה; ההודעות שכתב נשארות לשאר החברים. */
  r.delete('/conversations/:id/members/me', (req, res) => {
    const c = myGroup(res, String(req.params.id));
    db.run('DELETE FROM chat_members WHERE conversation_id=? AND employee_id=?', [c.id, me(res).id]);
    if (memberIds(c.id).length) systemMessage(c.id, me(res).id, `${me(res).name} עזב/ה את הקבוצה`);
    emitConversation(c.id, [me(res).id]);
    res.status(204).end();
  });

  /**
   * מחיקת שיחה.
   * קבוצה: מי שיצר אותה, או מנהל שחבר בה, מוחק אותה לצמיתות לכולם, עם ההודעות והקבצים. חבר אחר יכול רק לעזוב.
   * שיחה אישית: נמחקת רק אצל המוחק. אצל הצד השני היא נשארת, והודעה חדשה מחזירה אותה לרשימה בלי ההודעות הישנות.
   */
  r.delete('/conversations/:id', (req, res) => {
    const c = myConversation(res, String(req.params.id));
    const u = me(res);
    if (c.kind === 'DM') {
      const at = c.last_message_at ?? now();
      db.run('UPDATE chat_members SET cleared_at=?, last_read_at=?, hidden=1 WHERE conversation_id=? AND employee_id=?', [at, at, c.id, u.id]);
      d.io()?.to(`user:${u.id}`).emit('chat:conversation', { id: c.id, deletedBy: u.id });
      return void res.status(204).end();
    }
    if (c.created_by !== u.id && u.role !== 'MANAGER') throw new HttpError(403, 'רק מי שיצר את הקבוצה או מנהל יכול למחוק אותה. אפשר לעזוב את הקבוצה.');
    const members = memberIds(c.id);
    const files = db.all('SELECT id FROM attachments WHERE chat_id=?', [c.id]).map(f => f.id as string);
    const messages = db.get('SELECT COUNT(*) n FROM chat_messages WHERE conversation_id=?', [c.id])!.n;
    db.tx(() => {
      db.run('DELETE FROM attachments WHERE chat_id=?', [c.id]);
      db.run('DELETE FROM chat_messages WHERE conversation_id=?', [c.id]);
      db.run('DELETE FROM chat_members WHERE conversation_id=?', [c.id]);
      db.run('DELETE FROM chat_conversations WHERE id=?', [c.id]);
      d.audit(u.id, 'chat', c.id, 'delete', { name: c.name, messages, files: files.length });
    });
    files.forEach(d.removeFile);
    for (const uid of members) d.io()?.to(`user:${uid}`).emit('chat:conversation', { id: c.id, deletedBy: u.id, name: c.name });
    res.status(204).end();
  });

  // ---------- הודעות ----------
  /** הודעות בעמודים מהסוף: ‎?before=<createdAt> טוען הודעות ישנות יותר */
  r.get('/conversations/:id/messages', (req, res) => {
    const c = myConversation(res, String(req.params.id));
    const cleared = db.get('SELECT cleared_at FROM chat_members WHERE conversation_id=? AND employee_id=?', [c.id, me(res).id])?.cleared_at ?? '';
    const before = typeof req.query.before === 'string' ? req.query.before : null;
    const rows = db.all(
      `${MSG_SELECT} WHERE m.conversation_id=? AND m.created_at>? ${before ? 'AND m.created_at<?' : ''} ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?`,
      before ? [c.id, cleared, before, PAGE + 1] : [c.id, cleared, PAGE + 1],
    );
    const hasMore = rows.length > PAGE;
    const page = rows.slice(0, PAGE).reverse();
    const files = filesOf(page.map(m => m.id));
    res.json({ messages: page.map(m => messageOut(m, files.get(m.id))), hasMore });
  });

  /** העלאת קובץ להודעה. הקובץ "ממתין" עד שההודעה נשלחת עם attachmentIds. */
  r.post('/conversations/:id/attachments', d.uploadLimiter, d.rawFile, (req, res) => {
    const c = myConversation(res, String(req.params.id));
    if (db.get('SELECT COUNT(*) n FROM attachments WHERE chat_id=? AND chat_message_id IS NULL AND uploaded_by=?', [c.id, me(res).id])!.n >= MAX_COMMENT_ATTACHMENTS)
      throw new HttpError(400, `אפשר לצרף עד ${MAX_COMMENT_ATTACHMENTS} קבצים להודעה.`);
    res.status(201).json(d.attachmentOut(d.storeUpload(req, res, { chatId: c.id })));
  });

  /** מחיקת קובץ שנשלח, לכל חברי השיחה: מי ששלח אותו או מנהל שחבר בשיחה. ההודעה נשארת, עם ציון שנמחק קובץ. */
  r.delete('/conversations/:id/attachments/:fileId', (req, res) => {
    const c = myConversation(res, String(req.params.id));
    const u = me(res);
    const a = db.get('SELECT * FROM attachments WHERE id=? AND chat_id=? AND chat_message_id IS NOT NULL', [String(req.params.fileId), c.id]);
    if (!a) throw new HttpError(404, 'הקובץ לא נמצא.');
    if (a.uploaded_by !== u.id && u.role !== 'MANAGER') throw new HttpError(403, 'רק מי ששלח את הקובץ או מנהל יכול למחוק אותו.');
    db.tx(() => {
      db.run('DELETE FROM attachments WHERE id=?', [a.id]);
      db.run('UPDATE chat_messages SET deleted_files=deleted_files+1 WHERE id=?', [a.chat_message_id]);
      d.audit(u.id, 'chat', c.id, 'detach', { name: a.name, size: a.size });
    });
    d.removeFile(a.id);
    const out = messageOut(db.get(`${MSG_SELECT} WHERE m.id=?`, [a.chat_message_id])!, filesOf([a.chat_message_id]).get(a.chat_message_id));
    for (const uid of memberIds(c.id)) d.io()?.to(`user:${uid}`).emit('chat:message-updated', out);
    res.json(out);
  });

  r.post('/conversations/:id/messages', d.messageLimiter, (req, res) => {
    const c = myConversation(res, String(req.params.id));
    const u = me(res);
    const b = z.object({
      body: z.string().trim().max(MAX_CHAT_BODY, `ההודעה ארוכה מדי (עד ${MAX_CHAT_BODY} תווים)`).default(''),
      attachmentIds: z.array(z.string()).max(MAX_COMMENT_ATTACHMENTS).default([]),
    }).parse(req.body);
    if (!b.body && !b.attachmentIds.length) throw new HttpError(400, 'ההודעה ריקה');
    // רק קבצים שהמשתמש עצמו העלה לשיחה הזו ועוד לא נשלחו
    const files = [...new Set(b.attachmentIds)].map(aid =>
      db.get('SELECT * FROM attachments WHERE id=? AND chat_id=? AND uploaded_by=? AND chat_message_id IS NULL', [aid, c.id, u.id]));
    if (files.some(f => !f)) throw new HttpError(400, 'אחד הקבצים לא נמצא. יש להעלות אותו שוב.');
    const id = newId();
    const at = now();
    db.tx(() => {
      db.run('INSERT INTO chat_messages(id,conversation_id,author_id,kind,body,created_at) VALUES(?,?,?,?,?,?)', [id, c.id, u.id, 'TEXT', b.body, at]);
      for (const f of files) db.run('UPDATE attachments SET chat_message_id=? WHERE id=?', [id, f!.id]);
      db.run('UPDATE chat_conversations SET last_message_at=? WHERE id=?', [at, c.id]);
      // הודעה חדשה מחזירה את השיחה לרשימה גם אצל מי שמחק אותה אצלו
      db.run('UPDATE chat_members SET hidden=0 WHERE conversation_id=?', [c.id]);
      // מי ששולח הודעה כבר קרא את כל מה שלפניה
      db.run('UPDATE chat_members SET last_read_at=? WHERE conversation_id=? AND employee_id=?', [at, c.id, u.id]);
    });
    const out = messageOut(db.get(`${MSG_SELECT} WHERE m.id=?`, [id])!, files.map(f => d.attachmentOut(f!)));
    // לכל החברים, כולל השולח (ללשוניות ולמכשירים האחרים שלו). שם השיחה מצורף לטובת ההתראה.
    const title = c.kind === 'GROUP' ? (c.name as string) : null;
    for (const uid of memberIds(c.id)) d.io()?.to(`user:${uid}`).emit('chat:message', { ...out, conversationName: title, conversationKind: c.kind });
    res.status(201).json(out);
  });

  /** סימון השיחה כנקראה (עד עכשיו). מסונכרן ללשוניות האחרות של אותו משתמש. */
  r.post('/conversations/:id/read', (req, res) => {
    const c = myConversation(res, String(req.params.id));
    db.run('UPDATE chat_members SET last_read_at=? WHERE conversation_id=? AND employee_id=?', [now(), c.id, me(res).id]);
    d.io()?.to(`user:${me(res).id}`).emit('chat:read', { conversationId: c.id });
    res.json({ ok: true });
  });

  return r;
}
