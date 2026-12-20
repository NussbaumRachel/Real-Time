import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import { DB, newId } from '../src/db';
import { createApp } from '../src/app';
import { mediaConfigFromEnv, MediaConfig } from '../src/media/config';
import { createMediaRuntime, MediaRuntime } from '../src/media/runtime';
import { cleanDisplayName, contentDisposition, MediaStore, sniffVideo } from '../src/media/files';
import { browserPlayable, createFfmpegTools, MediaTools, parseProbe } from '../src/media/tools';
import { findSecrets, redactSecrets } from '../src/media/secrets';
import { srtToVtt } from '../src/media/routes';

const tmpRoots: string[] = [];
const tmpDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-media-')); tmpRoots.push(d); return d; };
afterAll(() => tmpRoots.forEach(d => fs.rmSync(d, { recursive: true, force: true })));

/** "MP4" מזויף: כותרת ftyp אמיתית ואחריה בתים אקראיים. מספיק לבדיקת התוכן ולזרימה. */
const fakeMp4 = (bytes = 200_000): Buffer => {
  const b = crypto.randomBytes(bytes);
  Buffer.from([0, 0, 0, 0x18]).copy(b, 0);
  b.write('ftypisom', 4, 'latin1');
  return b;
};
/** כלים מדומים: בלי ffmpeg, תוצאה קבועה ותמונה ממוזערת קטנה */
const fakeTools: MediaTools = {
  available: async () => ({ ffmpeg: true, ffprobe: true }),
  probe: async () => ({ durationSec: 12.5, width: 1920, height: 1080, videoCodec: 'h264', audioCodec: 'aac', fps: 30, aspect: '16:9', bitrate: 4_000_000, formatName: 'mov,mp4', raw: {} }),
  thumbnail: async (_f, out) => { fs.writeFileSync(out, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])); },
  transcode: async (f, out) => { fs.copyFileSync(f, out); },
};

async function setup(over: Partial<MediaConfig> = {}, tools: MediaTools = fakeTools) {
  const db = await DB.open(null);
  const mk = (name: string, email: string, role: string) => {
    const id = newId();
    db.run('INSERT INTO employees(id,name,email,password_hash,role,pay_type,rate_agorot,vacation_days,sick_days,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
      [id, name, email, bcrypt.hashSync('password123', 4), role, 'HOURLY', 0, 0, 0, new Date().toISOString()]);
    return id;
  };
  const managerId = mk('מנהלת', 'm@test.com', 'MANAGER');
  const empId = mk('עובד', 'e@test.com', 'EMPLOYEE');
  const emp2Id = mk('עובדת', 'e2@test.com', 'EMPLOYEE');
  const cfg: MediaConfig = { ...mediaConfigFromEnv(tmpDir(), {}), minFreeBytes: 0, chunkBytes: 64 * 1024, ...over };
  const media: MediaRuntime = createMediaRuntime(db, cfg, { tools });
  const app = createApp({ db, jwtSecret: 'test-secret', loginRateLimit: 1000, media });
  const login = async (email: string) => {
    const a = request.agent(app);
    await a.post('/api/auth/login').send({ email, password: 'password123' }).expect(200);
    return a;
  };
  const projectId = newId();
  db.run('INSERT INTO projects(id,name,spec,active,created_at,updated_at) VALUES(?,?,?,?,?,?)', [projectId, 'מי שמש — ניהול תורים', '', 1, new Date().toISOString(), new Date().toISOString()]);
  return { db, app, media, cfg, managerId, empId, emp2Id, projectId, M: await login('m@test.com'), E: await login('e@test.com'), E2: await login('e2@test.com') };
}
type Ctx = Awaited<ReturnType<typeof setup>>;
type Agent = Ctx['M'];

/** העלאה מלאה ב-chunks, כמו הלקוח */
async function upload(agent: Agent, ctx: Ctx, buf: Buffer, start: Record<string, unknown>, fileName = 'clip.mp4'): Promise<request.Response & { uploadId: string }> {
  const s = await agent.post('/api/media/uploads').send({ fileName, size: buf.length, ...start });
  if (s.status !== 201) return Object.assign(s, { uploadId: '' });
  for (let off = 0; off < buf.length; off += s.body.chunkBytes) {
    const part = buf.subarray(off, off + s.body.chunkBytes);
    await agent.put(`/api/media/uploads/${s.body.id}?offset=${off}`).set('Content-Type', 'application/octet-stream').send(part).expect(200);
  }
  const done = await agent.post(`/api/media/uploads/${s.body.id}/complete`).send({});
  await ctx.media.jobs.idle();
  return Object.assign(done, { uploadId: s.body.id as string });
}
const newVideo = (ctx: Ctx, agent: Agent, extra: Record<string, unknown> = {}, buf = fakeMp4()) =>
  upload(agent, ctx, buf, { purpose: 'NEW_VIDEO', video: { title: 'סרטון הדמיה', projectId: ctx.projectId, customer: 'מי שמש', ...extra } });

