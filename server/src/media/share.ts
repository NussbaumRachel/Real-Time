import express, { NextFunction, Request, Response } from 'express';
import crypto from 'crypto';
import path from 'path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { newId, Row } from '../db';
import { HttpError } from '../errors';
import { contentDisposition, VIDEO_MIME, VideoContainer } from './files';
import type { MediaRuntime } from './runtime';
import { hashToken } from './routes';

/**
 * דף צפייה ללקוח חיצוני. הנתיבים האלה ציבוריים (בלי התחברות), ולכן:
 * - מחזירים רק שדות שמיועדים ללקוח: כותרת, תיאור ללקוח, משך, והאם מותר להוריד. אין הערות פנימיות, פרומפטים, פרויקט או סרטונים אחרים.
 * - הטוקן באורך 256 ביט, ובמסד נשמר רק ה-hash שלו.
 * - כל הנתיב כבוי (404) כל עוד MEDIA_SHARING_ENABLED לא הופעל.
 * - ביומן הגישה נשמר רק hash יומי מקוצר של ה-IP, לא הכתובת עצמה.
 */
export function createShareRouter(m: MediaRuntime, jwtSecret: string, production: boolean) {
  const { db, cfg, store } = m;
  const r = express.Router();
  const now = () => new Date().toISOString();

  r.use((_req, res, next) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (!cfg.sharingEnabled) return next(new HttpError(404, 'הקישור אינו זמין.'));
    next();
  });
  r.use(rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false, message: { error: 'יותר מדי בקשות. נסו שוב בעוד דקה.' } }));
  const unlockLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 10, standardHeaders: true, legacyHeaders: false, message: { error: 'יותר מדי ניסיונות. נסו שוב מאוחר יותר.' } });
  const feedbackLimiter = rateLimit({ windowMs: 10 * 60_000, limit: 10, standardHeaders: true, legacyHeaders: false, message: { error: 'נשלחו יותר מדי הודעות. נסו שוב מאוחר יותר.' } });

  const clientHash = (req: Request) => {
    const day = new Date().toISOString().slice(0, 10);
    return crypto.createHmac('sha256', jwtSecret).update(`${day}|${req.ip ?? ''}`).digest('hex').slice(0, 16);
  };
  const log = (linkId: string, event: string, req: Request) =>
    db.run('INSERT INTO media_access_logs(id,link_id,event,client_hash,created_at) VALUES(?,?,?,?,?)', [newId(), linkId, event, clientHash(req), now()]);

  /** מאתר קישור תקף לפי הטוקן. מחזיר סיבה ברורה ללקוח (פג תוקף / בוטל) רק למי שמחזיק בטוקן הנכון. */
  const linkFor = (token: string) => {
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) throw new HttpError(404, 'הקישור אינו זמין.');
    const s = db.get(`SELECT s.*, v.title, v.deleted_at video_deleted, x.file_name, x.container, x.playable, x.duration_sec, x.thumb_file, x.original_name, x.size
      FROM media_share_links s JOIN media_videos v ON v.id=s.video_id JOIN media_versions x ON x.id=s.version_id WHERE s.token_hash=?`, [hashToken(token)]);
    if (!s || s.video_deleted) throw new HttpError(404, 'הקישור אינו זמין.');
    if (s.revoked_at) throw new HttpError(410, 'הגישה לקישור הזה בוטלה.', { reason: 'revoked' });
    if (s.expires_at && s.expires_at < now()) throw new HttpError(410, 'תוקף הקישור הסתיים. ניתן לבקש קישור חדש.', { reason: 'expired' });
    return s;
  };
  const cookieName = (s: Row) => `rt_share_${s.id}`;
  const hasGrant = (req: Request, s: Row) => {
    try {
      const p = jwt.verify(req.cookies?.[cookieName(s)] ?? '', jwtSecret) as { lid?: string; purpose?: string };
      return p.lid === s.id && p.purpose === 'share';
    } catch { return false; }
  };
  const grant = (res: Response, s: Row) => res.cookie(cookieName(s), jwt.sign({ lid: s.id, purpose: 'share' }, jwtSecret, { expiresIn: '4h' }), {
    httpOnly: true, sameSite: 'lax', secure: production, maxAge: 4 * 3600_000, path: '/api/share',
  });
  const exhausted = (s: Row) => s.max_views !== null && s.max_views !== undefined && s.views >= s.max_views;
  const publicOut = (s: Row, unlocked: boolean) => ({
    title: s.title, description: s.description ?? null, durationSec: s.duration_sec ?? null, allowDownload: !!s.allow_download,
    allowFeedback: !!s.allow_feedback, requiresPassword: !!s.password_hash, unlocked, expiresAt: s.expires_at ?? null, playable: !!s.playable,
  });
  /** צפייה חדשה: נספרת פעם אחת לכל "סשן" (עוגייה של 4 שעות), ונחסמת כשהמכסה נגמרה */
  const openSession = (req: Request, res: Response, s: Row) => {
    if (hasGrant(req, s)) return true;
    if (exhausted(s)) throw new HttpError(410, 'הקישור הגיע למספר הצפיות המרבי.', { reason: 'exhausted' });
    db.run('UPDATE media_share_links SET views=views+1, last_access_at=? WHERE id=?', [now(), s.id]);
    log(s.id, 'VIEW', req);
    grant(res, s);
    return true;
  };

  r.get('/:token', (req, res) => {
    const s = linkFor(String(req.params.token));
    if (s.password_hash && !hasGrant(req, s)) return void res.json(publicOut(s, false));
    openSession(req, res, s);
    res.json(publicOut(s, true));
  });
  r.post('/:token/unlock', unlockLimiter, (req, res) => {
    const s = linkFor(String(req.params.token));
    const { password } = z.object({ password: z.string().min(1).max(100) }).parse(req.body);
    if (!s.password_hash || !bcrypt.compareSync(password, s.password_hash)) { log(s.id, 'BAD_PASSWORD', req); throw new HttpError(401, 'הסיסמה שגויה.'); }
    if (!hasGrant(req, s)) openSession(req, res, s);
    res.json(publicOut(s, true));
  });
  const requireGrant = (req: Request, s: Row) => { if (!hasGrant(req, s)) throw new HttpError(401, 'יש לפתוח את הקישור מחדש.'); };
  const send = (res: Response, next: NextFunction, file: string, type: string, disp: string) => {
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Disposition', disp);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.sendFile(path.basename(file), { root: path.dirname(file), dotfiles: 'deny', acceptRanges: true, cacheControl: false }, err => {
      if (err && !res.headersSent) next(new HttpError(404, 'הקובץ אינו זמין.'));
    });
  };
  r.get('/:token/stream', (req, res, next) => {
    const s = linkFor(String(req.params.token));
    requireGrant(req, s);
    const type = s.container === 'mov' && s.playable ? 'video/mp4' : VIDEO_MIME[s.container as VideoContainer] ?? 'application/octet-stream';
    send(res, next, store.videoFile(s.file_name), type, 'inline');
  });
  r.get('/:token/thumbnail', (req, res, next) => {
    const s = linkFor(String(req.params.token));
    requireGrant(req, s);
    if (!s.thumb_file) throw new HttpError(404, 'אין תמונה.');
    send(res, next, store.thumbFile(s.thumb_file), 'image/jpeg', 'inline');
  });
  r.get('/:token/download', (req, res, next) => {
    const s = linkFor(String(req.params.token));
    requireGrant(req, s);
    if (!s.allow_download) throw new HttpError(403, 'ההורדה אינה מותרת בקישור הזה.');
    log(s.id, 'DOWNLOAD', req);
    send(res, next, store.videoFile(s.file_name), 'application/octet-stream', contentDisposition('attachment', s.original_name));
  });
  r.post('/:token/feedback', feedbackLimiter, (req, res) => {
    const s = linkFor(String(req.params.token));
    requireGrant(req, s);
    if (!s.allow_feedback) throw new HttpError(403, 'שליחת משוב אינה פעילה בקישור הזה.');
    const b = z.object({
      name: z.string().trim().max(80).nullable().optional(), body: z.string().trim().min(1, 'ההודעה ריקה').max(3000),
      timecodeSec: z.number().min(0).max(86400).nullable().optional(),
    }).parse(req.body);
    db.run('INSERT INTO media_share_feedback(id,link_id,name,body,timecode_sec,created_at) VALUES(?,?,?,?,?,?)', [newId(), s.id, b.name || null, b.body, b.timecodeSec ?? null, now()]);
    log(s.id, 'FEEDBACK', req);
    m.io()?.to('team').emit('video:share-feedback', { videoId: s.video_id, title: s.title });
    res.status(201).json({ ok: true });
  });
  return r;
}
