import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import initSqlJs from 'sql.js';
import { DB } from '../src/db';
import { createApp } from '../src/app';
import { recoverSpecRuns } from '../src/spec';
import { answerText, parseAnswer } from '../src/spec/answers';
import { SplitError } from '../src/services/aiSplit';
import { analysis, draft, nothing, setup, text, until } from './specHelpers';

afterEach(() => vi.restoreAllMocks());

describe('בדיקת תשובות', () => {
  const shape = (type: any, options: string[] = [], allowOther = false) => ({ type, options, allowOther });
  const a = (value: any, extra = {}) => ({ value, other: null, note: '', unsure: false, ...extra });
  const colors = ['אדום', 'כחול', 'ירוק'];

  it.each([
    ['TEXT', shape('TEXT'), a(' טקסט '), 'טקסט'],
    ['TEXT באורך המרבי', shape('TEXT'), a('א'.repeat(10_000)), 'א'.repeat(10_000)],
    ['SINGLE', shape('SINGLE', colors), a('כחול'), 'כחול'],
    ['SINGLE אחר', shape('SINGLE', colors, true), a(null, { other: 'צהוב' }), 'אחר: צהוב'],
    ['MULTI לפי סדר האפשרויות', shape('MULTI', colors, true), a(['ירוק', 'אדום'], { other: 'צהוב', note: 'לא כהה' }), 'אדום, ירוק, אחר: צהוב. הערה: לא כהה'],
    ['YESNO', shape('YESNO'), a('כן'), 'כן'],
    ['NUMBER', shape('NUMBER'), a('-3.5'), '-3.5'],
    ['DATE', shape('DATE'), a('2028-02-29', { note: 'בערך' }), '29.02.2028. הערה: בערך'],
    ['אין תשובה', shape('DATE'), a(null, { unsure: true }), 'אין לי תשובה כרגע'],
  ])('%s תקין', (_n, q, raw, expected) => expect(answerText(q, parseAnswer(q, raw), false)).toBe(expected));

  it.each([
    ['TEXT ארוך', shape('TEXT'), a('א'.repeat(10_001))], ['TEXT כמערך', shape('TEXT'), a(['א'])], ['TEXT עם הערה', shape('TEXT'), a('א', { note: 'ב' })],
    ['SINGLE לא ברשימה', shape('SINGLE', colors), a('שחור')], ['SINGLE אחר בלי רשות', shape('SINGLE', colors), a(null, { other: 'שחור' })],
    ['SINGLE גם וגם', shape('SINGLE', colors, true), a('כחול', { other: 'שחור' })], ['MULTI כטקסט', shape('MULTI', colors), a('כחול')],
    ['MULTI כפול', shape('MULTI', colors), a(['כחול', 'כחול'])], ['MULTI לא ברשימה', shape('MULTI', colors), a(['שחור'])], ['YESNO אחר', shape('YESNO'), a('אולי')],
    ['NUMBER מילה', shape('NUMBER'), a('שלוש')], ['NUMBER מעריכי', shape('NUMBER'), a('1e5')], ['NUMBER ארוך', shape('NUMBER'), a('1'.repeat(21))],
    ['DATE לא קיים', shape('DATE'), a('2027-02-29')], ['DATE בפורמט אחר', shape('DATE'), a('01.02.2027')],
    ['הערה ארוכה', shape('YESNO'), a('כן', { note: 'א'.repeat(2001) })], ['אחר ארוך', shape('MULTI', colors, true), a([], { other: 'א'.repeat(1001) })],
  ])('%s נדחה', (_n, q, raw) => expect(() => parseAnswer(q, raw)).toThrow());

  it('תשובה ריקה מנקה, קובץ בלבד מנוסח, והערה לבדה נשמרת', () => {
    for (const type of ['TEXT', 'SINGLE', 'MULTI', 'NUMBER']) expect(parseAnswer(shape(type, type === 'TEXT' ? [] : colors), a(type === 'MULTI' ? [] : ' '))).toBeNull();
    expect(answerText(shape('TEXT'), null, true)).toBe('צורף קובץ');
    expect(answerText(shape('TEXT'), null, false)).toBeNull();
    expect(parseAnswer(shape('YESNO'), a(null, { note: 'נבדוק' }))).toMatchObject({ note: 'נבדוק' });
  });
});

