import express, { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { pipeline } from 'stream/promises';
import { Transform } from 'stream';
import { z } from 'zod';
import { newId, Row } from '../db';
import { HttpError } from '../errors';
import {
  ASSET_KINDS, AssetKind, checkAssetContent, cleanDisplayName, contentDisposition, readHead, safeExt, sha256File, sniffImage, sniffVideo,
  VIDEO_EXTS, VIDEO_MIME, VideoContainer,
} from './files';
import { canSeeVideo, EMPLOYEE_DEFAULT, loadVideoPerms, VIDEO_PERMS, VideoPerm, videoPermsOf } from './perms';
import { AuditFn, MediaRuntime, thumbsBytes } from './runtime';
import { findSecrets, redactSecrets } from './secrets';

export const VIDEO_STATUSES = ['DRAFT', 'IN_DEVELOPMENT', 'IN_REVIEW', 'CHANGES_REQUIRED', 'AWAITING_APPROVAL', 'APPROVED', 'FINAL', 'SENT_TO_CLIENT', 'ARCHIVED'] as const;
/** סטטוסים שנחשבים "בהפקה" בדשבורד */
const IN_PRODUCTION = ['DRAFT', 'IN_DEVELOPMENT', 'IN_REVIEW', 'CHANGES_REQUIRED'];
const APPROVED_SET = ['APPROVED', 'FINAL', 'SENT_TO_CLIENT'];
export const PROMPT_KINDS = ['PROMPT', 'NARRATION', 'STORYBOARD', 'PRODUCTION', 'BRANDING', 'REQUIREMENTS', 'RENDER', 'SOURCE_LOCATION', 'GIT_REF', 'OTHER'] as const;
const CONTAINER_EXT: Record<VideoContainer, string> = { mp4: 'mp4', mov: 'mov', webm: 'webm', mkv: 'mkv', avi: 'avi', mpegts: 'ts' };
const SUBTITLE_MAX = 5 * 1024 * 1024;
const THUMB_MAX = 5 * 1024 * 1024;

type User = { id: string; role: 'EMPLOYEE' | 'MANAGER'; name: string };

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'תאריך לא תקין');
const id = z.string().min(1).max(64);
const tagsSchema = z.array(z.string().trim().min(1).max(40, 'תגית עד 40 תווים')).max(20, 'עד 20 תגיות');
const videoBody = z.object({
  title: z.string().trim().min(1, 'חסרה כותרת לסרטון').max(200, 'כותרת עד 200 תווים'),
  description: z.string().max(5000, 'תיאור עד 5000 תווים').nullable().optional(),
  customer: z.string().trim().max(120).nullable().optional(),
  projectId: id.nullable().optional(),
  taskId: id.nullable().optional(),
  categoryId: id.nullable().optional(),
  status: z.enum(VIDEO_STATUSES, { message: 'סטטוס לא מוכר' }).optional(),
  language: z.string().trim().min(2).max(10).optional(),
  visibility: z.enum(['TEAM', 'RESTRICTED']).optional(),
  responsibleId: id.nullable().optional(),
  notes: z.string().max(10000, 'הערות פנימיות עד 10,000 תווים').nullable().optional(),
  tags: tagsSchema.optional(),
});

