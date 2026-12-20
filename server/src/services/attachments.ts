import fs from 'fs';
import os from 'os';
import path from 'path';

/** גודל מקסימלי לקובץ מצורף */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const MAX_PROJECT_ATTACHMENTS = 50;
export const MAX_COMMENT_ATTACHMENTS = 10;

/**
 * סוגי קבצים שהדפדפן יכול להציג בתוך הדף. את הסוג קובעים לפי הסיומת בלבד ולא לפי מה שהלקוח טוען,
 * וכל השאר יורד כקובץ להורדה.
 */
const INLINE_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
  txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', csv: 'text/plain; charset=utf-8', log: 'text/plain; charset=utf-8',
  json: 'application/json; charset=utf-8',
  pdf: 'application/pdf',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav',
};

const extOf = (name: string) => name.toLowerCase().split('.').pop() ?? '';
export const mimeFor = (name: string) => INLINE_TYPES[extOf(name)] ?? 'application/octet-stream';
export const isInline = (name: string) => extOf(name) in INLINE_TYPES;

/** שם קובץ בטוח לשמירה במסד: בלי נתיבים ובלי תווי בקרה, באורך סביר */
export function cleanFileName(raw: string): string {
  const base = raw.replace(/\\/g, '/').split('/').pop() ?? '';
  const name = base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200);
  return name || 'file';
}

/** תיקיית שמירת הקבצים. בלי תיקייה מוגדרת (בדיקות) נוצרת תיקייה זמנית. */
export function resolveUploadDir(dir?: string): string {
  const d = dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'rt-uploads-'));
  fs.mkdirSync(d, { recursive: true });
  return d;
}