describe('ניתוח', () => {
  it('פתיחה: הבקשה חוזרת מיד והתוצאה מגיעה ברקע', async () => {
    const { db, app, a, sent, newProject, open, fake } = await setup();
    const p = open(await newProject('גמ"ח כלים', 'אפיון קיים'));
    expect((await a.get(p.url)).body).toEqual({ aiEnabled: true, mailEnabled: false, spec: null });
    for (const body of [undefined, {}, { idea: ' \n ' }]) expect((await a.post(p.url).send(body).expect(400)).body.error).toBe('חסר תיאור של הרעיון');
    const codes = (await Promise.all([a.post(p.url).send({ idea: ' השאלת כלים ', guidance: 'סוד' }), a.post(p.url).send({ idea: 'שני' })])).map(r => r.status);
    expect(codes.sort()).toEqual([201, 409]);
    expect(await p.read()).toMatchObject({ stage: 'IDEA', run: { kind: 'ANALYZE' }, runError: null, blockers: ['הסוכן עדיין עובד.'], createdByName: 'אברהם' });
    expect(fake.analyze).toHaveLength(1);
    await a.patch(p.url).send({ idea: 'אחר' }).expect(409);
    await a.post(`${p.url}/analyze`).send({}).expect(409);
    fake.analyze[0].resolve(analysis());
    await app.specIdle();
    const s = await p.read();
    expect(s).toMatchObject({ stage: 'REVIEW', run: null, conclusions: analysis().conclusions, sections: analysis().sections, projectName: 'גמ"ח כלים' });
    expect(s.questions[0]).toEqual({
      id: expect.any(String), ...draft('לכמה ימים משאילים א?', { required: true }), isNew: false, requestId: null, sent: false, answered: false, submitted: false,
      integrated: false, followUp: false, skipNote: null, answer: null, answerText: null, askedText: null, files: [],
    });
    expect(sent).toContainEqual({ room: 'all', event: 'project:spec', payload: { projectId: p.pid } });
    expect(JSON.stringify(db.all('SELECT * FROM audit_log'))).not.toMatch(/השאלת כלים|סוד/);
  });

  it('ניתוח חוזר: רק שאלות שאף אחד לא נגע בהן מוחלפות, והסוכן מקבל רק את מה שנשאר', async () => {
    const { app, a, ready, fake } = await setup();
    const p = await ready('פרויקט', analysis('א', [draft('רגילה'), draft('נערכת'), draft('נענתה', { audience: 'DEVELOPER' }), draft('נערכת תוך כדי')]));
    await a.patch(`${p.url}/questions/${(await p.question('נערכת')).id}`).send({ hint: 'הסבר' }).expect(200);
    await a.put(`${p.url}/questions/${(await p.question('נענתה')).id}/answer`).send(text('תשובת טיוטה')).expect(200);
    await a.patch(p.url).send({ idea: 'רעיון חדש' }).expect(200);
    const s = await p.read();
    expect(s.ideaChanged).toBe(true);
    await a.post(`${p.url}/approve`).send({ revision: s.revision }).expect(409);
    await a.post(`${p.url}/analyze`).send({}).expect(202);
    expect(fake.analyze[1].input).toMatchObject({ idea: 'רעיון חדש', existingSpec: 'אפיון קיים', guidance: 'הנחיה סודית' });
    expect(fake.analyze[1].input.questions.map(q => q.text)).toEqual(['נערכת', 'נענתה']);
    expect(JSON.stringify(fake.analyze[1].input)).not.toContain('תשובת טיוטה');
    await a.patch(`${p.url}/questions/${(await p.question('נערכת תוך כדי')).id}`).send({ required: true }).expect(200);
    fake.analyze[1].resolve(analysis('ב', [draft('חדשה'), draft('נערכת  תוך כדי')]));
    await app.specIdle();
    const after = await p.read();
    expect(after.questions.map((q: any) => q.text)).toEqual(['נערכת', 'נענתה', 'נערכת תוך כדי', 'חדשה']);
    expect(after).toMatchObject({ ideaChanged: false, conclusions: analysis('ב').conclusions, sections: analysis('ב').sections });
    const versions = (await a.get(`${p.url}/versions`).expect(200)).body;
    expect(versions).toEqual([{ id: expect.any(String), number: 1, reason: 'לפני ניתוח חדש', approved: false, createdByName: null, createdAt: expect.any(String) }]);
    expect((await a.get(`${p.url}/versions/${versions[0].id}`)).body.content).toEqual({ conclusions: analysis().conclusions, sections: analysis().sections });
  });

  it('כישלון שומר את הקודם, ושגיאה לא צפויה לא חושפת פרטים ולא נרשמת עם הטקסט', async () => {
    const { app, a, ready, fake } = await setup();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const p = await ready();
    const before = await p.read();
    await a.post(`${p.url}/analyze`).send({}).expect(202);
    fake.analyze[1].reject(new SplitError(502, 'התשובה נקטעה. נסו שוב.'));
    await app.specIdle();
    expect(await p.read()).toMatchObject({ stage: 'REVIEW', run: null, runError: 'התשובה נקטעה. נסו שוב.', sections: before.sections, questions: before.questions });
    await a.post(`${p.url}/analyze`).send({}).expect(202);
    expect((await p.read()).runError).toBeNull();
    fake.analyze[2].reject(new Error('טקסט פרטי של לקוח'));
    await app.specIdle();
    expect((await p.read()).runError).toBe('הפעולה נכשלה בגלל שגיאה לא צפויה. אפשר לנסות שוב.');
    expect(log).toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain('טקסט פרטי');
  });

  it('יותר מ-100 שאלות: שום דבר לא נשמר, וההודעה מסבירה מה לעשות', async () => {
    const { app, a, ready, fake } = await setup();
    const p = await ready('פרויקט', analysis('א', []));
    for (let i = 0; i < 99; i++) await a.post(`${p.url}/questions`).send(draft(`שאלה ${i}`)).expect(201);
    const before = await p.read();
    await a.post(`${p.url}/analyze`).send({}).expect(202);
    fake.analyze[1].resolve(analysis('ב'));
    await app.specIdle();
    const s = await p.read();
    expect(s).toMatchObject({ run: null, sections: before.sections, conclusions: before.conclusions, questions: before.questions });
    expect(s.runError).toMatch(/עד 100 שאלות.*מחקו/);
    await a.post(`${p.url}/questions`).send(draft('המאה')).expect(201);
    await a.post(`${p.url}/questions`).send(draft('מאה ואחת')).expect(409);
  });

  it('תוצאה או שגיאה מאוחרת של ריצה שהוחלפה נזרקת', async () => {
    const { db, app, a, ready, fake } = await setup();
    const p = await ready();
    const before = await p.read();
    for (const finish of [() => fake.analyze[1].resolve(analysis('מאוחר')), () => fake.analyze[2].reject(new SplitError(502, 'מאוחר'))]) {
      await a.post(`${p.url}/analyze`).send({}).expect(202);
      db.run(`UPDATE project_specs SET run_id='other'`);
      finish();
      await app.specIdle();
      expect(await p.read()).toMatchObject({ run: { kind: 'ANALYZE' }, runError: null, sections: before.sections });
      db.run('UPDATE project_specs SET run_id=NULL, run_kind=NULL');
    }
  });

  it('הפעלה מחדש באמצע ריצה ובאמצע שיחה: הודעה ברורה, ואפשר לנסות שוב', async () => {
    const { db, a, ready } = await setup();
    const p = await ready();
    await a.post(`${p.url}/analyze`).send({}).expect(202);
    await a.post(`${p.url}/chat`).send({ text: 'שלום' }).expect(202);
    expect(recoverSpecRuns(db)).toBe(2);
    expect(await p.read()).toMatchObject({ run: null, runError: 'הפעולה הופסקה כי השרת הופעל מחדש. אפשר לנסות שוב.' });
    const chat = (await a.get(`${p.url}/chat`)).body;
    expect(chat.running).toBe(false);
    expect(chat.messages.at(-1)).toMatchObject({ role: 'AGENT', failed: true });
    expect(recoverSpecRuns(db)).toBe(0);
    await a.post(`${p.url}/analyze`).send({}).expect(202);
  });

  it('בלי שירות AI: הכול נשמר, והפעולה משאירה הודעה', async () => {
    const { db, a, newProject, open } = await setup({ specAgent: null });
    const p = open(await newProject('פרויקט'));
    expect((await a.post(p.url).send({ idea: 'רעיון' }).expect(201)).body).toMatchObject({ stage: 'IDEA', run: null, runError: expect.stringContaining('ANTHROPIC_API_KEY') });
    await a.post(`${p.url}/analyze`).send({}).expect(503);
    await a.post(`${p.url}/chat`).send({ text: 'x' }).expect(503);
    db.run(`UPDATE project_specs SET stage='REVIEW', run_error=NULL`);
    const q = await p.add({ text: 'ש', audience: 'DEVELOPER' });
    await a.put(`${p.url}/questions/${q.id}/answer`).send(text('ת')).expect(200);
    expect((await a.post(`${p.url}/answers/submit`).send({}).expect(200)).body).toMatchObject({ pendingWork: true, runError: expect.stringContaining('ANTHROPIC_API_KEY') });
    await a.post(`${p.url}/update`).send({}).expect(503);
  });

  it('מגבלת קצב על פעולות ה-AI', async () => {
    const { a, ready } = await setup({ specRateLimits: { ai: 2 } });
    const p = await ready();
    await a.post(`${p.url}/analyze`).send({}).expect(202);
    await a.post(`${p.url}/chat`).send({ text: 'x' }).expect(429);
  });
});

