import fs from 'fs';
import path from 'path';
import type { Server as IOServer } from 'socket.io';
import type { DB } from '../db';
import type { MediaConfig } from './config';
import { MediaStore } from './files';
import { MediaJobs } from './jobs';
import { createFfmpegTools, MediaTools } from './tools';

export type AuditFn = (actor: string, entity: string, entityId: string, action: string, before?: unknown, after?: unknown) => void;

/** כל מה שמודול המדיה צריך בזמן ריצה. נוצר פעם אחת ב-index.ts (או בבדיקות). */
export interface MediaRuntime {
  db: DB;
  cfg: MediaConfig;
  store: MediaStore;
  tools: MediaTools;
  jobs: MediaJobs;
  io: () => IOServer | undefined;
  /** עדכון לכל הצוות שסרטון השתנה (עיבוד הסתיים, גרסה חדשה וכו') */
  emitVideo: (videoId: string) => void;
}

export function createMediaRuntime(db: DB, cfg: MediaConfig, opts: { tools?: MediaTools; io?: () => IOServer | undefined } = {}): MediaRuntime {
  const store = new MediaStore(cfg.root);
  store.init();
  const tools = opts.tools ?? createFfmpegTools(cfg);
  const io = opts.io ?? (() => undefined);
  const emitVideo = (videoId: string) => io()?.to('all').emit('video:updated', { id: videoId });
  const jobs = new MediaJobs(db, store, tools, cfg, emitVideo);
  return { db, cfg, store, tools, jobs, io, emitVideo };
}

/** סכום גודל קבצי התמונות הממוזערות (קטנות, אבל נספרות במכסה) */
export function thumbsBytes(store: MediaStore) {
  const dir = path.join(store.root, 'thumbnails');
  let n = 0;
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) { try { n += fs.statSync(path.join(dir, f)).size; } catch { /* נמחק */ } }
  return n;
}
