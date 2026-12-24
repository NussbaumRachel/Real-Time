// בדיקה מקצה לקצה: שרת Real-Time אמיתי עם מסד זמני, והמחבר כתהליך נפרד כמו שהוא רץ אצל Claude.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = import.meta.dirname;
const URL_ = 'http://127.0.0.1:3199';
const ADMIN = { email: 'admin@test.com', password: 'test-only-password' };
let app, dir, cookie, client;
const web = async (p, body, method = body ? 'POST' : 'GET') => {
  const r = await fetch(`${URL_}/api${p}`, { method, headers: { 'Content-Type': 'application/json', cookie: cookie ?? '' }, body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error(`${p}: ${r.status}`);
  return r;
};
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text);
};
const connect = async token => {
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(here, 'index.mjs')], env: { ...process.env, REALTIME_URL: URL_, REALTIME_TOKEN: token } }));
  return c;
};

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-mcp-'));
  const { ANTHROPIC_API_KEY: _k, NODE_ENV: _e, ...env } = process.env;
  app = spawn(process.execPath, [path.join(here, '../server/node_modules/tsx/dist/cli.mjs'), path.join(here, '../server/src/index.ts')],
    { env: { ...env, PORT: '3199', DATA_DIR: dir, ADMIN_EMAIL: ADMIN.email, ADMIN_PASSWORD: ADMIN.password, SEED_DEMO: '1' }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  for (let i = 0; ; i++) {
    try { cookie = (await web('/auth/login', ADMIN)).headers.get('set-cookie').split(';')[0]; break; }
    catch (e) { if (i > 100) throw e; await new Promise(r => setTimeout(r, 300)); }
  }
  await web('/projects', { name: 'גמ"ח כלים' });
  await web('/projects', { name: 'גמ"ח ספרים' });
  client = await connect((await (await web('/access-tokens', { name: 'test' })).json()).token);
});
after(async () => {
  await client?.close();
  if (app) { const gone = new Promise(r => app.once('exit', r)); app.kill(); await gone; }
  if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test('מציג רק את תשעת הכלים שאושרו', async () => {
  assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(), ['add_comment', 'create_task', 'get_task', 'list_projects', 'list_running_timers', 'list_tasks', 'start_timer', 'stop_timer', 'update_task']);
});
test('יוצר, מוצא, מעדכן ומגיב', async () => {
  const t = await call('create_task', { title: 'בדיקת מסך הקיוסק', project: 'גמ"ח כלים', priority: 'high', dueDate: '2027-01-10' });
  assert.match(t.code, /^RT-\d+$/);
  assert.equal(t.project, 'גמ"ח כלים');
  assert.ok((await call('list_tasks', { search: 'הקיוסק' })).tasks.some(x => x.code === t.code));
  // קוד באותיות קטנות, ושדות שלא צוינו נשארים כמו שהיו
  const u = await call('update_task', { code: t.code.toLowerCase(), status: 'DOING' });
  assert.deepEqual([u.status, u.priority, u.dueDate, u.project], ['DOING', 'high', '2027-01-10', 'גמ"ח כלים']);
  await call('add_comment', { code: t.code, body: 'התחלתי' });
  assert.deepEqual((await call('get_task', { code: t.code })).comments.map(c => c.body), ['התחלתי']);
  await call('update_task', { code: t.code, status: 'DONE', doneNote: 'נבדק' });
  assert.equal((await call('list_tasks', { search: 'הקיוסק' })).total, 0);
  assert.equal((await call('list_tasks', { search: 'הקיוסק', status: 'DONE' })).total, 1);
});
test('שעוני משימות: הפעלה, שעונים במקביל, עצירה וסיום', async () => {
  const [x, y] = [await call('create_task', { title: 'שעון ראשון' }), await call('create_task', { title: 'שעון שני' })];
  const running = async () => (await call('list_running_timers')).map(r => r.code);
  assert.equal((await call('get_task', { code: x.code })).timerRunning, false);
  const s = await call('start_timer', { code: x.code.toLowerCase() });
  assert.deepEqual([s.code, s.status, s.timerRunning, s.runningTimers], [x.code, 'DOING', true, 1]);
  assert.match((await call('start_timer', { code: x.code })).error, /כבר רץ/);
  // הפעלה של שעון נוסף לא עוצרת את הראשון
  await call('start_timer', { code: y.code });
  assert.deepEqual((await running()).sort(), [x.code, y.code].sort());
  const g = await call('get_task', { code: x.code });
  assert.deepEqual([g.timerRunning, g.trackedMinutes], [true, 0]);
  assert.ok(g.timerRunningSince);
  const e = await call('stop_timer', { code: x.code });
  assert.deepEqual([e.status, e.timerRunning, e.runningTimers], ['DOING', false, 1]);
  assert.match((await call('stop_timer', { code: x.code })).error, /לא רץ/);
  // סימון כהושלמה עוצר את השעון
  await call('update_task', { code: y.code, status: 'DONE' });
  assert.deepEqual(await running(), []);
  assert.match((await call('start_timer', { code: y.code })).error, /כבר הושלמה/);
  assert.match((await call('start_timer', { code: 'RT-99999' })).error, /לא נמצאה/);
});
test('שגיאות ברורות, בלי לנחש', async () => {
  assert.match((await call('get_task', { code: 'RT-99999' })).error, /לא נמצאה/);
  assert.match((await call('get_task', { code: 'שטויות' })).error, /לא נמצאה/);
  assert.match((await call('create_task', { title: 'x', project: 'גמ"ח' })).error, /כמה התאמות/);
  assert.match((await call('update_task', { code: 'RT-1' })).error, /לא צוין/);
});
test('מפתח שגוי מקבל הודעה ברורה', async () => {
  const c = await connect('rt_wrong');
  const r = await c.callTool({ name: 'list_tasks', arguments: {} });
  await c.close();
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /לא תקין או שבוטל/);
});
test('מסרב לשלוח מפתח בלי HTTPS לשרת מרוחק', () => {
  const r = spawnSync(process.execPath, [path.join(here, 'index.mjs')], { env: { ...process.env, REALTIME_URL: 'http://example.com', REALTIME_TOKEN: 'x' }, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /https/);
});
