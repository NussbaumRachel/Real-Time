import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { analysis, Ctx, draft, nothing, setup, submitShown, text } from './specHelpers';
import { socketEmployee } from '../src/socketAuth';

afterEach(() => vi.restoreAllMocks());
const Q = { days: 'לכמה ימים משאילים א?', dev: 'איפה נשמרות התמונות?' };
/** פרויקט שנשלח ללקוח, ולקוח מחובר */
async function sentProject(c: Ctx, name?: string, email = 'yaakov@example.com') {
  const p = await c.ready(name);
  const cid = await p.addClient('יעקב', email);
  await c.a.post(`${p.url}/send`).send({}).expect(200);
  const client = await p.signIn(cid);
  const project = async () => (await client.get('/api/client/project').expect(200)).body;
  const days = (await p.question(Q.days)).id as string;
  return { ...p, cid, client, project, days };
}
const upload = (agent: any, url: string, name: string, body: Buffer | string = 'תוכן') =>
  agent.post(url).set('Content-Type', 'application/octet-stream').set('X-File-Name', encodeURIComponent(name)).send(Buffer.from(body as any));

describe('כניסה של לקוח', () => {
  it('הקישור לבדו לא נותן גישה; הקוד חד פעמי והעוגייה מוגבלת', async () => {
    const c = await setup(), p = await c.ready(), cid = await p.addClient('יעקב', ' Yaakov@Example.com ');
    const link = await p.invite(cid);
    expect((await p.mails())[0]).toMatchObject({ to: 'yaakov@example.com', status: 'SAVED', body: expect.stringContaining(`https://rt.example.com/client#${cid}.`) });
    const anon = request.agent(c.app);
    await anon.get('/api/client/project').expect(401);
    await anon.post('/api/client/auth/verify').send({ invite: link, code: '000000' }).expect(401);
    for (const bad of ['x', `${cid}.x`, `${link}x`, link.replace(cid, 'other')]) await anon.post('/api/client/auth/request-code').send({ invite: bad }).expect(404);
    expect((await anon.post('/api/client/auth/request-code').send({ invite: link }).expect(200)).body).toEqual({ emailHint: 'y***@example.com', name: 'יעקב' });
    const code = /\d{6}/.exec((await p.mails())[0].body)![0];
    expect(JSON.stringify(c.db.all('SELECT code_hash FROM spec_clients'))).not.toContain(code);
    const r = await anon.post('/api/client/auth/verify').send({ invite: link, code }).expect(200);
    expect(r.body).toEqual({ ok: true });
    const cookie = String(r.headers['set-cookie']);
    for (const part of ['client_token=', 'HttpOnly', 'SameSite=Strict', 'Path=/api/client']) expect(cookie).toContain(part);
    const token = /client_token=([^;]+)/.exec(cookie)![1];
    expect(JSON.stringify(c.db.all('SELECT * FROM spec_client_sessions'))).not.toContain(token);
    await request(c.app).post('/api/client/auth/verify').send({ invite: link, code }).expect(401);
    await request(c.app).get('/api/client/project').set('Cookie', `client_token=${token}`).expect(200);
    // שום עוגייה לא עובדת בצד השני, גם בשם אחר
    for (const name of ['client_token', 'token']) {
      await request(c.app).get('/api/me').set('Cookie', `${name}=${token}`).expect(401);
      expect(socketEmployee(c.db, 'test-secret', `${name}=${token}`)).toBeNull();
    }
    const login = await request(c.app).post('/api/auth/login').send({ email: 'a@test.com', password: 'password123' }).expect(200);
    const employee = /token=([^;]+)/.exec(String(login.headers['set-cookie']))![1];
    expect(socketEmployee(c.db, 'test-secret', `x=1; token=${employee}`)).toMatchObject({ id: c.employeeId });
    expect(socketEmployee(c.db, 'test-secret', `client_token=${employee}`)).toBeNull();
    for (const name of ['client_token', 'token']) await request(c.app).get('/api/client/project').set('Cookie', `${name}=${employee}`).expect(401);
    await c.a.get('/api/client/me').expect(401);
  });

  it('קוד שגוי חמש פעמים, קוד שפג, קוד שהוחלף, וקוד של לקוח אחר', async () => {
    const c = await setup(), p = await c.ready(), link = await p.invite(await p.addClient());
    const other = await p.invite(await p.addClient('יצחק', 'yitzchak@example.com'));
    const verify = (code: string, invite = link) => request(c.app).post('/api/client/auth/verify').send({ invite, code });
    const wrong = (code: string) => (code === '111111' ? '222222' : '111111');
    let code = await p.code(link);
    for (let i = 0; i < 5; i++) await verify(wrong(code)).expect(401);
    await verify(code).expect(401);
    code = await p.code(link);
    c.db.run(`UPDATE spec_clients SET code_expires_at='2020-01-01T00:00:00.000Z'`);
    await verify(code).expect(401);
    const old = await p.code(link);
    code = await p.code(link);
    if (old !== code) await verify(old).expect(401);
    await verify(code, other).expect(401);
    await verify(code).expect(200);
  });

  it('חצי דקה בין קודים, שישה בשעה, ומגבלת קצב לפי כתובת', async () => {
    const c = await setup(), p = await c.ready(), link = await p.invite(await p.addClient());
    for (let i = 0; i < 6; i++) await p.code(link);
    const ask = () => request(c.app).post('/api/client/auth/request-code').send({ invite: link });
    await ask().expect(429);
    c.db.run('UPDATE spec_clients SET code_sent_at=NULL');
    await ask().expect(429);
    c.db.run(`UPDATE spec_client_code_log SET created_at='2020-01-01T00:00:00.000Z'`);
    await ask().expect(200);
    await ask().expect(429);
    const limited = await setup({ specRateLimits: { clientAuth: 1 } });
    await request(limited.app).post('/api/client/auth/verify').send({ invite: 'x', code: '1' }).expect(401);
    await request(limited.app).post('/api/client/auth/request-code').send({ invite: 'x' }).expect(429);
  });

  it('ביטול גישה מנתק מיד, וקישור ישן לא חוזר לעבוד גם אחרי הפעלה מחדש', async () => {
    const c = await setup(), p = await sentProject(c), old = await p.invite(p.cid);
    await c.a.patch(`${p.url}/clients/${p.cid}`).send({ active: false }).expect(200);
    await p.client.get('/api/client/project').expect(401);
    await p.client.put(`/api/client/answers/${p.days}`).send(text('7')).expect(401);
    await c.a.post(`${p.url}/clients/${p.cid}/invite`).send({}).expect(409);
    await c.a.patch(`${p.url}/clients/${p.cid}`).send({ active: true }).expect(200);
    await p.client.get('/api/client/project').expect(401);
    await request(c.app).post('/api/client/auth/request-code').send({ invite: old }).expect(404);
    await p.signIn(p.cid);
  });

  it('פרויקט לא פעיל, חיבור שפג ויציאה', async () => {
    const c = await setup(), p = await sentProject(c), link = await p.invite(p.cid);
    c.db.run('UPDATE projects SET active=0');
    await p.client.get('/api/client/project').expect(401);
    await request(c.app).post('/api/client/auth/request-code').send({ invite: link }).expect(404);
    c.db.run('UPDATE projects SET active=1');
    await p.project();
    const r = await request(c.app).post('/api/client/auth/verify').send({ invite: link, code: await p.code(link) }).expect(200);
    const cookie = /client_token=[^;]+/.exec(String(r.headers['set-cookie']))![0];
    await request(c.app).get('/api/client/project').set('Cookie', cookie).expect(200);
    await request(c.app).post('/api/client/auth/logout').set('Cookie', cookie).expect(200);
    await request(c.app).get('/api/client/project').set('Cookie', cookie).expect(401);
    c.db.run(`UPDATE spec_client_sessions SET expires_at='2020-01-01T00:00:00.000Z'`);
    await p.client.get('/api/client/project').expect(401);
  });

  it('אנשי קשר: כתובת כפולה, לא תקינה ועד 20', async () => {
    const c = await setup(), p = await c.ready();
    await p.addClient();
    await c.a.post(`${p.url}/clients`).send({ name: 'ש', email: 'YAAKOV@example.com' }).expect(409);
    await c.a.post(`${p.url}/clients`).send({ name: 'ש', email: 'לא' }).expect(400);
    for (let i = 1; i < 20; i++) await p.addClient('ש', `c${i}@example.com`);
    await c.a.post(`${p.url}/clients`).send({ name: 'ש', email: 'last@example.com' }).expect(409);
  });
});