describe('מסד: מיגרציה ושמירה אטומית', () => {
  it('מוסיף טבלאות media_*, קטגוריות ברירת מחדל ועמודת הרשאות, בלי לפגוע בנתונים קיימים', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'attendance.sqlite');
    const db = await DB.open(file);
    db.run('INSERT INTO projects(id,name,spec,active,created_at,updated_at) VALUES(?,?,?,?,?,?)', ['p1', 'קיים', '', 1, 'x', 'x']);
    db.flush();
    expect(fs.readdirSync(dir).filter(f => f.includes('.tmp'))).toEqual([]); // לא נשאר קובץ זמני
    // פתיחה שנייה: המיגרציה רצה שוב בלי שגיאה ובלי כפילויות
    const db2 = await DB.open(file);
    expect(db2.get('SELECT name FROM projects WHERE id=?', ['p1'])!.name).toBe('קיים');
    expect(db2.get('SELECT COUNT(*) n FROM media_categories')!.n).toBe(8);
    expect(db2.all('PRAGMA table_info(employees)').some(c => c.name === 'video_perms')).toBe(true);
    for (const t of ['media_videos', 'media_versions', 'media_comments', 'media_share_links', 'media_processing_jobs', 'media_prompt_versions'])
      expect(db2.get("SELECT 1 x FROM sqlite_master WHERE type='table' AND name=?", [t])).toBeTruthy();
  });
});

describe('קבצים ונתיבים', () => {
  it('זיהוי וידאו לפי תוכן', () => {
    expect(sniffVideo(fakeMp4(100))).toBe('mp4');
    expect(sniffVideo(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, ...Buffer.from('....webm')]))).toBe('webm');
    expect(sniffVideo(Buffer.from('<html><script>alert(1)</script></html>'))).toBeNull();
  });
  it('safeJoin חוסם path traversal ושמות מסוכנים', () => {
    const s = new MediaStore(tmpDir());
    expect(() => s.safeJoin('videos', '../../etc/passwd')).toThrow();
    expect(() => s.safeJoin('..', 'x')).toThrow();
    expect(() => s.videoFile('a/b.mp4')).toThrow();
    expect(s.videoFile('abc.mp4')).toContain('videos');
  });
  it('ניקוי שם קובץ וכותרת הורדה בעברית', () => {
    expect(cleanDisplayName('..\\..\\evil<>name.mp4')).toBe('evilname.mp4');
    expect(cleanDisplayName('/tmp/.hidden')).toBe('hidden');
    expect(contentDisposition('attachment', 'סרטון "א".mp4')).toMatch(/filename\*=UTF-8''/);
  });
  it('ניתוח ffprobe ותאימות לדפדפן', () => {
    const p = parseProbe({ format: { duration: '61.2', bit_rate: '900000' }, streams: [{ codec_type: 'video', codec_name: 'h264', width: 1280, height: 720, avg_frame_rate: '30000/1001' }, { codec_type: 'audio', codec_name: 'aac' }] });
    expect(p).toMatchObject({ durationSec: 61.2, width: 1280, height: 720, videoCodec: 'h264', audioCodec: 'aac', fps: 29.97, aspect: '16:9' });
    expect(browserPlayable('mp4', 'h264', 'aac')).toBe(true);
    expect(browserPlayable('mkv', 'h264', 'aac')).toBe(false);
    expect(browserPlayable('mov', 'prores', 'pcm_s16le')).toBe(false);
  });
  it('המרת SRT ל-VTT', () => {
    expect(srtToVtt('1\n00:00:01,500 --> 00:00:03,000\nשלום\n')).toBe('WEBVTT\n\n00:00:01.500 --> 00:00:03.000\nשלום\n');
  });
  it('זיהוי והסתרת סודות', () => {
    const t = 'use key sk-ant-api03-abcdefghijklmnopqrstuvwxyz and password=Sup3rSecret!';
    expect(findSecrets(t).length).toBe(2);
    expect(redactSecrets(t).text).not.toMatch(/sk-ant|Sup3r/);
    expect(findSecrets('תסריט קריינות רגיל בלי סודות').length).toBe(0);
  });
});