describe('עריכה', () => {
  it('שאלות: בדיקות קלט, מיקום בנושא, הזזה, מחיקה ושחזור', async () => {
    const { a, ready } = await setup();
    const p = await ready();
    for (const bad of [{ text: ' ' }, { topic: '' }, { type: 'SINGLE', options: ['א'] }, { type: 'MULTI', options: ['א', ' א '] }, { type: 'SINGLE', options: ['א', ' '] }, { text: 'א'.repeat(2001) }, { audience: 'X' }])
      await a.post(`${p.url}/questions`).send({ ...draft('ש'), ...bad }).expect(400);
    const q = await p.add({ text: 'שנייה', type: 'TEXT', options: ['א', 'ב'], allowOther: true });
    expect(q).toMatchObject({ options: [], allowOther: false });
    const order = async () => (await p.read()).questions.map((x: any) => x.text);
    expect(await order()).toEqual(['לכמה ימים משאילים א?', 'שנייה', 'איפה נשמרות התמונות?']);
    await a.post(`${p.url}/questions/${q.id}/move`).send({ direction: 1 }).expect(200);
    expect((await order())[1]).toBe('שנייה');
    await a.post(`${p.url}/questions/${q.id}/move`).send({ direction: -1 }).expect(200);
    expect((await order())[0]).toBe('שנייה');
    await a.delete(`${p.url}/questions/${q.id}`).expect(200);
    await a.patch(`${p.url}/questions/${q.id}`).send({ text: 'x' }).expect(404);
    await a.post(`${p.url}/questions/${q.id}/restore`).send({}).expect(200);
    expect((await order())[0]).toBe('שנייה');
    await a.post(`${p.url}/questions/${q.id}/restore`).send({}).expect(404);
  });

  it('שינוי סוג שומר טיוטה רק אם היא עוד מתאימה; אחרי הגשה הסוג נעול והתשובה קפואה', async () => {
    const { app, a, ready, fake } = await setup();
    const p = await ready();
    const q = await p.add({ text: 'צבע?', audience: 'DEVELOPER', type: 'SINGLE', options: ['אדום', 'כחול'] });
    const one = `${p.url}/questions/${q.id}`;
    await a.put(`${one}/answer`).send(text('שחור')).expect(400);
    await a.put(`${one}/answer`).send(text('כחול')).expect(200);
    await a.patch(one).send({ options: ['כחול', 'ירוק'] }).expect(200);
    expect(await p.question('צבע?')).toMatchObject({ answered: true, answerText: 'כחול' });
    await a.patch(one).send({ options: ['אדום', 'ירוק'] }).expect(200);
    expect(await p.question('צבע?')).toMatchObject({ answered: false, answer: null });
    await a.post(`${p.url}/answers/submit`).send({}).expect(409);
    await a.put(`${one}/answer`).send(text('ירוק')).expect(200);
    const codes = await Promise.all([a.post(`${p.url}/answers/submit`).send({}), a.post(`${p.url}/answers/submit`).send({})]);
    expect(codes.map(r => r.status).sort()).toEqual([200, 409]);
    for (const change of [{ type: 'TEXT' }, { options: ['ירוק', 'לבן'] }, { audience: 'CLIENT' }, { allowOther: true }]) await a.patch(one).send(change).expect(409);
    await a.put(`${one}/answer`).send(text('אדום')).expect(409);
    await a.patch(one).send({ text: 'איזה צבע?' }).expect(200);
    expect(await p.question('איזה צבע?')).toMatchObject({ submitted: true, askedText: 'צבע?', answerText: 'ירוק' });
    fake.update[0].resolve(nothing);
    await app.specIdle();
    await a.put(`${p.url}/questions/${(await p.question('לכמה ימים משאילים א?')).id}/answer`).send(text('x')).expect(409);
  });

  it('סעיפים: עריכה על גרסה ישנה נדחית, מחיקה ושחזור', async () => {
    const { a, ready } = await setup();
    const p = await ready();
    const [x] = (await p.read()).sections;
    await a.patch(`${p.url}/sections/${x.id}`).send({ body: 'חדש' }).expect(400);
    await a.patch(`${p.url}/sections/${x.id}`).send({ body: 'חדש', revision: x.revision }).expect(200);
    await a.patch(`${p.url}/sections/${x.id}`).send({ body: 'דורס', revision: x.revision }).expect(409);
    await a.delete(`${p.url}/sections/${x.id}`).expect(200);
    expect((await p.read()).sections).toHaveLength(1);
    const s = (await a.post(`${p.url}/sections/${x.id}/restore`).send({}).expect(200)).body;
    expect(s.sections[0]).toMatchObject({ title: 'מטרה', body: 'חדש' });
    for (let i = 2; i < 60; i++) await a.post(`${p.url}/sections`).send({ title: `סעיף ${i}` }).expect(201);
    await a.post(`${p.url}/sections`).send({ title: 'עוד' }).expect(409);
  });
});

