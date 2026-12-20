import { ChangeEvent, useRef, useState } from 'react';
import { api, uploadFile } from '../api';
import { useLoad } from '../util';
import { useToast } from '../toast';

export interface Attachment { id: string; name: string; size: number; inline: boolean; createdAt: string }

export const MAX_FILE_MB = 25;

export const fmtSize = (b: number) =>
  b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${Math.round(b / 1024)} KB` : `${(b / 1024 / 1024).toLocaleString('he-IL', { maximumFractionDigits: 1 })} MB`;

const isHtml = (name: string) => /\.html?$/i.test(name);
const icon = (name: string) =>
  isHtml(name) ? '🌐' : /\.(png|jpe?g|gif|webp|svg)$/i.test(name) ? '🖼️' : /\.pdf$/i.test(name) ? '📕' : /\.(zip|rar|7z)$/i.test(name) ? '🗜️' : '📎';

/** בודק גודל לפני העלאה, כדי לתת הודעה ברורה במקום להמתין לשרת */
export const tooBig = (f: File) => f.size > MAX_FILE_MB * 1024 * 1024;

/** רשימת קבצים: פתיחה בלשונית חדשה (או הורדה), ואם הקובץ HTML גם תצוגה מקדימה בתוך הדף */
export function FileList({ files, onRemove }: { files: Attachment[]; onRemove?: (f: Attachment) => void }) {
  const [preview, setPreview] = useState<string | null>(null);
  if (!files.length) return null;
  return (
    <ul className="files">
      {files.map(f => (
        <li key={f.id}>
          <span aria-hidden>{icon(f.name)}</span>
          <a href={`/api/attachments/${f.id}`} target="_blank" rel="noopener noreferrer" className="file-name">{f.name}</a>
          <small className="muted">{fmtSize(f.size)}</small>
          {isHtml(f.name) && (
            <button type="button" className="link" onClick={() => setPreview(preview === f.id ? null : f.id)}>
              {preview === f.id ? 'סגירת תצוגה' : 'תצוגה'}
            </button>
          )}
          <a href={`/api/attachments/${f.id}?download=1`} className="link" download>הורדה</a>
          {onRemove && <button type="button" className="link dn" onClick={() => onRemove(f)} aria-label={`מחיקת ${f.name}`}>🗑️</button>}
          {preview === f.id && (
            // בלי allow-same-origin: הדמו רץ בנפרד מהאתר ולא נגיש לעוגיות ולמידע של המשתמש
            <iframe className="file-preview" title={`תצוגה של ${f.name}`} src={`/api/attachments/${f.id}`} sandbox="allow-scripts allow-forms allow-modals allow-popups" />
          )}
        </li>
      ))}
    </ul>
  );
}

/** קבצים של פרויקט (דמו HTML, מסמכים, תמונות…). כולם רואים, רק מנהל מעלה ומוחק. */
export function ProjectFiles({ projectId, canEdit }: { projectId: string; canEdit: boolean }) {
  const notify = useToast();
  const { data: files, error, setData } = useLoad<Attachment[]>(() => api(`/projects/${projectId}/attachments`), [projectId]);
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  const onPick = async (e: ChangeEvent<HTMLInputElement>) => {
    const picked = [...(e.target.files ?? [])];
    e.target.value = '';
    if (!picked.length) return;
    setUploading(true);
    for (const file of picked) {
      if (tooBig(file)) { notify(`${file.name}: הקובץ גדול מדי (עד ${MAX_FILE_MB}MB)`, true); continue; }
      try {
        const a = await uploadFile<Attachment>(`/projects/${projectId}/attachments`, file);
        setData(list => [...(list ?? []), a]);
      } catch (err: any) { notify(`${file.name}: ${err.message}`, true); }
    }
    setUploading(false);
  };
  const remove = async (f: Attachment) => {
    if (!window.confirm(`למחוק את ${f.name}?`)) return;
    try {
      await api(`/attachments/${f.id}`, { method: 'DELETE' });
      setData(list => list && list.filter(x => x.id !== f.id));
    } catch (err: any) { notify(err.message, true); }
  };

  return (
    <section className="proj-sec">
      <h4>🗂️ קבצים <span className="muted">· {files ? (files.length ? `${files.length} קבצים` : 'אין קבצים') : ''}</span></h4>
      {error && <p className="err-msg" role="alert">{error}</p>}
      <FileList files={files ?? []} onRemove={canEdit ? remove : undefined} />
      {canEdit && (
        <div className="row2 center mt-xs">
          <input ref={input} type="file" multiple onChange={onPick} hidden />
          <button type="button" className="btn sm gh" onClick={() => input.current?.click()} disabled={uploading}>
            {uploading ? 'מעלה…' : '⬆️ העלאת קבצים'}
          </button>
          <small className="muted">כל סוג קובץ, למשל דמו HTML. עד {MAX_FILE_MB}MB לקובץ.</small>
        </div>
      )}
    </section>
  );
}