describe('העלאה ואימות קבצים', () => {
  let c: Ctx;
  beforeAll(async () => { c = await setup(); });

  it('דוחה סיומת לא מורשית ועוד לפני שנשלח בית אחד', async () => {
    const r = await c.E.post('/api/media/uploads').send({ fileName: 'virus.exe', size: 100, purpose: 'NEW_VIDEO', video: { title: 'x' } });
    expect(r.status).toBe(415);
  });
  it('דוחה קובץ גדול מהמגבלה', async () => {
    const r = await c.E.post('/api/media/uploads').send({ fileName: 'a.mp4', size: c.cfg.maxFileBytes + 1, purpose: 'NEW_VIDEO', video: { title: 'x' } });
    expect(r.status).toBe(413);
  });
  it('דוחה קובץ ששמו mp4 אבל התוכן שלו אינו וידאו, ולא משאיר קובץ זמני', async () => {
    const r = await newVideo(c, c.E, {}, Buffer.from('<?php system($_GET["c"]); ?>'.repeat(50)));
    expect(r.status).toBe(415);
    expect(fs.readdirSync(path.join(c.cfg.root, 'temp'))).toEqual([]);
  });
  it('chunk במיקום שגוי נדחה עם המיקום הנכון לחידוש', async () => {
    const s = await c.E.post('/api/media/uploads').send({ fileName: 'a.mp4', size: 1000, purpose: 'NEW_VIDEO', video: { title: 'x' } }).expect(201);
    const r = await c.E.put(`/api/media/uploads/${s.body.id}?offset=500`).set('Content-Type', 'application/octet-stream').send(Buffer.alloc(100));
    expect(r.status).toBe(409);
    expect(r.body.received).toBe(0);
    // עובד אחר לא יכול לכתוב להעלאה שלא שלו
    await c.E2.put(`/api/media/uploads/${s.body.id}?offset=0`).set('Content-Type', 'application/octet-stream').send(Buffer.alloc(100)).expect(404);
    await c.E.delete(`/api/media/uploads/${s.body.id}`).expect(200);
  });
  it('העלאה מלאה ב-chunks: נוצרים סרטון וגרסה, והעיבוד ברקע ממלא נתונים טכניים ותמונה', async () => {
    const buf = fakeMp4(300_000);
    const r = await newVideo(c, c.E, { tags: ['תורים', 'AI'] }, buf);
    expect(r.status).toBe(201);
    const v = await c.E.get(`/api/media/videos/${r.body.videoId}`).expect(200);
    expect(v.body.versions).toHaveLength(1);
    expect(v.body.versions[0]).toMatchObject({ number: 1, size: buf.length, processing: 'READY', durationSec: 12.5, width: 1920, videoCodec: 'h264', playable: true });
    expect(v.body.versions[0].sha256).toBe(crypto.createHash('sha256').update(buf).digest('hex'));
    expect(v.body.thumbUrl).toBeTruthy();
    expect(v.body.tags.sort()).toEqual(['AI', 'תורים']);
    // שם הקובץ בדיסק נקבע בשרת, לא לפי מה שהמשתמש שלח
    const files = fs.readdirSync(path.join(c.cfg.root, 'videos'));
    expect(files).toContain(`${r.body.versionId}.mp4`);
  });
  it('זיהוי כפילות לפי hash, והעלאה בכל זאת עם force', async () => {
    const buf = fakeMp4(100_000);
    await newVideo(c, c.E, { title: 'מקור' }, buf);
    const dup = await newVideo(c, c.E, { title: 'כפול' }, buf);
    expect(dup.status).toBe(409);
    expect(dup.body.duplicate.title).toBe('מקור');
    const forced = await c.E.post(`/api/media/uploads/${dup.uploadId}/complete`).send({ force: true });
    expect(forced.status).toBe(201);
  });
  it('מכסת אחסון: העלאה שחורגת נחסמת', async () => {
    const small = await setup({ quotaBytes: 50_000 });
    const r = await small.E.post('/api/media/uploads').send({ fileName: 'a.mp4', size: 60_000, purpose: 'NEW_VIDEO', video: { title: 'x' } });
    expect(r.status).toBe(413);
  });
  it('מקום פנוי מינימלי בדיסק: העלאה נחסמת כדי להגן על השרת', async () => {
    const tight = await setup({ minFreeBytes: Number.MAX_SAFE_INTEGER });
    const r = await tight.E.post('/api/media/uploads').send({ fileName: 'a.mp4', size: 1000, purpose: 'NEW_VIDEO', video: { title: 'x' } });
    expect(r.status).toBe(507);
  });
});

