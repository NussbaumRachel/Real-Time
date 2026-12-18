import fs from 'fs';
import type { DB, Row } from '../db';
import { newId } from '../db';
import type { MediaConfig } from './config';
import type { MediaStore } from './files';
import { sha256File } from './files';
import { browserPlayable, MediaTools } from './tools';

/**
 * תור עיבוד ברקע: ffprobe, חילוץ תמונה ממוזערת והמרה (אופציונלית).
 * העבודה הכבדה רצה בתהליכי ffmpeg/ffprobe נפרדים, כך שתהליך ה-Node הראשי לא נחסם.
 * מקביליות 1: עבודה אחת בכל רגע, כדי לא להעמיס על המרכזייה שרצה על אותו שרת.
 * המשימות נשמרות במסד; עבודה שנקטעה (הפעלה מחדש) חוזרת לתור.
 */
export type JobKind = 'PROBE' | 'THUMBNAIL' | 'TRANSCODE';

export class MediaJobs {
  private running = false;
  private idleWaiters: (() => void)[] = [];
  constructor(
    private db: DB, private store: MediaStore, private tools: MediaTools, private cfg: MediaConfig,
    private onChange: (videoId: string) => void,
  ) {}

  /** בהפעלה: עבודות שהיו באמצע חוזרות לתור */
  recover() {
    this.db.run(`UPDATE media_processing_jobs SET state='QUEUED' WHERE state='RUNNING'`);
    this.kick();
  }

  enqueue(kind: JobKind, versionId: string, params?: Record<string, unknown>) {
    const id = newId();
    this.db.run('INSERT INTO media_processing_jobs(id,kind,version_id,params,state,created_at) VALUES(?,?,?,?,?,?)', [
      id, kind, versionId, params ? JSON.stringify(params) : null, 'QUEUED', new Date().toISOString(),
    ]);
    this.kick();
    return id;
  }

  /** לבדיקות ולכיבוי מסודר: מחכה שהתור יתרוקן */
  idle(): Promise<void> {
    if (!this.running && !this.next()) return Promise.resolve();
    return new Promise(r => this.idleWaiters.push(r));
  }

  private next() {
    return this.db.get(`SELECT * FROM media_processing_jobs WHERE state='QUEUED' ORDER BY created_at, rowid LIMIT 1`);
  }

  private kick() {
    if (this.running) return;
    this.running = true;
    setImmediate(() => void this.loop());
  }

  private async loop() {
    try {
      for (let job = this.next(); job; job = this.next()) {
        this.db.run(`UPDATE media_processing_jobs SET state='RUNNING', started_at=?, attempts=attempts+1 WHERE id=?`, [new Date().toISOString(), job.id]);
        try {
          await this.process(job.kind as JobKind, job.version_id, job.params ? JSON.parse(job.params) : {});
          this.db.run(`UPDATE media_processing_jobs SET state='DONE', finished_at=?, error=NULL WHERE id=?`, [new Date().toISOString(), job.id]);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          this.db.run(`UPDATE media_processing_jobs SET state='FAILED', finished_at=?, error=? WHERE id=?`, [new Date().toISOString(), msg.slice(0, 500), job.id]);
          if (job.kind === 'PROBE') this.db.run(`UPDATE media_versions SET processing='FAILED', processing_error=? WHERE id=?`, [msg.slice(0, 300), job.version_id]);
        }
        const v = this.db.get('SELECT video_id FROM media_versions WHERE id=?', [job.version_id]);
        if (v) this.onChange(v.video_id);
      }
    } finally {
      this.running = false;
      this.idleWaiters.splice(0).forEach(r => r());
    }
  }

  private async process(kind: JobKind, versionId: string, params: Record<string, any>) {
    const ver = this.db.get('SELECT * FROM media_versions WHERE id=?', [versionId]);
    if (!ver) throw new Error('הגרסה לא נמצאה.');
    const file = this.store.videoFile(ver.file_name);
    if (!fs.existsSync(file)) throw new Error('קובץ הווידאו חסר בדיסק.');
    const avail = await this.tools.available();

    if (kind === 'PROBE') {
      if (!avail.ffprobe) {
        // בלי ffprobe: הסרטון נשמר וניתן לניגון, רק בלי נתונים טכניים
        this.db.run(`UPDATE media_versions SET processing='READY', processing_error=?, playable=? WHERE id=?`, [
          'ffprobe לא מותקן בשרת: לא חולצו נתונים טכניים.', ['mp4', 'webm'].includes(ver.container) ? 1 : 0, versionId]);
        return;
      }
      const p = await this.tools.probe(file);
      if (!p.videoCodec) throw new Error('בקובץ לא נמצא ערוץ וידאו.');
      this.db.run(
        `UPDATE media_versions SET duration_sec=?,width=?,height=?,video_codec=?,audio_codec=?,fps=?,aspect=?,bitrate=?,playable=?,meta_json=?,
         processing='READY',processing_error=NULL WHERE id=?`,
        [p.durationSec, p.width, p.height, p.videoCodec, p.audioCodec, p.fps, p.aspect, p.bitrate,
          browserPlayable(ver.container, p.videoCodec, p.audioCodec) ? 1 : 0, JSON.stringify(p.raw), versionId],
      );
      if (avail.ffmpeg) await this.makeThumb(ver, file, Math.min(3, (p.durationSec ?? 0) * 0.1));
      return;
    }
    if (kind === 'THUMBNAIL') {
      if (!avail.ffmpeg) throw new Error('ffmpeg לא מותקן בשרת.');
      await this.makeThumb(ver, file, Number(params.atSec) || 0);
      return;
    }
    if (kind === 'TRANSCODE') {
      if (!this.cfg.transcodeEnabled) throw new Error('המרת וידאו כבויה בשרת זה.');
      if (!avail.ffmpeg) throw new Error('ffmpeg לא מותקן בשרת.');
      const newVerId = String(params.newVersionId);
      const target = this.db.get('SELECT * FROM media_versions WHERE id=?', [newVerId]);
      if (!target) throw new Error('גרסת היעד לא נמצאה.');
      const out = this.store.videoFile(target.file_name);
      const tmp = this.store.safeJoin('temp', `${newVerId}.mp4`);
      await this.tools.transcode(file, tmp);
      fs.renameSync(tmp, out);
      const st = fs.statSync(out);
      this.db.run(`UPDATE media_versions SET size=?, sha256=? WHERE id=?`, [st.size, await sha256File(out), newVerId]);
      this.enqueue('PROBE', newVerId);
    }
  }

  private async makeThumb(ver: Row, file: string, atSec: number) {
    const name = `${ver.id}-${Date.now().toString(36)}.jpg`;
    const tmp = this.store.safeJoin('temp', `${ver.id}.jpg`);
    await this.tools.thumbnail(file, tmp, atSec);
    fs.renameSync(tmp, this.store.thumbFile(name));
    const prev = this.db.get('SELECT thumb_file FROM media_versions WHERE id=?', [ver.id])?.thumb_file;
    if (prev) this.store.remove(this.store.thumbFile(prev));
    this.db.run('UPDATE media_versions SET thumb_file=? WHERE id=?', [name, ver.id]);
  }
}
