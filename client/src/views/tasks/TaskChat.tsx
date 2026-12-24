import { ChangeEvent, FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { api, uploadFile } from '../../api';
import { useLoad, useSocketEvent } from '../../util';
import { useToast } from '../../toast';
import { Attachment, FileList, MAX_FILE_MB, tooBig } from '../Files';
import { Icon } from './parts';
import type { Person, TaskComment } from './model';

const stamp = (iso: string) =>
  new Date(iso).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' });

/** השיחה על המשימה: הערה לכולם, או שאלה לעובד מסוים שמקבל עליה חלונית קופצת. פתיחת השיחה מסמנת את ההודעות כנקראו. */
export default function TaskChat({ meId, taskId, people, drafts, onRead }: {
  meId: string; taskId: string; people: Person[]; drafts: Map<string, string>; onRead: () => void;
}) {
  const notify = useToast();
  const { data: comments, error, setData, reload } = useLoad<TaskComment[]>(() => api(`/tasks/${taskId}/comments`), [taskId]);
  const [text, setTextState] = useState(drafts.get(taskId) ?? '');
  // הטיוטה נשמרת מחוץ לשורה, כדי שלא תאבד כשהשורה נסגרת או עוברת לקבוצה אחרת
  const setText = (v: string) => { setTextState(v); if (v) drafts.set(taskId, v); else drafts.delete(taskId); };
  const [toId, setToId] = useState('');
  const [sending, setSending] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const readRef = useRef(onRead);
  readRef.current = onRead;
  const markRead = useCallback(() => { api(`/tasks/${taskId}/read`, { body: {} }).then(() => readRef.current()).catch(() => {}); }, [taskId]);
  useEffect(markRead, [markRead]);

  const add = useCallback((c: TaskComment) => {
    if (c.taskId !== taskId) return;
    setData(l => (l && !l.some(x => x.id === c.id) ? [...l, c] : l));
    markRead();
  }, [taskId, setData, markRead]);
  useSocketEvent('task:comment', add);
  useSocketEvent('task:question', add);
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight; }, [comments?.length]);

  const [pending, setPending] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const onPick = async (e: ChangeEvent<HTMLInputElement>) => {
    const picked = [...(e.target.files ?? [])];
    e.target.value = '';
    setUploading(true);
    for (const file of picked) {
      if (tooBig(file)) { notify(`${file.name}: הקובץ גדול מדי (עד ${MAX_FILE_MB}MB)`, true); continue; }
      try { const a = await uploadFile<Attachment>(`/tasks/${taskId}/attachments`, file); setPending(p => [...p, a]); }
      catch (err: any) { notify(`${file.name}: ${err.message}`, true); }
    }
    setUploading(false);
  };
  const drop = async (f: Attachment) => {
    setPending(p => p.filter(x => x.id !== f.id));
    try { await api(`/attachments/${f.id}`, { method: 'DELETE' }); } catch { /* קובץ יתום לא מזיק */ }
  };
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() && !pending.length) return;
    setSending(true);
    try {
      const c = await api<TaskComment>(`/tasks/${taskId}/comments`, { body: { body: text, toId: toId || null, attachmentIds: pending.map(f => f.id) } });
      add(c);
      setText('');
      setPending([]);
      if (toId) notify(`השאלה נשלחה אל ${c.toName}`);
    } catch (err: any) { notify(err.message, true); reload(); }
    finally { setSending(false); }
  };

  return (
    <section className="tk-sec" aria-label="שיחה על המשימה">
      <h3>שיחה על המשימה</h3>
      <div className="tk-msgs" ref={log} role="log" aria-live="polite">
        {error && <p className="err-msg">{error}</p>}
        {comments?.length === 0 && <p className="muted">עדיין אין הודעות.</p>}
        {comments?.map(c => (
          <div key={c.id} className={'tk-msg' + (c.authorId === meId ? ' me' : '') + (c.toId ? ' q' : '')}>
            <small>{c.authorId === meId ? 'אני' : c.authorName}{c.toId && ` שואל/ת את ${c.toId === meId ? 'אותי' : c.toName}`} · {stamp(c.createdAt)}</small>
            {c.body}
            <FileList files={c.attachments ?? []} />
          </div>
        ))}
      </div>
      <form onSubmit={send} className="tk-send">
        <textarea value={text} onChange={e => setText(e.target.value)} maxLength={2000} rows={2} placeholder={toId ? 'מה תרצו לשאול?' : 'הערה או שאלה…'} aria-label="הודעה חדשה" />
        <FileList files={pending} onRemove={drop} />
        <input ref={input} type="file" multiple onChange={onPick} hidden />
        <div className="tk-add">
          <select value={toId} onChange={e => setToId(e.target.value)} aria-label="למי">
            <option value="">הערה לכולם</option>
            {people.filter(p => p.id !== meId).map(p => <option key={p.id} value={p.id}>שאלה אל {p.name}</option>)}
          </select>
          <button type="button" className="btn sm gh" onClick={() => input.current?.click()} disabled={uploading || sending}><Icon n="attach_file" />{uploading ? 'מעלה…' : 'קובץ'}</button>
          <button className="btn sm" disabled={sending || uploading || (!text.trim() && !pending.length)}>{sending ? 'שולח…' : 'שליחה'}</button>
        </div>
      </form>
    </section>
  );
}
