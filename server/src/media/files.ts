import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

/**
 * זיהוי סוג קובץ לפי התוכן (magic bytes), בלי לסמוך על שם הקובץ או על ה-MIME שהדפדפן שלח.
 * מחזיר את סוג המכולה, או null אם התוכן לא תואם לאף סוג מאושר.
 */
export type VideoContainer = 'mp4' | 'mov' | 'webm' | 'mkv' | 'avi' | 'mpegts';
export const VIDEO_EXTS: Record<string, VideoContainer[]> = {
  mp4: ['mp4', 'mov'], m4v: ['mp4', 'mov'], mov: ['mov', 'mp4'], webm: ['webm', 'mkv'], mkv: ['mkv', 'webm'],
  avi: ['avi'], ts: ['mpegts'], mts: ['mpegts'], m2ts: ['mpegts'],
};
export const VIDEO_MIME: Record<VideoContainer, string> = {
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo', mpegts: 'video/mp2t',
};

export function sniffVideo(head: Buffer): VideoContainer | null {
  if (head.length >= 12 && head.toString('latin1', 4, 8) === 'ftyp') {
    const brand = head.toString('latin1', 8, 12);
    return brand === 'qt  ' ? 'mov' : 'mp4';
  }
  // QuickTime ישן: atom ראשון moov/mdat/wide/free
  if (head.length >= 8 && ['moov', 'mdat', 'wide', 'free', 'skip'].includes(head.toString('latin1', 4, 8))) return 'mov';
  if (head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3) {
    // EBML: DocType webm או matroska מופיע בתחילת הכותרת
    return head.subarray(0, 64).toString('latin1').includes('webm') ? 'webm' : 'mkv';
  }
  if (head.length >= 12 && head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'AVI ') return 'avi';
  // MPEG-TS: בית סנכרון 0x47 כל 188 (או 192 ב-M2TS) בתים
  for (const [step, off] of [[188, 0], [192, 4]] as const) {
    if (head.length >= off + step * 3 && [0, 1, 2].every(i => head[off + i * step] === 0x47)) return 'mpegts';
  }
  return null;
}

/** תמונות ממוזערות מותאמות אישית */
export function sniffImage(head: Buffer): 'jpg' | 'png' | 'webp' | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpg';
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (head.length >= 12 && head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/**
 * נכסים של סרטון: לכל סוג רשימת סיומות מותרות ובדיקת תוכן בסיסית.
 * הקבצים לעולם לא מורצים ולא מוגשים כ-HTML: הם יורדים כ-attachment, חוץ מכתוביות שמוגשות כ-text/vtt.
 */
export const ASSET_KINDS = {
  SUBTITLE: ['vtt', 'srt'],
  AUDIO: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'flac'],
  DOCUMENT: ['pdf', 'docx', 'txt', 'md', 'pptx', 'xlsx'],
  SOURCE_ARCHIVE: ['zip', '7z', 'tar', 'gz', 'tgz'],
  IMAGE: ['png', 'jpg', 'jpeg', 'webp', 'svg'],
} as const;
export type AssetKind = keyof typeof ASSET_KINDS;

export function checkAssetContent(kind: AssetKind, ext: string, head: Buffer): boolean {
  const s = head.toString('latin1', 0, 8);
  const zip = head.length >= 4 && head.readUInt32BE(0) === 0x504b0304;
  switch (ext) {
    case 'pdf': return s.startsWith('%PDF');
    case 'docx': case 'pptx': case 'xlsx': case 'zip': return zip;
    case '7z': return head.length >= 6 && head.subarray(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]));
    case 'gz': case 'tgz': return head[0] === 0x1f && head[1] === 0x8b;
    case 'tar': return head.length >= 262 && head.toString('latin1', 257, 262) === 'ustar';
    case 'png': case 'jpg': case 'jpeg': case 'webp': return !!sniffImage(head);
    case 'svg': return /<svg[\s>]/i.test(head.toString('utf8'));
    case 'mp3': return s.startsWith('ID3') || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0);
    case 'wav': return s.startsWith('RIFF') && head.toString('latin1', 8, 12) === 'WAVE';
    case 'ogg': case 'opus': return s.startsWith('OggS');
    case 'flac': return s.startsWith('fLaC');
    case 'm4a': return head.toString('latin1', 4, 8) === 'ftyp';
    case 'aac': return head[0] === 0xff && (head[1] & 0xf0) === 0xf0;
    case 'vtt': return head.toString('utf8').replace(/^\uFEFF/, '').startsWith('WEBVTT');
    case 'srt': case 'txt': case 'md': return !head.includes(0); // טקסט: בלי בתי NUL
    default: return kind === 'DOCUMENT' ? false : false;
  }
}

