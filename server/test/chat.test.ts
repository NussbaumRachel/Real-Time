import { describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { DB, newId } from '../src/db';
import { createApp } from '../src/app';

/** אירועי Socket.IO שנשלחו, לפי חדר */
type Sent = { room: string; event: string; payload: any };

async function setup() {
  const db = await DB.open(null);
  const mk = (name: string, email: string, role = 'EMPLOYEE') => {
    const id = newId();
    db.run('INSERT INTO employees(id,name,email,password_hash,role,created_at) VALUES(?,?,?,?,?,?)',
      [id, name, email, bcrypt.hashSync('password123', 4), role, new Date().toISOString()]);
    return id;
  };
  const ids = { m: mk('מנהל בדיקה', 'm@test.com', 'MANAGER'), a: mk('אברהם', 'a@test.com'), b: mk('בנימין', 'b@test.com'), c: mk('יעקב', 'c@test.com') };
  const sent: Sent[] = [];
  const io = { to: (room: string) => ({ emit: (event: string, payload: any) => sent.push({ room, event, payload }) }) } as any;
  const app = createApp({ db, jwtSecret: 'test-secret', loginRateLimit: 1000, io });
  const login = async (email: string) => {
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email, password: 'password123' }).expect(200);
    return agent;
  };
  return { db, ids, sent, login };
}
const upload = (agent: request.Agent, url: string, name: string, data = Buffer.from('png-bytes')) =>
  agent.post(url).set('Content-Type', 'application/octet-stream').set('X-File-Name', encodeURIComponent(name)).send(data);