describe('מיילים', () => {
  it('עם שירות מייל: נשלח, הקוד מוסתר ברישום, וכישלון לא מבטל את השליחה', async () => {
    const out: { to: string; text: string }[] = [];
    let fail = false;
    const c = await setup({ mailer: async m => { if (fail) throw new Error('smtp'); out.push(m); } });
    const p = await c.ready(), cid = await p.addClient();
    await p.addClient('יצחק', 'yitzchak@example.com');
    const link = await p.invite(cid);
    await request(c.app).post('/api/client/auth/request-code').send({ invite: link }).expect(200);
    const code = /\d{6}/.exec(out.at(-1)!.text)![0];
    const [saved] = await p.mails();
    expect(saved).toMatchObject({ status: 'SENT', body: expect.stringContaining('••••••') });
    expect(saved.body).not.toContain(code);
    expect((await c.a.get(p.url)).body.mailEnabled).toBe(true);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fail = true;
    const s = (await c.a.post(`${p.url}/send`).send({}).expect(200)).body;
    expect(s).toMatchObject({ stage: 'CLIENT' });
    expect((await p.mails()).slice(0, 2)).toMatchObject([{ status: 'FAILED', error: expect.any(String) }, { status: 'FAILED' }]);
  });
});

describe('בידוד', () => {
  it('ללקוח מגיע רק מה שמיועד לו', async () => {
    const c = await setup(), p = await sentProject(c);
    await p.add({ text: 'שאלה שלא נשלחה' });
    await c.a.post(`${p.url}/chat`).send({ text: 'שיחה פנימית' }).expect(202);
    c.db.run(`UPDATE project_specs SET run_error='שגיאה פנימית'`);
    await p.addClient('ראובן הנסתר', 'reuven@example.com');
    const r = await p.project();
    expect(r).toEqual({
      projectName: 'גמ"ח כלים', clientName: 'יעקב', statusText: null, submittedCount: 0, liveTopics: ['השאלה'], thinking: [], requests: [], files: [],
      questions: [{ id: p.days, stamp: expect.any(String), topic: 'השאלה', text: Q.days, hint: '', required: true, type: 'TEXT', options: [], allowOther: false, answer: null, answered: false, files: [] }],
    });
    expect(JSON.stringify(r)).not.toMatch(/הנחיה סודית|השאלת כלים|מסקנה|תמונות|לא נשלחה|פנימי|ראובן|example\.com/);
    await c.a.patch(p.url).send({ shareStatus: true }).expect(200);
    expect((await p.project()).statusText).toBe('מחכים לתשובות שלכם.');
  });

  it('פרויקט אחר, שאלה פנימית, שאלה שלא נשלחה ונתיבים פנימיים', async () => {
    const c = await setup(), p = await sentProject(c), other = await sentProject(c, 'אחר', 'other@example.com');
    const dev = (await p.question(Q.dev)).id, unsent = (await p.add({ text: 'לא נשלחה' })).id;
    const put = (id: string) => p.client.put(`/api/client/answers/${id}`).send(text('7'));
    await put(dev).expect(404); await put(other.days).expect(404); await put('x').expect(404);
    await put(unsent).expect(409);
    await upload(p.client, `/api/client/answers/${other.days}/files`, 'a.pdf').expect(404);
    const theirs = (await upload(other.client, `/api/client/answers/${other.days}/files`, 'a.pdf').expect(201)).body.files[0].id;
    await p.client.get(`/api/client/files/${theirs}`).expect(404);
    await p.client.delete(`/api/client/files/${theirs}`).expect(404);
    for (const url of ['/api/me', '/api/projects', p.url, `${p.url}/chat`, '/api/spec-agent/attention']) await p.client.get(url).expect(401);
    await p.client.get('/api/client/projects').expect(404);
    // מזהה של פרויקט אחר לא עובד גם בצד של הצוות
    await c.a.patch(`${p.url}/questions/${other.days}`).send({ text: 'x' }).expect(404);
    await c.a.get(`${p.url}/files/${theirs}`).expect(404);
    await c.a.patch(`${p.url}/clients/${other.cid}`).send({ active: false }).expect(404);
  });
});

