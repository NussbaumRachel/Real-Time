import path from 'path';

/** הגדרות ספריית הסרטונים. הכול ניתן לשינוי במשתני סביבה; ברירות המחדל שמרניות כי השרת משרת גם מרכזייה. */
export interface MediaConfig {
  root: string;
  /** גודל קובץ וידאו מקסימלי בבתים */
  maxFileBytes: number;
  /** גודל נכס (כתוביות, אודיו, מסמך, ארכיון קוד) מקסימלי */
  maxAssetBytes: number;
  /** מכסת אחסון כוללת לספרייה */
  quotaBytes: number;
  /** מקום פנוי מינימלי שחייב להישאר בדיסק אחרי העלאה (הגנה על המרכזייה) */
  minFreeBytes: number;
  chunkBytes: number;
  sharingEnabled: boolean;
  /** כתובת בסיס ציבורית (HTTPS) לקישורי שיתוף. בלעדיה הקישור יחסי. */
  publicBaseUrl: string | null;
  transcodeEnabled: boolean;
  trashRetentionDays: number;
  ffmpeg: string;
  ffprobe: string;
  /** להריץ את ffmpeg/ffprobe בעדיפות נמוכה (nice) בלינוקס */
  lowPriority: boolean;
  /** זמן מקסימלי לפעולת ffprobe / חילוץ תמונה */
  toolTimeoutMs: number;
}

const num = (v: string | undefined, d: number) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
const MB = 1024 * 1024, GB = 1024 * MB;

export function mediaConfigFromEnv(dataDir: string, env = process.env): MediaConfig {
  return {
    root: path.resolve(env.MEDIA_ROOT || path.join(dataDir, 'media')),
    maxFileBytes: num(env.MEDIA_MAX_FILE_MB, 4096) * MB,
    maxAssetBytes: num(env.MEDIA_MAX_ASSET_MB, 512) * MB,
    quotaBytes: num(env.MEDIA_QUOTA_GB, 8) * GB,
    minFreeBytes: num(env.MEDIA_MIN_FREE_GB, 6) * GB,
    chunkBytes: Math.min(32, Math.max(1, num(env.MEDIA_CHUNK_MB, 8))) * MB,
    sharingEnabled: env.MEDIA_SHARING_ENABLED === '1',
    publicBaseUrl: env.MEDIA_PUBLIC_BASE_URL?.replace(/\/+$/, '') || null,
    transcodeEnabled: env.MEDIA_TRANSCODE_ENABLED === '1',
    trashRetentionDays: num(env.MEDIA_TRASH_RETENTION_DAYS, 30),
    ffmpeg: env.FFMPEG_PATH || 'ffmpeg',
    ffprobe: env.FFPROBE_PATH || 'ffprobe',
    lowPriority: env.MEDIA_LOW_PRIORITY !== '0',
    toolTimeoutMs: num(env.MEDIA_TOOL_TIMEOUT_SEC, 120) * 1000,
  };
}