describe('ניגון והרשאות', () => {
  let c: Ctx; let videoId: string; let versionId: string; let buf: Buffer;
  beforeAll(async () => {
    c = await setup();
    buf = fakeMp4(150_000);
    const r = await newVideo(c, c.E, {}, buf);
    ({ videoId, versionId } = r.body);
  });
  it('בלי התחברות אין גישה לניגון', async () => {
    await request(c.app).get(`/api/media/versions/${versionId}/stream`).expect(401);
  });
  it('Range: מחזיר 206 עם הבתים המבוקשים', async () => {
    const r = await c.E2.get(`/api/media/versions/${versionId}/stream`).set('Range', 'bytes=100-199').buffer(true).parse((res, cb) => {
      const parts: Buffer[] = []; res.on('data', d => parts.push(d)); res.on('end', () => cb(null, Buffer.concat(parts)));
    });
    expect(r.status).toBe(206);
    expect(r.headers['content-range']).toBe(`bytes 100-199/${buf.length}`);
    expect((r.body as Buffer).equals(buf.subarray(100, 200))).toBe(true);
    expect(r.headers['x-content-type-options']).toBe('nosniff');
  });
  it('סרטון מוגבל: עובד שאינו מעורב לא רואה אותו (404), מנהל והיוצר כן', async () => {
    await c.E.patch(`/api/media/videos/${videoId}`).send({ visibility: 'RESTRICTED' }).expect(200);
    await c.E2.get(`/api/media/videos/${videoId}`).expect(404);
    await c.E2.get(`/api/media/versions/${versionId}/stream`).expect(404);
    expect((await c.E2.get('/api/media/videos').expect(200)).body.total).toBe(0);
    await c.M.get(`/api/media/videos/${videoId}`).expect(200);
    await c.E.get(`/api/media/videos/${videoId}`).expect(200);
    await c.E.patch(`/api/media/videos/${videoId}`).send({ visibility: 'TEAM' }).expect(200);
  });
  it('הרשאות פר עובד: מנהל מוריד הרשאת עריכה והורדה, והשרת אוכף', async () => {
    await c.M.put(`/api/media/permissions/${c.emp2Id}`).send({ perms: ['videos:view'] }).expect(200);
    await c.E2.patch(`/api/media/videos/${videoId}`).send({ title: 'שינוי' }).expect(403);
    await c.E2.get(`/api/media/versions/${versionId}/download`).expect(403);
    await c.E2.post('/api/media/uploads').send({ fileName: 'a.mp4', size: 10, purpose: 'NEW_VIDEO', video: { title: 'x' } }).expect(403);
    const me = await c.E2.get('/api/me').expect(200);
    expect(me.body.videoPerms).toEqual(['videos:view']);
    await c.M.put(`/api/media/permissions/${c.emp2Id}`).send({ perms: null }).expect(200);
    await c.E2.get(`/api/media/versions/${versionId}/download`).expect(200);
  });
  it('עובד בלי הרשאת אישור לא יכול לסמן "מאושר"', async () => {
    await c.E.patch(`/api/media/videos/${videoId}`).send({ status: 'APPROVED' }).expect(403);
    await c.E.post(`/api/media/versions/${versionId}/decision`).send({ decision: 'APPROVED' }).expect(403);
  });
  it('בקשה ממקור זר (CSRF) נחסמת', async () => {
    await c.E.patch(`/api/media/videos/${videoId}`).set('Origin', 'https://evil.example').send({ title: 'x' }).expect(403);
  });
  it('עובד לא רואה את הרשאות העובדים', async () => {
    await c.E.get('/api/media/permissions').expect(403);
  });
});