describe('צ\'אט: שיחות אישיות', () => {
  it('שיחה אישית אחת לכל זוג, הודעות בזמן אמת ומונה שלא נקראו', async () => {
    const { ids, sent, login } = await setup();
    const a = await login('a@test.com');
    const b = await login('b@test.com');
    const conv = (await a.post('/api/chat/conversations').send({ kind: 'DM', userId: ids.b }).expect(201)).body;
    expect(conv).toMatchObject({ kind: 'DM', name: 'בנימין', unread: 0 });
    // פתיחה חוזרת (גם מהצד השני) מחזירה את אותה שיחה
    expect((await b.post('/api/chat/conversations').send({ kind: 'DM', userId: ids.a }).expect(200)).body.id).toBe(conv.id);

    // שיחה ריקה לא מופיעה למי שלא פתח אותה... (כאן ב' פתח אותה בעצמו, לכן נבדוק עם ג')
    const c = await login('c@test.com');
    await a.post('/api/chat/conversations').send({ kind: 'DM', userId: ids.c }).expect(201);
    expect((await c.get('/api/chat/conversations').expect(200)).body).toHaveLength(0);

    await a.post(`/api/chat/conversations/${conv.id}/messages`).send({ body: 'שלום, מה שלומך?' }).expect(201);
    expect(sent.filter(s => s.event === 'chat:message').map(s => s.room).sort()).toEqual([`user:${ids.a}`, `user:${ids.b}`].sort());
    expect((await b.get('/api/chat/unread').expect(200)).body.total).toBe(1);
    expect((await a.get('/api/chat/unread').expect(200)).body.total).toBe(0); // הודעה שלי לא נספרת
    const list = (await b.get('/api/chat/conversations').expect(200)).body;
    expect(list[0]).toMatchObject({ id: conv.id, name: 'אברהם', unread: 1, lastMessage: { body: 'שלום, מה שלומך?' } });

    await b.post(`/api/chat/conversations/${conv.id}/read`).expect(200);
    expect((await b.get('/api/chat/unread').expect(200)).body.total).toBe(0);
    expect(sent.some(s => s.event === 'chat:read' && s.room === `user:${ids.b}`)).toBe(true);
  });

  it('פרטיות: מי שלא חבר בשיחה (גם מנהל) לא רואה אותה, את ההודעות או את הקבצים', async () => {
    const { ids, login } = await setup();
    const a = await login('a@test.com');
    const m = await login('m@test.com');
    const conv = (await a.post('/api/chat/conversations').send({ kind: 'DM', userId: ids.b }).expect(201)).body;
    const f = (await upload(a, `/api/chat/conversations/${conv.id}/attachments`, 'תמונה.png').expect(201)).body;
    await a.post(`/api/chat/conversations/${conv.id}/messages`).send({ body: '', attachmentIds: [f.id] }).expect(201);

    await m.get(`/api/chat/conversations/${conv.id}`).expect(404);
    await m.get(`/api/chat/conversations/${conv.id}/messages`).expect(404);
    await m.post(`/api/chat/conversations/${conv.id}/messages`).send({ body: 'x' }).expect(404);
    await m.get(`/api/attachments/${f.id}`).expect(404);
    await upload(m, `/api/chat/conversations/${conv.id}/attachments`, 'x.png').expect(404);

    const b = await login('b@test.com');
    const img = await b.get(`/api/attachments/${f.id}`).expect(200);
    expect(img.headers['content-type']).toBe('image/png');
    const msgs = (await b.get(`/api/chat/conversations/${conv.id}/messages`).expect(200)).body.messages;
    expect(msgs[0].attachments).toEqual([expect.objectContaining({ id: f.id, name: 'תמונה.png', inline: true })]);
    // אחרי שליחה אי אפשר למחוק את הקובץ
    await a.delete(`/api/attachments/${f.id}`).expect(404);
  });

  it('קובץ ממתין: רק מי שהעלה רואה ומוחק, ואי אפשר לצרף קובץ של שיחה אחרת', async () => {
    const { ids, login } = await setup();
    const a = await login('a@test.com');
    const b = await login('b@test.com');
    const ab = (await a.post('/api/chat/conversations').send({ kind: 'DM', userId: ids.b }).expect(201)).body;
    const ac = (await a.post('/api/chat/conversations').send({ kind: 'DM', userId: ids.c }).expect(201)).body;
    const f = (await upload(a, `/api/chat/conversations/${ab.id}/attachments`, 'doc.pdf').expect(201)).body;
    await b.get(`/api/attachments/${f.id}`).expect(404);
    await a.post(`/api/chat/conversations/${ac.id}/messages`).send({ attachmentIds: [f.id] }).expect(400);
    await a.delete(`/api/attachments/${f.id}`).expect(200);
  });

  it('קלט לא תקין: הודעה ריקה, שיחה עם עצמי, עובד לא פעיל', async () => {
    const { db, ids, login } = await setup();
    const a = await login('a@test.com');
    await a.post('/api/chat/conversations').send({ kind: 'DM', userId: ids.a }).expect(400);
    await a.post('/api/chat/conversations').send({ kind: 'DM', userId: 'nope' }).expect(400);
    db.run('UPDATE employees SET active=0 WHERE id=?', [ids.c]);
    await a.post('/api/chat/conversations').send({ kind: 'DM', userId: ids.c }).expect(400);
    const conv = (await a.post('/api/chat/conversations').send({ kind: 'DM', userId: ids.b }).expect(201)).body;
    await a.post(`/api/chat/conversations/${conv.id}/messages`).send({ body: '   ' }).expect(400);
    await a.post(`/api/chat/conversations/${conv.id}/messages`).send({ body: 'א'.repeat(4001) }).expect(400);
  });
});

