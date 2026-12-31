import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { createApp } from '../src/app';
import { DB } from '../src/db';
import { analysis, Ctx, draft, nothing, setup, submitShown, text, until } from './specHelpers';
import { recoverSpecRuns } from '../src/spec';
import { FOLLOW_UPS } from '../src/spec/runs';
import { SplitError } from '../src/services/aiSplit';
import type { InterviewResult } from '../src/services/aiSpec';

afterEach(() => vi.restoreAllMocks());
const LOAN = 'השאלה', PEOPLE = 'אנשים';
const Q = { days: 'לכמה ימים משאילים?', late: 'מה עושים באיחור?', branches: 'איך מעבירים בין סניפים?', who: 'מי מטפל?' };
const none: InterviewResult = { questions: [], skip: [], resume: [] };
const more = (t: string, topic = LOAN, extra = {}) => ({ ...none, questions: [draft(t, { topic, ...extra })] });

async function atClient(c: Ctx) {
  const p = await c.ready('גמ"ח', analysis('א', [
    draft(Q.days, { topic: LOAN, required: true }), draft(Q.late, { topic: LOAN }),
    draft(Q.branches, { topic: PEOPLE }), draft(Q.who, { topic: PEOPLE }), draft('איזה שרת?', { topic: 'תשתית', audience: 'DEVELOPER' }),
  ]));
  const cid = await p.addClient();
  const send = () => c.a.post(`${p.url}/send`).send({}).expect(200);
  await send();
  const client = await p.signIn(cid);
  const project = async () => (await client.get('/api/client/project').expect(200)).body;
  const shown = async () => (await project()).questions.map((q: any) => q.text) as string[];
  const answer = async (q: string, value: string) => client.put(`/api/client/answers/${(await p.question(q)).id}`).send(text(value)).expect(200);
  const next = async (topic = LOAN) => (await client.post('/api/client/topics/continue').send({ topic }).expect(200)).body;
  const direct = (topic: string, on: boolean) => c.a.put(`${p.url}/topics`).send({ topic, direct: on });
  /** הסוכן מסיים את הקריאה האחרונה */
  const reply = async (r: InterviewResult) => { c.fake.interview.at(-1)!.resolve(r); await c.app.specIdle(); };
  return { ...p, client, project, shown, answer, next, direct, reply, send };
}

