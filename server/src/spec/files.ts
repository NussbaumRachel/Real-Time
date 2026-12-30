import fs from 'fs';
import path from 'path';
import type { Request, Response } from 'express';
import { DB, newId, Row } from '../db';
import { HttpError } from '../errors';
import { AgentFile, FILE_LIMITS } from '../services/aiSpec';
import { mimeFor, uploadedFile } from '../services/attachments';

export const MAX_CLIENT_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_FILES_PER_SPEC = 100;
export const MAX_FILES_PER_ANSWER = 10;
const CLIENT_EXTENSIONS = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'txt', 'png', 'jpg', 'jpeg', 'webp']);
/** מוצגים בדפדפן. כל השאר, כולל HTML ו-SVG, רק להורדה. */
const INLINE = new Set(['pdf', 'png', 'jpg', 'jpeg', 'webp', 'gif']);
const extOf = (name: string) => (name.includes('.') ? name.toLowerCase().split('.').pop()! : '');

type Owner = { employeeId: string } | { clientId: string; questionId: string };

/** קבצים של האפיון. התוכן נשמר בתיקיית ההעלאות בשם המזהה, ושום שם מהמשתמש לא מגיע לנתיב בדיסק. */
export function createFiles(db: DB, uploadDir: string) {
  const filePath = (id: string) => path.join(uploadDir, id);
  const roomFor = (specId: string) => {
    if (db.get('SELECT COUNT(*) n FROM spec_files WHERE spec_id=?', [specId])!.n >= MAX_FILES_PER_SPEC)
      throw new HttpError(409, `אפשר לשמור עד ${MAX_FILES_PER_SPEC} קבצים וקישורים בפרויקט הזה.`);
  };
  const insert = (id: string, specId: string, owner: Owner, f: { kind: 'FILE' | 'LINK'; name: string; size: number | null; url: string | null }) => {
    const o = { employeeId: null, clientId: null, questionId: null, ...owner };
    db.run('INSERT INTO spec_files(id,spec_id,question_id,kind,name,size,url,client_id,employee_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
      [id, specId, o.questionId, f.kind, f.name, f.size, f.url, o.clientId, o.employeeId, new Date().toISOString()]);
  };
  const save = (req: Request, specId: string, owner: Owner) => {
    const { name, data } = uploadedFile(req);
    if ('clientId' in owner && !CLIENT_EXTENSIONS.has(extOf(name)))
      throw new HttpError(400, 'אי אפשר להעלות קובץ מהסוג הזה. אפשר להעלות PDF, Word, Excel, CSV, טקסט או תמונה.');
    roomFor(specId);
    const id = newId();
    fs.writeFileSync(filePath(id), data);
    try { insert(id, specId, owner, { kind: 'FILE', name, size: data.length, url: null }); }
    catch (e) { fs.rmSync(filePath(id), { force: true }); throw e; }
    return { id, name, size: data.length };
  };
  const addLink = (specId: string, employeeId: string, title: string, url: string) => {
    roomFor(specId);
    insert(newId(), specId, { employeeId }, { kind: 'LINK', name: title, size: null, url });
  };
  const remove = (f: Row) => {
    db.run('DELETE FROM spec_files WHERE id=?', [f.id]);
    if (f.kind === 'FILE') fs.rm(filePath(f.id), { force: true }, () => {});
  };
  const send = (f: Row | undefined, req: Request, res: Response) => {
    if (!f || f.kind !== 'FILE') throw new HttpError(404, 'הקובץ לא נמצא.');
    if (!fs.existsSync(filePath(f.id))) throw new HttpError(404, 'הקובץ לא נמצא בשרת.');
    const inline = INLINE.has(extOf(f.name)) && req.query.download !== '1';
    res.setHeader('Content-Type', inline ? mimeFor(f.name) : 'application/octet-stream');
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name.toWellFormed())}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', 'sandbox');
    res.setHeader('Cache-Control', 'private, no-store');
    res.sendFile(f.id, { root: uploadDir, cacheControl: false }, err => { if (err && !res.headersSent) res.status(404).json({ error: 'הקובץ לא נמצא בשרת.' }); });
  };
  /** תוכן הקבצים לסוכן. מה שגדול מדי, חסר או לא קריא לו עובר בשם בלבד. */
  const forAgent = (rows: Row[]): AgentFile[] => {
    let total = 0;
    return rows.filter(f => f.kind === 'FILE').map(f => {
      const mime = mimeFor(f.name), size = f.size as number;
      const max = mime.startsWith('image/') ? FILE_LIMITS.image : mime === 'application/pdf' ? FILE_LIMITS.pdf : /\.(txt|csv)$/i.test(f.name) ? FILE_LIMITS.total : 0;
      let data: Buffer | null = null;
      if (size <= max && total + size <= FILE_LIMITS.total) {
        try { data = fs.readFileSync(filePath(f.id)); total += size; } catch { /* הקובץ נעלם מהדיסק: עובר בשם בלבד */ }
      }
      return { id: f.id, questionId: f.question_id, name: f.name, mime, data };
    });
  };
  return { save, addLink, remove, send, forAgent };
}
export type SpecFiles = ReturnType<typeof createFiles>;