export function createMediaRouter(m: MediaRuntime, audit: AuditFn) {
  const { db, cfg, store, jobs } = m;
  const r = express.Router();

  const me = (res: Response) => res.locals.user as User;
  const perms = (res: Response): Set<VideoPerm> => (res.locals.videoPerms ??= loadVideoPerms(db, me(res).id));
  const need = (...ps: VideoPerm[]) => (_req: Request, res: Response, next: NextFunction) =>
    ps.every(p => perms(res).has(p)) ? next() : next(new HttpError(403, 'אין לך הרשאה לפעולה זו בספריית הסרטונים.'));
  const has = (res: Response, p: VideoPerm) => perms(res).has(p);
  const now = () => new Date().toISOString();

  // הגנת CSRF נוספת: בקשה משנה חייבת להגיע מאותו מקור (העוגייה היא SameSite=Lax, וזו שכבה שנייה)
  r.use((req, _res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.headers.origin;
    if (origin) {
      try { if (new URL(origin).host !== req.headers.host) return next(new HttpError(403, 'בקשה ממקור לא מורשה.')); }
      catch { return next(new HttpError(403, 'בקשה ממקור לא מורשה.')); }
    }
    next();
  });
  r.use(need('videos:view'));

  // ---------- עזרי גישה ----------
  const VIDEO_SELECT = `SELECT v.*, p.name project_name, p.active project_active, c.name category_name, rs.name responsible_name,
    cb.name creator_name, t.title task_title, cv.number cv_number, cv.duration_sec cv_duration, cv.size cv_size, cv.width cv_width,
    cv.height cv_height, cv.processing cv_processing, cv.thumb_file cv_thumb, cv.playable cv_playable, cv.approval cv_approval,
    cv.is_final cv_final, cv.label cv_label,
    (SELECT COUNT(*) FROM media_versions x WHERE x.video_id=v.id) versions_count,
    (SELECT COUNT(*) FROM media_comments mc WHERE mc.video_id=v.id AND mc.deleted_at IS NULL AND mc.resolved_at IS NULL AND mc.parent_id IS NULL) open_comments
    FROM media_videos v LEFT JOIN projects p ON p.id=v.project_id LEFT JOIN media_categories c ON c.id=v.category_id
    LEFT JOIN employees rs ON rs.id=v.responsible_id LEFT JOIN employees cb ON cb.id=v.created_by_id LEFT JOIN tasks t ON t.id=v.task_id
    LEFT JOIN media_versions cv ON cv.id=v.current_version_id`;
  /** תנאי SQL שמסנן סרטונים שהמשתמש לא רשאי לראות (אותו כלל כמו canSeeVideo) */
  const visibleWhere = (u: User): [string, unknown[]] =>
    u.role === 'MANAGER' ? ['1=1', []] : [
      `((v.visibility<>'RESTRICTED' AND (v.project_id IS NULL OR p.active=1)) OR v.created_by_id=? OR v.responsible_id=?)`, [u.id, u.id],
    ];
  const tagsOf = (videoId: string) =>
    db.all('SELECT t.name FROM media_video_tags vt JOIN media_tags t ON t.id=vt.tag_id WHERE vt.video_id=? ORDER BY t.name', [videoId]).map(x => x.name as string);

  const thumbUrl = (v: Row) => (v.custom_thumb || v.cv_thumb ? `/api/media/videos/${v.id}/thumbnail?t=${encodeURIComponent(v.custom_thumb || v.cv_thumb)}` : null);
  const videoOut = (v: Row) => ({
    id: v.id, title: v.title, description: v.description ?? null, customer: v.customer ?? null,
    projectId: v.project_id ?? null, projectName: v.project_name ?? null, taskId: v.task_id ?? null, taskTitle: v.task_title ?? null,
    categoryId: v.category_id ?? null, categoryName: v.category_name ?? null, status: v.status, language: v.language, visibility: v.visibility,
    responsibleId: v.responsible_id ?? null, responsibleName: v.responsible_name ?? null, createdById: v.created_by_id, createdByName: v.creator_name ?? null,
    notes: v.notes ?? null, createdAt: v.created_at, updatedAt: v.updated_at, deletedAt: v.deleted_at ?? null,
    tags: tagsOf(v.id), thumbUrl: thumbUrl(v), versionsCount: v.versions_count ?? 0, openComments: v.open_comments ?? 0,
    current: v.current_version_id ? {
      id: v.current_version_id, number: v.cv_number, label: v.cv_label ?? null, durationSec: v.cv_duration ?? null, size: v.cv_size ?? null,
      width: v.cv_width ?? null, height: v.cv_height ?? null, processing: v.cv_processing, playable: v.cv_playable === null ? null : !!v.cv_playable,
      approval: v.cv_approval, isFinal: !!v.cv_final,
    } : null,
  });
  const versionOut = (x: Row) => ({
    id: x.id, videoId: x.video_id, number: x.number, label: x.label ?? null, description: x.description ?? null, originalName: x.original_name,
    container: x.container, size: x.size, sha256: x.sha256, durationSec: x.duration_sec ?? null, width: x.width ?? null, height: x.height ?? null,
    videoCodec: x.video_codec ?? null, audioCodec: x.audio_codec ?? null, fps: x.fps ?? null, aspect: x.aspect ?? null, bitrate: x.bitrate ?? null,
    playable: x.playable === null || x.playable === undefined ? null : !!x.playable, processing: x.processing, processingError: x.processing_error ?? null,
    approval: x.approval, isFinal: !!x.is_final, derivedFromId: x.derived_from_id ?? null, uploadedById: x.uploaded_by_id,
    uploadedByName: x.uploader_name ?? null, createdAt: x.created_at,
    thumbUrl: x.thumb_file ? `/api/media/versions/${x.id}/thumbnail?t=${encodeURIComponent(x.thumb_file)}` : null,
    streamUrl: `/api/media/versions/${x.id}/stream`,
  });

  /** טוען סרטון שהמשתמש רשאי לראות; אחרת 404 (לא מגלים שהוא קיים) */
  const visibleVideo = (videoId: string, res: Response, opts: { deleted?: boolean } = {}) => {
    const v = db.get(`${VIDEO_SELECT} WHERE v.id=?`, [videoId]);
    if (!v || (!!v.deleted_at && !opts.deleted)) throw new HttpError(404, 'הסרטון לא נמצא.');
    if (!canSeeVideo(v, me(res), perms(res), v.project_id ? !!v.project_active : null)) throw new HttpError(404, 'הסרטון לא נמצא.');
    return v;
  };
  const visibleVersion = (versionId: string, res: Response) => {
    const x = db.get('SELECT * FROM media_versions WHERE id=?', [versionId]);
    if (!x) throw new HttpError(404, 'הגרסה לא נמצאה.');
    const v = visibleVideo(x.video_id, res);
    return { x, v };
  };
  const touch = (videoId: string) => db.run('UPDATE media_videos SET updated_at=? WHERE id=?', [now(), videoId]);

  const checkRefs = (b: { projectId?: string | null; taskId?: string | null; categoryId?: string | null; responsibleId?: string | null }) => {
    if (b.projectId && !db.get('SELECT 1 x FROM projects WHERE id=?', [b.projectId])) throw new HttpError(400, 'הפרויקט לא נמצא.');
    if (b.taskId && !db.get('SELECT 1 x FROM tasks WHERE id=?', [b.taskId])) throw new HttpError(400, 'המשימה לא נמצאה.');
    if (b.categoryId && !db.get('SELECT 1 x FROM media_categories WHERE id=? AND active=1', [b.categoryId])) throw new HttpError(400, 'הקטגוריה לא נמצאה.');
    if (b.responsibleId && !db.get('SELECT 1 x FROM employees WHERE id=? AND active=1', [b.responsibleId])) throw new HttpError(400, 'העובד האחראי לא נמצא.');
  };
  const setTags = (videoId: string, tags: string[]) => {
    db.run('DELETE FROM media_video_tags WHERE video_id=?', [videoId]);
    for (const name of [...new Set(tags.map(t => t.trim()).filter(Boolean))]) {
      let t = db.get('SELECT id FROM media_tags WHERE name=?', [name]);
      if (!t) { t = { id: newId() }; db.run('INSERT INTO media_tags(id,name) VALUES(?,?)', [t.id, name]); }
      db.run('INSERT OR IGNORE INTO media_video_tags(video_id,tag_id) VALUES(?,?)', [videoId, t.id]);
    }
  };
  const requireStatusPerm = (status: string | undefined, res: Response) => {
    if (status && ['APPROVED', 'FINAL'].includes(status) && !has(res, 'videos:approve')) throw new HttpError(403, 'אישור סרטון דורש הרשאת אישור.');
  };

  // ---------- אחסון ומכסה ----------
  async function storageInfo() {
    const versions = db.get('SELECT COALESCE(SUM(size),0) n FROM media_versions')!.n as number;
    const assets = db.get('SELECT COALESCE(SUM(size),0) n FROM media_assets')!.n as number;
    const thumbs = thumbsBytes(store);
    const reserved = db.get(`SELECT COALESCE(SUM(size-received),0) n FROM media_uploads WHERE state='OPEN'`)!.n as number;
    const disk = await store.diskFree();
    const used = versions + assets + thumbs;
    const warnings: string[] = [];
    if (used > cfg.quotaBytes * 0.85) warnings.push('הספרייה ניצלה יותר מ-85% ממכסת האחסון.');
    if (disk && disk.free < cfg.minFreeBytes * 1.5) warnings.push('המקום הפנוי בדיסק מתקרב לסף המינימלי שנשמר לשרת.');
    return { used, versions, assets, thumbs, reserved, quota: cfg.quotaBytes, minFree: cfg.minFreeBytes, disk, warnings };
  }
  async function checkCapacity(bytes: number) {
    const s = await storageInfo();
    if (s.used + s.reserved + bytes > s.quota) throw new HttpError(413, 'אין מספיק מקום במכסת האחסון של הספרייה. יש לפנות סרטונים מסל המחזור או לבקש הגדלת מכסה.');
    if (s.disk && s.disk.free - bytes < s.minFree) throw new HttpError(507, 'אין מספיק מקום פנוי בדיסק השרת. ההעלאה נחסמה כדי להגן על שירותי השרת.');
  }

  // ---------- הגדרות כלליות ----------
  r.get('/config', async (_req, res) => {
    res.json({
      maxFileBytes: cfg.maxFileBytes, maxAssetBytes: cfg.maxAssetBytes, chunkBytes: cfg.chunkBytes, videoExts: Object.keys(VIDEO_EXTS),
      assetKinds: ASSET_KINDS, sharingEnabled: cfg.sharingEnabled, transcodeEnabled: cfg.transcodeEnabled, tools: await m.tools.available(),
      statuses: VIDEO_STATUSES, promptKinds: PROMPT_KINDS, perms: [...perms(res)],
    });
  });
  r.get('/categories', (_req, res) => res.json(db.all('SELECT id,name,sort,active FROM media_categories ORDER BY sort, name').map(c => ({ ...c, active: !!c.active }))));
  r.post('/categories', need('videos:manage'), (req, res) => {
    const b = z.object({ name: z.string().trim().min(1, 'חסר שם קטגוריה').max(60) }).parse(req.body);
    if (db.get('SELECT 1 x FROM media_categories WHERE name=?', [b.name])) throw new HttpError(409, 'קטגוריה בשם הזה כבר קיימת.');
    const cid = newId();
    const sort = (db.get('SELECT COALESCE(MAX(sort),0)+1 n FROM media_categories')!.n as number);
    db.run('INSERT INTO media_categories(id,name,sort,active,created_at) VALUES(?,?,?,1,?)', [cid, b.name, sort, now()]);
    audit(me(res).id, 'media_category', cid, 'create', undefined, b);
    res.status(201).json({ id: cid, name: b.name, sort, active: true });
  });
  r.patch('/categories/:id', need('videos:manage'), (req, res) => {
    const c = db.get('SELECT * FROM media_categories WHERE id=?', [req.params.id]);
    if (!c) throw new HttpError(404, 'הקטגוריה לא נמצאה.');
    const b = z.object({ name: z.string().trim().min(1).max(60).optional(), active: z.boolean().optional(), sort: z.number().int().min(0).max(999).optional() }).parse(req.body);
    if (b.name && db.get('SELECT 1 x FROM media_categories WHERE name=? AND id<>?', [b.name, c.id])) throw new HttpError(409, 'קטגוריה בשם הזה כבר קיימת.');
    db.run('UPDATE media_categories SET name=?, active=?, sort=? WHERE id=?', [b.name ?? c.name, b.active === undefined ? c.active : b.active ? 1 : 0, b.sort ?? c.sort, c.id]);
    audit(me(res).id, 'media_category', c.id, 'update', { name: c.name, active: !!c.active }, b);
    res.json({ id: c.id, name: b.name ?? c.name, active: b.active ?? !!c.active, sort: b.sort ?? c.sort });
  });
  r.get('/tags', (_req, res) => res.json(db.all('SELECT name FROM media_tags ORDER BY name').map(t => t.name)));
  r.get('/customers', (req, res) => {
    const [w, a] = visibleWhere(me(res));
    res.json(db.all(`SELECT DISTINCT v.customer FROM media_videos v LEFT JOIN projects p ON p.id=v.project_id
      WHERE v.customer IS NOT NULL AND v.customer<>'' AND v.deleted_at IS NULL AND ${w} ORDER BY v.customer`, a).map(x => x.customer));
  });
  r.get('/storage', async (_req, res) => res.json(await storageInfo()));

  // ---------- הרשאות (מנהל) ----------
  r.get('/permissions', need('videos:manage'), (_req, res) => {
    res.json({
      all: VIDEO_PERMS, employeeDefault: EMPLOYEE_DEFAULT,
      employees: db.all('SELECT id,name,role,video_perms,active FROM employees ORDER BY active DESC, name').map(e => ({
        id: e.id, name: e.name, role: e.role, active: !!e.active, custom: !!e.video_perms, perms: [...videoPermsOf(e)],
      })),
    });
  });
  r.put('/permissions/:employeeId', need('videos:manage'), (req, res) => {
    const e = db.get('SELECT id,role,video_perms FROM employees WHERE id=?', [req.params.employeeId]);
    if (!e) throw new HttpError(404, 'העובד לא נמצא.');
    if (e.role === 'MANAGER') throw new HttpError(400, 'למנהלים יש תמיד את כל ההרשאות.');
    const b = z.object({ perms: z.array(z.enum(VIDEO_PERMS)).nullable() }).parse(req.body);
    const value = b.perms === null ? null : JSON.stringify([...new Set(b.perms)]);
    db.run('UPDATE employees SET video_perms=? WHERE id=?', [value, e.id]);
    audit(me(res).id, 'employee', e.id, 'video-perms', { perms: [...videoPermsOf(e)] }, { perms: b.perms ?? 'default' });
    res.json({ id: e.id, custom: value !== null, perms: [...videoPermsOf({ role: e.role, video_perms: value })] });
  });

  // ---------- דשבורד ורשימה ----------
  r.get('/dashboard', async (_req, res) => {
    const [w, a] = visibleWhere(me(res));
    const base = `FROM media_videos v LEFT JOIN projects p ON p.id=v.project_id WHERE v.deleted_at IS NULL AND ${w}`;
    const count = (extra = '', args: unknown[] = []) => db.get(`SELECT COUNT(*) n ${base} ${extra}`, [...a, ...args])!.n as number;
    const inList = (l: string[]) => `AND v.status IN (${l.map(() => '?').join(',')})`;
    const list = (order: string) => db.all(`${VIDEO_SELECT} WHERE v.deleted_at IS NULL AND ${w} ORDER BY ${order} DESC LIMIT 6`, a).map(videoOut);
    const recentUploads = db.all(
      `SELECT v.id FROM media_versions x JOIN media_videos v ON v.id=x.video_id LEFT JOIN projects p ON p.id=v.project_id
       WHERE v.deleted_at IS NULL AND ${w} GROUP BY v.id ORDER BY MAX(x.created_at) DESC LIMIT 6`, a).map(x => videoOut(db.get(`${VIDEO_SELECT} WHERE v.id=?`, [x.id])!));
    const s = await storageInfo();
    res.json({
      total: count(), inProduction: count(inList(IN_PRODUCTION), IN_PRODUCTION), awaitingApproval: count(`AND v.status='AWAITING_APPROVAL'`),
      approved: count(inList(APPROVED_SET), APPROVED_SET), storage: { used: s.used, quota: s.quota, warnings: s.warnings, diskFree: s.disk?.free ?? null },
      recentUploads, recentUpdated: list('v.updated_at'),
    });
  });

  const esc = (s: string) => s.replace(/[\\%_]/g, ch => '\\' + ch);
  r.get('/videos', (req, res) => {
    const q = z.object({
      q: z.string().max(200).optional(), status: z.string().max(200).optional(), categoryId: z.string().max(64).optional(),
      projectId: z.string().max(64).optional(), customer: z.string().max(120).optional(), tag: z.string().max(40).optional(),
      responsibleId: z.string().max(64).optional(), language: z.string().max(10).optional(),
      sort: z.enum(['updated', 'created', 'title', 'duration', 'size', 'status']).default('updated'), dir: z.enum(['asc', 'desc']).default('desc'),
      page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(24),
      deleted: z.enum(['0', '1']).default('0'),
    }).parse(req.query);
    if (q.deleted === '1' && !has(res, 'videos:delete')) throw new HttpError(403, 'אין לך הרשאה לצפות בסל המחזור.');
    const [w, a] = visibleWhere(me(res));
    const where = [q.deleted === '1' ? 'v.deleted_at IS NOT NULL' : 'v.deleted_at IS NULL', w];
    const args: unknown[] = [...a];
    if (q.q?.trim()) {
      const like = `%${esc(q.q.trim())}%`;
      where.push(`(v.title LIKE ? ESCAPE '\\' OR v.description LIKE ? ESCAPE '\\' OR v.customer LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM media_video_tags vt JOIN media_tags tg ON tg.id=vt.tag_id WHERE vt.video_id=v.id AND tg.name LIKE ? ESCAPE '\\'))`);
      args.push(like, like, like, like, like);
    }
    if (q.status) {
      const st = q.status.split(',').filter(s => (VIDEO_STATUSES as readonly string[]).includes(s));
      if (st.length) { where.push(`v.status IN (${st.map(() => '?').join(',')})`); args.push(...st); }
    }
    if (q.categoryId) { where.push('v.category_id=?'); args.push(q.categoryId); }
    if (q.projectId) { where.push(q.projectId === 'none' ? 'v.project_id IS NULL' : 'v.project_id=?'); if (q.projectId !== 'none') args.push(q.projectId); }
    if (q.customer) { where.push('v.customer=?'); args.push(q.customer); }
    if (q.responsibleId) { where.push('v.responsible_id=?'); args.push(q.responsibleId); }
    if (q.language) { where.push('v.language=?'); args.push(q.language); }
    if (q.tag) { where.push('EXISTS (SELECT 1 FROM media_video_tags vt JOIN media_tags tg ON tg.id=vt.tag_id WHERE vt.video_id=v.id AND tg.name=?)'); args.push(q.tag); }
    const col = { updated: 'v.updated_at', created: 'v.created_at', title: 'v.title COLLATE NOCASE', duration: 'cv.duration_sec', size: 'cv.size', status: 'v.status' }[q.sort];
    const whereSql = where.join(' AND ');
    const total = db.get(`SELECT COUNT(*) n FROM media_videos v LEFT JOIN projects p ON p.id=v.project_id LEFT JOIN media_versions cv ON cv.id=v.current_version_id WHERE ${whereSql}`, args)!.n;
    const rows = db.all(`${VIDEO_SELECT} WHERE ${whereSql} ORDER BY ${col} ${q.dir === 'asc' ? 'ASC' : 'DESC'}, v.rowid DESC LIMIT ? OFFSET ?`,
      [...args, q.pageSize, (q.page - 1) * q.pageSize]);
    res.json({ items: rows.map(videoOut), total, page: q.page, pageSize: q.pageSize });
  });

  r.get('/videos/:id', (req, res) => {
    const v = visibleVideo(String(req.params.id), res, { deleted: has(res, 'videos:delete') });
    const versions = db.all('SELECT x.*, e.name uploader_name FROM media_versions x LEFT JOIN employees e ON e.id=x.uploaded_by_id WHERE x.video_id=? ORDER BY x.number DESC', [v.id]).map(versionOut);
    const approvals = db.all(`SELECT a.*, e.name actor_name, x.number version_number FROM media_approvals a LEFT JOIN employees e ON e.id=a.actor_id
      LEFT JOIN media_versions x ON x.id=a.version_id WHERE a.video_id=? ORDER BY a.created_at DESC`, [v.id])
      .map(a => ({ id: a.id, versionId: a.version_id, versionNumber: a.version_number, decision: a.decision, note: a.note, actorName: a.actor_name, createdAt: a.created_at }));
    const tasks = db.all(`SELECT DISTINCT t.id, t.title, t.status, e.name assignee_name FROM tasks t LEFT JOIN employees e ON e.id=t.assignee_id
      WHERE t.id IN (SELECT task_id FROM media_comments WHERE video_id=? AND task_id IS NOT NULL) OR t.id=?`, [v.id, v.task_id ?? ''])
      .map(t => ({ id: t.id, title: t.title, status: t.status, assigneeName: t.assignee_name ?? null }));
    res.json({ ...videoOut(v), versions, approvals, tasks, canSeeSources: has(res, 'videos:view_sources') });
  });

  r.post('/videos', need('videos:upload'), (req, res) => {
    const b = videoBody.parse(req.body);
    checkRefs(b);
    requireStatusPerm(b.status, res);
    const vid = newId();
    db.tx(() => {
      db.run(`INSERT INTO media_videos(id,title,description,customer,project_id,task_id,category_id,status,language,visibility,responsible_id,created_by_id,notes,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [
        vid, b.title, b.description ?? null, b.customer || null, b.projectId ?? null, b.taskId ?? null, b.categoryId ?? null, b.status ?? 'DRAFT',
        b.language ?? 'he', b.visibility ?? 'TEAM', b.responsibleId ?? null, me(res).id, b.notes ?? null, now(), now(),
      ]);
      if (b.tags) setTags(vid, b.tags);
    });
    audit(me(res).id, 'video', vid, 'create', undefined, { title: b.title, projectId: b.projectId ?? null });
    m.emitVideo(vid);
    res.status(201).json(videoOut(db.get(`${VIDEO_SELECT} WHERE v.id=?`, [vid])!));
  });
  r.patch('/videos/:id', need('videos:edit'), (req, res) => {
    const v = visibleVideo(String(req.params.id), res);
    const b = videoBody.partial().parse(req.body);
    checkRefs(b);
    requireStatusPerm(b.status, res);
    const pick = <K extends keyof typeof b>(k: K, col: string) => (b[k] === undefined ? v[col] : b[k]);
    db.tx(() => {
      db.run(`UPDATE media_videos SET title=?,description=?,customer=?,project_id=?,task_id=?,category_id=?,status=?,language=?,visibility=?,
        responsible_id=?,notes=?,updated_at=? WHERE id=?`, [
        pick('title', 'title'), pick('description', 'description'), b.customer === undefined ? v.customer : b.customer || null, pick('projectId', 'project_id'),
        pick('taskId', 'task_id'), pick('categoryId', 'category_id'), pick('status', 'status'), pick('language', 'language'), pick('visibility', 'visibility'),
        pick('responsibleId', 'responsible_id'), pick('notes', 'notes'), now(), v.id,
      ]);
      if (b.tags) setTags(v.id, b.tags);
    });
    const { notes: _n, ...logged } = b;
    audit(me(res).id, 'video', v.id, b.status && b.status !== v.status ? 'status' : 'update',
      { status: v.status, title: v.title, projectId: v.project_id }, { ...logged, notesChanged: b.notes !== undefined });
    m.emitVideo(v.id);
    res.json(videoOut(db.get(`${VIDEO_SELECT} WHERE v.id=?`, [v.id])!));
  });

  // ---------- מחיקה רכה וסל מחזור ----------
  r.delete('/videos/:id', need('videos:delete'), (req, res) => {
    const v = visibleVideo(String(req.params.id), res);
    db.tx(() => {
      db.run('UPDATE media_videos SET deleted_at=?, deleted_by_id=? WHERE id=?', [now(), me(res).id, v.id]);
      // קישורי שיתוף של סרטון שנמחק מבוטלים מיד
      db.run('UPDATE media_share_links SET revoked_at=?, revoked_by_id=? WHERE video_id=? AND revoked_at IS NULL', [now(), me(res).id, v.id]);
    });
    audit(me(res).id, 'video', v.id, 'delete', { title: v.title });
    m.emitVideo(v.id);
    res.json({ ok: true, retentionDays: cfg.trashRetentionDays });
  });
  r.post('/videos/:id/restore', need('videos:delete'), (req, res) => {
    const v = visibleVideo(String(req.params.id), res, { deleted: true });
    if (!v.deleted_at) throw new HttpError(409, 'הסרטון אינו בסל המחזור.');
    db.run('UPDATE media_videos SET deleted_at=NULL, deleted_by_id=NULL, updated_at=? WHERE id=?', [now(), v.id]);
    audit(me(res).id, 'video', v.id, 'restore', undefined, { title: v.title });
    m.emitVideo(v.id);
    res.json(videoOut(db.get(`${VIDEO_SELECT} WHERE v.id=?`, [v.id])!));
  });
  r.delete('/videos/:id/purge', need('videos:manage'), (req, res) => {
    const v = visibleVideo(String(req.params.id), res, { deleted: true });
    if (!v.deleted_at) throw new HttpError(409, 'אפשר למחוק לצמיתות רק סרטון שנמצא בסל המחזור.');
    const n = purgeVideo(v.id);
    audit(me(res).id, 'video', v.id, 'purge', { title: v.title, files: n });
    res.json({ ok: true, files: n });
  });

  // ---------- העלאה ב-chunks (רציפה, ניתנת לחידוש) ----------
  const uploadStart = z.object({
    fileName: z.string().min(1).max(255), size: z.number().int().min(1),
    purpose: z.enum(['VERSION', 'NEW_VIDEO', 'ASSET']),
    videoId: id.optional(), versionId: id.nullable().optional(),
    label: z.string().trim().max(80).nullable().optional(), description: z.string().max(2000).nullable().optional(),
    video: videoBody.optional(),
    kind: z.enum(Object.keys(ASSET_KINDS) as [AssetKind, ...AssetKind[]]).optional(), lang: z.string().max(10).nullable().optional(),
    note: z.string().max(500).nullable().optional(),
  });
  r.post('/uploads', async (req, res) => {
    const b = uploadStart.parse(req.body);
    const ext = safeExt(b.fileName);
    const target: Record<string, unknown> = { label: b.label ?? null, description: b.description ?? null };
    if (b.purpose === 'ASSET') {
      if (!b.videoId || !b.kind) throw new HttpError(400, 'חסר סרטון או סוג קובץ.');
      const v = visibleVideo(b.videoId, res);
      if (!has(res, b.kind === 'SUBTITLE' ? 'videos:edit' : 'videos:manage_sources')) throw new HttpError(403, 'אין לך הרשאה להוסיף קבצים מסוג זה.');
      if (!(ASSET_KINDS[b.kind] as readonly string[]).includes(ext)) throw new HttpError(415, `סוג הקובץ אינו מותר. מותר: ${ASSET_KINDS[b.kind].join(', ')}`);
      const max = b.kind === 'SUBTITLE' ? SUBTITLE_MAX : cfg.maxAssetBytes;
      if (b.size > max) throw new HttpError(413, `הקובץ גדול מדי (מקסימום ${Math.round(max / 1048576)}MB).`);
      if (b.versionId && !db.get('SELECT 1 x FROM media_versions WHERE id=? AND video_id=?', [b.versionId, v.id])) throw new HttpError(400, 'הגרסה לא נמצאה.');
      Object.assign(target, { videoId: v.id, versionId: b.versionId ?? null, kind: b.kind, lang: b.lang ?? null, note: b.note ?? null });
    } else {
      if (!VIDEO_EXTS[ext]) throw new HttpError(415, `פורמט הווידאו אינו נתמך. פורמטים מותרים: ${Object.keys(VIDEO_EXTS).join(', ')}`);
      if (b.size > cfg.maxFileBytes) throw new HttpError(413, `הקובץ גדול מהמותר (${Math.round(cfg.maxFileBytes / 1073741824 * 10) / 10}GB).`);
      if (b.purpose === 'VERSION') {
        if (!has(res, 'videos:upload')) throw new HttpError(403, 'אין לך הרשאה להעלות סרטונים.');
        if (!b.videoId) throw new HttpError(400, 'חסר סרטון יעד.');
        const v = visibleVideo(b.videoId, res);
        Object.assign(target, { videoId: v.id });
      } else {
        if (!has(res, 'videos:upload')) throw new HttpError(403, 'אין לך הרשאה להעלות סרטונים.');
        if (!b.video) throw new HttpError(400, 'חסרים פרטי הסרטון.');
        checkRefs(b.video);
        requireStatusPerm(b.video.status, res);
        Object.assign(target, { video: b.video });
      }
    }
    await checkCapacity(b.size);
    const uid = newId();
    db.run('INSERT INTO media_uploads(id,user_id,original_name,ext,size,received,purpose,target,state,created_at,updated_at) VALUES(?,?,?,?,?,0,?,?,?,?,?)', [
      uid, me(res).id, cleanDisplayName(b.fileName), ext, b.size, b.purpose, JSON.stringify(target), 'OPEN', now(), now(),
    ]);
    res.status(201).json({ id: uid, received: 0, chunkBytes: cfg.chunkBytes, size: b.size });
  });
  const ownUpload = (uploadId: string, res: Response) => {
    const u = db.get('SELECT * FROM media_uploads WHERE id=?', [uploadId]);
    if (!u || u.user_id !== me(res).id) throw new HttpError(404, 'ההעלאה לא נמצאה.');
    return u;
  };
  r.get('/uploads/:id', (req, res) => {
    const u = ownUpload(String(req.params.id), res);
    res.json({ id: u.id, received: u.received, size: u.size, state: u.state, chunkBytes: cfg.chunkBytes });
  });
  const writing = new Set<string>();
  r.put('/uploads/:id', async (req, res) => {
    const u = ownUpload(String(req.params.id), res);
    if (u.state !== 'OPEN') throw new HttpError(409, 'ההעלאה כבר הסתיימה או בוטלה.');
    const offset = Number(req.query.offset);
    if (!Number.isInteger(offset) || offset !== u.received) throw new HttpError(409, 'מיקום ה-chunk לא תואם. יש לחדש מהמיקום שנשמר.', { received: u.received });
    const len = Number(req.headers['content-length']);
    if (!Number.isInteger(len) || len <= 0 || len > cfg.chunkBytes || offset + len > u.size) throw new HttpError(400, 'גודל ה-chunk אינו תקין.');
    if (writing.has(u.id)) throw new HttpError(409, 'chunk אחר של אותה העלאה עדיין נכתב.');
    writing.add(u.id);
    const tmp = store.tempFile(u.id);
    let written = 0;
    try {
      const limit = new Transform({
        transform(chunk: Buffer, _enc, cb) { written += chunk.length; written > len ? cb(new HttpError(400, 'נשלחו יותר נתונים מהמוצהר.')) : cb(null, chunk); },
      });
      // כתיבה בזרימה ישירות לדיסק, בלי להחזיק את הקובץ בזיכרון
      await pipeline(req, limit, fs.createWriteStream(tmp, { flags: offset === 0 ? 'w' : 'r+', start: offset, mode: 0o640 }));
      if (written !== len) throw new HttpError(400, 'ה-chunk לא התקבל במלואו.');
      db.run('UPDATE media_uploads SET received=?, updated_at=? WHERE id=?', [offset + len, now(), u.id]);
      res.json({ received: offset + len, size: u.size });
    } finally { writing.delete(u.id); }
  });
  r.delete('/uploads/:id', (req, res) => {
    const u = ownUpload(String(req.params.id), res);
    if (u.state === 'DONE') throw new HttpError(409, 'ההעלאה כבר הושלמה.');
    db.run(`UPDATE media_uploads SET state='CANCELLED', updated_at=? WHERE id=?`, [now(), u.id]);
    store.remove(store.tempFile(u.id));
    res.json({ ok: true });
  });
  r.post('/uploads/:id/complete', async (req, res) => {
    const u = ownUpload(String(req.params.id), res);
    const { force } = z.object({ force: z.boolean().default(false) }).parse(req.body ?? {});
    if (!['OPEN', 'DUPLICATE'].includes(u.state)) throw new HttpError(409, 'ההעלאה כבר הסתיימה או בוטלה.');
    if (u.received !== u.size) throw new HttpError(409, 'הקובץ עדיין לא הועלה במלואו.', { received: u.received });
    const tmp = store.tempFile(u.id);
    if (!fs.existsSync(tmp)) throw new HttpError(410, 'הקובץ הזמני לא נמצא. יש להעלות שוב.');
    await fs.promises.truncate(tmp, u.size);
    const target = JSON.parse(u.target);
    const fail = (status: number, msg: string) => {
      store.remove(tmp);
      db.run(`UPDATE media_uploads SET state='REJECTED', updated_at=? WHERE id=?`, [now(), u.id]);
      return new HttpError(status, msg);
    };
    const head = await readHead(tmp, 8192);
    const sha = await sha256File(tmp);

    if (u.purpose === 'ASSET') {
      const kind = target.kind as AssetKind;
      if (!checkAssetContent(kind, u.ext, head)) throw fail(415, 'תוכן הקובץ אינו תואם לסוג שלו.');
      const v = visibleVideo(target.videoId, res);
      const aid = newId();
      const fileName = `${aid}.${u.ext}`;
      fs.renameSync(tmp, store.assetFile(kind, fileName));
      db.tx(() => {
        db.run(`INSERT INTO media_assets(id,video_id,version_id,kind,file_name,original_name,ext,size,sha256,lang,note,uploaded_by_id,created_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, [aid, v.id, target.versionId, kind, fileName, u.original_name, u.ext, u.size, sha, target.lang, target.note, me(res).id, now()]);
        db.run(`UPDATE media_uploads SET state='DONE', updated_at=? WHERE id=?`, [now(), u.id]);
      });
      audit(me(res).id, 'video_asset', aid, 'upload', undefined, { videoId: v.id, kind, name: u.original_name, size: u.size });
      m.emitVideo(v.id);
      return void res.status(201).json({ assetId: aid, videoId: v.id });
    }

    // וידאו: בודקים שהתוכן באמת וידאו ושהוא מתאים לסיומת
    const container = sniffVideo(head);
    if (!container || !VIDEO_EXTS[u.ext]?.includes(container)) throw fail(415, 'תוכן הקובץ אינו קובץ וידאו נתמך (הבדיקה נעשית לפי התוכן, לא לפי השם).');
    if (!force) {
      const dup = db.get(`SELECT v.id, v.title, x.number FROM media_versions x JOIN media_videos v ON v.id=x.video_id WHERE x.sha256=? AND v.deleted_at IS NULL LIMIT 1`, [sha]);
      if (dup) {
        db.run(`UPDATE media_uploads SET state='DUPLICATE', updated_at=? WHERE id=?`, [now(), u.id]);
        throw new HttpError(409, `הקובץ הזה כבר קיים בספרייה: "${dup.title}" גרסה V${dup.number}.`, { duplicate: { videoId: dup.id, title: dup.title, number: dup.number } });
      }
    }
    const disk = await store.diskFree();
    if (disk && disk.free < cfg.minFreeBytes) throw fail(507, 'אין מספיק מקום פנוי בדיסק השרת.');

    let videoId: string;
    if (u.purpose === 'NEW_VIDEO') videoId = newId();
    else videoId = visibleVideo(target.videoId, res).id;
    const verId = newId();
    const fileName = `${verId}.${CONTAINER_EXT[container]}`;
    fs.renameSync(tmp, store.videoFile(fileName));
    try {
      db.tx(() => {
        if (u.purpose === 'NEW_VIDEO') {
          const b = target.video;
          db.run(`INSERT INTO media_videos(id,title,description,customer,project_id,task_id,category_id,status,language,visibility,responsible_id,created_by_id,notes,created_at,updated_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [
            videoId, b.title, b.description ?? null, b.customer || null, b.projectId ?? null, b.taskId ?? null, b.categoryId ?? null, b.status ?? 'DRAFT',
            b.language ?? 'he', b.visibility ?? 'TEAM', b.responsibleId ?? null, me(res).id, b.notes ?? null, now(), now(),
          ]);
          if (b.tags) setTags(videoId, b.tags);
        }
        const number = (db.get('SELECT COALESCE(MAX(number),0)+1 n FROM media_versions WHERE video_id=?', [videoId])!.n as number);
        db.run(`INSERT INTO media_versions(id,video_id,number,label,description,file_name,original_name,container,size,sha256,processing,uploaded_by_id,created_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, [verId, videoId, number, target.label, target.description, fileName, u.original_name, container, u.size, sha, 'PENDING', me(res).id, now()]);
        // גרסה חדשה הופכת לנוכחית. גרסאות קודמות נשמרות כמו שהן ואף פעם לא נדרסות.
        db.run('UPDATE media_videos SET current_version_id=?, updated_at=? WHERE id=?', [verId, now(), videoId]);
        db.run(`UPDATE media_uploads SET state='DONE', updated_at=? WHERE id=?`, [now(), u.id]);
      });
    } catch (e) {
      store.remove(store.videoFile(fileName)); // בלי רשומה לא משאירים קובץ יתום
      throw e;
    }
    audit(me(res).id, 'video_version', verId, 'upload', undefined, { videoId, name: u.original_name, size: u.size, container, duplicate: force || undefined });
    jobs.enqueue('PROBE', verId);
    m.emitVideo(videoId);
    res.status(201).json({ videoId, versionId: verId });
  });

  // ---------- גרסאות ----------
  r.patch('/versions/:id', need('videos:edit'), (req, res) => {
    const { x, v } = visibleVersion(String(req.params.id), res);
    const b = z.object({ label: z.string().trim().max(80).nullable().optional(), description: z.string().max(2000).nullable().optional() }).parse(req.body);
    db.run('UPDATE media_versions SET label=?, description=? WHERE id=?', [b.label === undefined ? x.label : b.label, b.description === undefined ? x.description : b.description, x.id]);
    touch(v.id);
    audit(me(res).id, 'video_version', x.id, 'update', { label: x.label }, b);
    res.json(versionOut(db.get('SELECT * FROM media_versions WHERE id=?', [x.id])!));
  });
  r.post('/versions/:id/current', need('videos:edit'), (req, res) => {
    const { x, v } = visibleVersion(String(req.params.id), res);
    db.run('UPDATE media_videos SET current_version_id=?, updated_at=? WHERE id=?', [x.id, now(), v.id]);
    audit(me(res).id, 'video', v.id, 'restore-version', { versionId: v.current_version_id }, { versionId: x.id, number: x.number });
    m.emitVideo(v.id);
    res.json({ ok: true });
  });
  r.post('/versions/:id/final', need('videos:approve'), (req, res) => {
    const { x, v } = visibleVersion(String(req.params.id), res);
    if (x.processing === 'FAILED') throw new HttpError(409, 'אי אפשר לסמן כסופית גרסה שהעיבוד שלה נכשל.');
    db.tx(() => {
      db.run('UPDATE media_versions SET is_final=0 WHERE video_id=?', [v.id]);
      db.run(`UPDATE media_versions SET is_final=1, approval='APPROVED' WHERE id=?`, [x.id]);
      db.run(`UPDATE media_videos SET current_version_id=?, status='FINAL', updated_at=? WHERE id=?`, [x.id, now(), v.id]);
      db.run('INSERT INTO media_approvals(id,video_id,version_id,decision,note,actor_id,created_at) VALUES(?,?,?,?,?,?,?)', [newId(), v.id, x.id, 'FINAL', null, me(res).id, now()]);
    });
    audit(me(res).id, 'video_version', x.id, 'final', { status: v.status }, { status: 'FINAL', number: x.number });
    m.emitVideo(v.id);
    res.json({ ok: true });
  });
  r.post('/versions/:id/decision', need('videos:approve'), (req, res) => {
    const { x, v } = visibleVersion(String(req.params.id), res);
    const b = z.object({ decision: z.enum(['APPROVED', 'REJECTED', 'CHANGES_REQUESTED']), note: z.string().trim().max(2000).nullable().optional() }).parse(req.body);
    if ((b.decision !== 'APPROVED') && !b.note) throw new HttpError(400, 'בדחייה או בבקשת תיקונים יש לפרט מה לתקן.');
    const status = b.decision === 'APPROVED' ? 'APPROVED' : 'CHANGES_REQUIRED';
    db.tx(() => {
      db.run('UPDATE media_versions SET approval=? WHERE id=?', [b.decision, x.id]);
      if (v.current_version_id === x.id) db.run('UPDATE media_videos SET status=?, updated_at=? WHERE id=?', [status, now(), v.id]);
      db.run('INSERT INTO media_approvals(id,video_id,version_id,decision,note,actor_id,created_at) VALUES(?,?,?,?,?,?,?)', [newId(), v.id, x.id, b.decision, b.note ?? null, me(res).id, now()]);
    });
    audit(me(res).id, 'video_version', x.id, `decision-${b.decision.toLowerCase()}`, { approval: x.approval }, { approval: b.decision });
    m.emitVideo(v.id);
    res.json({ ok: true });
  });
  r.post('/versions/:id/transcode', need('videos:edit', 'videos:upload'), async (req, res) => {
    const { x, v } = visibleVersion(String(req.params.id), res);
    if (!cfg.transcodeEnabled) throw new HttpError(503, 'המרת וידאו כבויה בשרת זה (MEDIA_TRANSCODE_ENABLED). אפשר להמיר במחשב מקומי ולהעלות כגרסה חדשה.');
    await checkCapacity(x.size);
    const nid = newId();
    db.tx(() => {
      const number = (db.get('SELECT COALESCE(MAX(number),0)+1 n FROM media_versions WHERE video_id=?', [v.id])!.n as number);
      db.run(`INSERT INTO media_versions(id,video_id,number,label,description,file_name,original_name,container,size,sha256,processing,uploaded_by_id,created_at,derived_from_id)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [nid, v.id, number, `המרה ל-MP4 של V${x.number}`, null, `${nid}.mp4`, x.original_name.replace(/\.[^.]+$/, '') + '.mp4',
        'mp4', 0, 'pending', 'PENDING', me(res).id, now(), x.id]);
    });
    jobs.enqueue('TRANSCODE', x.id, { newVersionId: nid });
    audit(me(res).id, 'video_version', nid, 'transcode', undefined, { from: x.id });
    res.status(202).json({ versionId: nid });
  });

  // ---------- ניגון והורדה (HTTP Range) ----------
  const sendMedia = (res: Response, next: NextFunction, file: string, type: string, disposition: string) => {
    const dir = path.dirname(file), name = path.basename(file);
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Disposition', disposition);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=0, must-revalidate');
    // sendFile (send) מטפל ב-Range, If-Range ו-206 בזרימה מהדיסק
    res.sendFile(name, { root: dir, dotfiles: 'deny', acceptRanges: true, cacheControl: false, lastModified: true }, err => {
      if (err && !res.headersSent) next(new HttpError(404, 'הקובץ לא נמצא בשרת.'));
    });
  };
  const playType = (x: Row) => (x.container === 'mov' && x.playable ? 'video/mp4' : VIDEO_MIME[x.container as VideoContainer] ?? 'application/octet-stream');
  r.get('/versions/:id/stream', (req, res, next) => {
    const { x } = visibleVersion(String(req.params.id), res);
    if (x.processing === 'PENDING' && x.size === 0) throw new HttpError(409, 'הגרסה עדיין בעיבוד.');
    sendMedia(res, next, store.videoFile(x.file_name), playType(x), contentDisposition('inline', x.original_name));
  });
  r.get('/versions/:id/download', need('videos:download'), (req, res, next) => {
    const { x, v } = visibleVersion(String(req.params.id), res);
    audit(me(res).id, 'video_version', x.id, 'download', undefined, { videoId: v.id });
    sendMedia(res, next, store.videoFile(x.file_name), 'application/octet-stream', contentDisposition('attachment', x.original_name));
  });
  r.get('/versions/:id/thumbnail', (req, res, next) => {
    const { x } = visibleVersion(String(req.params.id), res);
    if (!x.thumb_file) throw new HttpError(404, 'אין תמונה ממוזערת.');
    sendMedia(res, next, store.thumbFile(x.thumb_file), 'image/jpeg', 'inline');
  });
  r.get('/videos/:id/thumbnail', (req, res, next) => {
    const v = visibleVideo(String(req.params.id), res, { deleted: true });
    const f = v.custom_thumb || v.cv_thumb;
    if (!f) throw new HttpError(404, 'אין תמונה ממוזערת.');
    const type = f.endsWith('.png') ? 'image/png' : f.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
    sendMedia(res, next, store.thumbFile(f), type, 'inline');
  });
  r.post('/versions/:id/thumbnail', need('videos:edit'), (req, res) => {
    const { x, v } = visibleVersion(String(req.params.id), res);
    const { atSec } = z.object({ atSec: z.number().min(0).max(86400) }).parse(req.body);
    if (x.duration_sec && atSec > x.duration_sec) throw new HttpError(400, 'הזמן שנבחר אחרי סוף הסרטון.');
    jobs.enqueue('THUMBNAIL', x.id, { atSec });
    // בחירת פריים מהסרטון מחליפה תמונה מותאמת שהועלתה
    if (v.custom_thumb && v.current_version_id === x.id) {
      store.remove(store.thumbFile(v.custom_thumb));
      db.run('UPDATE media_videos SET custom_thumb=NULL WHERE id=?', [v.id]);
    }
    audit(me(res).id, 'video_version', x.id, 'thumbnail', undefined, { atSec });
    res.status(202).json({ ok: true });
  });
  r.post('/videos/:id/thumbnail-upload', need('videos:edit'), express.raw({ type: () => true, limit: THUMB_MAX }), (req, res) => {
    const v = visibleVideo(String(req.params.id), res);
    const buf = req.body as Buffer;
    if (!Buffer.isBuffer(buf) || !buf.length) throw new HttpError(400, 'לא התקבלה תמונה.');
    const kind = sniffImage(buf);
    if (!kind) throw new HttpError(415, 'התמונה חייבת להיות JPG, PNG או WEBP.');
    const name = `custom-${v.id}-${Date.now().toString(36)}.${kind}`;
    fs.writeFileSync(store.thumbFile(name), buf, { mode: 0o640 });
    if (v.custom_thumb) store.remove(store.thumbFile(v.custom_thumb));
    db.run('UPDATE media_videos SET custom_thumb=?, updated_at=? WHERE id=?', [name, now(), v.id]);
    audit(me(res).id, 'video', v.id, 'custom-thumbnail', undefined, { size: buf.length });
    m.emitVideo(v.id);
    res.json({ ok: true });
  });
  r.delete('/videos/:id/custom-thumbnail', need('videos:edit'), (req, res) => {
    const v = visibleVideo(String(req.params.id), res);
    if (v.custom_thumb) store.remove(store.thumbFile(v.custom_thumb));
    db.run('UPDATE media_videos SET custom_thumb=NULL, updated_at=? WHERE id=?', [now(), v.id]);
    m.emitVideo(v.id);
    res.json({ ok: true });
  });

  // ---------- הערות עם חותמת זמן, תגובות ובקשות תיקון ----------
  const commentOut = (c: Row) => ({
    id: c.id, videoId: c.video_id, versionId: c.version_id ?? null, versionNumber: c.version_number ?? null, parentId: c.parent_id ?? null,
    authorId: c.author_id, authorName: c.author_name, body: c.deleted_at ? '' : c.body, timecodeSec: c.timecode_sec ?? null,
    mentions: c.mentions ? JSON.parse(c.mentions) : [], kind: c.kind, resolvedAt: c.resolved_at ?? null, resolvedByName: c.resolver_name ?? null,
    taskId: c.task_id ?? null, taskStatus: c.task_status ?? null, createdAt: c.created_at, deleted: !!c.deleted_at,
  });
  const COMMENT_SELECT = `SELECT c.*, a.name author_name, rz.name resolver_name, x.number version_number, t.status task_status FROM media_comments c
    LEFT JOIN employees a ON a.id=c.author_id LEFT JOIN employees rz ON rz.id=c.resolved_by_id LEFT JOIN media_versions x ON x.id=c.version_id
    LEFT JOIN tasks t ON t.id=c.task_id`;
  r.get('/videos/:id/comments', (req, res) => {
    const v = visibleVideo(String(req.params.id), res);
    res.json(db.all(`${COMMENT_SELECT} WHERE c.video_id=? ORDER BY COALESCE(c.timecode_sec, 1e12), c.created_at, c.rowid`, [v.id]).map(commentOut));
  });
  const commentLimiter = rateLimit({
    windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false, keyGenerator: (_req, res) => (res as Response).locals.user.id,
    message: { error: 'יותר מדי הערות בדקה האחרונה. נסו שוב בעוד רגע.' },
  });
  r.post('/videos/:id/comments', commentLimiter, (req, res) => {
    const v = visibleVideo(String(req.params.id), res);
    const b = z.object({
      body: z.string().trim().min(1, 'ההערה ריקה').max(4000, 'הערה עד 4000 תווים'), versionId: id.nullable().optional(), parentId: id.nullable().optional(),
      timecodeSec: z.number().min(0).max(86400).nullable().optional(), mentions: z.array(id).max(20).default([]),
      kind: z.enum(['COMMENT', 'CHANGE_REQUEST']).default('COMMENT'),
    }).parse(req.body);
    if (b.versionId && !db.get('SELECT 1 x FROM media_versions WHERE id=? AND video_id=?', [b.versionId, v.id])) throw new HttpError(400, 'הגרסה לא נמצאה.');
    if (b.parentId && !db.get('SELECT 1 x FROM media_comments WHERE id=? AND video_id=? AND parent_id IS NULL', [b.parentId, v.id])) throw new HttpError(400, 'ההערה המקורית לא נמצאה.');
    const mentions = b.mentions.filter(uid => uid !== me(res).id && db.get('SELECT 1 x FROM employees WHERE id=? AND active=1', [uid]));
    const cid = newId();
    db.run('INSERT INTO media_comments(id,video_id,version_id,parent_id,author_id,body,timecode_sec,mentions,kind,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)', [
      cid, v.id, b.versionId ?? v.current_version_id ?? null, b.parentId ?? null, me(res).id, b.body, b.parentId ? null : b.timecodeSec ?? null,
      mentions.length ? JSON.stringify(mentions) : null, b.kind, now(),
    ]);
    const out = commentOut(db.get(`${COMMENT_SELECT} WHERE c.id=?`, [cid])!);
    for (const uid of mentions) m.io()?.to(`user:${uid}`).emit('video:mention', { videoId: v.id, videoTitle: v.title, authorName: me(res).name, body: b.body.slice(0, 200), commentId: cid });
    m.io()?.to('all').emit('video:comment', { videoId: v.id });
    res.status(201).json(out);
  });
  const ownedComment = (cid: string, res: Response) => {
    const c = db.get('SELECT * FROM media_comments WHERE id=?', [cid]);
    if (!c) throw new HttpError(404, 'ההערה לא נמצאה.');
    const v = visibleVideo(c.video_id, res);
    return { c, v };
  };
  r.patch('/comments/:id', (req, res) => {
    const { c } = ownedComment(String(req.params.id), res);
    const b = z.object({ resolved: z.boolean().optional(), body: z.string().trim().min(1).max(4000).optional() }).parse(req.body);
    if (b.body !== undefined) {
      if (c.author_id !== me(res).id) throw new HttpError(403, 'אפשר לערוך רק הערה שכתבת.');
      db.run('UPDATE media_comments SET body=? WHERE id=?', [b.body, c.id]);
    }
    if (b.resolved !== undefined) {
      if (c.author_id !== me(res).id && !has(res, 'videos:edit')) throw new HttpError(403, 'אין לך הרשאה לסמן הערה כטופלה.');
      db.run('UPDATE media_comments SET resolved_at=?, resolved_by_id=? WHERE id=?', [b.resolved ? now() : null, b.resolved ? me(res).id : null, c.id]);
    }
    m.io()?.to('all').emit('video:comment', { videoId: c.video_id });
    res.json(commentOut(db.get(`${COMMENT_SELECT} WHERE c.id=?`, [c.id])!));
  });
  r.delete('/comments/:id', (req, res) => {
    const { c } = ownedComment(String(req.params.id), res);
    if (c.author_id !== me(res).id && me(res).role !== 'MANAGER') throw new HttpError(403, 'אפשר למחוק רק הערה שכתבת.');
    db.run('UPDATE media_comments SET deleted_at=? WHERE id=?', [now(), c.id]);
    audit(me(res).id, 'video_comment', c.id, 'delete', { videoId: c.video_id });
    res.json({ ok: true });
  });
  const fmtTc = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  /** יצירת משימת תיקון במודול המשימות הקיים, מקושרת להערה ולפרויקט של הסרטון */
  r.post('/comments/:id/task', need('videos:edit'), (req, res) => {
    const { c, v } = ownedComment(String(req.params.id), res);
    if (c.task_id) throw new HttpError(409, 'כבר נוצרה משימה להערה הזו.');
    const b = z.object({ assigneeId: id.nullable().optional(), dueDate: isoDate.nullable().optional(), priority: z.number().int().min(1).max(3).default(2) }).parse(req.body ?? {});
    // אותו כלל כמו במשימות: עובד יכול לשייך לעצמו או לפתוח לכולם; מנהל לכל עובד
    let assignee = b.assigneeId ?? null;
    if (assignee && me(res).role !== 'MANAGER' && assignee !== me(res).id) throw new HttpError(403, 'רק מנהל יכול לשייך משימה לעובד אחר.');
    if (assignee && !db.get('SELECT 1 x FROM employees WHERE id=? AND active=1', [assignee])) throw new HttpError(400, 'העובד לא נמצא.');
    const ver = c.version_id ? db.get('SELECT number FROM media_versions WHERE id=?', [c.version_id]) : null;
    const tc = c.timecode_sec !== null && c.timecode_sec !== undefined ? ` @ ${fmtTc(c.timecode_sec)}` : '';
    const title = `תיקון בסרטון "${v.title}"${tc}`.slice(0, 200);
    const description = `${c.body}\n\n— מתוך הערה בספריית הסרטונים${ver ? ` (גרסה V${ver.number})` : ''}.`.slice(0, 2000);
    const tid = newId();
    db.tx(() => {
      db.run('INSERT INTO tasks(id,title,description,status,priority,due_date,assignee_id,created_by_id,created_at,claimed_at,project_id,seq) VALUES(?,?,?,?,?,?,?,?,?,?,?,(SELECT COALESCE(MAX(seq),0)+1 FROM tasks))', [
        tid, title, description, 'TODO', b.priority, b.dueDate ?? null, assignee, me(res).id, now(), assignee ? now() : null, v.project_id ?? null,
      ]);
      db.run(`UPDATE media_comments SET task_id=?, kind='CHANGE_REQUEST' WHERE id=?`, [tid, c.id]);
    });
    audit(me(res).id, 'task', tid, 'create-from-video', undefined, { videoId: v.id, commentId: c.id, assigneeId: assignee });
    if (assignee) m.io()?.to(`user:${assignee}`).emit('task:pinned', { id: tid, title, open: false });
    res.status(201).json({ taskId: tid, title });
  });

  // ---------- פרומפטים וחומרי מקור ----------
  const promptOut = (p: Row, body?: string) => ({
    id: p.id, videoId: p.video_id, versionId: p.version_id ?? null, kind: p.kind, title: p.title, language: p.language ?? null, rev: p.current_rev,
    createdByName: p.creator_name ?? null, updatedAt: p.updated_at, createdAt: p.created_at, body: body ?? p.body ?? '',
  });
  const checkSecrets = (text: string, redact: boolean) => {
    const found = findSecrets(text);
    if (!found.length) return { text, redactions: 0 };
    if (!redact) throw new HttpError(422, 'נראה שהטקסט מכיל מפתח, טוקן או סיסמה. יש להסיר אותם, או לבחור "החלפה אוטומטית ב-[REDACTED]".', { secrets: found });
    const r2 = redactSecrets(text);
    return { text: r2.text, redactions: r2.count };
  };
  r.get('/videos/:id/prompts', need('videos:view_sources'), (req, res) => {
    const v = visibleVideo(String(req.params.id), res);
    res.json(db.all(`SELECT p.*, e.name creator_name, pv.body FROM media_prompts p LEFT JOIN employees e ON e.id=p.created_by_id
      LEFT JOIN media_prompt_versions pv ON pv.prompt_id=p.id AND pv.rev=p.current_rev WHERE p.video_id=? AND p.deleted_at IS NULL ORDER BY p.created_at`, [v.id]).map(p => promptOut(p)));
  });
  const promptBody = z.object({
    kind: z.enum(PROMPT_KINDS), title: z.string().trim().min(1, 'חסרה כותרת').max(120), body: z.string().max(500_000, 'הטקסט ארוך מדי (עד 500,000 תווים)'),
    versionId: id.nullable().optional(), language: z.string().max(20).nullable().optional(), note: z.string().max(300).nullable().optional(), redact: z.boolean().default(false),
  });
  r.post('/videos/:id/prompts', need('videos:manage_sources'), (req, res) => {
    const v = visibleVideo(String(req.params.id), res);
    const b = promptBody.parse(req.body);
    if (b.versionId && !db.get('SELECT 1 x FROM media_versions WHERE id=? AND video_id=?', [b.versionId, v.id])) throw new HttpError(400, 'הגרסה לא נמצאה.');
    const clean = checkSecrets(b.body, b.redact);
    const pid = newId();
    db.tx(() => {
      db.run('INSERT INTO media_prompts(id,video_id,version_id,kind,title,language,current_rev,created_by_id,created_at,updated_at) VALUES(?,?,?,?,?,?,1,?,?,?)', [
        pid, v.id, b.versionId ?? null, b.kind, b.title, b.language ?? null, me(res).id, now(), now()]);
      db.run('INSERT INTO media_prompt_versions(id,prompt_id,rev,body,note,author_id,created_at,redactions) VALUES(?,?,1,?,?,?,?,?)', [
        newId(), pid, clean.text, b.note ?? null, me(res).id, now(), clean.redactions]);
    });
    audit(me(res).id, 'video_prompt', pid, 'create', undefined, { videoId: v.id, kind: b.kind, length: clean.text.length, redactions: clean.redactions });
    res.status(201).json({ ...promptOut(db.get('SELECT * FROM media_prompts WHERE id=?', [pid])!, clean.text), redactions: clean.redactions });
  });
  const visiblePrompt = (pid: string, res: Response) => {
    const p = db.get('SELECT * FROM media_prompts WHERE id=? AND deleted_at IS NULL', [pid]);
    if (!p) throw new HttpError(404, 'המסמך לא נמצא.');
    visibleVideo(p.video_id, res);
    return p;
  };
  r.put('/prompts/:id', need('videos:manage_sources'), (req, res) => {
    const p = visiblePrompt(String(req.params.id), res);
    const b = promptBody.partial({ kind: true, title: true }).parse(req.body);
    const cur = db.get('SELECT body FROM media_prompt_versions WHERE prompt_id=? AND rev=?', [p.id, p.current_rev])!;
    const clean = checkSecrets(b.body, b.redact);
    const changed = clean.text !== cur.body;
    const rev = changed ? p.current_rev + 1 : p.current_rev;
    db.tx(() => {
      if (changed) db.run('INSERT INTO media_prompt_versions(id,prompt_id,rev,body,note,author_id,created_at,redactions) VALUES(?,?,?,?,?,?,?,?)', [
        newId(), p.id, rev, clean.text, b.note ?? null, me(res).id, now(), clean.redactions]);
      db.run('UPDATE media_prompts SET title=?, kind=?, version_id=?, language=?, current_rev=?, updated_at=? WHERE id=?', [
        b.title ?? p.title, b.kind ?? p.kind, b.versionId === undefined ? p.version_id : b.versionId, b.language === undefined ? p.language : b.language, rev, now(), p.id]);
    });
    audit(me(res).id, 'video_prompt', p.id, 'update', { rev: p.current_rev }, { rev, length: clean.text.length, redactions: clean.redactions });
    res.json({ ...promptOut(db.get('SELECT * FROM media_prompts WHERE id=?', [p.id])!, clean.text), redactions: clean.redactions });
  });
  r.get('/prompts/:id/revisions', need('videos:view_sources'), (req, res) => {
    const p = visiblePrompt(String(req.params.id), res);
    res.json(db.all(`SELECT pv.*, e.name author_name FROM media_prompt_versions pv LEFT JOIN employees e ON e.id=pv.author_id WHERE pv.prompt_id=? ORDER BY pv.rev DESC`, [p.id])
      .map(x => ({ rev: x.rev, body: x.body, note: x.note, authorName: x.author_name, createdAt: x.created_at, redactions: x.redactions })));
  });
  r.delete('/prompts/:id', need('videos:manage_sources'), (req, res) => {
    const p = visiblePrompt(String(req.params.id), res);
    db.run('UPDATE media_prompts SET deleted_at=? WHERE id=?', [now(), p.id]);
    audit(me(res).id, 'video_prompt', p.id, 'delete', { title: p.title });
    res.json({ ok: true });
  });

  // ---------- נכסים: כתוביות, אודיו, מסמכים, ארכיוני קוד ----------
  const assetOut = (a: Row) => ({
    id: a.id, videoId: a.video_id, versionId: a.version_id ?? null, versionNumber: a.version_number ?? null, kind: a.kind, originalName: a.original_name,
    ext: a.ext, size: a.size, sha256: a.sha256, lang: a.lang ?? null, note: a.note ?? null, uploadedByName: a.uploader_name ?? null, createdAt: a.created_at,
    url: `/api/media/assets/${a.id}/file`, vttUrl: a.kind === 'SUBTITLE' ? `/api/media/assets/${a.id}/vtt` : null,
  });
  r.get('/videos/:id/assets', (req, res) => {
    const v = visibleVideo(String(req.params.id), res);
    const all = db.all(`SELECT a.*, e.name uploader_name, x.number version_number FROM media_assets a LEFT JOIN employees e ON e.id=a.uploaded_by_id
      LEFT JOIN media_versions x ON x.id=a.version_id WHERE a.video_id=? AND a.deleted_at IS NULL ORDER BY a.created_at DESC`, [v.id]);
    // כתוביות גלויות לכל מי שרואה את הסרטון; שאר חומרי המקור רק למי שיש לו הרשאת מקורות
    res.json(all.filter(a => a.kind === 'SUBTITLE' || has(res, 'videos:view_sources')).map(assetOut));
  });
  const visibleAsset = (aid: string, res: Response) => {
    const a = db.get('SELECT * FROM media_assets WHERE id=? AND deleted_at IS NULL', [aid]);
    if (!a) throw new HttpError(404, 'הקובץ לא נמצא.');
    visibleVideo(a.video_id, res);
    if (a.kind !== 'SUBTITLE' && !has(res, 'videos:view_sources')) throw new HttpError(404, 'הקובץ לא נמצא.');
    return a;
  };
  r.get('/assets/:id/file', (req, res, next) => {
    const a = visibleAsset(String(req.params.id), res);
    if (a.kind !== 'SUBTITLE' && !has(res, 'videos:download') && !has(res, 'videos:manage_sources')) throw new HttpError(403, 'אין לך הרשאה להוריד קבצים.');
    audit(me(res).id, 'video_asset', a.id, 'download');
    // תמיד כ-attachment ו-octet-stream: קובץ שהועלה לעולם לא מוצג או מורץ בדפדפן
    sendMedia(res, next, store.assetFile(a.kind, a.file_name), 'application/octet-stream', contentDisposition('attachment', a.original_name));
  });
  r.get('/assets/:id/vtt', (req, res) => {
    const a = visibleAsset(String(req.params.id), res);
    if (a.kind !== 'SUBTITLE') throw new HttpError(404, 'הקובץ אינו קובץ כתוביות.');
    const text = fs.readFileSync(store.assetFile(a.kind, a.file_name), 'utf8').replace(/^﻿/, '');
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(a.ext === 'srt' ? srtToVtt(text) : text);
  });
  r.delete('/assets/:id', (req, res) => {
    const a = visibleAsset(String(req.params.id), res);
    if (!has(res, a.kind === 'SUBTITLE' ? 'videos:edit' : 'videos:manage_sources')) throw new HttpError(403, 'אין לך הרשאה למחוק קובץ זה.');
    db.run('UPDATE media_assets SET deleted_at=? WHERE id=?', [now(), a.id]);
    store.remove(store.assetFile(a.kind, a.file_name));
    db.run('DELETE FROM media_assets WHERE id=?', [a.id]);
    audit(me(res).id, 'video_asset', a.id, 'delete', { name: a.original_name, kind: a.kind });
    res.json({ ok: true });
  });

  // ---------- שיתוף חיצוני (ניהול) ----------
  const shareOut = (s: Row) => {
    const expired = !!s.expires_at && s.expires_at < now();
    const exhausted = s.max_views !== null && s.max_views !== undefined && s.views >= s.max_views;
    return {
      id: s.id, versionId: s.version_id, versionNumber: s.version_number ?? null, expiresAt: s.expires_at ?? null, hasPassword: !!s.password_hash,
      allowDownload: !!s.allow_download, allowFeedback: !!s.allow_feedback, maxViews: s.max_views ?? null, views: s.views, description: s.description ?? null,
      createdByName: s.creator_name ?? null, createdAt: s.created_at, revokedAt: s.revoked_at ?? null, lastAccessAt: s.last_access_at ?? null,
      state: s.revoked_at ? 'REVOKED' : expired ? 'EXPIRED' : exhausted ? 'EXHAUSTED' : 'ACTIVE', feedbackCount: s.feedback_count ?? 0,
    };
  };
  r.get('/videos/:id/shares', need('videos:share'), (req, res) => {
    const v = visibleVideo(String(req.params.id), res);
    res.json({
      enabled: cfg.sharingEnabled,
      links: db.all(`SELECT s.*, e.name creator_name, x.number version_number, (SELECT COUNT(*) FROM media_share_feedback f WHERE f.link_id=s.id) feedback_count
        FROM media_share_links s LEFT JOIN employees e ON e.id=s.created_by_id LEFT JOIN media_versions x ON x.id=s.version_id WHERE s.video_id=? ORDER BY s.created_at DESC`, [v.id]).map(shareOut),
    });
  });
  r.post('/versions/:id/shares', need('videos:share'), (req, res) => {
    if (!cfg.sharingEnabled) throw new HttpError(503, 'שיתוף חיצוני כבוי עד שיוגדר פרסום HTTPS מאובטח ומאושר לשרת.');
    const { x, v } = visibleVersion(String(req.params.id), res);
    if (!(x.approval === 'APPROVED' || x.is_final)) throw new HttpError(409, 'אפשר לשתף רק גרסה שאושרה או סומנה כסופית.');
    const b = z.object({
      expiresInDays: z.number().int().min(1).max(365).nullable().default(14), password: z.string().min(6, 'סיסמה של 6 תווים לפחות').max(100).nullable().optional(),
      allowDownload: z.boolean().default(false), allowFeedback: z.boolean().default(false), maxViews: z.number().int().min(1).max(100000).nullable().optional(),
      description: z.string().trim().max(2000).nullable().optional(),
    }).parse(req.body);
    const token = crypto.randomBytes(32).toString('base64url'); // 256 ביט אנטרופיה
    const sid = newId();
    const expiresAt = b.expiresInDays ? new Date(Date.now() + b.expiresInDays * 86400_000).toISOString() : null;
    db.run(`INSERT INTO media_share_links(id,video_id,version_id,token_hash,password_hash,expires_at,allow_download,allow_feedback,max_views,description,created_by_id,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, [sid, v.id, x.id, hashToken(token), b.password ? bcrypt.hashSync(b.password, 10) : null, expiresAt,
      b.allowDownload ? 1 : 0, b.allowFeedback ? 1 : 0, b.maxViews ?? null, b.description ?? null, me(res).id, now()]);
    audit(me(res).id, 'video_share', sid, 'create', undefined, { videoId: v.id, versionId: x.id, expiresAt, password: !!b.password, allowDownload: b.allowDownload });
    const pathPart = `/share/${token}`;
    // הטוקן מוחזר פעם אחת בלבד; במסד נשמר רק ה-hash שלו
    res.status(201).json({ id: sid, token, path: pathPart, url: cfg.publicBaseUrl ? cfg.publicBaseUrl + pathPart : null });
  });
  r.post('/shares/:id/revoke', need('videos:share'), (req, res) => {
    const s = db.get('SELECT * FROM media_share_links WHERE id=?', [req.params.id]);
    if (!s) throw new HttpError(404, 'הקישור לא נמצא.');
    visibleVideo(s.video_id, res);
    db.run('UPDATE media_share_links SET revoked_at=?, revoked_by_id=? WHERE id=? AND revoked_at IS NULL', [now(), me(res).id, s.id]);
    audit(me(res).id, 'video_share', s.id, 'revoke');
    res.json({ ok: true });
  });
  r.get('/shares/:id/activity', need('videos:share'), (req, res) => {
    const s = db.get('SELECT * FROM media_share_links WHERE id=?', [req.params.id]);
    if (!s) throw new HttpError(404, 'הקישור לא נמצא.');
    visibleVideo(s.video_id, res);
    res.json({
      feedback: db.all('SELECT id,name,body,timecode_sec,created_at FROM media_share_feedback WHERE link_id=? ORDER BY created_at DESC', [s.id])
        .map(f => ({ id: f.id, name: f.name, body: f.body, timecodeSec: f.timecode_sec, createdAt: f.created_at })),
      events: db.all('SELECT event, COUNT(*) n, MAX(created_at) last FROM media_access_logs WHERE link_id=? GROUP BY event', [s.id]),
    });
  });

  // ---------- בריאות ותחזוקה (מנהל) ----------
  r.get('/health', need('videos:manage'), async (_req, res) => {
    const known = new Set(db.all('SELECT file_name FROM media_versions').map(x => x.file_name as string));
    const dir = path.join(store.root, 'videos');
    const onDisk = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    const orphans = onDisk.filter(f => !known.has(f));
    const missing = db.all('SELECT x.id, x.video_id, x.file_name FROM media_versions x').filter(x => !onDisk.includes(x.file_name) && x.file_name).map(x => ({ versionId: x.id, videoId: x.video_id }));
    res.json({
      tools: await m.tools.available(), storage: await storageInfo(), orphanFiles: orphans.length, missingFiles: missing,
      jobs: db.all('SELECT state, COUNT(*) n FROM media_processing_jobs GROUP BY state'),
      failedJobs: db.all(`SELECT id, kind, version_id, error, finished_at FROM media_processing_jobs WHERE state='FAILED' ORDER BY finished_at DESC LIMIT 20`),
      openUploads: db.get(`SELECT COUNT(*) n FROM media_uploads WHERE state='OPEN'`)!.n,
      config: { root: '(מוגדר בשרת)', sharingEnabled: cfg.sharingEnabled, transcodeEnabled: cfg.transcodeEnabled, trashRetentionDays: cfg.trashRetentionDays, quota: cfg.quotaBytes, minFree: cfg.minFreeBytes, maxFile: cfg.maxFileBytes },
    });
  });

  /** מחיקה לצמיתות של סרטון מסל המחזור: כל הקבצים וכל הרשומות שלו */
  function purgeVideo(videoId: string) {
    const v = db.get('SELECT custom_thumb FROM media_videos WHERE id=?', [videoId]);
    const files: string[] = [];
    for (const x of db.all('SELECT file_name, thumb_file FROM media_versions WHERE video_id=?', [videoId])) {
      files.push(store.videoFile(x.file_name));
      if (x.thumb_file) files.push(store.thumbFile(x.thumb_file));
    }
    for (const a of db.all('SELECT kind, file_name FROM media_assets WHERE video_id=?', [videoId])) files.push(store.assetFile(a.kind, a.file_name));
    if (v?.custom_thumb) files.push(store.thumbFile(v.custom_thumb));
    db.tx(() => {
      const links = db.all('SELECT id FROM media_share_links WHERE video_id=?', [videoId]).map(l => l.id);
      for (const l of links) { db.run('DELETE FROM media_share_feedback WHERE link_id=?', [l]); db.run('DELETE FROM media_access_logs WHERE link_id=?', [l]); }
      db.run('DELETE FROM media_share_links WHERE video_id=?', [videoId]);
      db.run('DELETE FROM media_prompt_versions WHERE prompt_id IN (SELECT id FROM media_prompts WHERE video_id=?)', [videoId]);
      for (const t of ['media_prompts', 'media_assets', 'media_comments', 'media_approvals', 'media_video_tags']) db.run(`DELETE FROM ${t} WHERE video_id=?`, [videoId]);
      db.run('DELETE FROM media_processing_jobs WHERE version_id IN (SELECT id FROM media_versions WHERE video_id=?)', [videoId]);
      db.run('DELETE FROM media_versions WHERE video_id=?', [videoId]);
      db.run('DELETE FROM media_videos WHERE id=?', [videoId]);
    });
    // קודם מוחקים את הרשומות ורק אז את הקבצים: לכל היותר נשאר קובץ יתום, אף פעם לא רשומה בלי קובץ
    files.forEach(f => store.remove(f));
    return files.length;
  }

  /** תחזוקה תקופתית: העלאות שנזנחו, קבצים זמניים וסל מחזור שעבר את תקופת השמירה */
  function maintenance() {
    const cutoff = new Date(Date.now() - 48 * 3600_000).toISOString();
    for (const u of db.all(`SELECT id FROM media_uploads WHERE state IN ('OPEN','DUPLICATE') AND updated_at<?`, [cutoff])) {
      store.remove(store.tempFile(u.id));
      db.run(`UPDATE media_uploads SET state='EXPIRED', updated_at=? WHERE id=?`, [new Date().toISOString(), u.id]);
    }
    const keep = new Set(db.all(`SELECT id FROM media_uploads WHERE state IN ('OPEN','DUPLICATE')`).map(u => u.id as string));
    const tempRemoved = store.cleanTemp(24 * 3600_000, keep);
    const trashCut = new Date(Date.now() - cfg.trashRetentionDays * 86400_000).toISOString();
    const purged = db.all('SELECT id FROM media_videos WHERE deleted_at IS NOT NULL AND deleted_at<?', [trashCut]).map(v => { purgeVideo(v.id); return v.id; });
    db.run(`DELETE FROM media_uploads WHERE state IN ('DONE','CANCELLED','REJECTED','EXPIRED') AND updated_at<?`, [new Date(Date.now() - 30 * 86400_000).toISOString()]);
    return { tempRemoved, purged: purged.length };
  }

  return { router: r, maintenance, purgeVideo };
}

export const hashToken = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

export function srtToVtt(srt: string) {
  return 'WEBVTT\n\n' + srt.replace(/\r/g, '').replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2').replace(/^\d+\n(?=\d{2}:)/gm, '');
}

/** הרשאות הווידאו של המשתמש המחובר, לצירוף ל-/api/me */
export function videoPermsForMe(employee: Row) { return [...videoPermsOf(employee)]; }