describe('שילוב תשובות ובקשות', () => {
  const submitDev = async (c: any, p: any, mark: string) => {
    const q = await p.add({ text: mark, audience: 'DEVELOPER' });
    await c.a.put(`${p.url}/questions/${q.id}/answer`).send(text(`תשובה ${mark}`)).expect(200);
    await c.a.post(`${p.url}/answers/submit`).send({}).expect(200);
    return q.id as string;
  };

  it('עבודה שהגיעה בזמן ריצה מחכה ומשולבת בריצה הבאה', async () => {
    const c = await setup(), p = await c.ready();
    const one = await submitDev(c, p, 'אחת');
    expect(c.fake.update[0].input).toMatchObject({ newAnswerIds: [one] });
    expect(c.fake.update[0].input.questions.find(q => q.id === one)).toMatchObject({ answerText: 'תשובה אחת', submitted: true });
    const two = await submitDev(c, p, 'שתיים');
    expect(c.fake.update).toHaveLength(1);
    const [s1] = (await p.read()).sections;
    c.fake.update[0].resolve({ sections: [{ id: s1.id, title: 'מטרה', body: 'עודכן' }, { id: null, title: 'חדש', body: 'גוף' }], questions: [draft('המשך?')], requests: [] });
    await until(() => c.fake.update.length === 2);
    expect(c.fake.update[1].input.newAnswerIds).toEqual([two]);
    let s = await p.read();
    expect(s).toMatchObject({ run: { kind: 'UPDATE' }, pendingWork: true });
    expect(s.sections.map((x: any) => [x.title, x.body, x.updatedByAgent])).toEqual([['מטרה', 'עודכן', true], ['תהליך', 'השואל מבקש', false], ['חדש', 'גוף', true]]);
    expect(s.questions.find((q: any) => q.text === 'המשך?')).toMatchObject({ isNew: true, sent: false });
    expect(s.questions.find((q: any) => q.id === one).integrated).toBe(true);
    c.fake.update[1].resolve(nothing);
    await c.app.specIdle();
    s = await p.read();
    expect(s).toMatchObject({ run: null, pendingWork: false });
    expect(c.fake.update).toHaveLength(2);
  });

  it('עבודה שהוגשה בזמן ניתוח משולבת מיד אחריו', async () => {
    const c = await setup(), p = await c.ready();
    await c.a.post(`${p.url}/analyze`).send({}).expect(202);
    await submitDev(c, p, 'אחת');
    expect(c.fake.update).toHaveLength(0);
    c.fake.analyze[1].resolve(analysis('ב'));
    await until(() => c.fake.update.length === 1);
    c.fake.update[0].resolve(nothing);
    await c.app.specIdle();
    expect((await p.read()).pendingWork).toBe(false);
  });

  it('סעיף שנערך תוך כדי: התוצאה נזרקת והריצה חוזרת עם קלט חדש, עד הודעה ברורה', async () => {
    const c = await setup(), p = await c.ready();
    await submitDev(c, p, 'אחת');
    const id = (await p.read()).sections[0].id;
    for (let i = 0; i < 3; i++) {
      await until(() => c.fake.update.length === i + 1);
      if (i) expect(c.fake.update[i].input.sections[0].body).toBe(`של המפתח ${i - 1}`);
      const { revision } = (await p.read()).sections[0];
      await c.a.patch(`${p.url}/sections/${id}`).send({ body: `של המפתח ${i}`, revision }).expect(200);
      c.fake.update[i].resolve({ ...nothing, sections: [{ id, title: 'מטרה', body: 'של הסוכן' }], questions: [draft('לא נשמרת')] });
    }
    await c.app.specIdle();
    expect(await p.read()).toMatchObject({ run: null, pendingWork: true, runError: expect.stringContaining('נערך בזמן') });
    expect((await p.read()).sections[0].body).toBe('של המפתח 2');
    expect(await p.question('לא נשמרת')).toBeUndefined();
    // שינוי בסעיף אחר לא מפריע
    await c.a.post(`${p.url}/update`).send({}).expect(202);
    const other = (await p.read()).sections[1];
    await c.a.delete(`${p.url}/sections/${other.id}`).expect(200);
    c.fake.update[3].resolve({ ...nothing, sections: [{ id, title: 'מטרה', body: 'של הסוכן' }] });
    await c.app.specIdle();
    expect((await p.read()).sections).toMatchObject([{ body: 'של הסוכן' }]);
  });

  it('כישלון, תוצאה לא שלמה, וניסיון חוזר', async () => {
    const c = await setup(), p = await c.ready();
    await c.a.post(`${p.url}/update`).send({}).expect(409);
    await submitDev(c, p, 'אחת');
    await c.a.post(`${p.url}/update`).send({}).expect(409);
    c.fake.update[0].reject(new SplitError(503, 'עמוס'));
    await c.app.specIdle();
    expect(await p.read()).toMatchObject({ run: null, runError: 'עמוס', pendingWork: true });
    expect(c.fake.update).toHaveLength(1);
    await c.a.post(`${p.url}/update`).send({}).expect(202);
    c.fake.update[1].resolve({ ...nothing, sections: [{ id: 'לא קיים', title: 'x', body: 'y' }] });
    await c.app.specIdle();
    expect((await p.read()).runError).toContain('לא תקינה');
    await c.a.post(`${p.url}/update`).send({}).expect(202);
    c.fake.update[2].resolve({ ...nothing, sections: Array.from({ length: 59 }, (_, i) => ({ id: null, title: `ס${i}`, body: '' })) });
    await c.app.specIdle();
    let s = await p.read();
    expect(s.runError).toMatch(/עד 60 סעיפים.*מחקו/);
    expect(s.sections).toHaveLength(2);
    await c.a.post(`${p.url}/update`).send({}).expect(202);
    c.fake.update[3].resolve(nothing);
    await c.app.specIdle();
    s = await p.read();
    expect(s).toMatchObject({ run: null, runError: null, pendingWork: false });
  });

  it('עבודה חדשה שהגיעה לפני כישלון מפעילה ריצה נוספת עם הכול', async () => {
    const c = await setup(), p = await c.ready();
    const one = await submitDev(c, p, 'אחת'), two = await submitDev(c, p, 'שתיים');
    c.fake.update[0].reject(new SplitError(503, 'עמוס'));
    await until(() => c.fake.update.length === 2);
    expect([...c.fake.update[1].input.newAnswerIds].sort()).toEqual([one, two].sort());
    c.fake.update[1].resolve(nothing);
    await c.app.specIdle();
  });
});