describe('צ\'אט: קבוצות', () => {
  it('יצירה, שינוי שם, הוספת משתתף ועזיבה, עם הודעות מערכת', async () => {
    const { ids, sent, login } = await setup();
    const a = await login('a@test.com');
    const b = await login('b@test.com');
    const c = await login('c@test.com');
    const g = (await a.post('/api/chat/conversations').send({ kind: 'GROUP', name: 'צוות פיתוח', memberIds: [ids.b] }).expect(201)).body;
    expect(g.members.map((x: any) => x.id).sort()).toEqual([ids.a, ids.b].sort());
    expect(sent.some(s => s.event === 'chat:conversation' && s.room === `user:${ids.b}`)).toBe(true);
    // הודעת מערכת לא נספרת כ"לא נקראה"
    expect((await b.get('/api/chat/unread').expect(200)).body.total).toBe(0);

    await c.get(`/api/chat/conversations/${g.id}/messages`).expect(404);
    await b.post(`/api/chat/conversations/${g.id}/members`).send({ memberIds: [ids.c] }).expect(200);
    await c.post(`/api/chat/conversations/${g.id}/messages`).send({ body: 'תודה שצירפתם אותי' }).expect(201);
    await b.patch(`/api/chat/conversations/${g.id}`).send({ name: 'פיתוח ותמיכה' }).expect(200);

    await c.delete(`/api/chat/conversations/${g.id}/members/me`).expect(204);
    await c.get(`/api/chat/conversations/${g.id}/messages`).expect(404);
    const msgs = (await a.get(`/api/chat/conversations/${g.id}/messages`).expect(200)).body.messages;
    expect(msgs.map((x: any) => [x.kind, x.body])).toEqual([
      ['SYSTEM', 'אברהם יצר/ה את הקבוצה "צוות פיתוח"'],
      ['SYSTEM', 'בנימין הוסיף/ה את יעקב'],
      ['TEXT', 'תודה שצירפתם אותי'],
      ['SYSTEM', 'בנימין שינה/תה את שם הקבוצה ל"פיתוח ותמיכה"'],
      ['SYSTEM', 'יעקב עזב/ה את הקבוצה'],
    ]);
  });

  it('שינוי שם ועזיבה אפשריים רק בקבוצה; קבוצה חייבת שם ומשתתף', async () => {
    const { ids, login } = await setup();
    const a = await login('a@test.com');
    const dm = (await a.post('/api/chat/conversations').send({ kind: 'DM', userId: ids.b }).expect(201)).body;
    await a.patch(`/api/chat/conversations/${dm.id}`).send({ name: 'x' }).expect(400);
    await a.delete(`/api/chat/conversations/${dm.id}/members/me`).expect(400);
    await a.post('/api/chat/conversations').send({ kind: 'GROUP', name: '', memberIds: [ids.b] }).expect(400);
    await a.post('/api/chat/conversations').send({ kind: 'GROUP', name: 'רק אני', memberIds: [ids.a] }).expect(400);
  });

  it('דפדוף להודעות ישנות', async () => {
    const { db, ids, login } = await setup();
    const a = await login('a@test.com');
    const conv = (await a.post('/api/chat/conversations').send({ kind: 'DM', userId: ids.b }).expect(201)).body;
    const base = Date.parse('2026-12-01T08:00:00Z');
    for (let i = 0; i < 60; i++)
      db.run('INSERT INTO chat_messages(id,conversation_id,author_id,kind,body,created_at) VALUES(?,?,?,?,?,?)',
        [newId(), conv.id, ids.a, 'TEXT', `הודעה ${i}`, new Date(base + i * 1000).toISOString()]);
    const p1 = (await a.get(`/api/chat/conversations/${conv.id}/messages`).expect(200)).body;
    expect(p1.messages).toHaveLength(50);
    expect(p1.hasMore).toBe(true);
    expect(p1.messages.at(-1).body).toBe('הודעה 59');
    const p2 = (await a.get(`/api/chat/conversations/${conv.id}/messages?before=${encodeURIComponent(p1.messages[0].createdAt)}`).expect(200)).body;
    expect(p2.messages.map((m: any) => m.body)).toEqual(Array.from({ length: 10 }, (_, i) => `הודעה ${i}`));
    expect(p2.hasMore).toBe(false);
  });

  it('עובד שכתב בצ\'אט נחשב בעל היסטוריה ואי אפשר למחוק אותו', async () => {
    const { ids, login } = await setup();
    const a = await login('a@test.com');
    const m = await login('m@test.com');
    // ג' רק חבר בשיחה ולא כתב: אפשר למחוק
    await a.post('/api/chat/conversations').send({ kind: 'GROUP', name: 'קבוצה', memberIds: [ids.b, ids.c] }).expect(201);
    await m.delete(`/api/employees/${ids.c}`).expect(204);
    await m.delete(`/api/employees/${ids.a}`).expect(409);
  });
});
