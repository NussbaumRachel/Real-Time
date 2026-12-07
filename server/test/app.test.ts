import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { DB, newId } from '../src/db';
import { createApp } from '../src/app';
import { computePay, splitDay } from '../src/services/payroll';
import { DEFAULT_SETTINGS } from '../src/services/settings';
import { applyAction, autoCloseStale, shiftTotals } from '../src/services/clock';
import { dayInfo } from '../src/services/calendar';
import { localDay, localToUtc } from '../src/services/time';

const S = DEFAULT_SETTINGS;
const HOUR = 3600;

describe('חישובי שכר', () => {
  it('מפצל שעות רגילות ושעות נוספות במדרגות', () => {
    expect(splitDay(8 * HOUR, S)).toEqual({ regular: 8, ot1: 0, ot2: 0 });
    expect(splitDay(10 * HOUR, S)).toEqual({ regular: 8, ot1: 2, ot2: 0 });
    expect(splitDay(11.5 * HOUR, S)).toEqual({ regular: 8, ot1: 2, ot2: 1.5 });
  });
  it('שכר שעתי עם שעות נוספות, באגורות מדויקות', () => {
    // 11 שעות ביום, תעריף 60 ש"ח: 8*60 + 2*60*1.25 + 1*60*1.5 = 480+150+90 = 720
    const r = computePay({ payType: 'HOURLY', rateAgorot: 6000, days: [{ day: '2026-12-01', netSeconds: 11 * HOUR }], workdaysInMonth: 22, approvedLeaveDays: 0 }, S);
    expect(r.grossAgorot).toBe(72000);
    expect(r.overtimeAgorot).toBe(24000);
  });
  it('שכר חודשי יחסי לימי היעדרות שלא אושרו', () => {
    const days = Array.from({ length: 20 }, (_, i) => ({ day: `d${i}`, netSeconds: 8 * HOUR }));
    const r = computePay({ payType: 'MONTHLY', rateAgorot: 1_000_000, days, workdaysInMonth: 22, approvedLeaveDays: 0 }, S);
    expect(r.grossAgorot).toBe(Math.round((1_000_000 * 20) / 22));
    const withLeave = computePay({ payType: 'MONTHLY', rateAgorot: 1_000_000, days, workdaysInMonth: 22, approvedLeaveDays: 2 }, S);
    expect(withLeave.grossAgorot).toBe(1_000_000);
  });
  it('יום בלי שעות לא נספר כיום עבודה', () => {
    const r = computePay({ payType: 'HOURLY', rateAgorot: 5000, days: [{ day: 'a', netSeconds: 0 }], workdaysInMonth: 22, approvedLeaveDays: 0 }, S);
    expect(r.workedDays).toBe(0);
    expect(r.grossAgorot).toBe(0);
  });
});

describe('לוח עברי וזמן', () => {
  it('שבת חסומה, יום חול לא', () => {
    expect(dayInfo('2026-12-05').blocked).toBe(true); // שבת
    expect(dayInfo('2026-12-07').blocked).toBe(false);
    expect(dayInfo('2026-12-04').short).toBe(true); // יום שישי
  });
  it('יום טוב חסום (פסח תשפ"ז)', () => {
    expect(dayInfo('2027-04-22').blocked).toBe(true);
  });
  it('לוח עברי כבוי: שבת לא חסומה', () => {
    expect(dayInfo('2026-12-05', false).blocked).toBe(false);
  });
  it('המרת שעה מקומית ל-UTC בחורף ובקיץ', () => {
    expect(localToUtc('2026-12-07', '09:00').toISOString()).toBe('2026-12-07T07:00:00.000Z');
    expect(localToUtc('2026-07-07', '09:00').toISOString()).toBe('2026-07-07T06:00:00.000Z');
  });
  it('יום מקומי אחרי חצות בירושלים', () => {
    expect(localDay('2026-12-07T22:30:00Z')).toBe('2026-12-08');
  });
});

async function setup() {
  const db = await DB.open(null);
  const mk = (name: string, email: string, role: string, payType = 'HOURLY', rate = 60) => {
    const id = newId();
    db.run('INSERT INTO employees(id,name,email,password_hash,role,pay_type,rate_agorot,vacation_days,sick_days,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
      [id, name, email, bcrypt.hashSync('password123', 4), role, payType, rate * 100, 10, 10, new Date().toISOString()]);
    return id;
  };
  const managerId = mk('מנהל בדיקה', 'm@test.com', 'MANAGER', 'MONTHLY', 10000);
  const empId = mk('דוד בדיקה', 'e@test.com', 'EMPLOYEE');
  const app = createApp({ db, jwtSecret: 'test-secret', loginRateLimit: 1000 });
  const login = async (email: string) => {
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email, password: 'password123' }).expect(200);
    return agent;
  };
  return { db, app, managerId, empId, login };
}