describe('גרסאות, אישורים ופרויקט', () => {
  let c: Ctx; let videoId: string; let v1: string; let v2: string;
  beforeAll(async () => {
    c = await setup();
    const r = await newVideo(c, c.E);
    ({ videoId, versionId: v1 } = r.body);
    const r2 = await upload(c.E, c, fakeMp4(), { purpose: 'VERSION', videoId, label: 'תיקוני לקוח', description: 'החלפת לוגו' });
    expect(r2.status).toBe(201);
    v2 = r2.body.versionId;
  });
  it('גרסה חדשה לא דורסת את הקודמת', async () => {
    const v = await c.E.get(`/api/media/videos/${videoId}`).expect(200);
    expect(v.body.versions.map((x: any) => x.number)).toEqual([2, 1]);
    expect(v.body.current.id).toBe(v2);
    await c.E.get(`/api/media/versions/${v1}/stream`).expect(200);
  });
  it('שחזור גרסה קודמת כנוכחית', async () => {
    await c.E.post(`/api/media/versions/${v1}/current`).send({}).expect(200);
    expect((await c.E.get(`/api/media/videos/${videoId}`)).body.current.id).toBe(v1);
  });
  it('אישור: בקשת תיקונים מחייבת פירוט, ונרשמת בהיסטוריה', async () => {
    await c.M.post(`/api/media/versions/${v1}/decision`).send({ decision: 'CHANGES_REQUESTED' }).expect(400);
    await c.M.post(`/api/media/versions/${v1}/decision`).send({ decision: 'CHANGES_REQUESTED', note: 'לתקן לוגו' }).expect(200);
    let v = (await c.M.get(`/api/media/videos/${videoId}`)).body;
    expect(v.status).toBe('CHANGES_REQUIRED');
    await c.M.post(`/api/media/versions/${v2}/final`).send({}).expect(200);
    v = (await c.M.get(`/api/media/videos/${videoId}`)).body;
    expect(v).toMatchObject({ status: 'FINAL', current: { id: v2, isFinal: true } });
    expect(v.approvals.map((a: any) => a.decision)).toEqual(['FINAL', 'CHANGES_REQUESTED']);
  });
  it('סרטוני הפרויקט: סינון לפי פרויקט', async () => {
    const r = await c.E.get(`/api/media/videos?projectId=${c.projectId}`).expect(200);
    expect(r.body.items.map((x: any) => x.id)).toContain(videoId);
    expect(r.body.items[0].projectName).toBe('מי שמש — ניהול תורים');
  });
  it('הערה עם חותמת זמן → משימת תיקון במודול המשימות, משויכת לפרויקט', async () => {
    const cm = await c.E.post(`/api/media/videos/${videoId}/comments`).send({ body: 'לתקן את לוגו הלקוח', timecodeSec: 14, mentions: [c.managerId] }).expect(201);
    expect(cm.body.timecodeSec).toBe(14);
    const reply = await c.M.post(`/api/media/videos/${videoId}/comments`).send({ body: 'מטפלים', parentId: cm.body.id }).expect(201);
    expect(reply.body.parentId).toBe(cm.body.id);
    const t = await c.E.post(`/api/media/comments/${cm.body.id}/task`).send({ assigneeId: c.empId }).expect(201);
    expect(t.body.title).toContain('@ 00:14');
    const task = await c.E.get(`/api/tasks/${t.body.taskId}`).expect(200);
    expect(task.body).toMatchObject({ projectId: c.projectId, assigneeId: c.empId });
    // עובד לא יכול לשייך משימה לעובד אחר
    const cm2 = await c.E.post(`/api/media/videos/${videoId}/comments`).send({ body: 'עוד תיקון' }).expect(201);
    await c.E.post(`/api/media/comments/${cm2.body.id}/task`).send({ assigneeId: c.emp2Id }).expect(403);
    await c.E.patch(`/api/media/comments/${cm.body.id}`).send({ resolved: true }).expect(200);
    const list = (await c.E.get(`/api/media/videos/${videoId}/comments`)).body;
    expect(list.find((x: any) => x.id === cm.body.id).resolvedAt).toBeTruthy();
  });
  it('דשבורד: ספירות לפי סטטוס', async () => {
    const d = await c.E.get('/api/media/dashboard').expect(200);
    expect(d.body).toMatchObject({ total: 1, approved: 1, inProduction: 0 });
    expect(d.body.storage.used).toBeGreaterThan(0);
  });
});