describe('תשובות והגשה', () => {
  it('שמירה, חובה חסרה, הגשה כפולה, והמפתח רואה רק אחרי ההגשה', async () => {
    const c = await setup(), p = await sentProject(c), stamp = (await p.project()).questions[0].stamp, submit = () => p.client.post('/api/client/submit').send({ questions: [{ id: p.days, stamp }] });
    expect((await submit().expect(400)).body.missing).toEqual([p.days]);
    await p.client.put(`/api/client/answers/${p.days}`).send({ ...text(''), other: 'x' }).expect(400);
    expect((await p.client.put(`/api/client/answers/${p.days}`).send(text('שבוע')).expect(200)).body).toMatchObject({ id: p.days, answered: true, answer: { value: 'שבוע' } });
    const f = (await upload(p.client, `/api/client/answers/${p.days}/files`, 'רשימה.txt').expect(201)).body.files[0];
    let q = await p.question(Q.days);
    expect(q).toMatchObject({ sent: true, answered: true, submitted: false, answer: null, answerText: null, files: [] });
    await c.a.get(`${p.url}/files/${f.id}`).expect(404);
    await p.client.post('/api/client/submit').send({}).expect(400);
    c.sent.length = 0;
    const codes = await Promise.all([submit(), submit()]);
    expect(codes.map(r => r.status).sort()).toEqual([200, 409]);
    expect(codes.find(r => r.status === 409)!.body.changed).toBeUndefined();
    expect(await p.project()).toMatchObject({ questions: [], submittedCount: 1 });
    expect(c.sent.filter(x => x.event === 'spec:notice')).toEqual([{ room: `user:${c.employeeId}`, event: 'spec:notice', payload: { projectId: p.pid, message: expect.stringContaining('יעקב') } }]);
    q = await p.question(Q.days);
    expect(q).toMatchObject({ submitted: true, answerText: 'שבוע', askedText: Q.days, files: [{ id: f.id, name: 'רשימה.txt', kind: 'FILE' }] });
    await c.a.get(`${p.url}/files/${f.id}`).expect(200);
    expect(await p.read()).toMatchObject({ stage: 'REVIEW', run: { kind: 'UPDATE' } });
    expect(c.fake.update).toHaveLength(1);
    expect(c.fake.update[0].input).toMatchObject({ newAnswerIds: [p.days], files: [{ questionId: p.days, name: 'רשימה.txt', data: Buffer.from('תוכן') }] });
    await p.client.put(`/api/client/answers/${p.days}`).send(text('אחר')).expect(409);
    await p.client.delete(`/api/client/files/${f.id}`).expect(409);
    await p.client.get(`/api/client/files/${f.id}`).expect(200);
    expect(c.db.all(`SELECT actor_id FROM audit_log WHERE action='submit_answers'`)).toEqual([{ actor_id: `client:${p.cid}` }]);
  });

  it('הגשה של רשימה שהשתנתה: שאלה נוספה או הוסרה, ושום דבר לא מוגש', async () => {
    const c = await setup(), p = await sentProject(c);
    const stamps = new Map<string, string>();
    const submit = async (ids: string[]) => {
      for (const q of (await p.project()).questions) stamps.set(q.id, q.stamp);
      return p.client.post('/api/client/submit').send({ questions: ids.map(id => ({ id, stamp: stamps.get(id) ?? '' })) });
    };
    const added = await p.add({ text: 'נוספה', required: true });
    await c.a.post(`${p.url}/send`).send({}).expect(200);
    // השינוי נבדק לפני החובה: בשתי השאלות עוד אין תשובה
    expect((await submit([p.days])).body).toMatchObject({ changed: true, error: expect.any(String) });
    for (const id of [p.days, added.id]) await p.client.put(`/api/client/answers/${id}`).send(text('כן')).expect(200);
    expect((await submit([p.days])).body.changed).toBe(true);
    await c.a.delete(`${p.url}/questions/${added.id}`).expect(200);
    expect((await submit([p.days, added.id])).body.changed).toBe(true);
    expect(await p.read()).toMatchObject({ stage: 'CLIENT', pendingWork: false, questions: [{ submitted: false }, {}] });
    expect(c.fake.update).toHaveLength(0);
    expect((await submit([p.days])).status).toBe(200);
  });

  it('שאלה ששונתה אחרי שהלקוח ראה אותה לא מוגשת, ובקשה שבורה לא מוחקת טיוטה', async () => {
    const c = await setup(), p = await sentProject(c), seen = (await p.project()).questions[0];
    await p.client.put(`/api/client/answers/${p.days}`).send(text('12')).expect(200);
    for (const body of [{}, { foo: 1 }]) await p.client.put(`/api/client/answers/${p.days}`).send(body).expect(400);
    expect((await p.project()).questions[0].answer.value).toBe('12');
    await c.a.patch(`${p.url}/questions/${p.days}`).send({ text: 'כמה מנהלים?' }).expect(200);
    const send = (stamp: string) => p.client.post('/api/client/submit').send({ questions: [{ id: p.days, stamp }] });
    expect((await send(seen.stamp).expect(409)).body.changed).toBe(true);
    expect((await p.read()).questions[0]).toMatchObject({ submitted: false });
    await send((await p.project()).questions[0].stamp).expect(200);
    expect((await p.question('כמה מנהלים?')).askedText).toBe('כמה מנהלים?');
  });

  it('מחיקת השאלה האחרונה שאצל הלקוח מחזירה לבדיקה, והשחזור מחכה לשליחה', async () => {
    const c = await setup(), p = await sentProject(c);
    expect((await c.a.delete(`${p.url}/questions/${p.days}`).expect(200)).body.stage).toBe('REVIEW');
    const s = (await c.a.post(`${p.url}/questions/${p.days}/restore`).send({}).expect(200)).body;
    expect(s.questions.find((q: any) => q.id === p.days)).toMatchObject({ sent: false, submitted: false });
    expect((await p.project()).questions).toEqual([]);
    expect((await c.a.post(`${p.url}/send`).send({}).expect(200)).body.stage).toBe('CLIENT');
  });

  it('בלי כתובת לאזור הלקוח לא שולחים קישור', async () => {
    const c = await setup({ clientBaseUrl: null }), p = await c.ready(), cid = await p.addClient();
    expect((await c.a.post(`${p.url}/send`).send({}).expect(409)).body.error).toContain('CLIENT_BASE_URL');
    await c.a.post(`${p.url}/clients/${cid}/invite`).send({}).expect(409);
    expect((await p.read()).stage).toBe('REVIEW');
  });

  it('שם קובץ ארוך מתקצר והסיומת נשארת', async () => {
    const c = await setup(), p = await sentProject(c);
    const name = (await upload(p.client, `/api/client/answers/${p.days}/files`, 'א'.repeat(230) + '.pdf').expect(201)).body.files[0].name;
    expect([name.length, name.slice(-4)]).toEqual([200, '.pdf']);
  });

  it('חזרה לעריכה ושליחה חוזרת שומרות על הטיוטה והקבצים', async () => {
    const c = await setup(), p = await sentProject(c);
    await p.client.put(`/api/client/answers/${p.days}`).send(text('שבוע')).expect(200);
    const f = (await upload(p.client, `/api/client/answers/${p.days}/files`, 'a.pdf').expect(201)).body.files[0];
    expect((await c.a.post(`${p.url}/back`).send({}).expect(200)).body.stage).toBe('REVIEW');
    expect((await p.project()).questions).toEqual([]);
    await p.client.put(`/api/client/answers/${p.days}`).send(text('x')).expect(409);
    await p.client.get(`/api/client/files/${f.id}`).expect(404);
    expect((await p.client.post('/api/client/submit').send({ questions: [{ id: p.days, stamp: 'x' }] }).expect(409)).body.changed).toBeUndefined();
    await p.add({ text: 'עוד אחת' });
    const n = (await p.mails()).length;
    await c.a.post(`${p.url}/send`).send({}).expect(200);
    expect(await p.mails()).toHaveLength(n + 1);
    await c.a.post(`${p.url}/send`).send({}).expect(409);
    const r = await p.project();
    expect(r.questions.map((q: any) => q.text)).toEqual([Q.days, 'עוד אחת']);
    expect(r.questions[0]).toMatchObject({ answer: { value: 'שבוע' }, files: [{ id: f.id }] });
  });

  it('שליחה דורשת איש קשר פעיל ושאלה חדשה', async () => {
    const c = await setup(), p = await c.ready();
    await c.a.post(`${p.url}/send`).send({}).expect(409);
    const cid = await p.addClient();
    await c.a.patch(`${p.url}/clients/${cid}`).send({ active: false }).expect(200);
    await c.a.post(`${p.url}/send`).send({}).expect(409);
    expect(await p.read()).toMatchObject({ stage: 'REVIEW', questions: [{ sent: false }, {}] });
  });

  it('שאלה שעברה למפתח נעלמת מהלקוח, וטיוטה לא עוברת בין הצדדים', async () => {
    const c = await setup(), p = await sentProject(c), one = `${p.url}/questions/${p.days}`;
    await p.client.put(`/api/client/answers/${p.days}`).send(text('טיוטה של לקוח')).expect(200);
    await c.a.patch(one).send({ audience: 'DEVELOPER' }).expect(200);
    expect((await p.project()).questions).toEqual([]);
    expect(await p.question(Q.days)).toMatchObject({ sent: false, answered: false, answer: null });
    await c.a.put(`${one}/answer`).send(text('פנימי')).expect(200);
    await c.a.patch(one).send({ audience: 'CLIENT' }).expect(200);
    await c.a.post(`${p.url}/send`).send({}).expect(200);
    expect((await p.project()).questions[0]).toMatchObject({ answer: null, answered: false });
  });

  it('שאלה שנמחקה אצל הלקוח ושוחזרה אחרי ההגשה לא חוזרת אליו לבד', async () => {
    const c = await setup(), p = await c.ready(), cid = await p.addClient(), extra = await p.add({ text: 'נוספת' });
    await c.a.post(`${p.url}/send`).send({}).expect(200);
    const client = await p.signIn(cid);
    await c.a.delete(`${p.url}/questions/${extra.id}`).expect(200);
    await client.put(`/api/client/answers/${(await p.question(Q.days)).id}`).send({ ...text(''), unsure: true }).expect(200);
    expect((await submitShown(client)).status).toBe(200);
    expect((await p.question(Q.days)).answerText).toBe('אין לי תשובה כרגע');
    await c.a.post(`${p.url}/questions/${extra.id}/restore`).send({}).expect(200);
    expect((await client.get('/api/client/project')).body.questions).toEqual([]);
  });

  it('מגבלת קצב לכל לקוח', async () => {
    const c = await setup({ specRateLimits: { clientWrite: 1, clientUpload: 1 } }), p = await sentProject(c);
    await p.client.put(`/api/client/answers/${p.days}`).send(text('א')).expect(200);
    await p.client.put(`/api/client/answers/${p.days}`).send(text('ב')).expect(429);
    await upload(p.client, `/api/client/answers/${p.days}/files`, 'a.pdf').expect(201);
    await upload(p.client, `/api/client/answers/${p.days}/files`, 'a.pdf').expect(429);
  });
});