describe('שעון נוכחות ומכונת מצבים', () => {
  it('זרימה תקינה: כניסה, הפסקה, חזרה, יציאה', async () => {
    const { login } = await setup();
    const a = await login('e@test.com');
    expect((await a.post('/api/clock/in').expect(200)).body.state).toBe('WORKING');
    expect((await a.post('/api/clock/break').expect(200)).body.state).toBe('ON_BREAK');
    expect((await a.post('/api/clock/resume').expect(200)).body.state).toBe('WORKING');
    expect((await a.post('/api/clock/out').expect(200)).body.state).toBe('OFF');
  });
  it('הפסקה כשלא במשמרת: 409 עם הודעה בעברית', async () => {
    const { login } = await setup();
    const a = await login('e@test.com');
    const r = await a.post('/api/clock/break').expect(409);
    expect(r.body.error).toMatch(/משמרת/);
  });
  it('כניסה כפולה נדחית', async () => {
    const { login } = await setup();
    const a = await login('e@test.com');
    await a.post('/api/clock/in').expect(200);
    await a.post('/api/clock/in').expect(409);
  });
  it('שחזור מצב אחרי רענון: סשן אחר רואה את אותה משמרת', async () => {
    const { login } = await setup();
    const a = await login('e@test.com');
    await a.post('/api/clock/in').expect(200);
    const other = await login('e@test.com');
    const s = (await other.get('/api/clock/state').expect(200)).body;
    expect(s.state).toBe('WORKING');
    expect(s.shiftStartedAt).toBeTruthy();
  });
  it('יציאה בזמן הפסקה סוגרת גם את ההפסקה', async () => {
    const { login, db, empId } = await setup();
    const a = await login('e@test.com');
    await a.post('/api/clock/in');
    await a.post('/api/clock/break');
    await a.post('/api/clock/out').expect(200);
    expect(db.get('SELECT COUNT(*) n FROM breaks WHERE end_at IS NULL')!.n).toBe(0);
    expect(empId).toBeTruthy();
  });
  it('חישוב נטו מנכה הפסקות, כולל הפסקה פתוחה', async () => {
    const { db, empId } = await setup();
    const t0 = new Date('2026-12-07T06:00:00Z');
    applyAction(db, empId, 'in', t0);
    applyAction(db, empId, 'break', new Date('2026-12-07T10:00:00Z'));
    const sh = db.get('SELECT * FROM shifts')!;
    const tot = shiftTotals(db, sh, new Date('2026-12-07T10:30:00Z'));
    expect(tot.breakSec).toBe(30 * 60);
    expect(tot.netSec).toBe(4 * HOUR);
  });
  it('משמרת שנשכחה נסגרת אוטומטית ומסומנת לתיקון', async () => {
    const { db, empId } = await setup();
    applyAction(db, empId, 'in', new Date('2026-12-06T06:00:00Z'));
    const closed = autoCloseStale(db, 14, new Date('2026-12-07T06:00:00Z'));
    expect(closed).toEqual([empId]);
    const sh = db.get('SELECT * FROM shifts')!;
    expect(sh.auto_closed).toBe(1);
    expect(sh.needs_fix).toBe(1);
    expect(sh.end_at).toBe('2026-12-06T20:00:00.000Z');
  });
});