describe('פרומפטים וחומרי מקור', () => {
  let c: Ctx; let videoId: string;
  beforeAll(async () => { c = await setup(); videoId = (await newVideo(c, c.E)).body.videoId; });
  it('טקסט עם מפתח API נחסם, וניתן לשמור עם החלפה אוטומטית', async () => {
    const body = 'צור סרטון הדמיה. ANTHROPIC_API_KEY=sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    const bad = await c.E.post(`/api/media/videos/${videoId}/prompts`).send({ kind: 'PROMPT', title: 'פרומפט מקורי', body });
    expect(bad.status).toBe(422);
    expect(bad.body.secrets.length).toBeGreaterThan(0);
    const ok = await c.E.post(`/api/media/videos/${videoId}/prompts`).send({ kind: 'PROMPT', title: 'פרומפט מקורי', body, redact: true }).expect(201);
    expect(ok.body.body).toContain('[REDACTED]');
    expect(ok.body.body).not.toContain('sk-ant');
    await c.E.put(`/api/media/prompts/${ok.body.id}`).send({ body: 'גרסה 2 של הפרומפט' }).expect(200);
    const revs = (await c.E.get(`/api/media/prompts/${ok.body.id}/revisions`).expect(200)).body;
    expect(revs.map((r: any) => r.rev)).toEqual([2, 1]);
  });
  it('עובד בלי הרשאת מקורות לא רואה פרומפטים ונכסים', async () => {
    await c.M.put(`/api/media/permissions/${c.emp2Id}`).send({ perms: ['videos:view', 'videos:download'] }).expect(200);
    await c.E2.get(`/api/media/videos/${videoId}/prompts`).expect(403);
  });
  it('כתוביות: SRT מומר ל-VTT; ארכיון קוד יורד רק כ-attachment', async () => {
    const srt = Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nשלום\n');
    const s = await upload(c.E, c, srt, { purpose: 'ASSET', videoId, kind: 'SUBTITLE', lang: 'he' }, 'he.srt');
    expect(s.status).toBe(201);
    const vtt = await c.E2.get(`/api/media/assets/${s.body.assetId}/vtt`).expect(200);
    expect(vtt.text.startsWith('WEBVTT')).toBe(true);
    const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), crypto.randomBytes(500)]);
    const z = await upload(c.E, c, zip, { purpose: 'ASSET', videoId, kind: 'SOURCE_ARCHIVE' }, 'remotion-src.zip');
    expect(z.status).toBe(201);
    const dl = await c.E.get(`/api/media/assets/${z.body.assetId}/file`).expect(200);
    expect(dl.headers['content-disposition']).toMatch(/^attachment/);
    expect(dl.headers['content-type']).toBe('application/octet-stream');
    // עובד בלי הרשאת מקורות רואה רק את הכתוביות
    const assets = (await c.E2.get(`/api/media/videos/${videoId}/assets`).expect(200)).body;
    expect(assets.map((a: any) => a.kind)).toEqual(['SUBTITLE']);
    await c.E2.get(`/api/media/assets/${z.body.assetId}/file`).expect(404);
    // סיומת שאינה מתאימה לסוג
    const bad = await c.E.post('/api/media/uploads').send({ fileName: 'x.html', size: 10, purpose: 'ASSET', videoId, kind: 'DOCUMENT' });
    expect(bad.status).toBe(415);
  });
});