describe('אישור וגרסאות', () => {
  it('חסמים, גרסה ישנה, אישור, נעילה ופתיחה מחדש', async () => {
    const c = await setup(), { a } = c, p = await c.ready();
    let s = await p.read();
    expect(s.blockers).toEqual(['יש שאלות ללקוח שעוד לא נענו.']);
    expect((await a.post(`${p.url}/approve`).send({ revision: s.revision }).expect(409)).body.error).toBe(s.blockers[0]);
    await a.delete(`${p.url}/questions/${s.questions[0].id}`).expect(200);
    const dev = await p.add({ text: 'חובה', audience: 'DEVELOPER', required: true });
    expect((await p.read()).blockers).toEqual(['יש שאלות חובה שמחכות לתשובה שלך.']);
    s = (await a.delete(`${p.url}/questions/${dev.id}`).expect(200)).body;
    expect(s.blockers).toEqual([]);
    await a.post(`${p.url}/sections`).send({ title: 'נוסף' }).expect(201);
    await a.post(`${p.url}/approve`).send({ revision: s.revision }).expect(409);
    const revision = (await p.read()).revision;
    const codes = await Promise.all([a.post(`${p.url}/approve`).send({ revision }), a.post(`${p.url}/approve`).send({ revision })]);
    expect(codes.map(r => r.status).sort()).toEqual([200, 409]);
    s = await p.read();
    expect(s).toMatchObject({ stage: 'APPROVED', approvedByName: 'אברהם', approvedAt: expect.any(String) });
    const sec = s.sections[0], q = s.questions[0];
    for (const r of [
      a.post(`${p.url}/sections`).send({ title: 'x' }), a.patch(`${p.url}/sections/${sec.id}`).send({ body: 'x', revision: sec.revision }), a.delete(`${p.url}/sections/${sec.id}`),
      a.post(`${p.url}/questions`).send(draft('x')), a.patch(`${p.url}/questions/${q.id}`).send({ text: 'x' }), a.put(`${p.url}/questions/${q.id}/answer`).send(text('x')),
      a.patch(p.url).send({ idea: 'x' }), a.post(`${p.url}/analyze`).send({}), a.post(`${p.url}/answers/submit`).send({}), a.post(`${p.url}/send`).send({}),
    ]) await r.expect(409);
    await a.patch(p.url).send({ guidance: 'חדשה', shareStatus: true }).expect(200);
    await p.addClient();
    s = (await a.post(`${p.url}/back`).send({}).expect(200)).body;
    expect(s).toMatchObject({ stage: 'REVIEW', approvedAt: null });
    await a.post(`${p.url}/back`).send({}).expect(409);
    await a.patch(`${p.url}/sections/${sec.id}`).send({ body: 'אחרי', revision: sec.revision }).expect(200);
    const [v] = (await a.get(`${p.url}/versions`)).body;
    expect(v).toMatchObject({ approved: true, createdByName: 'אברהם' });
    expect((await a.get(`${p.url}/versions/${v.id}`)).body.content.sections[0].body).toBe('השאלת כלים א');
  });
});