describe('הרשאות', () => {
  it('בלי התחברות: 401', async () => {
    const { app } = await setup();
    await request(app).get('/api/me').expect(401);
  });
  it('עובד שפונה לשכר מקבל 403', async () => {
    const { login } = await setup();
    const a = await login('e@test.com');
    await a.get('/api/payroll?month=2026-12').expect(403);
    await a.get('/api/dashboard/team').expect(403);
    await a.put('/api/settings').send({ lateThresholdMin: 99 }).expect(403);
    await a.post('/api/employees').send({}).expect(403);
  });
  it('עובד לא יכול להקפיץ משימה', async () => {
    const { login } = await setup();
    const a = await login('e@test.com');
    const t = (await a.post('/api/tasks').send({ title: 'בדיקה' }).expect(201)).body;
    await a.post(`/api/tasks/${t.id}/pin`).expect(403);
  });
  it('עובד רואה רק את עצמו גם כשמבקש עובד אחר', async () => {
    const { login, managerId, empId } = await setup();
    const m = await login('m@test.com');
    await m.post('/api/clock/in').expect(200);
    const a = await login('e@test.com');
    const r = await a.get(`/api/attendance?employeeId=${managerId}&from=2020-01-01&to=2030-01-01`).expect(200);
    expect(r.body).toEqual([]); // לא רואה את המשמרת של המנהל
    expect(empId).toBeTruthy();
  });
  it('עובד לא יכול להקצות משימה לאחר', async () => {
    const { login, managerId, db } = await setup();
    const a = await login('e@test.com');
    await a.post('/api/tasks').send({ title: 'x', assigneeId: managerId }).expect(201);
    expect(db.get('SELECT assignee_id FROM tasks')!.assignee_id).not.toBe(managerId);
  });
  it('סיסמה שגויה ועובד מושבת לא נכנסים', async () => {
    const { app, login, empId } = await setup();
    await request(app).post('/api/auth/login').send({ email: 'e@test.com', password: 'wrong-password' }).expect(401);
    const m = await login('m@test.com');
    await m.patch(`/api/employees/${empId}`).send({ active: false }).expect(200);
    await request(app).post('/api/auth/login').send({ email: 'e@test.com', password: 'password123' }).expect(401);
  });
});

describe('בקשות, תיקון דיווח ונעילה', () => {
  it('תיקון דיווח שאושר יוצר משמרת ונרשם ביומן', async () => {
    const { login, db } = await setup();
    const a = await login('e@test.com');
    const m = await login('m@test.com');
    const r = (await a.post('/api/requests').send({ type: 'CORRECTION', fromDate: '2026-12-01', correction: { start: '09:00', end: '17:30' } }).expect(201)).body;
    await m.post(`/api/requests/${r.id}/decide`).send({ approve: true }).expect(200);
    const sh = db.get('SELECT * FROM shifts')!;
    expect(sh.start_at).toBe('2026-12-01T07:00:00.000Z');
    expect(sh.end_at).toBe('2026-12-01T15:30:00.000Z');
    expect(db.get(`SELECT COUNT(*) n FROM audit_log WHERE entity='shift'`)!.n).toBe(1);
  });
  it('תיקון על משמרת קיימת שומר את הערך הקודם ביומן', async () => {
    const { login, db, empId } = await setup();
    db.run('INSERT INTO shifts(id,employee_id,start_at,end_at,needs_fix,auto_closed) VALUES(?,?,?,?,1,1)',
      ['s1', empId, '2026-12-02T07:00:00.000Z', '2026-12-02T21:00:00.000Z']);
    const a = await login('e@test.com');
    const m = await login('m@test.com');
    const r = (await a.post('/api/requests').send({ type: 'CORRECTION', fromDate: '2026-12-02', correction: { start: '09:00', end: '18:00' } })).body;
    await m.post(`/api/requests/${r.id}/decide`).send({ approve: true }).expect(200);
    const log = db.get(`SELECT * FROM audit_log WHERE entity='shift'`)!;
    expect(JSON.parse(log.before).endAt).toBe('2026-12-02T21:00:00.000Z');
    expect(db.get('SELECT needs_fix FROM shifts WHERE id=?', ['s1'])!.needs_fix).toBe(0);
  });
  it('בקשה שכבר טופלה לא מטופלת שוב', async () => {
    const { login } = await setup();
    const a = await login('e@test.com');
    const m = await login('m@test.com');
    const r = (await a.post('/api/requests').send({ type: 'VACATION', fromDate: '2026-12-08', toDate: '2026-12-10' })).body;
    await m.post(`/api/requests/${r.id}/decide`).send({ approve: false }).expect(200);
    await m.post(`/api/requests/${r.id}/decide`).send({ approve: true }).expect(409);
  });
  it('אישור חופשה מקטין יתרה לפי ימי עבודה', async () => {
    const { login, db, empId } = await setup();
    const a = await login('e@test.com');
    const m = await login('m@test.com');
    const r = (await a.post('/api/requests').send({ type: 'VACATION', fromDate: '2026-12-06', toDate: '2026-12-10' })).body; // א׳–ה׳
    await m.post(`/api/requests/${r.id}/decide`).send({ approve: true }).expect(200);
    expect(db.get('SELECT vacation_days v FROM employees WHERE id=?', [empId])!.v).toBe(5);
  });
  it('אחרי נעילת חודש אי אפשר לתקן דיווחים בו', async () => {
    const { login, db } = await setup();
    const a = await login('e@test.com');
    const m = await login('m@test.com');
    await m.post('/api/payroll/2026-12/lock').expect(200);
    const r = (await a.post('/api/requests').send({ type: 'CORRECTION', fromDate: '2026-12-01', correction: { start: '09:00', end: '17:00' } })).body;
    await m.post(`/api/requests/${r.id}/decide`).send({ approve: true }).expect(409);
    expect(db.get('SELECT COUNT(*) n FROM shifts')!.n).toBe(0);
    expect((await m.get('/api/payroll?month=2026-12')).body.locked).toBe(true);
    await m.delete('/api/payroll/2026-12/lock').expect(200);
    expect(db.get(`SELECT COUNT(*) n FROM audit_log WHERE action IN ('lock','unlock')`)!.n).toBe(2);
  });
  it('בקשת תיקון עם שעות הפוכות נדחית', async () => {
    const { login } = await setup();
    const a = await login('e@test.com');
    await a.post('/api/requests').send({ type: 'CORRECTION', fromDate: '2026-12-01', correction: { start: '17:00', end: '09:00' } }).expect(400);
  });
});

