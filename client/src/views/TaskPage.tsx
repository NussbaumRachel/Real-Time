import { ChangeEvent, FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { api, uploadFile } from '../api';
import { fmtHMS, fmtMin, useLoad, useSocketEvent } from '../util';
import { useToast } from '../toast';
import type { Me } from '../App';
import SubtaskProgress from './Progress';
import { Attachment, FileList, MAX_FILE_MB, tooBig } from './Files';

const COLS = [['TODO', 'לביצוע'], ['DOING', 'בתהליך'], ['DONE', 'הושלם']] as const;
const PRIO = ['', 'נמוכה', 'רגילה', 'גבוהה'];
const OPEN = '__open';

export interface TaskComment {
  id: string; taskId: string; authorId: string; authorName: string; toId: string | null; toName: string | null; body: string; createdAt: string;
  attachments: Attachment[];
}

/** שדה ההערכה הוא בשעות (למשל 1.5); בשרת נשמר בדקות */
const estimateOf = (h: string) => (h.trim() && +h > 0 ? Math.min(6000, Math.max(1, Math.round(+h * 60))) : null);

const stamp = (iso: string) =>
  new Date(iso).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' });

/**
 * דף עריכת משימה: פרטי המשימה (למי שמותר לערוך), וצ'אט פנימי של העובדים על המשימה.
 * בצ'אט אפשר לכתוב הערה לכולם, או לכוון שאלה לעובד מסוים: הוא יקבל חלונית קופצת עם שם המשימה והשאלה.
 */
export default function TaskPage({ me, taskId, onBack, onChanged, onOpenTask }: {
  me: Me; taskId: string; onBack: () => void; onChanged: () => void; onOpenTask?: (id: string) => void;
}) {
  const notify = useToast();
  const isM = me.role === 'MANAGER';
  const { data: task, error, reload, setData: setTask } = useLoad<any>(() => api(`/tasks/${taskId}`), [taskId]);
  const { data: comments, setData: setComments, reload: reloadComments } = useLoad<TaskComment[]>(() => api(`/tasks/${taskId}/comments`), [taskId]);
  const { data: subtasks } = useLoad<any[]>(() => api(`/tasks/${taskId}/subtasks`), [taskId]);
  const { data: colleagues } = useLoad<{ id: string; name: string }[]>(() => api('/colleagues'), []);
  const { data: projects } = useLoad<any[]>(() => api('/projects'), []);
  const { data: emps } = useLoad<any[]>(() => (isM ? api('/employees') : Promise.resolve([])), []);

  // משימה פתוחה שממתינה: אי אפשר לקחת אותה עדיין, ולכן מי שיצר אותה עורך אותה
  const canEdit = !!task && (isM || task.assigneeId === me.id || (task.open && !!task.waitingFor && task.createdById === me.id));
  const canDepend = !!task && canEdit && (isM || task.createdById === me.id);
  const { data: allTasks } = useLoad<any[]>(() => api('/tasks'), [taskId]);
  const [form, setForm] = useState<{ title: string; description: string; status: string; priority: number; dueDate: string; projectId: string; assigneeId: string; doneNote: string; estimateH: string; dependsOnId: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // הצעת עובד מה-AI (מנהל): מציגים הצעה ונימוק, והמנהל מחליט אם לבחור בה
  type Pick = { employeeId: string; name: string; reason: string };
  const [advice, setAdvice] = useState<{ best: Pick; alternatives: Pick[] } | null>(null);
  const [advising, setAdvising] = useState(false);
  const askAdvice = async () => {
    setAdvising(true);
    try { setAdvice(await api(`/tasks/${taskId}/suggest-assignee`, { body: {} })); }
    catch (err: any) { notify(err.message, true); }
    finally { setAdvising(false); }
  };

  // ממלאים את הטופס פעם אחת כשהמשימה נטענת
  useEffect(() => {
    if (task && !form) {
      setForm({
        title: task.title, description: task.description ?? '', status: task.status, priority: task.priority,
        dueDate: task.dueDate ?? '', projectId: task.projectId ?? '', assigneeId: task.assigneeId ?? OPEN, doneNote: task.doneNote ?? '',
        estimateH: task.estimateMin ? String(Math.round((task.estimateMin / 60) * 100) / 100) : '',
        dependsOnId: task.dependsOn?.id ?? '',
      });
    }
  }, [task, form]);
  const dirty = !!task && !!form && (
    form.title !== task.title || form.description !== (task.description ?? '') || form.status !== task.status || form.priority !== task.priority ||
    form.dueDate !== (task.dueDate ?? '') || form.projectId !== (task.projectId ?? '') || form.assigneeId !== (task.assigneeId ?? OPEN) ||
    form.doneNote !== (task.doneNote ?? '') || form.dependsOnId !== (task.dependsOn?.id ?? '') ||
    estimateOf(form.estimateH) !== (task.estimateMin ?? null)
  );

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!form) return;
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        title: form.title, description: form.description.trim() || null, status: form.status, priority: form.priority,
        dueDate: form.dueDate || null, projectId: form.projectId || null, estimateMin: estimateOf(form.estimateH),
        doneNote: form.doneNote.trim() || null,
      };
      if (canDepend) body.dependsOnId = form.dependsOnId || null;
      if (isM) body.assigneeId = form.assigneeId === OPEN ? null : form.assigneeId;
      const out = await api(`/tasks/${taskId}`, { method: 'PATCH', body });
      setTask(out);
      notify('המשימה נשמרה');
      onChanged();
    } catch (err: any) { notify(err.message, true); }
    finally { setBusy(false); }
  };

  // ----- הצ'אט -----
  const [text, setText] = useState('');
  const [toId, setToId] = useState(''); // ריק = הערה לכולם
  const [sending, setSending] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const addComment = useCallback((c: TaskComment) => {
    if (c.taskId !== taskId) return;
    setComments(list => (list && !list.some(x => x.id === c.id) ? [...list, c] : list));
  }, [taskId, setComments]);
  useSocketEvent('task:comment', addComment);
  useSocketEvent('task:question', addComment);
  useEffect(() => { bottom.current?.scrollIntoView?.({ block: 'nearest' }); }, [comments?.length]);

  // קבצים שהועלו וממתינים לשליחה עם ההודעה
  const [pending, setPending] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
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
  const dropPending = async (f: Attachment) => {
    setPending(p => p.filter(x => x.id !== f.id));
    try { await api(`/attachments/${f.id}`, { method: 'DELETE' }); } catch { /* קובץ יתום לא מזיק */ }
  };

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() && !pending.length) return;
    setSending(true);
    try {
      const c = await api<TaskComment>(`/tasks/${taskId}/comments`, { body: { body: text, toId: toId || null, attachmentIds: pending.map(f => f.id) } });
      addComment(c);
      setText('');
      setPending([]);
      if (toId) notify(`השאלה נשלחה אל ${c.toName}`);
    } catch (err: any) { notify(err.message, true); reloadComments(); }
    finally { setSending(false); }
  };

  if (error) return (
    <>
      <button className="btn sm gh" onClick={onBack}>→ חזרה למשימות</button>
      <p className="err-msg" role="alert">{error}</p>
    </>
  );
  if (!task || !form) return <p className="muted">טוען…</p>;

  const set = (patch: Partial<NonNullable<typeof form>>) => setForm(f => ({ ...f!, ...patch }));
  const activeProjects = projects?.filter(p => p.active || p.id === task.projectId) ?? [];
  // אפשר לבחור משימה שעוד לא הושלמה; התלות הנוכחית מוצגת תמיד
  const depOptions = (allTasks ?? []).filter(t => t.id !== taskId && t.id !== task.parentId && t.status !== 'DONE' && t.id !== task.dependsOn?.id);
  const people = isM ? (emps?.filter(e => e.active) ?? []) : [];

  return (
    <>
      <button className="btn sm gh" onClick={onBack}>→ חזרה למשימות</button>
      <h1>{task.pinned && '🔥 '}{task.code && <span className="muted task-code">{task.code} </span>}{task.title}</h1>
      <p className="sub">
        {task.open ? 'משימה פתוחה לכולם' : `באחריות ${task.assigneeName}`}
        {task.createdByName && ` · הועלתה על ידי ${task.createdByName}`}
        {task.trackedSec > 0 && ` · ⏱ ${fmtHMS(task.trackedSec)} הושקעו`}
      </p>

      {task.waitingFor && (
        <p className="waiting-note" role="status">⏳ ממתינה לסיום <b>{task.waitingFor.code && `${task.waitingFor.code} · `}{task.waitingFor.title}</b>. עד אז היא מוסתרת מהעובדים ואי אפשר להתחיל בה.</p>
      )}

      <div className="task-page">
        <form className="card" onSubmit={save}>
          <h3>פרטי המשימה</h3>
          {!canEdit && <p className="muted">רק האחראי על המשימה או מנהל יכולים לערוך אותה. אפשר להשתתף בשיחה משמאל.</p>}
          <fieldset disabled={!canEdit || busy} className="plain">
            <label>כותרת<input value={form.title} onChange={e => set({ title: e.target.value })} required maxLength={200} /></label>
            <label>תיאור<textarea value={form.description} onChange={e => set({ description: e.target.value })} maxLength={2000} rows={5} /></label>
            <div className="row2">
              <label>סטטוס
                <select value={form.status} onChange={e => set({ status: e.target.value })}>
                  {COLS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
              <label>עדיפות
                <select value={form.priority} onChange={e => set({ priority: +e.target.value })}>
                  {[1, 2, 3].map(p => <option key={p} value={p}>{PRIO[p]}</option>)}
                </select>
              </label>
              <label>תאריך יעד<input type="date" value={form.dueDate} onChange={e => set({ dueDate: e.target.value })} /></label>
              <label>הערכת זמן (שעות)
                <input type="number" min={0} max={100} step="any" value={form.estimateH} onChange={e => set({ estimateH: e.target.value })} className="num" />
              </label>
            </div>
            {form.status === 'DONE' && (
              <label>מה בוצע (אופציונלי)
                <textarea value={form.doneNote} onChange={e => set({ doneNote: e.target.value })} maxLength={2000} rows={3}
                  placeholder="כמה מילים על מה שנעשה בפועל ומה אולי נשאר. זה עוזר לעדכן אוטומטית את מצב הפרויקט." />
                <small className="muted">אם לא תכתבו, ה-AI יסתמך על הכותרת, התיאור והשיחה על המשימה.</small>
              </label>
            )}
            {task.estimateMin && (
              <p className={'muted' + (task.trackedSec > task.estimateMin * 60 ? ' dn' : '')}>
                הושקעו {fmtMin(task.trackedSec / 60)} מתוך הערכה של {fmtMin(task.estimateMin)}
                {task.trackedSec > task.estimateMin * 60 && ` · חריגה של ${fmtMin(task.trackedSec / 60 - task.estimateMin)}`}
              </p>
            )}
            {canDepend
              ? (
                <label>תלויה במשימה
                  <select value={form.dependsOnId} onChange={e => set({ dependsOnId: e.target.value })}>
                    <option value="">לא תלויה</option>
                    {task.dependsOn && <option value={task.dependsOn.id}>{task.dependsOn.code && `${task.dependsOn.code} · `}{task.dependsOn.title}{task.dependsOn.done && ' ✔ הושלמה'}</option>}
                    {depOptions.map(t => <option key={t.id} value={t.id}>{t.code && `${t.code} · `}{t.title}</option>)}
                  </select>
                  <small className="muted">המשימה תופיע לעובדים רק כשהמשימה שנבחרה תושלם.</small>
                </label>
              )
              : task.dependsOn && <p className="muted">🔗 באה אחרי: {task.dependsOn.code && `${task.dependsOn.code} · `}{task.dependsOn.title}{task.dependsOn.done && ' ✔'}</p>}
            <div className="row2">
              <label>פרויקט
                <select value={form.projectId} onChange={e => set({ projectId: e.target.value })}>
                  <option value="">ללא</option>
                  {activeProjects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
              {isM && (
                <label>אחראי
                  <select value={form.assigneeId} onChange={e => set({ assigneeId: e.target.value })}>
                    <option value={OPEN}>🙋 פתוחה לכולם</option>
                    {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </label>
              )}
              {isM && task.status !== 'DONE' && (
                <button type="button" className="btn sm gh" onClick={askAdvice} disabled={advising} title="ה-AI מציע עובד לפי ניסיון במשימות דומות, תפקיד ועומס">
                  {advising ? 'ה-AI בודק…' : '✨ הצע עובד'}
                </button>
              )}
            </div>
            {advice && (
              <div className="advice" role="status">
                <div className="advice-head">
                  <b>✨ הצעת ה-AI</b>
                  <button type="button" className="link close" onClick={() => setAdvice(null)} aria-label="סגירת ההצעה">✕</button>
                </div>
                {[advice.best, ...advice.alternatives].map((p, i) => (
                  <div key={p.employeeId} className="advice-row">
                    <div>
                      <b>{i === 0 ? '⭐ ' : ''}{p.name}</b>
                      <p className="muted">{p.reason}</p>
                    </div>
                    <button type="button" className={'btn sm ' + (i === 0 ? 'go' : 'gh')} disabled={form.assigneeId === p.employeeId}
                      onClick={() => set({ assigneeId: p.employeeId })}>
                      {form.assigneeId === p.employeeId ? 'נבחר ✔' : 'לבחור'}
                    </button>
                  </div>
                ))}
                <small className="muted">הבחירה נכנסת לשדה "אחראי". כדי לשמור לוחצים "שמירה".</small>
              </div>
            )}
          </fieldset>
          {canEdit && (
            <div className="btns">
              <button className="btn sm go" disabled={!dirty || busy}>{busy ? 'שומר…' : 'שמירה'}</button>
              {dirty && <button type="button" className="btn sm gh" onClick={() => setForm(null)}>ביטול שינויים</button>}
            </div>
          )}
          {task.parentId && (
            <p className="muted sub-of">↳ תת־משימה של{' '}
              {onOpenTask ? <button type="button" className="link" onClick={() => onOpenTask(task.parentId)}>{task.parentTitle}</button> : task.parentTitle}
            </p>
          )}
          {subtasks && subtasks.length > 0 && (
            <div className="subtasks">
              <h4>תתי־משימות</h4>
              {task.subtasks && <SubtaskProgress {...task.subtasks} />}
              <ul>
                {subtasks.map(s => (
                  <li key={s.id} className={s.status === 'DONE' ? 'done' : ''}>
                    <span aria-hidden>{s.status === 'DONE' ? '✔' : s.status === 'DOING' ? '◐' : '○'}</span>
                    {onOpenTask ? <button type="button" className="link" onClick={() => onOpenTask(s.id)}>{s.title}</button> : s.title}
                    <span className="muted">{s.open ? '🙋 פתוחה' : s.assigneeName}{s.trackedSec > 0 && ` · ⏱ ${fmtHMS(s.trackedSec)}`}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </form>

        <section className="card chat" aria-label="שיחה על המשימה">
          <h3>💬 שיחה על המשימה</h3>
          <div className="chat-log" role="log" aria-live="polite">
            {comments?.length === 0 && <p className="muted">עדיין אין הודעות. אפשר לכתוב הערה, או לשאול עובד מסוים שאלה.</p>}
            {comments?.map(c => (
              <div key={c.id} className={'msg' + (c.authorId === me.id ? ' mine' : '') + (c.toId ? ' q' : '')}>
                <div className="msg-head">
                  <b>{c.authorId === me.id ? 'אני' : c.authorName}</b>
                  {c.toId && <span className="tag">❓ שאלה אל {c.toId === me.id ? 'אליי' : c.toName}</span>}
                  <span className="muted">{stamp(c.createdAt)}</span>
                </div>
                {c.body && <p>{c.body}</p>}
                <FileList files={c.attachments ?? []} />
              </div>
            ))}
            <div ref={bottom} />
          </div>
          <form onSubmit={send} className="chat-form">
            <label>למי
              <select value={toId} onChange={e => setToId(e.target.value)}>
                <option value="">💬 הערה לכולם</option>
                {colleagues?.map(c => <option key={c.id} value={c.id}>❓ שאלה אל {c.name}</option>)}
              </select>
            </label>
            <textarea value={text} onChange={e => setText(e.target.value)} maxLength={2000} rows={3} required={!pending.length}
              placeholder={toId ? 'מה תרצו לשאול?' : 'כתבו הערה על המשימה…'} aria-label="תוכן ההודעה" />
            <FileList files={pending} onRemove={dropPending} />
            <input ref={fileInput} type="file" multiple onChange={onPick} hidden />
            <div className="btns">
              <button type="button" className="btn sm gh" onClick={() => fileInput.current?.click()} disabled={uploading || sending}>
                {uploading ? 'מעלה…' : '📎 צירוף קובץ'}
              </button>
              <button className="btn sm" disabled={sending || uploading || (!text.trim() && !pending.length)}>{sending ? 'שולח…' : toId ? 'שליחת שאלה' : 'שליחה'}</button>
            </div>
          </form>
        </section>
      </div>
    </>
  );
}
