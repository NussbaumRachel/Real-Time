import { describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { DB, newId } from '../src/db';
import { createApp } from '../src/app';

type Sent = { room: string; event: string; payload: any };
async function setup() {
  const db = await DB.open(null);
  const mk = (name: string, email: string, role = 'EMPLOYEE') => {
    const id = newId();
    db.run('INSERT INTO employees(id,name,email,password_hash,role,created_at) VALUES(?,?,?,?,?,?)',
      [id, name, email, bcrypt.hashSync('password123', 4), role, new Date().toISOString()]);
    return id;
  };
  const ids = { m: mk('מנהל', 'm@test.com', 'MANAGER'), a: mk('אברהם', 'a@test.com'), b: mk('בנימין', 'b@test.com') };
  const sent: Sent[] = [];
  const io = { to: (room: string) => ({ emit: (event: string, payload: any) => sent.push({ room, event, payload }) }) } as any;
  const app = createApp({ db, jwtSecret: 'test-secret', loginRateLimit: 1000, io });
  const login = async (email: string) => {
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email, password: 'password123' }).expect(200);
    return agent;
  };
  const [m, a, b] = [await login('m@test.com'), await login('a@test.com'), await login('b@test.com')];
  const mkTask = async (who: request.Agent, body: any) => (await who.post('/api/tasks').send(body).expect(201)).body;
  const titles = async (who: request.Agent) => (await who.get('/api/tasks').expect(200)).body.map((t: any) => t.title).sort();
  const patch = (who: request.Agent, id: string, body: any) => who.patch(`/api/tasks/${id}`).send(body);
  return { db, ids, sent, m, a, b, mkTask, titles, patch };
}

