import type { DB } from '../db';

/**
 * טבלאות ספריית הסרטונים. כולן חדשות (CREATE IF NOT EXISTS), כך שהמיגרציה לא נוגעת בטבלאות הקיימות.
 * קבצי המדיה עצמם נשמרים בדיסק (MEDIA_ROOT); כאן רק מטא־נתונים ושמות קבצים שהשרת יצר.
 */
export const MEDIA_SCHEMA = `
CREATE TABLE IF NOT EXISTS media_categories(
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, sort INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS media_videos(
  id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT, customer TEXT, project_id TEXT, task_id TEXT, category_id TEXT,
  status TEXT NOT NULL DEFAULT 'DRAFT', language TEXT NOT NULL DEFAULT 'he', visibility TEXT NOT NULL DEFAULT 'TEAM',
  responsible_id TEXT, created_by_id TEXT NOT NULL, current_version_id TEXT, custom_thumb TEXT, notes TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT, deleted_by_id TEXT);
CREATE INDEX IF NOT EXISTS idx_mv_project ON media_videos(project_id);
CREATE INDEX IF NOT EXISTS idx_mv_updated ON media_videos(updated_at);
CREATE TABLE IF NOT EXISTS media_tags(id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS media_video_tags(video_id TEXT NOT NULL, tag_id TEXT NOT NULL, PRIMARY KEY(video_id, tag_id));
CREATE TABLE IF NOT EXISTS media_versions(
  id TEXT PRIMARY KEY, video_id TEXT NOT NULL, number INTEGER NOT NULL, label TEXT, description TEXT,
  file_name TEXT NOT NULL, original_name TEXT NOT NULL, container TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
  duration_sec REAL, width INTEGER, height INTEGER, video_codec TEXT, audio_codec TEXT, fps REAL, aspect TEXT, bitrate INTEGER,
  playable INTEGER, meta_json TEXT, thumb_file TEXT,
  processing TEXT NOT NULL DEFAULT 'PENDING', processing_error TEXT,
  approval TEXT NOT NULL DEFAULT 'PENDING', is_final INTEGER NOT NULL DEFAULT 0, derived_from_id TEXT,
  uploaded_by_id TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(video_id, number));
CREATE INDEX IF NOT EXISTS idx_mver_sha ON media_versions(sha256);
CREATE TABLE IF NOT EXISTS media_comments(
  id TEXT PRIMARY KEY, video_id TEXT NOT NULL, version_id TEXT, parent_id TEXT, author_id TEXT NOT NULL, body TEXT NOT NULL,
  timecode_sec REAL, mentions TEXT, kind TEXT NOT NULL DEFAULT 'COMMENT', resolved_at TEXT, resolved_by_id TEXT, task_id TEXT,
  created_at TEXT NOT NULL, deleted_at TEXT);
CREATE INDEX IF NOT EXISTS idx_mc_video ON media_comments(video_id, created_at);
CREATE TABLE IF NOT EXISTS media_approvals(
  id TEXT PRIMARY KEY, video_id TEXT NOT NULL, version_id TEXT NOT NULL, decision TEXT NOT NULL, note TEXT,
  actor_id TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS media_assets(
  id TEXT PRIMARY KEY, video_id TEXT NOT NULL, version_id TEXT, kind TEXT NOT NULL, file_name TEXT NOT NULL, original_name TEXT NOT NULL,
  ext TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, lang TEXT, note TEXT,
  uploaded_by_id TEXT NOT NULL, created_at TEXT NOT NULL, deleted_at TEXT);
CREATE INDEX IF NOT EXISTS idx_ma_video ON media_assets(video_id);
CREATE TABLE IF NOT EXISTS media_prompts(
  id TEXT PRIMARY KEY, video_id TEXT NOT NULL, version_id TEXT, kind TEXT NOT NULL, title TEXT NOT NULL, language TEXT,
  current_rev INTEGER NOT NULL DEFAULT 1, created_by_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS media_prompt_versions(
  id TEXT PRIMARY KEY, prompt_id TEXT NOT NULL, rev INTEGER NOT NULL, body TEXT NOT NULL, note TEXT, author_id TEXT NOT NULL,
  created_at TEXT NOT NULL, redactions INTEGER NOT NULL DEFAULT 0, UNIQUE(prompt_id, rev));
CREATE TABLE IF NOT EXISTS media_share_links(
  id TEXT PRIMARY KEY, video_id TEXT NOT NULL, version_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, password_hash TEXT,
  expires_at TEXT, allow_download INTEGER NOT NULL DEFAULT 0, allow_feedback INTEGER NOT NULL DEFAULT 0, max_views INTEGER,
  views INTEGER NOT NULL DEFAULT 0, description TEXT, created_by_id TEXT NOT NULL, created_at TEXT NOT NULL,
  revoked_at TEXT, revoked_by_id TEXT, last_access_at TEXT);
CREATE TABLE IF NOT EXISTS media_share_feedback(
  id TEXT PRIMARY KEY, link_id TEXT NOT NULL, name TEXT, body TEXT NOT NULL, timecode_sec REAL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS media_access_logs(
  id TEXT PRIMARY KEY, link_id TEXT NOT NULL, event TEXT NOT NULL, client_hash TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS media_processing_jobs(
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, version_id TEXT NOT NULL, params TEXT, state TEXT NOT NULL DEFAULT 'QUEUED',
  attempts INTEGER NOT NULL DEFAULT 0, error TEXT, created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT);
CREATE TABLE IF NOT EXISTS media_uploads(
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, original_name TEXT NOT NULL, ext TEXT NOT NULL, size INTEGER NOT NULL,
  received INTEGER NOT NULL DEFAULT 0, purpose TEXT NOT NULL, target TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'OPEN',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
`;

export const DEFAULT_CATEGORIES = [
  'סרטון הדמיה', 'סרטון תדמית', 'סרטון הדרכה', 'הדגמת מוצר', 'מצגת וידאו', 'סרטון שיווקי', 'סרטון פנימי', 'סרטון ללקוח',
];

/** מיגרציה תואמת־לאחור: טבלאות חדשות, עמודה אחת חדשה ב-employees (הרשאות וידאו פר עובד) וקטגוריות ברירת מחדל */
export function migrateMedia(db: DB, newId: () => string) {
  db.exec(MEDIA_SCHEMA);
  const ecols = new Set(db.all('PRAGMA table_info(employees)').map(c => c.name));
  // NULL = ברירת המחדל של התפקיד; אחרת מערך JSON של הרשאות
  if (!ecols.has('video_perms')) db.run('ALTER TABLE employees ADD COLUMN video_perms TEXT');
  if (!db.get('SELECT 1 x FROM media_categories LIMIT 1')) {
    const now = new Date().toISOString();
    DEFAULT_CATEGORIES.forEach((name, i) =>
      db.run('INSERT INTO media_categories(id,name,sort,active,created_at) VALUES(?,?,?,1,?)', [newId(), name, i, now]));
  }
}
