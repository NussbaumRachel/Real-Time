import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import cron from 'node-cron';
import jwt from 'jsonwebtoken';
import { Server } from 'socket.io';
import { DB } from './db';
import { AppConfig, createApp } from './app';
import { seedIfEmpty } from './seed';
import { autoCloseStale } from './services/clock';
import { getSettings } from './services/settings';
import { autoCloseStaleTimers, closeDue } from './services/taskTimer';
import { createClaudeSplitter } from './services/aiSplit';
import { createClaudeStatusUpdater } from './services/aiStatus';
import { createClaudeAssigneeSuggester } from './services/aiAssign';
import { createClaudeIdeaSuggester } from './services/aiIdeas';
import { mediaConfigFromEnv } from './media/config';
import { createMediaRuntime } from './media/runtime';

async function main() {
  const dataDir = process.env.DATA_DIR ?? path.join(import.meta.dirname, '..', 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const db = await DB.open(path.join(dataDir, 'attendance.sqlite'));

  // סוד JWT: מהסביבה, ואחרת נוצר פעם אחת ונשמר בדיסק (כדי שהפעלה מחדש לא תנתק את כולם)
  const secretFile = path.join(dataDir, '.jwt-secret');
  const jwtSecret = process.env.JWT_SECRET ?? (fs.existsSync(secretFile)
    ? fs.readFileSync(secretFile, 'utf8')
    : (() => { const s = crypto.randomBytes(48).toString('hex'); fs.writeFileSync(secretFile, s, { mode: 0o600 }); return s; })());

  const created = seedIfEmpty(db, { demo: process.env.SEED_DEMO === '1' });
  if (created) console.log(`נוצר משתמש מנהל ראשון.\n  אימייל: ${created.email}\n  סיסמה: ${created.password}\n  (הסיסמה מוצגת פעם אחת בלבד, שמור אותה)`);

  const production = process.env.NODE_ENV === 'production';
  const clientDir = path.join(import.meta.dirname, '..', '..', 'client', 'dist');
  // פירוק משימות בעזרת AI פעיל רק כשהוגדר מפתח API
  const splitter = process.env.ANTHROPIC_API_KEY ? createClaudeSplitter() : null;
  if (!splitter) console.log('ANTHROPIC_API_KEY לא הוגדר: פירוק משימות בעזרת AI כבוי.');
  const statusUpdater = process.env.ANTHROPIC_API_KEY ? createClaudeStatusUpdater() : null;
  const assigner = process.env.ANTHROPIC_API_KEY ? createClaudeAssigneeSuggester() : null;
  const ideaSuggester = process.env.ANTHROPIC_API_KEY ? createClaudeIdeaSuggester() : null;
  // ספריית סרטונים: קבצים בדיסק תחת MEDIA_ROOT (ברירת מחדל DATA_DIR/media), מטא־נתונים במסד
  const mediaCfg = mediaConfigFromEnv(dataDir);
  const cfgRef: { io?: Server } = {};
  const media = createMediaRuntime(db, mediaCfg, { io: () => cfgRef.io });
  const cfg: AppConfig = { db, jwtSecret, production, splitter, assigner, ideaSuggester, uploadDir: path.join(dataDir, 'uploads'), statusUpdater, media, clientDir: fs.existsSync(clientDir) ? clientDir : undefined };
  // חשוב: ה-app נרשם לפני Socket.IO, כך ש-Socket.IO מטפל בנתיב /socket.io ומעביר את שאר הבקשות ל-Express
  const app = createApp(cfg);
  const server = http.createServer(app);
  const io = new Server(server, { cors: production ? undefined : { origin: true, credentials: true } });
  cfg.io = io;
  cfgRef.io = io;
  media.jobs.recover();
  media.tools.available().then(t => console.log(`ספריית סרטונים: ffprobe ${t.ffprobe ? 'זמין' : 'חסר'}, ffmpeg ${t.ffmpeg ? 'זמין' : 'חסר'}; שיתוף חיצוני ${mediaCfg.sharingEnabled ? 'פעיל' : 'כבוי'}.`));
  // תחזוקת מדיה: העלאות שנזנחו, קבצים זמניים וסל מחזור, פעם בשעה
  cron.schedule('17 * * * *', () => { try { app.mediaMaintenance?.(); } catch (e) { console.error('media maintenance failed', e); } });

  io.use((socket, next) => {
    try {
      const token = /(?:^|;\s*)token=([^;]+)/.exec(socket.handshake.headers.cookie ?? '')?.[1];
      const p = jwt.verify(decodeURIComponent(token ?? ''), jwtSecret) as { sub: string };
      const e = db.get('SELECT id,role,active FROM employees WHERE id=?', [p.sub]);
      if (!e || !e.active) throw new Error('inactive');
      socket.join(`user:${e.id}`);
      socket.join('all'); // עדכונים לכל הצוות, למשל משימה פתוחה שנוספה או נלקחה
      if (e.role === 'MANAGER') socket.join('team');
      next();
    } catch { next(new Error('unauthorized')); }
  });

  // סגירת משמרות שנשכחו פתוחות: בדיקה כל 5 דקות
  cron.schedule('*/5 * * * *', () => {
    const closed = autoCloseStale(db, getSettings(db).maxOpenShiftHours);
    for (const id of closed) {
      io.to(`user:${id}`).emit('shift:autoclosed', { message: 'המשמרת שלך נסגרה אוטומטית. יש להגיש בקשת תיקון דיווח.' });
      io.to('team').emit('presence:update', { employeeId: id, state: 'OFF', at: new Date().toISOString() });
    }
  });

  // שעוני משימות: עצירה מתוזמנת ("לעצור בעוד X דקות"), ושעון שנשכח פתוח נסגר אחרי מקסימום השעות של משמרת. בדיקה כל דקה.
  cron.schedule('* * * * *', () => {
    const due = closeDue(db);
    const stale = autoCloseStaleTimers(db, getSettings(db).maxOpenShiftHours);
    for (const e of due) io.to(`user:${e.employee_id}`).emit('task-timer:stopped', { taskId: e.task_id, message: 'שעון משימה נעצר כמתוכנן.' });
    for (const e of stale)
      io.to(`user:${e.employee_id}`).emit('task-timer:stopped', { taskId: e.task_id, message: 'שעון משימה שנשכח פתוח נסגר אוטומטית.' });
  });

  const port = Number(process.env.PORT ?? 3000);
  server.listen(port, () => console.log(`השרת פועל על http://localhost:${port}`));
  const shutdown = () => { db.flush(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
main().catch(e => { console.error(e); process.exit(1); });