describe('דוחות, שכר ומשימות', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeAll(async () => { ctx = await setup(); });

  it('לוח שנה מסמן שבתות כחסומות ומחשב שעות ליום', async () => {
    const { db, empId, login } = ctx;
    db.run('INSERT INTO shifts(id,employee_id,start_at,end_at) VALUES(?,?,?,?)', ['c1', empId, '2026-11-02T07:00:00.000Z', '2026-11-02T15:30:00.000Z']);
    const a = await login('e@test.com');
    const cal = (await a.get('/api/attendance/calendar?month=2026-11').expect(200)).body;
    const d2 = cal.days.find((d: any) => d.day === '2026-11-02');
    expect(d2.hours).toBe(8.5);
    expect(d2.bucket).toBe('h7_9');
    expect(cal.days.find((d: any) => d.day === '2026-11-07').blocked).toBe(true);
    expect(cal.days.find((d: any) => d.day === '2026-11-03').bucket).toBe('absent');
  });
  it('שכר חודשי מחושב לעובד עם שעות נוספות', async () => {
    const { login } = ctx;
    const m = await login('m@test.com');
    const p = (await m.get('/api/payroll?month=2026-11').expect(200)).body;
    const row = p.rows.find((r: any) => r.name === 'דוד בדיקה');
    expect(row.totalHours).toBe(8.5);
    expect(row.ot125Hours).toBe(0.5);
    expect(row.gross).toBe(8 * 60 + 0.5 * 60 * 1.25);
  });
  it('ייצוא אקסל מחזיר קובץ, ו-PDF מחזיר הודעה ברורה', async () => {
    const { login } = ctx;
    const m = await login('m@test.com');
    const x = await m.get('/api/payroll?month=2026-11&format=xlsx').expect(200);
    expect(x.headers['content-type']).toMatch(/spreadsheetml/);
    await m.get('/api/reports/export?from=2026-11-01&to=2026-11-30&format=pdf').expect(501);
  });
  it('משימה מוקפצת מופיעה ראשונה, ומשימה באיחור מסומנת', async () => {
    const { login, empId } = ctx;
    const m = await login('m@test.com');
    const t1 = (await m.post('/api/tasks').send({ title: 'רגילה', assigneeId: empId, dueDate: '2020-01-01' }).expect(201)).body;
    const t2 = (await m.post('/api/tasks').send({ title: 'דחופה', assigneeId: empId }).expect(201)).body;
    expect(t1.overdue).toBe(true);
    await m.post(`/api/tasks/${t2.id}/pin`).expect(200);
    const a = await login('e@test.com');
    const list = (await a.get('/api/tasks').expect(200)).body;
    expect(list[0].title).toBe('דחופה');
    expect(list[0].pinned).toBe(true);
  });
  it('דשבורד צוות: סינון לפי מצב ומיון', async () => {
    const { login } = ctx;
    const e = await login('e@test.com');
    await e.post('/api/clock/in').expect(200);
    const m = await login('m@test.com');
    const all = (await m.get('/api/dashboard/team').expect(200)).body;
    expect(all.counts.WORKING).toBe(1);
    const working = (await m.get('/api/dashboard/team?status=WORKING').expect(200)).body;
    expect(working.employees.map((x: any) => x.name)).toEqual(['דוד בדיקה']);
    await m.get('/api/dashboard/team?sort=bogus').expect(400);
  });
  it('אימייל לא תקין בכניסה מחזיר הודעה בעברית', async () => {
    const { app } = ctx;
    const r = await request(app).post('/api/auth/login').send({ email: 'nope', password: 'x' }).expect(400);
    expect(r.body.error).toMatch(/אימייל/);
  });
});