describe('תלות בין משימות', () => {
  it('מוסתרת מהאחראי עד שהקודמת הושלמה, ואז מופיעה עם התראה', async () => {
    const { ids, sent, m, a, b, mkTask, titles, patch } = await setup();
    const first = await mkTask(m, { title: 'אפיון', assigneeId: ids.a });
    const second = await mkTask(m, { title: 'פיתוח', assigneeId: ids.b, dependsOnIds: [first.id] });
    expect(second.waitingFor).toMatchObject([{ id: first.id, title: 'אפיון' }]);
    // האחראי לא רואה, לא מקבל התראה ולא יכול לפעול; המנהל רואה
    expect(await titles(b)).toEqual([]);
    expect(await titles(m)).toEqual(['אפיון', 'פיתוח']);
    expect((await b.get('/api/dashboard/me').expect(200)).body.openTasks).toEqual([]);
    expect(sent.some(s => s.room === `user:${ids.b}`)).toBe(false);
    expect(JSON.stringify(sent)).not.toContain('פיתוח');
    await b.get(`/api/tasks/${second.id}`).expect(404);
    await b.get(`/api/tasks/${second.id}/comments`).expect(404);
    await patch(b, second.id, { status: 'DONE' }).expect(404);
    await b.post(`/api/tasks/${second.id}/timer/start`).send({}).expect(404);
    await b.post(`/api/tasks/${second.id}/release`).send({}).expect(404);
    // גם מנהל לא מתחיל אותה לפני הזמן
    await patch(m, second.id, { status: 'DOING' }).expect(409);

    await patch(a, first.id, { status: 'DOING' }).expect(200);
    expect(await titles(b)).toEqual([]);
    await patch(a, first.id, { status: 'DONE' }).expect(200);
    expect(await titles(b)).toEqual(['פיתוח']);
    expect(sent.filter(s => s.room === `user:${ids.b}` && s.event === 'task:assigned')).toHaveLength(1);
    await patch(b, second.id, { status: 'DOING' }).expect(200);
  });

  it('משימה פתוחה לכולם: לא מופיעה בלוח ואי אפשר לקחת אותה עד השחרור', async () => {
    const { ids, sent, m, a, b, mkTask, titles, patch } = await setup();
    const first = await mkTask(m, { title: 'ראשונה', assigneeId: ids.a });
    const open = await mkTask(m, { title: 'פתוחה', open: true, dependsOnIds: [first.id] });
    expect(await titles(b)).toEqual([]);
    expect((await b.get('/api/dashboard/me')).body.unclaimedTasks).toBe(0);
    await b.post(`/api/tasks/${open.id}/claim`).send({}).expect(404);
    await m.post(`/api/tasks/${open.id}/claim`).send({}).expect(409);
    await patch(a, first.id, { status: 'DONE' }).expect(200);
    expect(sent.some(s => s.event === 'task:open' && s.payload.id === open.id)).toBe(true);
    await b.post(`/api/tasks/${open.id}/claim`).send({}).expect(200);
  });

  it('הקודמת נפתחה מחדש: משימה שלא התחילה חוזרת להמתין, משימה שהתחילה נשארת', async () => {
    const { ids, m, b, mkTask, titles, patch } = await setup();
    const first = await mkTask(m, { title: 'ראשונה', assigneeId: ids.a });
    const s1 = await mkTask(m, { title: 'התחילה', assigneeId: ids.b, dependsOnIds: [first.id] });
    await mkTask(m, { title: 'לא התחילה', assigneeId: ids.b, dependsOnIds: [first.id] });
    await patch(m, first.id, { status: 'DONE' }).expect(200);
    await patch(b, s1.id, { status: 'DOING' }).expect(200);
    await patch(m, first.id, { status: 'DOING' }).expect(200);
    expect(await titles(b)).toEqual(['התחילה']);
    await patch(b, s1.id, { status: 'DONE' }).expect(200);
  });

  it('הסרת התלות משחררת; הוספת תלות למשימה שכבר בתהליך נדחית', async () => {
    const { ids, sent, m, b, mkTask, titles, patch } = await setup();
    const first = await mkTask(m, { title: 'ראשונה', assigneeId: ids.a });
    const second = await mkTask(m, { title: 'שנייה', assigneeId: ids.b, dependsOnIds: [first.id] });
    await patch(m, second.id, { dependsOnIds: [] }).expect(200);
    expect(await titles(b)).toEqual(['שנייה']);
    expect(sent.filter(s => s.event === 'task:assigned' && s.payload.id === second.id)).toHaveLength(1);
    await patch(m, second.id, { status: 'DOING' }).expect(200);
    await patch(m, second.id, { dependsOnIds: [first.id] }).expect(409);
  });

  it('מעגל, תלות בעצמה, במשימת־אב או במשימה שלא רואים נדחים', async () => {
    const { db, ids, m, a, mkTask, patch } = await setup();
    const [x, y, z] = [await mkTask(m, { title: 'x' }), await mkTask(m, { title: 'y' }), await mkTask(m, { title: 'z' })];
    await patch(m, x.id, { dependsOnIds: [x.id] }).expect(400);
    await patch(m, y.id, { dependsOnIds: [x.id] }).expect(200);
    await patch(m, z.id, { dependsOnIds: [y.id] }).expect(200);
    await patch(m, x.id, { dependsOnIds: [z.id] }).expect(400);
    await patch(m, x.id, { dependsOnIds: ['nope'] }).expect(400);
    await a.post('/api/tasks').send({ title: 'q', dependsOnIds: [x.id] }).expect(400); // לא גלויה לו
    // אב ותת־משימה: בשני הכיוונים
    const child = await mkTask(m, { title: 'ילד', assigneeId: ids.a });
    db.run('UPDATE tasks SET parent_id=? WHERE id=?', [x.id, child.id]);
    await patch(m, child.id, { dependsOnIds: [x.id] }).expect(400);
    await patch(m, x.id, { dependsOnIds: [child.id] }).expect(400);
  });

  it('תת־משימה ממתינה יחד עם משימת־האב', async () => {
    const { db, ids, m, a, mkTask, titles, patch } = await setup();
    const first = await mkTask(m, { title: 'ראשונה' });
    const parent = await mkTask(m, { title: 'אב', assigneeId: ids.a });
    const child = await mkTask(m, { title: 'ילד', assigneeId: ids.a });
    db.run('UPDATE tasks SET parent_id=? WHERE id=?', [parent.id, child.id]);
    await patch(m, parent.id, { dependsOnIds: [first.id] }).expect(200);
    expect(await titles(a)).toEqual([]);
    await patch(m, first.id, { status: 'DONE' }).expect(200);
    expect(await titles(a)).toEqual(['אב', 'ילד']);
  });

  it('עובד: היוצר רואה ויכול לבטל תלות; אחראי שלא יצר לא יכול לקבוע תלות', async () => {
    const { ids, m, a, b, mkTask, titles, patch } = await setup();
    const first = await mkTask(a, { title: 'ראשונה' });
    const open = await mkTask(a, { title: 'פתוחה שלי', open: true, dependsOnIds: [first.id] });
    expect(await titles(a)).toEqual(['פתוחה שלי', 'ראשונה']);
    expect(await titles(b)).toEqual([]);
    await patch(a, open.id, { dependsOnIds: [] }).expect(200);
    expect(await titles(b)).toEqual(['פתוחה שלי']);
    const given = await mkTask(m, { title: 'מהמנהל', assigneeId: ids.a });
    await patch(a, given.id, { dependsOnIds: [first.id] }).expect(403);
  });

  it('הודעה על משימה ממתינה לא נשלחת לאחראי שהיא מוסתרת ממנו', async () => {
    const { ids, sent, m, mkTask } = await setup();
    const first = await mkTask(m, { title: 'ראשונה' });
    const t = await mkTask(m, { title: 'שנייה', assigneeId: ids.b, dependsOnIds: [first.id] });
    await m.post(`/api/tasks/${t.id}/comments`).send({ body: 'הערה' }).expect(201);
    await m.post(`/api/tasks/${t.id}/comments`).send({ body: 'שאלה', toId: ids.b }).expect(400);
    expect(sent.some(s => s.room === `user:${ids.b}`)).toBe(false);
  });

  it('תלות בכמה משימות: נפתחת רק כשכולן הושלמו', async () => {
    const { ids, sent, m, a, b, mkTask, titles, patch } = await setup();
    const t1 = await mkTask(m, { title: 'משימה 1', assigneeId: ids.a });
    const t2 = await mkTask(m, { title: 'משימה 2', assigneeId: ids.a });
    const t3 = await mkTask(m, { title: 'משימה 3', assigneeId: ids.b, dependsOnIds: [t1.id, t2.id, t1.id] });
    expect(t3.waitingFor.map((x: any) => x.title)).toEqual(['משימה 1', 'משימה 2']);
    await patch(a, t2.id, { status: 'DONE' }).expect(200);
    expect(await titles(b)).toEqual([]);
    expect(sent.some(s => s.room === `user:${ids.b}`)).toBe(false);
    const mid = (await m.get(`/api/tasks/${t3.id}`).expect(200)).body;
    expect(mid.waitingFor.map((x: any) => x.title)).toEqual(['משימה 1']);
    expect(mid.dependsOn.map((x: any) => x.done)).toEqual([false, true]);
    await patch(a, t1.id, { status: 'DONE' }).expect(200);
    expect(await titles(b)).toEqual(['משימה 3']);
    expect(sent.filter(s => s.room === `user:${ids.b}` && s.event === 'task:assigned')).toHaveLength(1);
  });

  it('הסרת אחת מכמה תלויות, ומעגל דרך התלות השנייה', async () => {
    const { ids, m, b, mkTask, titles, patch } = await setup();
    const [t1, t2] = [await mkTask(m, { title: '1' }), await mkTask(m, { title: '2' })];
    const t3 = await mkTask(m, { title: '3', assigneeId: ids.b, dependsOnIds: [t1.id, t2.id] });
    await patch(m, t2.id, { dependsOnIds: [t3.id] }).expect(400);
    await patch(m, t1.id, { status: 'DONE' }).expect(200);
    await patch(m, t3.id, { title: '3 מעודכנת' }).expect(200); // עריכה אחרת לא מוחקת תלויות
    expect(await titles(b)).toEqual([]);
    await patch(m, t3.id, { dependsOnIds: [t1.id] }).expect(200);
    expect(await titles(b)).toEqual(['3 מעודכנת']);
  });
});