/** סיומת בטוחה מתוך שם קובץ שהמשתמש שלח: אותיות ומספרים בלבד */
export function safeExt(name: string) {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(name.trim());
  return m ? m[1].toLowerCase() : '';
}
/** שם קובץ לתצוגה ולהורדה: בלי נתיבים, תווי בקרה ותווים שמסוכנים במערכות קבצים */
export function cleanDisplayName(name: string) {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').replace(/^\.+/, '').trim().slice(0, 180);
  return cleaned || 'file';
}
/** כותרת Content-Disposition עם שם בעברית (RFC 5987) */
export function contentDisposition(kind: 'attachment' | 'inline', name: string) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export async function readHead(file: string, bytes = 4096) {
  const fh = await fs.promises.open(file, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await fh.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead);
  } finally { await fh.close(); }
}

/** SHA-256 של קובץ בזרימה, בלי לטעון אותו לזיכרון */
export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file, { highWaterMark: 1024 * 1024 }).on('data', d => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}

/**
 * מבנה התיקיות בשורש המדיה. כל הנתיבים נבנים משמות שהשרת יצר (מזהים), ולעולם לא מקלט של משתמש.
 * safeJoin מוודא בנוסף שהתוצאה לא יוצאת מהשורש.
 */
export const DIRS = ['videos', 'thumbnails', 'sources', 'subtitles', 'audio', 'temp', 'trash'] as const;
export class MediaStore {
  constructor(public root: string) {}
  init() {
    for (const d of DIRS) fs.mkdirSync(path.join(this.root, d), { recursive: true, mode: 0o750 });
  }
  safeJoin(...parts: string[]) {
    for (const p of parts) if (!/^[A-Za-z0-9._-]+$/.test(p) || p === '.' || p === '..') throw new Error(`unsafe path segment: ${p}`);
    const full = path.resolve(this.root, ...parts);
    const rel = path.relative(this.root, full);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('path escapes media root');
    return full;
  }
  tempFile(uploadId: string) { return this.safeJoin('temp', `${uploadId}.part`); }
  videoFile(fileName: string) { return this.safeJoin('videos', fileName); }
  thumbFile(fileName: string) { return this.safeJoin('thumbnails', fileName); }
  assetDir(kind: string) {
    return kind === 'SUBTITLE' ? 'subtitles' : kind === 'AUDIO' ? 'audio' : 'sources';
  }
  assetFile(kind: string, fileName: string) { return this.safeJoin(this.assetDir(kind), fileName); }

  async diskFree(): Promise<{ free: number; total: number } | null> {
    try {
      const s = await fs.promises.statfs(this.root);
      return { free: Number(s.bavail) * Number(s.bsize), total: Number(s.blocks) * Number(s.bsize) };
    } catch { return null; }
  }
  /** מחיקת קבצים זמניים ישנים (העלאות שנזנחו) */
  cleanTemp(maxAgeMs: number, keep: Set<string>) {
    const dir = path.join(this.root, 'temp');
    let removed = 0;
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      const full = path.join(dir, f);
      const id = f.replace(/\.(part|tmp|jpg)$/, '');
      try {
        if (!keep.has(id) && Date.now() - fs.statSync(full).mtimeMs > maxAgeMs) { fs.rmSync(full, { force: true }); removed++; }
      } catch { /* קובץ שנמחק בינתיים */ }
    }
    return removed;
  }
  remove(file: string) { fs.rmSync(file, { force: true }); }
}