describe('קבצים', () => {
  it('סוגים, גודל, כמות, ושום נתיב מהלקוח', async () => {
    const c = await setup(), p = await sentProject(c), url = `/api/client/answers/${p.days}/files`;
    for (const name of ['a.exe', 'a.html', 'a.svg', 'pdf', '']) await upload(p.client, url, name).expect(400);
    await upload(p.client, url, 'a.pdf', '').expect(400);
    const big = await upload(p.client, url, 'a.pdf', Buffer.alloc(20 * 1024 * 1024 + 1)).expect(413);
    expect(big.body.error).toBe('הקובץ גדול מדי (עד 20MB).');
    const json = await p.client.post('/api/client/requests').send({ text: 'א'.repeat(300_000) }).expect(413);
    expect(json.body.error).toBe('הבקשה גדולה מהמותר.');
    const f = (await upload(p.client, url, '../../evil.PDF').expect(201)).body.files[0];
    expect(f).toMatchObject({ name: 'evil.PDF', kind: 'FILE', url: null });
    const got = await p.client.get(`/api/client/files/${f.id}`).expect(200);
    expect(got.headers).toMatchObject({ 'content-type': 'application/pdf', 'x-content-type-options': 'nosniff', 'content-security-policy': 'sandbox' });
    expect(got.headers['content-disposition']).toMatch(/^inline/);
    for (let i = 1; i < 10; i++) await upload(p.client, url, 'מסמך.docx').expect(201);
    await upload(p.client, url, 'a.pdf').expect(409);
    const doc = (await p.project()).questions[0].files[1];
    expect((await p.client.get(`/api/client/files/${doc.id}`)).headers['content-disposition']).toMatch(/^attachment/);
    expect((await p.client.delete(`/api/client/files/${doc.id}`).expect(200)).body.files).toHaveLength(9);
  });

  it('שיתוף של המפתח: קובץ HTML רק להורדה, קישור רק http, והלקוח לא מוחק', async () => {
    const c = await setup(), p = await sentProject(c);
    const s = (await upload(c.a, `${p.url}/files`, 'דמו.html', '<script>1</script>').expect(201)).body;
    const f = s.sharedFiles[0];
    for (const url of ['javascript:alert(1)', 'ftp://x', 'http://', 'טקסט']) await c.a.post(`${p.url}/links`).send({ title: 'x', url }).expect(400);
    await c.a.post(`${p.url}/links`).send({ title: 'הדמו', url: 'https://example.com/demo' }).expect(201);
    expect((await p.project()).files).toMatchObject([{ id: f.id, name: 'דמו.html' }, { kind: 'LINK', url: 'https://example.com/demo', size: null }]);
    expect((await p.client.get(`/api/client/files/${f.id}`).expect(200)).headers['content-disposition']).toMatch(/^attachment/);
    await p.client.delete(`/api/client/files/${f.id}`).expect(404);
    const mine = (await upload(p.client, `/api/client/answers/${p.days}/files`, 'a.pdf').expect(201)).body.files[0];
    await c.a.delete(`${p.url}/files/${mine.id}`).expect(404);
    await c.a.delete(`${p.url}/files/${f.id}`).expect(200);
    await p.client.get(`/api/client/files/${f.id}`).expect(404);
  });
});

