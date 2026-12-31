import request from 'supertest';
import bcrypt from 'bcryptjs';
import { expect } from 'vitest';
import { DB, newId } from '../src/db';
import { AppConfig, createApp } from '../src/app';
import type { AnalyzeResult, ChatInput, ChatResult, AgentContext, InterviewInput, InterviewResult, QuestionDraft, SpecAgent, UpdateInput, UpdateResult } from '../src/services/aiSpec';

export const draft = (text: string, extra: Partial<QuestionDraft> = {}): QuestionDraft => ({
  topic: 'השאלה', text, hint: '', audience: 'CLIENT', required: false, type: 'TEXT', options: [], allowOther: false, ...extra,
});
export const analysis = (mark = 'א', questions: QuestionDraft[] = [draft(`לכמה ימים משאילים ${mark}?`, { required: true }), draft('איפה נשמרות התמונות?', { topic: 'תשתית', audience: 'DEVELOPER' })]): AnalyzeResult => ({
  conclusions: [`מסקנה ${mark}`, 'שנייה', 'שלישית'], sections: [{ title: 'מטרה', body: `השאלת כלים ${mark}` }, { title: 'תהליך', body: 'השואל מבקש' }], questions,
});
export const nothing: UpdateResult = { sections: [], questions: [], requests: [] };

interface Call<I, R> { input: I; resolve: (r: R) => void; reject: (e: unknown) => void }
/** סוכן מזויף: כל קריאה ממתינה עד שהבדיקה מסיימת אותה */
export function manualAgent() {
  const queue = <I, R>() => {
    const calls: Call<I, R>[] = [];
    return { calls, fn: (input: I) => new Promise<R>((resolve, reject) => { calls.push({ input, resolve, reject }); }) };
  };
  const a = queue<AgentContext, AnalyzeResult>(), u = queue<UpdateInput, UpdateResult>(), c = queue<ChatInput, ChatResult>(), n = queue<InterviewInput, InterviewResult>();
  const agent: SpecAgent = { analyze: a.fn, update: u.fn, chat: c.fn, interview: n.fn };
  return { agent, analyze: a.calls, update: u.calls, chat: c.calls, interview: n.calls };
}
/** מחכה שתנאי יתקיים (עבודה ברקע שעוברת בין ריצות) */
export async function until(ok: () => boolean) {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise(r => setTimeout(r, 5));
  expect(ok()).toBe(true);
}
/** הלקוח מגיש את מה שמוצג לו עכשיו */
export async function submitShown(client: any) {
  const shown = (await client.get('/api/client/project').expect(200)).body.questions.map((q: any) => ({ id: q.id, stamp: q.stamp }));
  return client.post('/api/client/submit').send({ questions: shown });
}

export async function setup(extra: Partial<AppConfig> = {}) {
  const db = extra.db ?? await DB.open(null);
  const mk = (name: string, email: string, role = 'EMPLOYEE') => {
    const id = newId();
    db.run('INSERT INTO employees(id,name,email,password_hash,role,created_at) VALUES(?,?,?,?,?,?)', [id, name, email, bcrypt.hashSync('password123', 4), role, new Date().toISOString()]);
    return id;
  };
  const managerId = mk('מנהל', 'm@test.com', 'MANAGER'), employeeId = mk('אברהם', 'a@test.com');
  const sent: { room: string; event: string; payload: any }[] = [];
  const io = { to: (room: string) => ({ emit: (event: string, payload: any) => sent.push({ room, event, payload }) }) } as any;
  const fake = manualAgent();
  const app = createApp({
    db, jwtSecret: 'test-secret', loginRateLimit: 1000, io, specAgent: fake.agent, clientBaseUrl: 'https://rt.example.com',
    specRateLimits: { ai: 1000, clientAuth: 1000, clientWrite: 1000, clientUpload: 1000 }, ...extra,
  });
  const login = async (email: string) => {
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email, password: 'password123' }).expect(200);
    return agent;
  };
  const m = await login('m@test.com'), a = await login('a@test.com');
  const newProject = async (name: string, spec = '') => (await m.post('/api/projects').send({ name, spec }).expect(201)).body.id as string;

  /** פרויקט עם אפיון: הכתובות והפעולות שחוזרות בכל בדיקה */
  const open = (pid: string) => {
    const url = `/api/projects/${pid}/spec-agent`;
    const read = async () => (await a.get(url).expect(200)).body.spec;
    const question = async (text: string) => (await read()).questions.find((q: any) => q.text === text);
    const add = async (q: Partial<QuestionDraft> & { text: string }) => {
      const before = new Set((await read()).questions.map((x: any) => x.id));
      const s = (await a.post(`${url}/questions`).send(draft(q.text, q)).expect(201)).body;
      return s.questions.find((x: any) => !before.has(x.id));
    };
    const addClient = async (name = 'יעקב', email = 'yaakov@example.com') => (await a.post(`${url}/clients`).send({ name, email }).expect(201)).body.clients.at(-1).id as string;
    const mails = async () => (await a.get(`${url}/mails`).expect(200)).body;
    const invite = async (cid: string) => {
      await a.post(`${url}/clients/${cid}/invite`).send({}).expect(200);
      return /#(\S+)/.exec((await mails())[0].body)![1];
    };
    const code = async (link: string) => {
      db.run('UPDATE spec_clients SET code_sent_at=NULL');
      await request(app).post('/api/client/auth/request-code').send({ invite: link }).expect(200);
      return /\d{6}/.exec((await mails())[0].body)![0];
    };
    const signIn = async (cid: string) => {
      const link = await invite(cid), agent = request.agent(app);
      await agent.post('/api/client/auth/verify').send({ invite: link, code: await code(link) }).expect(200);
      return agent;
    };
    return { pid, url, read, question, add, addClient, mails, invite, code, signIn };
  };
  /** פרויקט אחרי ניתוח ראשון, בשלב הבדיקה */
  const ready = async (name = 'גמ"ח כלים', result = analysis()) => {
    const p = open(await newProject(name, 'אפיון קיים')), n = fake.analyze.length;
    await a.post(p.url).send({ idea: 'השאלת כלים', guidance: 'הנחיה סודית' }).expect(201);
    fake.analyze[n].resolve(result);
    await app.specIdle();
    return p;
  };
  return { db, app, sent, m, a, managerId, employeeId, newProject, open, ready, fake, login };
}
export type Ctx = Awaited<ReturnType<typeof setup>>;
export const text = (value: string) => ({ value, other: null, note: '', unsure: false });
