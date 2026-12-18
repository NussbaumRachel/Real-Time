/** טיפוסים, תוויות וכלי עזר של ספריית הסרטונים */

export type VideoStatus = 'DRAFT' | 'IN_DEVELOPMENT' | 'IN_REVIEW' | 'CHANGES_REQUIRED' | 'AWAITING_APPROVAL' | 'APPROVED' | 'FINAL' | 'SENT_TO_CLIENT' | 'ARCHIVED';
export type VideoPerm = 'videos:view' | 'videos:upload' | 'videos:edit' | 'videos:download' | 'videos:delete' | 'videos:approve'
  | 'videos:share' | 'videos:manage' | 'videos:view_sources' | 'videos:manage_sources';

export const STATUS: Record<VideoStatus, { label: string; tone: string; icon: string }> = {
  DRAFT: { label: 'טיוטה', tone: 'mute', icon: 'edit_note' },
  IN_DEVELOPMENT: { label: 'בפיתוח', tone: 'info', icon: 'construction' },
  IN_REVIEW: { label: 'ממתין לבדיקה', tone: 'warn', icon: 'rate_review' },
  CHANGES_REQUIRED: { label: 'נדרשים תיקונים', tone: 'bad', icon: 'build' },
  AWAITING_APPROVAL: { label: 'ממתין לאישור', tone: 'gold', icon: 'hourglass_top' },
  APPROVED: { label: 'מאושר', tone: 'good', icon: 'verified' },
  FINAL: { label: 'גרסה סופית', tone: 'good', icon: 'workspace_premium' },
  SENT_TO_CLIENT: { label: 'נשלח ללקוח', tone: 'info', icon: 'send' },
  ARCHIVED: { label: 'בארכיון', tone: 'mute', icon: 'inventory_2' },
};
export const STATUS_ORDER = Object.keys(STATUS) as VideoStatus[];

export const APPROVAL: Record<string, { label: string; tone: string }> = {
  PENDING: { label: 'טרם נבדק', tone: 'mute' },
  APPROVED: { label: 'אושר', tone: 'good' },
  REJECTED: { label: 'נדחה', tone: 'bad' },
  CHANGES_REQUESTED: { label: 'נדרשים תיקונים', tone: 'bad' },
  FINAL: { label: 'סומן כסופי', tone: 'good' },
};

export const PERM_LABEL: Record<VideoPerm, string> = {
  'videos:view': 'צפייה', 'videos:upload': 'העלאה', 'videos:edit': 'עריכה', 'videos:download': 'הורדה', 'videos:delete': 'מחיקה',
  'videos:approve': 'אישור', 'videos:share': 'שיתוף חיצוני', 'videos:manage': 'ניהול הספרייה', 'videos:view_sources': 'צפייה בחומרי מקור',
  'videos:manage_sources': 'עריכת חומרי מקור',
};

export const PROMPT_KIND: Record<string, { label: string; icon: string }> = {
  PROMPT: { label: 'פרומפט AI', icon: 'auto_awesome' },
  NARRATION: { label: 'תסריט קריינות', icon: 'record_voice_over' },
  STORYBOARD: { label: 'סטוריבורד', icon: 'view_carousel' },
  PRODUCTION: { label: 'הוראות הפקה', icon: 'movie_edit' },
  BRANDING: { label: 'הנחיות מיתוג', icon: 'palette' },
  REQUIREMENTS: { label: 'דרישות הלקוח', icon: 'checklist' },
  RENDER: { label: 'הגדרות רינדור', icon: 'tune' },
  SOURCE_LOCATION: { label: 'מיקום פרויקט המקור', icon: 'folder_code' },
  GIT_REF: { label: 'מאגר Git', icon: 'commit' },
  OTHER: { label: 'אחר', icon: 'description' },
};
export const ASSET_KIND: Record<string, { label: string; icon: string }> = {
  SUBTITLE: { label: 'כתוביות', icon: 'subtitles' },
  AUDIO: { label: 'אודיו', icon: 'graphic_eq' },
  DOCUMENT: { label: 'מסמך', icon: 'article' },
  SOURCE_ARCHIVE: { label: 'ארכיון קוד מקור', icon: 'folder_zip' },
  IMAGE: { label: 'תמונה / נכס גרפי', icon: 'image' },
};