describe('שאלות המשך תוך כדי המענה', () => {
  it('נושא ישיר: השאלה מגיעה ללקוח מיד, והתשובות נשארות פתוחות לתיקון', async () => {
    const c = await setup(), p = await atClient(c);
    expect(await p.project()).toMatchObject({ liveTopics: [LOAN, PEOPLE], thinking: [] });
    expect((await p.next()).thinking).toEqual([]); // חסרה תשובת חובה
    await p.answer(Q.days, 'תלוי בכלי');
    expect((await p.next()).thinking).toEqual([LOAN]);
    expect((await p.read()).topics[0]).toEqual({ topic: LOAN, direct: true, working: true });
    expect((await p.next()).thinking).toEqual([LOAN]);
    expect(c.fake.interview).toHaveLength(1); // אותן תשובות לא נקראות פעמיים
    await p.reply(more('אילו כלים לזמן קצר?', LOAN, { required: true, audience: 'DEVELOPER' }));
    const s = await p.project();
    expect(s.thinking).toEqual([]);
    expect(s.questions.map((q: any) => q.text)).toEqual([Q.days, Q.late, 'אילו כלים לזמן קצר?', Q.branches, Q.who]);
    expect(await p.question('אילו כלים לזמן קצר?')).toMatchObject({ followUp: true, sent: true, isNew: false, audience: 'CLIENT' });
    expect((await p.read()).stage).toBe('CLIENT');
    await p.answer(Q.days, 'שבוע');
    await p.next();
    expect(c.fake.interview).toHaveLength(1); // חסרה תשובה לשאלת ההמשך, שהיא חובה
    await p.answer('אילו כלים לזמן קצר?', 'מקדחה');
    await p.next();
    expect(c.fake.interview[1].input.questions.find(q => q.text === Q.days)!.answerText).toBe('שבוע');
    await p.reply(none);
    expect((await submitShown(p.client)).status).toBe(200);
    expect(c.fake.update[0].input.newAnswerIds).toHaveLength(5);
  });

  it('נושא שדורש אישור: הסוכן לא נקרא, ושאלה שנוגעת בו מחכה למפתח', async () => {
    const c = await setup(), p = await atClient(c);
    expect((await p.direct(PEOPLE, false).expect(200)).body.topics.map((t: any) => [t.topic, t.direct])).toEqual([[LOAN, true], [PEOPLE, false], ['תשתית', true]]);
    expect((await p.project()).liveTopics).toEqual([LOAN]);
    await p.answer(Q.who, 'משה');
    expect((await p.next(PEOPLE)).thinking).toEqual([]);
    expect(c.fake.interview).toHaveLength(0);
    await p.answer(Q.days, '7');
    await p.next();
    await p.reply({ ...none, questions: [draft('מי מאשר חריגה?', { topic: PEOPLE }), draft('נושא לא מוכר?', { topic: 'תשתית' })] });
    expect(await p.shown()).not.toContain('מי מאשר חריגה?');
    expect(await p.question('מי מאשר חריגה?')).toMatchObject({ sent: false, isNew: true, followUp: false });
    expect(await p.question('נושא לא מוכר?')).toMatchObject({ topic: LOAN, sent: true }); // שם של נושא פנימי לא נחשף
    await p.send();
    expect(await p.shown()).toContain('מי מאשר חריגה?');
  });

  it('שינוי ההגדרה בזמן שהסוכן עובד חל על התוצאה', async () => {
    const c = await setup(), p = await atClient(c);
    await p.answer(Q.days, '7');
    await p.next();
    await p.direct(LOAN, false).expect(200);
    await p.reply({ ...more('ומה בחגים?'), skip: [{ id: (await p.question(Q.late)).id, reason: 'x' }] });
    expect(await p.question('ומה בחגים?')).toMatchObject({ sent: false, isNew: true });
    expect(await p.shown()).toContain(Q.late); // גם דילוג רק בנושא ישיר
  });

  it('דילוג: רק שאלה שלא נענתה ולא נערכה, המפתח רואה למה, ואפשר להחזיר', async () => {
    const c = await setup(), p = await atClient(c);
    const id = async (t: string) => (await p.question(t)).id as string;
    const [branches, who, late] = [await id(Q.branches), await id(Q.who), await id(Q.late)];
    await c.a.patch(`${p.url}/questions/${who}`).send({ hint: 'שם מלא' }).expect(200);
    await p.answer(Q.days, 'סניף אחד');
    await p.next();
    expect(c.fake.interview[0].input.questions.filter(q => q.canSkip).map(q => q.text)).toEqual([Q.late, Q.branches]);
    await p.answer(Q.late, 'מתקשרים'); // נענתה בזמן שהסוכן עבד
    await p.reply({ ...none, skip: [branches, who, late, 'אחר'].map(x => ({ id: x, reason: 'יש סניף אחד' })) });
    expect(await p.shown()).toEqual([Q.days, Q.late, Q.who]);
    expect(await p.question(Q.branches)).toMatchObject({ skipNote: 'יש סניף אחד', sent: false });
    await p.client.put(`/api/client/answers/${branches}`).send(text("")).expect(409);
    await c.a.post(`${p.url}/send`).send({}).expect(409); // שאלה שדולגה לא נחשבת חדשה
    await p.answer(Q.days, 'שלושה סניפים');
    await p.next();
    expect(c.fake.interview[1].input.questions.find(q => q.id === branches)).toMatchObject({ skipped: true, canSkip: false });
    await p.reply({ ...none, resume: [branches, who] });
    expect(await p.shown()).toEqual([Q.days, Q.late, Q.branches, Q.who]);
    await p.answer(Q.days, 'סניף אחד');
    await p.next();
    await p.reply({ ...none, skip: [{ id: branches, reason: '' }] });
    expect((await submitShown(p.client)).status).toBe(200);
    c.fake.update[0].resolve(nothing);
    await c.app.specIdle();
    expect((await p.read()).blockers).not.toContain('יש שאלות ללקוח שעוד לא נענו.');
    await c.a.post(`${p.url}/questions/${branches}/unskip`).send({}).expect(200);
    expect(await p.question(Q.branches)).toMatchObject({ skipNote: null, sent: false });
    expect((await p.read()).blockers).toContain('יש שאלות ללקוח שעוד לא נענו.');
  });

  it('הסוכן מקבל רק מה שהלקוח רואה', async () => {
    const c = await setup(), p = await atClient(c);
    await p.add({ text: 'שאלה שעוד לא נשלחה', topic: LOAN });
    await p.answer(Q.days, '7');
    await p.next();
    const input = c.fake.interview[0].input, raw = JSON.stringify(input);
    expect(Object.keys(input).sort()).toEqual(['idea', 'maxQuestions', 'projectName', 'questions', 'topic']);
    for (const secret of ['הנחיה סודית', 'אפיון קיים', 'מסקנה', 'איזה שרת?', 'שאלה שעוד לא נשלחה']) expect(raw).not.toContain(secret);
  });

  it('כישלון לא נראה ללקוח, ואפשר לנסות שוב', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const c = await setup(), p = await atClient(c);
    await p.answer(Q.days, 'סוד עסקי');
    await p.next();
    c.fake.interview[0].reject(new Error('סוד עסקי'));
    await c.app.specIdle();
    expect(JSON.stringify(log.mock.calls)).not.toContain('סוד עסקי');
    expect(await p.project()).toMatchObject({ thinking: [] });
    expect((await p.read()).runError).toBeNull();
    await p.next();
    c.fake.interview[1].reject(new SplitError(502, 'לא זמין'));
    await c.app.specIdle();
    expect((await submitShown(p.client)).status).toBe(200);
  });

  it('הגשה, חזרה לעריכה או תשובות חדשות באמצע: תוצאה ישנה לא נכנסת', async () => {
    const c = await setup(), p = await atClient(c);
    await p.answer(Q.days, '7');
    await p.next();
    await p.answer(Q.days, '14');
    await p.next();
    c.fake.interview[0].resolve(more('ישנה?'));
    await until(() => c.fake.interview.length === 2);
    await new Promise(r => setTimeout(r, 10));
    expect(await p.shown()).not.toContain('ישנה?');
    expect((await p.project()).thinking).toEqual([LOAN]);
    await c.a.post(`${p.url}/back`).send({}).expect(200);
    c.fake.interview[1].resolve(more('אחרי חזרה?'));
    await c.app.specIdle();
    expect(await p.question('אחרי חזרה?')).toBeUndefined();
    await p.send();
    await p.answer(Q.days, '21');
    await p.next();
    expect((await submitShown(p.client)).status).toBe(200);
    c.fake.interview[2].resolve(more('אחרי הגשה?'));
    c.fake.update[0].resolve(nothing);
    await c.app.specIdle();
    expect(await p.question('אחרי הגשה?')).toBeUndefined();
  });

  it('הלקוח ענה או צירף קובץ בדיוק כשהסוכן דילג: התשובה נשמרת והשאלה חוזרת', async () => {
    const c = await setup(), p = await atClient(c);
    const [late, branches] = [(await p.question(Q.late)).id, (await p.question(Q.branches)).id];
    await p.answer(Q.days, '7');
    await p.next();
    await p.reply({ ...none, skip: [late, branches].map(id => ({ id, reason: 'x' })) });
    await p.client.put(`/api/client/answers/${late}`).send(text('')).expect(409);
    await p.client.put(`/api/client/answers/${late}`).send(text('הקלדתי בינתיים')).expect(200);
    await p.client.post(`/api/client/answers/${branches}/files`).set('Content-Type', 'application/octet-stream').set('X-File-Name', 'a.txt').send(Buffer.from('x')).expect(201);
    expect(await p.shown()).toEqual([Q.days, Q.late, Q.branches, Q.who]);
    expect(await p.question(Q.late)).toMatchObject({ skipNote: null, sent: true, answered: true });
    // הערה בלי תשובה היא עדיין משהו שהלקוח כתב
    await c.a.patch(`${p.url}/questions/${branches}`).send({ type: 'YESNO' }).expect(200);
    c.db.run('UPDATE spec_questions SET edited=0');
    await p.client.put(`/api/client/answers/${(await p.question(Q.who)).id}`).send(text('משה')).expect(200);
    await p.next(PEOPLE);
    expect(c.fake.interview.at(-1)!.input.questions.some(q => q.canSkip)).toBe(false);
  });

  it('אחרי חזרה לעריכה ושליחה חוזרת אותן תשובות נקראות שוב, ותוצאה מלפני החזרה נזרקת', async () => {
    const c = await setup(), p = await atClient(c);
    await p.answer(Q.days, '7');
    await p.next();
    await c.a.post(`${p.url}/back`).send({}).expect(200);
    await p.send();
    expect((await p.project()).thinking).toEqual([]);
    c.fake.interview[0].resolve(more('מלפני החזרה?'));
    await c.app.specIdle();
    expect(await p.question('מלפני החזרה?')).toBeUndefined();
    expect((await p.next()).thinking).toEqual([LOAN]);
  });

  it('שאלה שדולגה בנושא שכבר לא ישיר חוזרת רק דרך המפתח', async () => {
    const c = await setup(), p = await atClient(c), branches = (await p.question(Q.branches)).id;
    await p.answer(Q.days, '7');
    await p.next();
    await p.reply({ ...none, skip: [{ id: branches, reason: 'x' }] });
    await p.direct(PEOPLE, false).expect(200);
    await p.answer(Q.days, '8');
    await p.next();
    await p.reply({ ...none, resume: [branches] });
    expect(await p.shown()).not.toContain(Q.branches);
    expect(await p.question(Q.branches)).toMatchObject({ skipNote: null, sent: false, isNew: true });
  });

  it('שינוי פנימי בשאלה שהוגשה לא מגיע לסוכן בסבב הבא', async () => {
    const c = await setup(), p = await atClient(c);
    await p.answer(Q.days, '7');
    expect((await submitShown(p.client)).status).toBe(200);
    c.fake.update[0].resolve(nothing);
    await c.app.specIdle();
    await c.a.patch(`${p.url}/questions/${(await p.question(Q.days)).id}`).send({ text: 'נוסח פנימי', hint: 'רמז פנימי', topic: 'נושא פנימי' }).expect(200);
    await p.add({ text: 'סבב שני?', topic: LOAN });
    await p.send();
    await p.answer('סבב שני?', 'כן');
    await p.next();
    const raw = JSON.stringify(c.fake.interview[0].input);
    expect(raw).toContain(Q.days);
    expect(raw).not.toContain('פנימי');
    await p.reply(more('המשך?', 'נושא פנימי'));
    expect(await p.question('המשך?')).toMatchObject({ topic: LOAN });
  });

  it('הפעלה מחדש של השרת לא משאירה את הלקוח מחכה', async () => {
    const c = await setup(), p = await atClient(c);
    await p.answer(Q.days, '7');
    await p.next();
    recoverSpecRuns(c.db);
    expect((await p.project()).thinking).toEqual([]);
    await p.next();
    expect(c.fake.interview).toHaveLength(2);
  });

  it('השאלון לא נמשך בלי סוף', async () => {
    const c = await setup(), p = await atClient(c);
    let n = 0;
    for (let i = 0; i < FOLLOW_UPS.runsPerTopic + 3; i++) {
      await p.answer(Q.days, `תשובה ${i}`);
      const before = c.fake.interview.length;
      await p.next();
      if (c.fake.interview.length === before) break;
      await p.reply({ ...none, questions: Array.from({ length: 6 }, () => draft(`המשך ${++n}?`, { topic: LOAN })) });
    }
    expect((await p.shown()).filter(t => t.startsWith('המשך'))).toHaveLength(FOLLOW_UPS.perTopic);
    const d = await setup(), q = await atClient(d);
    for (let i = 0; i < FOLLOW_UPS.runsPerTopic + 3; i++) {
      await q.answer(Q.days, `תשובה ${i}`);
      if ((await q.next()).thinking.length) await q.reply(none);
    }
    expect(d.fake.interview).toHaveLength(FOLLOW_UPS.runsPerTopic);
  });

  it('שינוי שם של נושא שומר על ההגדרה, והרשאות וקלט נבדקים', async () => {
    const c = await setup(), p = await atClient(c);
    await p.direct(LOAN, false).expect(200);
    await c.a.patch(`${p.url}/questions/${(await p.question(Q.days)).id}`).send({ topic: 'תקופת השאלה' }).expect(200);
    expect((await p.read()).topics.find((t: any) => t.topic === 'תקופת השאלה').direct).toBe(false);
    await p.direct('אין כזה', true).expect(404);
    await c.a.put(`${p.url}/topics`).send({ topic: LOAN }).expect(400);
    await p.client.put(`${p.url}/topics`).send({ topic: LOAN, direct: true }).expect(401);
    await p.client.post('/api/client/topics/continue').send({}).expect(400);
    expect((await p.next('אין כזה')).thinking).toEqual([]);
  });

  it('בלי שירות AI הלקוח פשוט ממשיך', async () => {
    const c = await setup(), p = await atClient(c);
    await p.answer(Q.days, '7');
    const app = createApp({ db: c.db, jwtSecret: 'test-secret', specAgent: null, clientBaseUrl: 'https://rt.example.com' });
    const link = await p.invite((await p.read()).clients[0].id), client = request.agent(app);
    await client.post('/api/client/auth/verify').send({ invite: link, code: await p.code(link) }).expect(200);
    expect((await client.post('/api/client/topics/continue').send({ topic: LOAN }).expect(200)).body.thinking).toEqual([]);
  });

  it('מסד מהגרסה הקודמת נפתח, והשאלות הקיימות נשמרות', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-')), file = path.join(dir, 'a.sqlite');
    try {
      const c = await setup({ db: await DB.open(file) });
      await atClient(c);
      c.db.exec('DROP TABLE spec_topics; ALTER TABLE spec_questions DROP COLUMN follow_up; ALTER TABLE spec_questions DROP COLUMN skip_note;');
      c.db.flush();
      const again = await DB.open(file);
      expect(again.all('SELECT follow_up, skip_note FROM spec_questions')).toEqual(Array(5).fill({ follow_up: 0, skip_note: null }));
      expect(again.all('SELECT * FROM spec_topics')).toEqual([]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