describe('שיחה והצעות', () => {
  const ask = async (c: any, p: any, proposal: any[], during?: () => Promise<unknown>) => {
    const n = c.fake.chat.length;
    await c.a.post(`${p.url}/chat`).send({ text: 'תציע' }).expect(202);
    await during?.();
    c.fake.chat[n].resolve({ reply: 'הנה הצעה', proposal });
    await c.app.specIdle();
    return (await c.a.get(`${p.url}/chat`)).body.messages.at(-1);
  };

  it('הודעה, היסטוריה, הקשר לשאלה וכישלון', async () => {
    const c = await setup(), p = await c.ready(), { a, fake } = c;
    const q = (await p.read()).questions[0];
    await a.post(`${p.url}/chat`).send({ text: 'x', questionId: 'אין' }).expect(404);
    await a.post(`${p.url}/chat`).send({ text: ' ' }).expect(400);
    const codes = await Promise.all([a.post(`${p.url}/chat`).send({ text: 'למה?', questionId: q.id }), a.post(`${p.url}/chat`).send({ text: 'שוב' })]);
    expect(codes.map(r => r.status).sort()).toEqual([202, 409]);
    fake.chat[0].reject(new SplitError(502, 'לא זמין'));
    await c.app.specIdle();
    expect((await a.get(`${p.url}/chat`)).body).toMatchObject({ running: false, messages: [{ role: 'DEVELOPER', authorName: 'אברהם' }, { role: 'AGENT', text: 'לא זמין', failed: true, proposal: null }] });
    await a.post(`${p.url}/chat`).send({ text: 'שנית' }).expect(202);
    expect(fake.chat[1].input.history.filter(h => h.role === 'AGENT')).toEqual([]);
    expect(fake.chat[1].input).toMatchObject({ message: 'שנית', questionId: null });
    // השיחה לא חוסמת ריצה
    await a.post(`${p.url}/analyze`).send({}).expect(202);
  });

  it('הצעה מוצגת לפני ואחרי, מוחלת פעם אחת, ואפשר לדחות', async () => {
    const c = await setup(), p = await c.ready(), { a } = c;
    const s = await p.read(), [q, dev] = s.questions, [x, y] = s.sections;
    const m = await ask(c, p, [
      { op: 'UPDATE_QUESTION', questionId: q.id, question: { ...draft('כמה ימים?'), type: 'SINGLE', options: ['7', '14'], required: true } },
      { op: 'DELETE_QUESTION', questionId: dev.id }, { op: 'ADD_QUESTION', question: draft('חדשה') },
      { op: 'UPDATE_SECTION', sectionId: x.id, title: 'מטרה', body: 'אחר' }, { op: 'DELETE_SECTION', sectionId: y.id }, { op: 'ADD_SECTION', title: 'נוסף', body: 'גוף' },
    ]);
    expect(m.proposal.status).toBe('PENDING');
    expect(m.proposal.items.map((i: any) => [i.before, i.after])).toEqual([
      ['לכמה ימים משאילים א?\nטקסט חופשי', 'כמה ימים?\nבחירה אחת\n7\n14'], ['איפה נשמרות התמונות?\nטקסט חופשי', null], [null, 'חדשה\nטקסט חופשי\nמי עונה: הלקוח\nלא חובה'],
      ['מטרה\nהשאלת כלים א', 'מטרה\nאחר'], ['תהליך\nהשואל מבקש', null], [null, 'נוסף\nגוף'],
    ]);
    const codes = await Promise.all([a.post(`${p.url}/chat/${m.id}/apply`).send({}), a.post(`${p.url}/chat/${m.id}/apply`).send({})]);
    expect(codes.map(r => r.status).sort()).toEqual([200, 409]);
    const after = await p.read();
    expect(after.questions.map((z: any) => z.text)).toEqual(['כמה ימים?', 'חדשה']);
    expect(after.sections.map((z: any) => z.title)).toEqual(['מטרה', 'נוסף']);
    const other = await ask(c, p, [{ op: 'ADD_SECTION', title: 'z', body: '' }]);
    await a.post(`${p.url}/chat/${other.id}/dismiss`).send({}).expect(200);
    await a.post(`${p.url}/chat/${other.id}/apply`).send({}).expect(409);
  });

  it('שינוי שלא רואים בנוסח מופיע בהצעה', async () => {
    const c = await setup(), p = await c.ready(), [q] = (await p.read()).questions;
    const m = await ask(c, p, [{ op: 'UPDATE_QUESTION', questionId: q.id, question: draft(q.text) }]);
    expect(m.proposal.items[0]).toMatchObject({ before: `${q.text}\nטקסט חופשי\nחובה`, after: `${q.text}\nטקסט חופשי\nלא חובה` });
  });

  it('הכול או כלום: שינוי מאז תחילת השיחה, גבולות, אישור ושאלה של בקשה', async () => {
    const c = await setup(), p = await c.ready(), { a, db } = c;
    const s = await p.read(), [q, dev] = s.questions, [x] = s.sections;
    const add = { op: 'ADD_SECTION', title: 'לא אמור להישמר', body: '' };
    const refused = async (m: any) => {
      const before = await p.read();
      await a.post(`${p.url}/chat/${m.id}/apply`).send({}).expect(409);
      expect(await p.read()).toEqual(before);
      expect((await a.get(`${p.url}/chat`)).body.messages.find((z: any) => z.id === m.id).proposal.status).toBe('PENDING');
    };
    // נערך בזמן שהסוכן חשב, לפני שההצעה נוצרה
    await refused(await ask(c, p, [add, { op: 'DELETE_QUESTION', questionId: q.id }], async () => { await a.patch(`${p.url}/questions/${q.id}`).send({ hint: 'נערך' }).expect(200); }));
    const sec = await ask(c, p, [add, { op: 'UPDATE_SECTION', sectionId: x.id, title: 'א', body: 'ב' }]);
    await a.patch(`${p.url}/sections/${x.id}`).send({ body: 'נערך', revision: x.revision }).expect(200);
    await refused(sec);
    // שאלה שקשורה לבקשה שחסר בה מידע
    await p.addClient();
    db.run(`INSERT INTO spec_requests(id,spec_id,client_id,text,status,created_at) SELECT 'r1', s.id, k.id, 'בקשה', 'NEEDS_INFO', '2027' FROM project_specs s JOIN spec_clients k ON k.spec_id=s.id`);
    db.run(`UPDATE spec_questions SET request_id='r1' WHERE id=?`, [dev.id]);
    await a.delete(`${p.url}/questions/${dev.id}`).expect(409);
    await refused(await ask(c, p, [add, { op: 'DELETE_QUESTION', questionId: dev.id }]));
    // סוג של שאלה שכבר נענתה
    db.run(`UPDATE spec_questions SET submitted_at='2027', integrated_at='2027' WHERE id=?`, [q.id]);
    await refused(await ask(c, p, [add, { op: 'UPDATE_QUESTION', questionId: q.id, question: draft(q.text, { type: 'YESNO' }) }]));
    // הגבולות נבדקים מול המצב הסופי
    const last = await ask(c, p, [add]), swap = await ask(c, p, [add, { op: 'DELETE_SECTION', sectionId: x.id }]);
    const lastQuestion = await ask(c, p, [add, { op: 'ADD_QUESTION', question: draft('עוד') }]);
    for (let i = 2; i < 100; i++) await a.post(`${p.url}/questions`).send(draft(`שאלה ${i}`)).expect(201);
    await refused(lastQuestion);
    for (let i = 2; i < 60; i++) await a.post(`${p.url}/sections`).send({ title: `סעיף ${i}` }).expect(201);
    await refused(last);
    expect((await a.post(`${p.url}/chat/${swap.id}/apply`).send({}).expect(200)).body.sections).toHaveLength(60);
    db.run(`UPDATE project_specs SET stage='APPROVED'`);
    await refused(last);
  });

  it('הצעה עם מזהה לא מוכר היא כישלון של הסוכן', async () => {
    const c = await setup(), p = await c.ready();
    expect(await ask(c, p, [{ op: 'DELETE_SECTION', sectionId: 'אין' }])).toMatchObject({ failed: true, proposal: null });
  });
});

