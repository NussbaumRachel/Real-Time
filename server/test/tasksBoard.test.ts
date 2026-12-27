import { describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import fs from 'fs';
import os from 'os';
import path from 'path';
import initSqlJs from 'sql.js';
import { DB, newId } from '../src/db';
import { createApp } from '../src/app';
import { addDays, localDay } from '../src/services/time';

async function setup() {
  const db = await DB.open(null);
  const mk = (name: string, email: string, role = 'EMPLOYEE') => {
    const id = newId();
    db.run('INSERT INTO employees(id,name,email,password_hash,role,created_at) VALUES(?,?,?,?,?,?)', [id, name, email, bcrypt.hashSync('password123', 4), role, new Date().toISOString()]);
    return id;
  };
  const ids = { m: mk('דבורה', 'm@test.com', 'MANAGER'), a: mk('אברהם', 'a@test.com'), b: mk('בנימין', 'b@test.com'), c: mk('יוסף', 'c@test.com') };
  const sent: { room: string; event: string; payload: any }[] = [];
  const io = { to: (room: string) => ({ emit: (event: string, payload: any) => sent.push({ room, event, payload }) }) } as any;
  const app = createApp({ db, jwtSecret: 'test-secret', loginRateLimit: 1000, io });
  const login = async (email: string) => {
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email, password: 'password123' }).expect(200);
    return agent;
  };
  const [m, a, b, c] = [await login('m@test.com'), await login('a@test.com'), await login('b@test.com'), await login('c@test.com')];
  const mkTask = async (who: request.Agent, body: any) => (await who.post('/api/tasks').send(body).expect(201)).body;
  const list = async (who: request.Agent, q = '') => (await who.get(`/api/tasks${q}`).expect(200)).body as any[];
  const patch = (who: request.Agent, id: string, body: any) => who.patch(`/api/tasks/${id}`).send(body);
  const history = async (who: request.Agent, id: string) => (await who.get(`/api/tasks/${id}/history`).expect(200)).body.map((h: any) => h.text) as string[];
  return { db, ids, sent, m, a, b, c, mkTask, list, patch, history };
}
const today = localDay(new Date());

