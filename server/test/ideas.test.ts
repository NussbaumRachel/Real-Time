import { describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { DB, newId } from '../src/db';
import { AppConfig, createApp } from '../src/app';
import { createClaudeIdeaSuggester, IdeaInput } from '../src/services/aiIdeas';

const SPEC = 'מערכת השאלת כלים לגמ"ח';
async function setup(ideaSuggester?: AppConfig['ideaSuggester']) {
  const db = await DB.open(null);
  const mk = (name: string, email: string, role = 'EMPLOYEE') => {
    const id = newId();
    db.run('INSERT INTO employees(id,name,email,password_hash,role,created_at) VALUES(?,?,?,?,?,?)',
      [id, name, email, bcrypt.hashSync('password123', 4), role, new Date().toISOString()]);
    return id;
  };
  const ids = { m: mk('מנהל', 'm@test.com', 'MANAGER'), a: mk('אברהם', 'a@test.com'), b: mk('בנימין', 'b@test.com') };
  const sent: { room: string; event: string; payload: any }[] = [];
  const io = { to: (room: string) => ({ emit: (event: string, payload: any) => sent.push({ room, event, payload }) }) } as any;
  const app = createApp({ db, jwtSecret: 'test-secret', loginRateLimit: 1000, io, ideaSuggester });
  const login = async (email: string) => {
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email, password: 'password123' }).expect(200);
    return agent;
  };
  const [m, a, b] = [await login('m@test.com'), await login('a@test.com'), await login('b@test.com')];
  const project = (await m.post('/api/projects').send({ name: 'גמ"ח כלים', spec: SPEC }).expect(201)).body;
  const add = async (who: request.Agent, body: any) => (await who.post(`/api/projects/${project.id}/ideas`).send(body).expect(201)).body;
  const list = async (who: request.Agent) => (await who.get(`/api/projects/${project.id}/ideas`).expect(200)).body;
  return { db, ids, sent, m, a, b, project, add, list };
}