describe('שיתוף חיצוני', () => {
  it('כבוי כברירת מחדל: אי אפשר ליצור קישור והנתיב הציבורי לא קיים', async () => {
    const c = await setup();
    const { versionId } = (await newVideo(c, c.M)).body;
    await c.M.post(`/api/media/versions/${versionId}/final`).send({}).expect(200);
    await c.M.post(`/api/media/versions/${versionId}/shares`).send({}).expect(503);
    await request(c.app).get('/api/share/' + 'a'.repeat(43)).expect(404);
  });

  let c: Ctx; let videoId: string; let versionId: string;
  beforeAll(async () => {
    c = await setup({ sharingEnabled: true });
    ({ videoId, versionId } = (await newVideo(c, c.M, { notes: 'הערה פנימית סודית' })).body);
  });
  it('אפשר לשתף רק גרסה מאושרת', async () => {
    await c.M.post(`/api/media/versions/${versionId}/shares`).send({}).expect(409);
    await c.M.post(`/api/media/versions/${versionId}/decision`).send({ decision: 'APPROVED' }).expect(200);
  });
  it('עובד בלי הרשאת שיתוף נחסם', async () => {
    await c.E.post(`/api/media/versions/${versionId}/shares`).send({}).expect(403);
  });
  it('לקוח: צפייה בלי התחברות, בלי מידע פנימי; ניגון מחייב פתיחת הדף', async () => {
    const s = await c.M.post(`/api/media/versions/${versionId}/shares`).send({ description: 'גרסה לאישור', allowDownload: false }).expect(201);
    expect(s.body.token.length).toBeGreaterThanOrEqual(43);
    const stored = c.db.get('SELECT token_hash FROM media_share_links WHERE id=?', [s.body.id])!;
    expect(stored.token_hash).not.toBe(s.body.token);
    const guest = request.agent(c.app);
    await guest.get(`/api/share/${s.body.token}/stream`).expect(401);
    const page = await guest.get(`/api/share/${s.body.token}`).expect(200);
    expect(page.body).toMatchObject({ title: 'סרטון הדמיה', description: 'גרסה לאישור', unlocked: true, allowDownload: false });
    expect(JSON.stringify(page.body)).not.toMatch(/סודית|projectId|notes|מי שמש — ניהול/);
    await guest.get(`/api/share/${s.body.token}/stream`).expect(200);
    await guest.get(`/api/share/${s.body.token}/download`).expect(403);
    // הלקוח לא מגיע ל-API הפנימי
    await guest.get(`/api/media/videos/${videoId}`).expect(401);
  });
  it('סיסמה, ביטול, תפוגה ומגבלת צפיות', async () => {
    const s = await c.M.post(`/api/media/versions/${versionId}/shares`).send({ password: 'secret123', maxViews: 1, allowFeedback: true }).expect(201);
    const g = request.agent(c.app);
    expect((await g.get(`/api/share/${s.body.token}`).expect(200)).body).toMatchObject({ requiresPassword: true, unlocked: false });
    await g.get(`/api/share/${s.body.token}/stream`).expect(401);
    await g.post(`/api/share/${s.body.token}/unlock`).send({ password: 'wrong' }).expect(401);
    await g.post(`/api/share/${s.body.token}/unlock`).send({ password: 'secret123' }).expect(200);
    await g.get(`/api/share/${s.body.token}/stream`).expect(200);
    await g.post(`/api/share/${s.body.token}/feedback`).send({ body: 'נראה מצוין', timecodeSec: 5 }).expect(201);
    // צופה שני: המכסה (צפייה אחת) נגמרה
    const g2 = request.agent(c.app);
    await g2.post(`/api/share/${s.body.token}/unlock`).send({ password: 'secret123' }).expect(410);
    // ביטול
    await c.M.post(`/api/media/shares/${s.body.id}/revoke`).send({}).expect(200);
    expect((await g.get(`/api/share/${s.body.token}`)).status).toBe(410);
    // תפוגה
    const e = await c.M.post(`/api/media/versions/${versionId}/shares`).send({}).expect(201);
    c.db.run('UPDATE media_share_links SET expires_at=? WHERE id=?', ['2020-01-01T00:00:00.000Z', e.body.id]);
    const ex = await request(c.app).get(`/api/share/${e.body.token}`);
    expect(ex.status).toBe(410);
    expect(ex.body.reason).toBe('expired');
    // טוקן לא קיים
    await request(c.app).get('/api/share/' + 'b'.repeat(43)).expect(404);
    const act = (await c.M.get(`/api/media/shares/${s.body.id}/activity`).expect(200)).body;
    expect(act.feedback[0].body).toBe('נראה מצוין');
  });
});