export interface VersionSummary {
  id: string; number: number; label: string | null; durationSec: number | null; size: number | null; width: number | null; height: number | null;
  processing: 'PENDING' | 'READY' | 'FAILED'; playable: boolean | null; approval: string; isFinal: boolean;
}
export interface Video {
  id: string; title: string; description: string | null; customer: string | null; projectId: string | null; projectName: string | null;
  taskId: string | null; taskTitle: string | null; categoryId: string | null; categoryName: string | null; status: VideoStatus; language: string;
  visibility: 'TEAM' | 'RESTRICTED'; responsibleId: string | null; responsibleName: string | null; createdById: string; createdByName: string | null;
  notes: string | null; createdAt: string; updatedAt: string; deletedAt: string | null; tags: string[]; thumbUrl: string | null;
  versionsCount: number; openComments: number; current: VersionSummary | null;
}
export interface Version {
  id: string; videoId: string; number: number; label: string | null; description: string | null; originalName: string; container: string;
  size: number; sha256: string; durationSec: number | null; width: number | null; height: number | null; videoCodec: string | null;
  audioCodec: string | null; fps: number | null; aspect: string | null; bitrate: number | null; playable: boolean | null;
  processing: 'PENDING' | 'READY' | 'FAILED'; processingError: string | null; approval: string; isFinal: boolean; derivedFromId: string | null;
  uploadedById: string; uploadedByName: string | null; createdAt: string; thumbUrl: string | null; streamUrl: string;
}
export interface VideoDetail extends Video {
  versions: Version[];
  approvals: { id: string; versionId: string; versionNumber: number; decision: string; note: string | null; actorName: string; createdAt: string }[];
  tasks: { id: string; title: string; status: string; assigneeName: string | null }[];
  canSeeSources: boolean;
}
export interface MediaComment {
  id: string; videoId: string; versionId: string | null; versionNumber: number | null; parentId: string | null; authorId: string; authorName: string;
  body: string; timecodeSec: number | null; mentions: string[]; kind: 'COMMENT' | 'CHANGE_REQUEST'; resolvedAt: string | null;
  resolvedByName: string | null; taskId: string | null; taskStatus: string | null; createdAt: string; deleted: boolean;
}
export interface MediaConfig {
  maxFileBytes: number; maxAssetBytes: number; chunkBytes: number; videoExts: string[]; assetKinds: Record<string, string[]>;
  sharingEnabled: boolean; transcodeEnabled: boolean; tools: { ffmpeg: boolean; ffprobe: boolean }; perms: VideoPerm[];
}
export interface Category { id: string; name: string; sort: number; active: boolean }

export const fmtBytes = (n: number | null | undefined) => {
  if (n === null || n === undefined) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toLocaleString('he-IL', { maximumFractionDigits: v < 10 && i > 0 ? 1 : 0 })} ${u[i]}`;
};
export const fmtDur = (sec: number | null | undefined) => {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '—';
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
};
export const fmtDate = (iso: string | null | undefined, withTime = false) =>
  iso ? new Date(iso).toLocaleString('he-IL', { day: 'numeric', month: 'short', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}), timeZone: 'Asia/Jerusalem' }) : '—';
export const fmtRelative = (iso: string) => {
  const d = (Date.now() - Date.parse(iso)) / 1000;
  if (d < 60) return 'עכשיו';
  if (d < 3600) return `לפני ${Math.floor(d / 60)} דק׳`;
  if (d < 86400) return `לפני ${Math.floor(d / 3600)} שע׳`;
  if (d < 86400 * 7) return `לפני ${Math.floor(d / 86400)} ימים`;
  return fmtDate(iso);
};
export const resolution = (w: number | null, h: number | null) => {
  if (!w || !h) return null;
  const p = Math.min(w, h);
  const tag = p >= 2160 ? '4K' : p >= 1440 ? '2K' : p >= 1080 ? 'Full HD' : p >= 720 ? 'HD' : 'SD';
  return { text: `${w}×${h}`, tag };
};

/** ניווט פנימי: פתיחת סרטון מכל מסך (למשל מעמוד הפרויקט). ה-Shell מאזין לאירוע. */
// מעדכן את הכתובת קודם, כך שגם ספרייה שעוד לא נטענה (מעבר מלשונית אחרת) תפתח את הסרטון הנכון
export const openVideo = (id: string) => {
  history.replaceState(null, '', `#/videos/${id}`);
  window.dispatchEvent(new CustomEvent('rt:open-video', { detail: { id } }));
};