describe('מסך המשימות החדש', () => {
  it('יצירה עם כל השדות: צבע, הצגה מתאריך, דחוף, סעיפים ומקור', async () => {
    const { ids, m, mkTask } = await setup();
    const t = await mkTask(m, { title: 'משימה', priority: 4, color: 'blue', showFrom: addDays(today, 3), checks: ['ראשון', 'שני'], source: 'הודעה', assigneeIds: [ids.b, ids.a] });
    expect(t).toMatchObject({ priority: 4, color: 'blue', showFrom: addDays(today, 3), source: 'הודעה', assigneeId: ids.b, assignees: [{ id: ids.b }, { id: ids.a }], hidden: false, archived: false });
    expect(t.checks.map((c: any) => [c.title, c.done])).toEqual([['ראשון', false], ['שני', false]]);
    await m.post('/api/tasks').send({ title: 'x', color: 'url(x)' }).expect(400);
    await m.post('/api/tasks').send({ title: 'x', priority: 5 }).expect(400);
  });

  it('כמה אחראים: כולם רואים, עורכים, מפעילים שעון ומקבלים התראה; עובד רגיל לא מחליף אחראים', async () => {
    const { ids, sent, m, a, b, c, mkTask, list, patch } = await setup();
    const t = await mkTask(m, { title: 'משותפת', assigneeIds: [ids.a, ids.b] });
    expect(sent.filter(s => s.event === 'task:assigned').map(s => s.room).sort()).toEqual([`user:${ids.a}`, `user:${ids.b}`].sort());
    for (const who of [a, b]) {
      expect((await list(who)).map(x => x.id)).toEqual([t.id]);
      expect((await who.get('/api/dashboard/me').expect(200)).body.openTasks).toHaveLength(1);
      await who.post(`/api/tasks/${t.id}/timer/start`).send({}).expect(200);
    }
    expect(await list(c)).toEqual([]);
    await patch(c, t.id, { title: 'לא' }).expect(404);
    expect((await patch(b, t.id, { title: 'עודכן', assigneeIds: [ids.b] }).expect(200)).body.assignees).toHaveLength(2);
    // הסרת אחראי עוצרת רק את השעון שלו
    const out = (await patch(m, t.id, { assigneeIds: [ids.b, ids.c] }).expect(200)).body;
    expect(out).toMatchObject({ assigneeId: ids.b, assigneeName: 'בנימין' });
    expect((await a.get('/api/task-timers')).body.running).toHaveLength(0);
    expect((await b.get('/api/task-timers')).body.running).toHaveLength(1);
    // assigneeId יחיד (מחבר Claude) מחליף את כולם
    expect((await patch(m, t.id, { assigneeId: ids.a }).expect(200)).body.assignees).toEqual([{ id: ids.a, name: 'אברהם' }]);
    await patch(m, t.id, { assigneeIds: ['אין'] }).expect(400);
  });

  it('החזרה ללוח: עובד יוצא ממשימה משותפת, ומנהל מחזיר אותה לכולם', async () => {
    const { ids, m, a, mkTask } = await setup();
    const t = await mkTask(m, { title: 'משותפת', assigneeIds: [ids.a, ids.b] });
    expect((await a.post(`/api/tasks/${t.id}/release`).send({}).expect(200)).body).toMatchObject({ open: false, assigneeId: ids.b });
    expect((await m.post(`/api/tasks/${t.id}/release`).send({}).expect(200)).body).toMatchObject({ open: true, assignees: [] });
  });

  it('מי שפתח משימה ממשיך לראות ולערוך אותה גם אחרי שמישהו לקח אותה', async () => {
    const { a, b, mkTask, list, patch } = await setup();
    const t = await mkTask(a, { title: 'פתוחה', open: true });
    await patch(b, t.id, { title: 'לא' }).expect(404);
    await b.post(`/api/tasks/${t.id}/claim`).send({}).expect(200);
    expect(await list(a)).toHaveLength(1);
    await patch(a, t.id, { title: 'חדש' }).expect(200);
  });

  it('ארכיון: יורדת מהרשימה, נעולה לעריכה, לא נספרת בפרויקט, ומשתחררת בשחזור', async () => {
    const { ids, db, m, a, mkTask, list, patch } = await setup();
    db.run('INSERT INTO projects(id,name,created_at,updated_at) VALUES(?,?,?,?)', ['p1', 'גמ"ח', today, today]);
    const t = await mkTask(m, { title: 'ישנה', assigneeId: ids.a, projectId: 'p1' });
    const next = await mkTask(m, { title: 'אחריה', assigneeId: ids.a, dependsOnIds: [t.id] });
    expect(next.waitingFor).toHaveLength(1);
    await a.post(`/api/tasks/${t.id}/timer/start`).send({}).expect(200);
    await patch(a, t.id, { archived: true }).expect(200);
    expect((await a.get('/api/task-timers')).body.running).toHaveLength(0);
    // משימה שחיכתה לה משתחררת, כי היא כבר לא תושלם
    expect((await list(a)).map(x => x.title)).toEqual(['אחריה']);
    expect((await list(a, '?all=1')).find(x => x.id === t.id)).toMatchObject({ archived: true });
    expect((await m.get('/api/projects')).body[0].progress.total).toBe(0);
    await patch(a, t.id, { title: 'x' }).expect(409);
    expect((await a.post(`/api/tasks/${t.id}/timer/start`).send({})).status).toBeGreaterThanOrEqual(400);
    await a.post(`/api/tasks/${t.id}/checks`).send({ title: 'x' }).expect(409);
    expect((await patch(a, t.id, { archived: false }).expect(200)).body.archived).toBe(false);
  });

  it('מוסתרת או מתוזמנת לעתיד לא מופיעה בדשבורד', async () => {
    const { ids, m, a, mkTask, patch } = await setup();
    const open = async () => (await a.get('/api/dashboard/me').expect(200)).body.openTasks.map((t: any) => t.title);
    const t = await mkTask(m, { title: 'א', assigneeId: ids.a });
    await mkTask(m, { title: 'עתידית', assigneeId: ids.a, showFrom: addDays(today, 1) });
    await mkTask(m, { title: 'הגיע הזמן', assigneeId: ids.a, showFrom: today });
    expect((await open()).sort()).toEqual(['א', 'הגיע הזמן']);
    await patch(a, t.id, { hidden: true }).expect(200);
    expect(await open()).toEqual(['הגיע הזמן']);
  });

  it('סעיפים: הוספה, סימון ומחיקה, רק למי שעורך', async () => {
    const { ids, m, a, b, mkTask, history } = await setup();
    const t = await mkTask(m, { title: 'א', assigneeId: ids.a });
    const c = (await a.post(`/api/tasks/${t.id}/checks`).send({ title: 'לבדוק' }).expect(200)).body.checks[0];
    expect((await a.patch(`/api/tasks/${t.id}/checks/${c.id}`).send({ done: true }).expect(200)).body.checks[0].done).toBe(true);
    await b.patch(`/api/tasks/${t.id}/checks/${c.id}`).send({ done: false }).expect(404);
    await a.post(`/api/tasks/${t.id}/checks`).send({ title: ' ' }).expect(400);
    expect((await a.delete(`/api/tasks/${t.id}/checks/${c.id}`).expect(200)).body.checks).toEqual([]);
    expect(await history(a, t.id)).toEqual(['סעיף "לבדוק": נמחק', 'סעיף "לבדוק": בוצע', 'סעיף "לבדוק": נוסף', 'פתיחת המשימה']);
  });

  it('סדר אישי: לכל עובד סדר משלו, והקפצה מעלה לראש אצל כולם', async () => {
    const { ids, m, a, b, mkTask } = await setup();
    const [x, y] = [await mkTask(m, { title: 'x', assigneeId: ids.a }), await mkTask(m, { title: 'y', assigneeId: ids.a })];
    const order = async (who: request.Agent) => (await who.get('/api/task-order').expect(200)).body.ids;
    expect(await order(a)).toBeNull();
    await a.put('/api/task-order').send({ ids: [x.id, y.id, y.id, 'לא קיים'] }).expect(200);
    expect(await order(a)).toEqual([x.id, y.id]);
    expect(await order(b)).toBeNull();
    await m.post(`/api/tasks/${y.id}/pin`).send({ pinned: true }).expect(200);
    expect(await order(a)).toEqual([y.id, x.id]);
    await a.put('/api/task-order').send({ ids: null }).expect(200);
    expect(await order(a)).toBeNull();
  });

  it('עריכה במקביל: לא דורסים שדה שמישהו אחר שינה, ושדות אחרים נשמרים', async () => {
    const { ids, m, a, mkTask, patch } = await setup();
    const t = await mkTask(m, { title: 'א', assigneeId: ids.a, dueDate: today });
    await patch(m, t.id, { dueDate: addDays(today, 5) }).expect(200);
    const r = (await patch(a, t.id, { dueDate: addDays(today, 1), base: { dueDate: today } }).expect(409)).body;
    expect(r.conflict).toEqual({ field: 'dueDate', value: addDays(today, 5), by: 'דבורה' });
    await patch(a, t.id, { title: 'ב', base: { title: 'א' } }).expect(200);
    // אותו ערך משני הצדדים הוא לא התנגשות, ובלי base דורסים בכוונה ("להשאיר את שלי")
    await patch(a, t.id, { dueDate: addDays(today, 5), base: { dueDate: today } }).expect(200);
    expect((await patch(a, t.id, { dueDate: addDays(today, 1) }).expect(200)).body.dueDate).toBe(addDays(today, 1));
  });

  it('הודעה חדשה מסומנת רק למי שמעורב, עד שפותחים את המשימה', async () => {
    const { ids, m, a, b, mkTask, list } = await setup();
    const t = await mkTask(m, { title: 'א', assigneeIds: [ids.a] });
    const unread = async (who: request.Agent) => (await list(who)).find(x => x.id === t.id)?.unread;
    const total = async (who: request.Agent) => (await who.get('/api/task-unread').expect(200)).body.total;
    await a.post(`/api/tasks/${t.id}/comments`).send({ body: 'שלום' }).expect(201);
    expect(await unread(m)).toBe(1);
    expect(await unread(a)).toBe(0);
    expect([await total(m), await total(a), await total(b)]).toEqual([1, 0, 0]);
    await m.post(`/api/tasks/${t.id}/read`).send({}).expect(200);
    expect(await unread(m)).toBe(0);
    expect(await total(m)).toBe(0);
    await b.post(`/api/tasks/${t.id}/read`).send({}).expect(404);
    expect((await list(m))[0].commentCount).toBe(1);
  });

  it('היסטוריה בעברית, תאריך השלמה, ועדכון חי שמכיל רק מזהה', async () => {
    const { ids, sent, m, a, mkTask, patch, history } = await setup();
    const t = await mkTask(m, { title: 'סוד', assigneeId: ids.a });
    sent.length = 0;
    expect((await patch(a, t.id, { status: 'DONE', priority: 4 }).expect(200)).body.doneAt).toBeTruthy();
    expect(sent.filter(s => s.event === 'task:changed')).toEqual([{ room: 'all', event: 'task:changed', payload: { id: t.id } }]);
    await patch(m, t.id, { assigneeIds: [ids.a, ids.b] }).expect(200);
    const h = await history(m, t.id);
    expect(h[0]).toBe('אחראים: אברהם ← אברהם, בנימין');
    expect(h).toContain('סטטוס: לביצוע ← הושלם');
    expect(h).toContain('עדיפות: רגילה ← דחוף');
    expect((await patch(a, t.id, { status: 'DOING' }).expect(200)).body.doneAt).toBeNull();
  });

  it('דורש טיפול: מנהל רואה את כולם, עובד רק את שלו', async () => {
    const { db, ids, m, a, b } = await setup();
    const at = new Date(Date.now() - 86400_000).toISOString();
    db.run('INSERT INTO shifts(id,employee_id,start_at,end_at,needs_fix) VALUES(?,?,?,?,1)', [newId(), ids.a, at, at]);
    db.run(`INSERT INTO requests(id,employee_id,type,from_date,to_date,created_at) VALUES(?,?,'VACATION',?,?,?)`, [newId(), ids.b, today, today, at]);
    expect((await m.get('/api/attention')).body).toEqual({ pendingRequests: 1, unclosedShifts: 1 });
    expect((await a.get('/api/attention')).body).toEqual({ pendingRequests: 0, unclosedShifts: 1 });
    expect((await b.get('/api/attention')).body).toEqual({ pendingRequests: 0, unclosedShifts: 0 });
  });

  it('שדרוג מסד קיים: המשימות נשמרות, שדות חדשים ריקים, והודעות ישנות נחשבות כנקראו', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-up-'));
    try {
      const SQL = await initSqlJs();
      const old = new SQL.Database();
      old.run(`CREATE TABLE employees(id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'EMPLOYEE',
        job_title TEXT, pay_type TEXT NOT NULL DEFAULT 'HOURLY', rate_agorot INTEGER NOT NULL DEFAULT 0, vacation_days REAL NOT NULL DEFAULT 0, sick_days REAL NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL)`);
      old.run(`CREATE TABLE tasks(id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT, status TEXT NOT NULL DEFAULT 'TODO', priority INTEGER NOT NULL DEFAULT 2, pinned INTEGER NOT NULL DEFAULT 0,
        due_date TEXT, assignee_id TEXT, created_by_id TEXT NOT NULL, created_at TEXT NOT NULL, claimed_at TEXT, project_id TEXT, parent_id TEXT, estimate_min INTEGER, done_note TEXT, seq INTEGER)`);
      old.run(`CREATE TABLE task_comments(id TEXT PRIMARY KEY, task_id TEXT NOT NULL, author_id TEXT NOT NULL, to_id TEXT, body TEXT NOT NULL, created_at TEXT NOT NULL)`);
      old.run(`INSERT INTO employees(id,name,email,password_hash,created_at) VALUES('e1','אברהם','e@x','x','2026-01-01')`);
      old.run(`INSERT INTO tasks(id,title,status,assignee_id,created_by_id,created_at,seq) VALUES('t1','קיימת','DOING','e1','e1','2026-01-01',7)`);
      old.run(`INSERT INTO task_comments VALUES('c1','t1','e1',NULL,'שלום','2026-01-02')`);
      const file = path.join(dir, 'old.db');
      fs.writeFileSync(file, Buffer.from(old.export()));
      const db = await DB.open(file);
      expect(db.get('SELECT * FROM tasks')).toMatchObject({ id: 't1', title: 'קיימת', status: 'DOING', assignee_id: 'e1', seq: 7, color: null, show_from: null, hidden: 0, archived_at: null });
      expect(db.all('SELECT task_id, employee_id FROM task_reads')).toEqual([{ task_id: 't1', employee_id: 'e1' }]);
      db.flush();
      expect((await DB.open(file)).all('SELECT id FROM tasks')).toHaveLength(1);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