describe('בקשות של הלקוח', () => {
  it.each(['CLIENT', 'DEVELOPER'] as const)('מבקשה דרך מידע חסר ועד שילוב, כשהשאלה היא ל-%s', async audience => {
    const c = await setup(), p = await sentProject(c);
    const own = async () => (await p.project()).requests[0];
    await p.client.post('/api/client/requests').send({ text: ' ' }).expect(400);
    await p.client.post('/api/client/requests').send({ text: 'להוסיף תזכורת' }).expect(201);
    let r = (await p.read()).requests[0];
    expect(r).toMatchObject({ status: 'WAITING', clientName: 'יעקב', finalText: null, questionId: null });
    expect(await own()).toMatchObject({ status: 'RECEIVED', finalText: null });
    expect((await p.read()).blockers).toContain('יש בקשה מהלקוח שמחכה להחלטה.');
    const rid = `${p.url}/requests/${r.id}`;
    const codes = await Promise.all([c.a.post(`${rid}/accept`).send({ text: 'תזכורת במייל' }), c.a.post(`${rid}/accept`).send({ text: 'תזכורת במייל' })]);
    expect(codes.map(x => x.status).sort()).toEqual([200, 409]);
    expect(await own()).toMatchObject({ text: 'להוסיף תזכורת', finalText: 'תזכורת במייל', status: 'IN_PROGRESS' });
    expect(c.fake.update[0].input.acceptedRequests).toEqual([{ id: r.id, text: 'תזכורת במייל' }]);
    // תוצאה שמתעלמת מהבקשה לא נשמרת
    c.fake.update[0].resolve(nothing);
    await c.app.specIdle();
    expect(await p.read()).toMatchObject({ runError: expect.any(String), pendingWork: true });
    await c.a.post(`${p.url}/update`).send({}).expect(202);
    c.fake.update[1].resolve({ ...nothing, requests: [{ id: r.id, note: '', question: draft('כמה זמן לפני?', { audience }) }] });
    await c.app.specIdle();
    const q = await p.question('כמה זמן לפני?');
    expect(q).toMatchObject({ isNew: true, sent: false, required: true, requestId: r.id });
    r = (await p.read()).requests[0];
    expect(r).toMatchObject({ status: 'NEEDS_INFO', questionId: q.id });
    expect(await own()).toMatchObject({ status: 'IN_PROGRESS' });
    await c.a.delete(`${p.url}/questions/${q.id}`).expect(409);
    if (audience === 'CLIENT') {
      expect((await p.project()).questions).toHaveLength(1);
      await c.a.post(`${p.url}/send`).send({}).expect(200);
      for (const id of [p.days, q.id]) await p.client.put(`/api/client/answers/${id}`).send(text('יום')).expect(200);
      expect((await submitShown(p.client)).status).toBe(200);
    } else {
      await c.a.put(`${p.url}/questions/${q.id}/answer`).send(text('יום')).expect(200);
      await c.a.post(`${p.url}/answers/submit`).send({}).expect(200);
    }
    const last = c.fake.update[2].input;
    expect(last.newAnswerIds).toContain(q.id);
    expect(last.acceptedRequests).toEqual([{ id: r.id, text: 'תזכורת במייל' }]);
    c.fake.update[2].resolve({ ...nothing, sections: [{ id: null, title: 'תזכורות', body: 'יום לפני' }], requests: [{ id: r.id, note: 'נוסף סעיף תזכורות', question: null }] });
    await c.app.specIdle();
    expect((await p.read()).requests[0]).toMatchObject({ status: 'INTEGRATED', note: 'נוסף סעיף תזכורות', text: 'להוסיף תזכורת' });
    expect(await own()).toMatchObject({ status: 'INTEGRATED' });
    expect(JSON.stringify(await own())).not.toContain('סעיף תזכורות');
  });

  it('דחייה, החזרה, ודחייה של בקשה שחסר בה מידע', async () => {
    const c = await setup(), p = await sentProject(c);
    await p.client.post('/api/client/requests').send({ text: 'בקשה' }).expect(201);
    const rid = `${p.url}/requests/${(await p.read()).requests[0].id}`;
    await c.a.post(`${rid}/reopen`).send({}).expect(409);
    await c.a.post(`${rid}/reject`).send({}).expect(200);
    await c.a.post(`${rid}/accept`).send({ text: 'x' }).expect(409);
    expect((await p.project()).requests[0]).toMatchObject({ status: 'REJECTED', finalText: null });
    await c.a.post(`${rid}/reopen`).send({}).expect(200);
    await c.a.post(`${rid}/accept`).send({ text: 'נוסח סופי' }).expect(200);
    await c.a.post(`${rid}/reject`).send({}).expect(409);
    c.fake.update[0].resolve({ ...nothing, requests: [{ id: (await p.read()).requests[0].id, note: '', question: draft('מה חסר?') }] });
    await c.app.specIdle();
    await c.a.post(`${rid}/reject`).send({}).expect(200);
    expect(await p.question('מה חסר?')).toBeUndefined();
    await c.a.post(`${rid}/reopen`).send({}).expect(200);
    expect((await p.project()).requests[0]).toMatchObject({ status: 'RECEIVED', finalText: null });
  });

  it('אישור בקשה אחרי שהאפיון אושר פותח אותו שוב, והגרסה המאושרת נשמרת', async () => {
    const c = await setup(), p = await c.ready('פרויקט', analysis('א', [])), client = await p.signIn(await p.addClient());
    await c.a.post(`${p.url}/approve`).send({ revision: (await p.read()).revision }).expect(200);
    await client.post('/api/client/requests').send({ text: 'בקשה' }).expect(201);
    expect((await p.read()).stage).toBe('APPROVED');
    const s = (await c.a.post(`${p.url}/requests/${(await p.read()).requests[0].id}/accept`).send({ text: 'בקשה' }).expect(200)).body;
    expect(s).toMatchObject({ stage: 'REVIEW', run: { kind: 'UPDATE' } });
    expect((await c.a.get(`${p.url}/versions`)).body).toMatchObject([{ approved: true }]);
    expect((await client.get('/api/client/project')).body.requests[0]).toMatchObject({ status: 'IN_PROGRESS', finalText: null });
  });

  it('עד 50 בקשות שמחכות', async () => {
    const c = await setup(), p = await sentProject(c);
    for (let i = 0; i < 50; i++) await p.client.post('/api/client/requests').send({ text: `בקשה ${i}` }).expect(201);
    await p.client.post('/api/client/requests').send({ text: 'עוד' }).expect(409);
  });
});