describe('מחיקה רכה, סל מחזור ושחזור', () => {
  it('מחיקה רכה, שחזור ומחיקה לצמיתות שמוחקת גם את הקבצים', async () => {
    const c = await setup();
    const { videoId, versionId } = (await newVideo(c, c.M)).body;
    const file = path.join(c.cfg.root, 'videos', `${versionId}.mp4`);
    expect(fs.existsSync(file)).toBe(true);
    await c.E.delete(`/api/media/videos/${videoId}`).expect(403); // לעובד אין הרשאת מחיקה כברירת מחדל
    await c.M.delete(`/api/media/videos/${videoId}`).expect(200);
    expect((await c.M.get('/api/media/videos')).body.total).toBe(0);
    expect((await c.M.get('/api/media/videos?deleted=1')).body.total).toBe(1);
    await c.E.get(`/api/media/videos/${videoId}`).expect(404);
    await c.M.post(`/api/media/videos/${videoId}/restore`).send({}).expect(200);
    expect((await c.M.get('/api/media/videos')).body.total).toBe(1);
    await c.M.delete(`/api/media/videos/${videoId}/purge`).expect(409); // רק מסל המחזור
    await c.M.delete(`/api/media/videos/${videoId}`).expect(200);
    await c.M.delete(`/api/media/videos/${videoId}/purge`).expect(200);
    expect(fs.existsSync(file)).toBe(false);
    expect(c.db.get('SELECT COUNT(*) n FROM media_versions')!.n).toBe(0);
    const audit = c.db.all(`SELECT action FROM audit_log WHERE entity='video' ORDER BY created_at`).map(a => a.action);
    expect(audit).toEqual(expect.arrayContaining(['delete', 'restore', 'purge']));
  });
  it('תחזוקה: מחיקת העלאות שנזנחו וסל מחזור שעבר את תקופת השמירה', async () => {
    const c = await setup({ trashRetentionDays: 1 });
    const { videoId } = (await newVideo(c, c.M)).body;
    await c.M.delete(`/api/media/videos/${videoId}`).expect(200);
    c.db.run('UPDATE media_videos SET deleted_at=? WHERE id=?', ['2020-01-01T00:00:00.000Z', videoId]);
    const s = await c.M.post('/api/media/uploads').send({ fileName: 'a.mp4', size: 1000, purpose: 'NEW_VIDEO', video: { title: 'x' } }).expect(201);
    c.db.run('UPDATE media_uploads SET updated_at=? WHERE id=?', ['2020-01-01T00:00:00.000Z', s.body.id]);
    const out = (c.app as any).mediaMaintenance();
    expect(out.purged).toBe(1);
    expect(c.db.get('SELECT state FROM media_uploads WHERE id=?', [s.body.id])!.state).toBe('EXPIRED');
  });
});

// עיבוד אמיתי עם ffmpeg, כשהוא מותקן במחשב שמריץ את הבדיקות
const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); execFileSync('ffprobe', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
describe.skipIf(!hasFfmpeg)('עיבוד אמיתי עם ffmpeg', () => {
  it('מחלץ משך, רזולוציה וקודקים ויוצר תמונה ממוזערת', async () => {
    const dir = tmpDir();
    const src = path.join(dir, 'test.mp4');
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-y', src]);
    const c0 = await setup();
    const c = await setup({}, createFfmpegTools({ ...c0.cfg, lowPriority: false }));
    const r = await newVideo(c, c.E, {}, fs.readFileSync(src));
    expect(r.status).toBe(201);
    const v = (await c.E.get(`/api/media/videos/${r.body.videoId}`)).body.versions[0];
    expect(v).toMatchObject({ processing: 'READY', width: 640, height: 360, videoCodec: 'h264', audioCodec: 'aac', fps: 25, aspect: '16:9', playable: true });
    expect(v.durationSec).toBeGreaterThan(1.9);
    const th = await c.E.get(v.thumbUrl).expect(200);
    expect(th.headers['content-type']).toBe('image/jpeg');
    await c.E.post(`/api/media/versions/${v.id}/thumbnail`).send({ atSec: 1 }).expect(202);
    await c.media.jobs.idle();
  }, 60_000);
});

describe('מחיקת עובד מול נתוני הספרייה', () => {
  it('עובד עם פעילות בספרייה לא נמחק; אחראי בלבד נמחק והסרטון נשאר בלי אחראי', async () => {
    const ctx = await setup();
    const v = await newVideo(ctx, ctx.M, { responsibleId: ctx.emp2Id });
    expect(v.status).toBe(201);
    const videoId = v.body.videoId as string;
    await ctx.E2.post(`/api/media/videos/${videoId}/comments`).send({ body: 'הערה' }).expect(201);
    // גם בלי שורות ב-audit_log, הערה בספרייה נחשבת היסטוריה
    ctx.db.run('DELETE FROM audit_log WHERE actor_id=?', [ctx.emp2Id]);
    await ctx.M.delete(`/api/employees/${ctx.emp2Id}`).expect(409);
    ctx.db.run('DELETE FROM media_comments WHERE author_id=?', [ctx.emp2Id]);
    await ctx.M.delete(`/api/employees/${ctx.emp2Id}`).expect(204);
    expect(ctx.db.get('SELECT responsible_id FROM media_videos WHERE id=?', [videoId])!.responsible_id).toBeNull();
    await ctx.M.get(`/api/media/videos/${videoId}`).expect(200);
  });
});
