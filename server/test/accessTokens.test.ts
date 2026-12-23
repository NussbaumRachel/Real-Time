import { describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { DB, newId } from '../src/db';
import { createApp } from '../src/app';

async function setup() {
  const db = await DB.open(null);
  const mk = (name: string, email: string, role = 'EMPLOYEE') => {
    const id = newId();
    db.run('INSERT INTO employees(id,name,email,password_hash,role,created_at) VALUES(?,?,?,?,?,?)',
      [id, name, email, bcrypt.hashSync('password123', 4), role, new Date().toISOString()]);
    return id;
  };
  const ids = { m: mk('מנהל', 'm@test.com', 'MANAGER'), a: mk('אברהם', 'a@test.com'), b: mk('בנימין', 'b@test.com') };
  const app = createApp({ db, jwtSecret: 'test-secret', loginRateLimit: 1000 });
  const login = async (email: string) => {
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email, password: 'password123' }).expect(200);
    return agent;
  };
  const [m, a, b] = [await login('m@test.com'), await login('a@test.com'), await login('b@test.com')];
  const mint = async (who: request.Agent) => (await who.post('/api/access-tokens').send({ name: 'VS Code' }).expect(201)).body as { id: string; token: string };
  const call = (token: string, method: 'get' | 'post' | 'patch' | 'put' | 'delete' | 'head', path: string) =>
    request(app)[method]('/api' + path).set('Authorization', `Bearer ${token}`);
  return { db, app, ids, m, a, b, mint, call };
}

describe('מפתחות גישה לכלים חיצוניים', () => {
  it('המפתח מוצג פעם אחת, ובמסד נשמר רק גיבוב', async () => {
    const { db, a, mint } = await setup();
    const t = await mint(a);
    expect(t.token).toMatch(/^rt_[\w-]{43}$/);
    expect(JSON.stringify(db.all('SELECT * FROM access_tokens'))).not.toContain(t.token);
    expect(JSON.stringify(db.all('SELECT * FROM audit_log'))).not.toContain(t.token);
    const list = (await a.get('/api/access-tokens').expect(200)).body;
    expect(list).toEqual([{ id: t.id, name: 'VS Code', createdAt: expect.any(String), lastUsedAt: null }]);
    await a.post('/api/access-tokens').send({ name: ' ' }).expect(400);
  });

  it('יוצר, מעדכן ומגיב בשם העובד, והכתיבה נרשמת ביומן', async () => {
    const { db, ids, a, mint, call } = await setup();
    const { id, token } = await mint(a);
    const task = (await call(token, 'post', '/tasks').send({ title: 'בדיקת מסך', priority: 3 }).expect(201)).body;
    expect(task).toMatchObject({ code: 'RT-1', assigneeId: ids.a, createdById: ids.a });
    expect((await call(token, 'patch', `/tasks/${task.id}`).send({ status: 'DONE', doneNote: 'נבדק' }).expect(200)).body.status).toBe('DONE');
    await call(token, 'post', `/tasks/${task.id}/comments`).send({ body: 'הושלם' }).expect(201);
    for (const p of ['/tasks', `/tasks/${task.id}`, `/tasks/${task.id}/subtasks`, `/tasks/${task.id}/comments`, '/projects', '/colleagues'])
      await call(token, 'get', p).expect(200);
    expect(db.all(`SELECT actor_id, action FROM audit_log WHERE entity='access_token' AND entity_id=? AND action<>'create' ORDER BY rowid`, [id])).toEqual([
      { actor_id: ids.a, action: 'POST /tasks' },
      { actor_id: ids.a, action: `PATCH /tasks/${task.id}` },
      { actor_id: ids.a, action: `POST /tasks/${task.id}/comments` },
    ]);
    expect((await a.get('/api/access-tokens')).body[0].lastUsedAt).toBeTruthy();
  });

  it('גם מפתח של מנהל חסום מחוץ למשימות: שכר, עובדים, נוכחות, הגדרות, מחיקות ומפתחות', async () => {
    const { db, ids, m, mint, call } = await setup();
    const { id, token } = await mint(m);
    const task = (await call(token, 'post', '/tasks').send({ title: 'x' }).expect(201)).body;
    const blocked: ['get' | 'post' | 'patch' | 'put' | 'delete' | 'head', string][] = [
      ['get', '/me'], ['get', '/payroll?month=2026-12'], ['get', '/PAYROLL?month=2026-12'], ['post', '/payroll/2026-12/lock'], ['get', '/employees'],
      ['patch', `/employees/${ids.a}`], ['delete', `/employees/${ids.a}`], ['get', '/settings'], ['put', '/settings'], ['get', '/audit'],
      ['get', '/clock/state'], ['post', '/clock/in'], ['get', '/attendance'], ['get', '/reports/export'], ['get', '/dashboard/team'], ['get', '/requests'],
      ['post', '/projects'], ['delete', '/attachments/x'], ['get', '/chat/unread'], ['post', `/tasks/${task.id}/timer/start`], ['post', `/tasks/${task.id}/pin`],
      ['get', '/access-tokens'], ['post', '/access-tokens'], ['delete', `/access-tokens/${id}`], ['head', '/employees'], ['get', '/tasks/../employees'], ['get', '//employees'],
    ];
    for (const [method, path] of blocked) expect((await call(token, method, path)).status, `${method} ${path}`).toBe(403);
    expect(db.all('SELECT * FROM shifts')).toEqual([]);
  });

  it('המפתח לא מרחיב הרשאות: עובד לא רואה ולא מעדכן משימה של אחר', async () => {
    const { a, b, mint, call } = await setup();
    const task = (await b.post('/api/tasks').send({ title: 'של בנימין' }).expect(201)).body;
    const { token } = await mint(a);
    await call(token, 'get', `/tasks/${task.id}`).expect(404);
    await call(token, 'patch', `/tasks/${task.id}`).send({ status: 'DONE' }).expect(404);
  });

  it('מפתח שבוטל, מפתח שגוי ומפתח של עובד מושבת נדחים, גם כשיש עוגייה תקפה', async () => {
    const { ids, m, a, b, mint, call } = await setup();
    const t = await mint(a);
    await b.delete(`/api/access-tokens/${t.id}`).expect(404);
    await call(t.token, 'get', '/tasks').expect(200);
    await a.delete(`/api/access-tokens/${t.id}`).expect(204);
    await call(t.token, 'get', '/tasks').expect(401);
    expect((await a.get('/api/access-tokens')).body).toEqual([]);
    await a.get('/api/tasks').set('Authorization', 'Bearer rt_wrong').expect(401);
    await a.get('/api/tasks').set('Authorization', 'Basic abc').expect(401);
    const t2 = await mint(b);
    await m.patch(`/api/employees/${ids.b}`).send({ active: false }).expect(200);
    await call(t2.token, 'get', '/tasks').expect(401);
  });

  it('עד 10 מפתחות פעילים לעובד', async () => {
    const { a, mint } = await setup();
    for (let i = 0; i < 10; i++) await mint(a);
    await a.post('/api/access-tokens').send({ name: 'עוד אחד' }).expect(409);
  });
});