describe('הרשאות ותשתית', () => {
  it('מפתח גישה ומי שלא מחובר חסומים; פרויקט לא פעיל מוסתר מעובד', async () => {
    const c = await setup(), p = await c.ready();
    const { token } = (await c.m.post('/api/access-tokens').send({ name: 'כלי' }).expect(201)).body;
    for (const url of [p.url, `${p.url}/chat`, '/api/spec-agent/attention']) {
      await request(c.app).get(url).expect(401);
      await request(c.app).get(url).set('Authorization', `Bearer ${token}`).expect(403);
    }
    c.db.run('UPDATE projects SET active=0 WHERE id=?', [p.pid]);
    await c.a.get(p.url).expect(404);
    await c.a.post(`${p.url}/sections`).send({ title: 'x' }).expect(404);
    await c.m.get(p.url).expect(200);
  });

  it('מה מחכה לטיפול, רק בפרויקטים שרואים', async () => {
    const c = await setup(), p = await c.ready();
    await c.ready('שקט');
    expect((await c.a.get('/api/spec-agent/attention').expect(200)).body).toEqual([]);
    await p.add({ text: 'א', audience: 'DEVELOPER', required: true });
    c.db.run('UPDATE project_specs SET run_error=? WHERE project_id=?', ['x', p.pid]);
    expect((await c.a.get('/api/spec-agent/attention')).body).toEqual([{ projectId: p.pid, text: 'הפעולה האחרונה של הסוכן נכשלה, שאלת חובה מחכה לתשובה שלך' }]);
    c.db.run('UPDATE projects SET active=0 WHERE id=?', [p.pid]);
    expect((await c.a.get('/api/spec-agent/attention')).body).toEqual([]);
    expect((await c.m.get('/api/spec-agent/attention')).body).toHaveLength(1);
  });

  it('עובד שפעל באפיון לא נמחק', async () => {
    const c = await setup();
    await c.ready();
    c.db.run('DELETE FROM audit_log');
    await c.m.delete(`/api/employees/${c.employeeId}`).expect(409);
  });

  it('מסד מלפני סוכן האפיון נפתח ומקבל את הטבלאות, והנתונים נשארים', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-old-')), 'old.sqlite');
    const db = await DB.open(file);
    db.run(`INSERT INTO projects(id,name,created_at,updated_at) VALUES('p1','גמ"ח','2026','2026')`);
    db.flush();
    const SQL = await initSqlJs(), raw = new SQL.Database(fs.readFileSync(file));
    for (const t of ['spec_client_code_log', 'spec_client_sessions', 'spec_outbox', 'spec_files', 'spec_questions', 'spec_requests', 'spec_messages', 'spec_versions', 'spec_sections', 'spec_clients', 'project_specs'])
      raw.run(`DROP TABLE ${t}`);
    fs.writeFileSync(file, Buffer.from(raw.export()));
    const again = await DB.open(file);
    expect(again.all('SELECT name FROM projects')).toEqual([{ name: 'גמ"ח' }]);
    expect(again.all('SELECT * FROM project_specs')).toEqual([]);
    expect(recoverSpecRuns(again)).toBe(0);
  });

  it('GET /client מגיש את הדף של הלקוח, ושאר הנתיבים את המערכת', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-client-'));
    fs.writeFileSync(path.join(dir, 'index.html'), 'system'); fs.writeFileSync(path.join(dir, 'client.html'), 'client area');
    const app = createApp({ db: await DB.open(null), jwtSecret: 's', clientDir: dir });
    expect((await request(app).get('/client').expect(200)).text).toBe('client area');
    expect((await request(app).get('/projects').expect(200)).text).toBe('system');
    fs.rmSync(path.join(dir, 'client.html'));
    await request(app).get('/client').expect(404);
  });
});