describe('רעיונות לעתיד של פרויקט', () => {
  it('רעיון נשמר בפרויקט ולא נספר כמשימה, בהתקדמות או בתחזית', async () => {
    const { m, a, b, project, add, list } = await setup();
    await add(a, { title: 'תזכורת בטלפון', description: 'יום לפני ההחזרה' });
    expect(await list(b)).toMatchObject([{ title: 'תזכורת בטלפון', source: 'MANUAL', createdByName: 'אברהם', canEdit: false, taskCode: null }]);
    expect((await m.get('/api/tasks').expect(200)).body).toEqual([]);
    expect((await m.get('/api/projects').expect(200)).body[0].progress.total).toBe(0);
    expect((await m.get(`/api/projects/${project.id}/forecast`).expect(200)).body.openTasks).toBe(0);
    await a.post(`/api/projects/${project.id}/ideas`).send({ title: '  ' }).expect(400);
  });

  it('עורכים ומוחקים רק מנהל ומי שהוסיף', async () => {
    const { m, a, b, add, list } = await setup();
    const i = await add(a, { title: 'רעיון' });
    await b.patch(`/api/ideas/${i.id}`).send({ title: 'שונה' }).expect(403);
    await b.delete(`/api/ideas/${i.id}`).expect(403);
    await b.post(`/api/ideas/${i.id}/to-task`).send({}).expect(403);
    expect((await a.patch(`/api/ideas/${i.id}`).send({ title: 'מעודכן', priority: 3 }).expect(200)).body).toMatchObject({ title: 'מעודכן', priority: 3 });
    await m.delete(`/api/ideas/${i.id}`).expect(200);
    expect(await list(a)).toEqual([]);
  });

  it('רעיון של פרויקט לא פעיל מוסתר מעובדים, גם ממי שהוסיף אותו', async () => {
    const { m, a, project, add, list } = await setup();
    const i = await add(a, { title: 'רעיון' });
    await m.put(`/api/projects/${project.id}`).send({ active: false }).expect(200);
    await a.get(`/api/projects/${project.id}/ideas`).expect(404);
    await a.patch(`/api/ideas/${i.id}`).send({ title: 'x' }).expect(404);
    expect(await list(m)).toHaveLength(1);
  });

  it('הפיכה למשימה: נוצרת משימה בפרויקט עם התראה לאחראי, פעם אחת בלבד', async () => {
    const { m, ids, sent, project, add, list } = await setup();
    const i = await add(m, { title: 'סריקת ברקוד', description: 'לכל כלי', priority: 3 });
    await m.post(`/api/ideas/${i.id}/to-task`).send({ assigneeId: 'אין-כזה' }).expect(400);
    expect((await list(m))[0].taskCode).toBeNull();
    const out = (await m.post(`/api/ideas/${i.id}/to-task`).send({ assigneeId: ids.b }).expect(201)).body;
    expect(out).toMatchObject({ taskCode: 'RT-1', canEdit: false });
    expect((await m.get('/api/tasks').expect(200)).body).toMatchObject([{ title: 'סריקת ברקוד', description: 'לכל כלי', priority: 3, projectId: project.id, assigneeId: ids.b }]);
    expect(sent.filter(s => s.room === `user:${ids.b}` && s.event === 'task:assigned')).toHaveLength(1);
    await m.post(`/api/ideas/${i.id}/to-task`).send({}).expect(409);
    await m.delete(`/api/ideas/${i.id}`).expect(409);
  });

  it('הצעת AI מקבלת את ההקשר והמשוב, לא שומרת כלום, ולא חושפת משימה ממתינה', async () => {
    const calls: IdeaInput[] = [];
    const { m, a, ids, project, add, list } = await setup(async i => { calls.push(i); return { title: 'ה', description: 'ת', priority: 2, reason: 'ר', question: 'ש' }; });
    await add(a, { title: 'קיים' });
    const first = (await m.post('/api/tasks').send({ title: 'גלויה', projectId: project.id, assigneeId: ids.b }).expect(201)).body;
    await m.post('/api/tasks').send({ title: 'מוסתרת', projectId: project.id, assigneeId: ids.b, dependsOnIds: [first.id] }).expect(201);
    const rounds = [{ title: 'קודם', description: '', feedback: 'רק למנהלים' }];
    expect((await a.post(`/api/projects/${project.id}/ideas/suggest`).send({ focus: 'נוחות', rounds }).expect(200)).body).toMatchObject({ title: 'ה', question: 'ש' });
    expect(calls[0]).toEqual({ projectName: 'גמ"ח כלים', spec: SPEC, focus: 'נוחות', rounds, savedIdeas: ['קיים'], tasks: [{ title: 'גלויה', done: false }] });
    expect(await list(a)).toHaveLength(1);
    await m.post(`/api/projects/${project.id}/ideas/suggest`).send({}).expect(200);
    expect(calls[1].tasks.map(t => t.title).sort()).toEqual(['גלויה', 'מוסתרת']);
  });

  it('בלי מפתח AI: הודעה ברורה', async () => {
    const { a, project } = await setup(null);
    expect((await a.post(`/api/projects/${project.id}/ideas/suggest`).send({}).expect(503)).body.error).toMatch(/ANTHROPIC_API_KEY/);
  });

  it('הקריאה ל-Claude: משוב מתקן את הרעיון האחרון, ובלי משוב מבקשים רעיון אחר', async () => {
    let sent: any;
    const parsed = { title: ' כותרת ', description: 'ת', priority: 9, reason: 'ר', question: 'ש' };
    const client = { messages: { parse: async (p: any) => { sent = p; return { stop_reason: 'end_turn', parsed_output: parsed }; } } } as any;
    const suggest = createClaudeIdeaSuggester(client);
    const base = { projectName: 'פ', spec: '', focus: '', tasks: [], savedIdeas: ['שמור'] };
    expect(await suggest({ ...base, rounds: [{ title: 'א', description: 'ב', feedback: 'לקצר' }] })).toMatchObject({ title: 'כותרת', priority: 3 });
    expect(sent.system.at(-1).text).toContain('אין אפיון');
    expect(sent.messages[0].content).toMatch(/שמור[\s\S]*לקצר[\s\S]*תקן את הרעיון/);
    await suggest({ ...base, rounds: [{ title: 'א', description: 'ב', feedback: '' }] });
    expect(sent.messages[0].content).toMatch(/רעיון אחר לגמרי[\s\S]*הצע רעיון חדש/);
    const refusing = { messages: { parse: async () => ({ stop_reason: 'refusal', parsed_output: null }) } } as any;
    await expect(createClaudeIdeaSuggester(refusing)({ ...base, rounds: [] })).rejects.toMatchObject({ status: 422 });
  });
});
