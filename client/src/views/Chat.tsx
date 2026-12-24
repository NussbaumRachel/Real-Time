import { ChangeEvent, ClipboardEvent, DragEvent, FormEvent, KeyboardEvent, ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, uploadFile } from '../api';
import { useLoad, useSocketEvent } from '../util';
import { useToast } from '../toast';
import type { Me } from '../App';
import { Modal } from './TaskTimers';
import type { NewTaskDraft } from './tasks/model';
import { Attachment, FileList, MAX_FILE_MB, fmtSize, tooBig } from './Files';
import { ChatConversation, ChatMessage, isViewingChat, setActiveChat } from '../chatState';
import '../chat.css';

const TZ = 'Asia/Jerusalem';
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('');
const dayKey = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(iso));
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
const isImage = (name: string) => /\.(png|jpe?g|gif|webp)$/i.test(name);

/** כותרת יום בין הודעות: היום / אתמול / תאריך */
function dayLabel(iso: string) {
  const k = dayKey(iso);
  const today = dayKey(new Date().toISOString());
  const yesterday = dayKey(new Date(Date.now() - 86_400_000).toISOString());
  if (k === today) return 'היום';
  if (k === yesterday) return 'אתמול';
  return new Date(iso).toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long', timeZone: TZ });
}
/** זמן קצר לרשימת השיחות: שעה אם היום, אחרת תאריך */
const listTime = (iso: string) =>
  dayKey(iso) === dayKey(new Date().toISOString()) ? timeOf(iso) : new Date(iso).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', timeZone: TZ });

/** טקסט עם קישורים לחיצים. בונים אלמנטים של React (לא HTML), כך שאין חשש להזרקת קוד. */
function Linkify({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const re = /\bhttps?:\/\/[^\s<>"]+/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const url = m[0].replace(/[.,;:!?)]+$/, '');
    parts.push(text.slice(last, m.index));
    parts.push(<a key={m.index} href={url} target="_blank" rel="noopener noreferrer">{url}</a>);
    last = m.index + url.length;
  }
  parts.push(text.slice(last));
  return <>{parts}</>;
}

/** תמונות מוצגות כתמונה ממוזערת; שאר הקבצים כרשימה עם פתיחה והורדה */
function MessageFiles({ files, deleted, onRemove }: { files: Attachment[]; deleted: number; onRemove?: (f: Attachment) => void }) {
  if (!files.length && !deleted) return null;
  const images = files.filter(f => isImage(f.name));
  const others = files.filter(f => !isImage(f.name));
  return (
    <>
      {images.length > 0 && (
        <div className="cm-images">
          {images.map(f => (
            <span key={f.id} className="cm-image">
              <a href={`/api/attachments/${f.id}`} target="_blank" rel="noopener noreferrer" title={`${f.name} · ${fmtSize(f.size)}`}>
                <img src={`/api/attachments/${f.id}`} alt={f.name} loading="lazy" />
              </a>
              {onRemove && (
                <button type="button" className="cm-image-del" onClick={() => onRemove(f)} title="מחיקת התמונה" aria-label={`מחיקת ${f.name}`}>
                  <span className="material-symbols-outlined" aria-hidden>delete</span>
                </button>
              )}
            </span>
          ))}
        </div>
      )}
      <FileList files={others} onRemove={onRemove} />
      {deleted > 0 && (
        <small className="cm-deleted muted"><span className="material-symbols-outlined" aria-hidden>block</span>{deleted === 1 ? 'קובץ נמחק' : `${deleted} קבצים נמחקו`}</small>
      )}
    </>
  );
}

export default function Chat({ me, focusChatId, onFocusHandled, onNewTask }: { me: Me; focusChatId?: string | null; onFocusHandled?: () => void; onNewTask: (d: NewTaskDraft) => void }) {
  const notify = useToast();
  const { data: convs, reload, error } = useLoad<ChatConversation[]>(() => api('/chat/conversations'), []);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [newOpen, setNewOpen] = useState(false);

  // פתיחה מהתראה: עוברים לשיחה שבהתראה
  useEffect(() => {
    if (focusChatId) { setActiveId(focusChatId); onFocusHandled?.(); }
  }, [focusChatId, onFocusHandled]);
  // השיחה הפתוחה ידועה ל-Shell, כדי שלא יתריע עליה
  useEffect(() => { setActiveChat(activeId); return () => setActiveChat(null); }, [activeId]);

  // כל שינוי בצ'אט מרענן את הרשימה (מעט עובדים ושיחות, כך שזה זול ופשוט יותר מעדכון ידני)
  const refresh = useCallback(() => reload(), [reload]);
  useSocketEvent('chat:message', refresh);
  useSocketEvent('chat:conversation', useCallback((e: { id: string; deletedBy?: string; name?: string }) => {
    reload();
    if (!e.deletedBy) return;
    setActiveId(id => (id === e.id ? null : id));
    if (e.deletedBy !== me.id) notify(`הקבוצה "${e.name}" נמחקה`);
  }, [reload, me.id, notify]));
  useSocketEvent('chat:message-updated', refresh);
  useSocketEvent('chat:read', refresh);

  // שיחה שעוד לא הופיעה ברשימה (למשל נפתחה מהתראה רגע לפני הרענון) תוצג ברגע שהרשימה תתעדכן
  const active = convs?.find(c => c.id === activeId) ?? null;

  const shown = useMemo(() => {
    const q = search.trim();
    return (convs ?? []).filter(c => !q || c.name.includes(q) || c.members.some(m => m.name.includes(q)));
  }, [convs, search]);

  const opened = (c: ChatConversation) => { setNewOpen(false); reload(); setActiveId(c.id); };

  return (
    <div className={'chat-app' + (active ? ' has-active' : '')}>
      <section className="chat-list card" aria-label="רשימת שיחות">
        <div className="chat-list-head">
          <h2>💬 צ'אט</h2>
          <button className="btn sm" onClick={() => setNewOpen(true)}><span className="material-symbols-outlined" aria-hidden>edit_square</span>שיחה חדשה</button>
        </div>
        <input type="search" className="chat-search" placeholder="חיפוש שיחה או עובד…" value={search} onChange={e => setSearch(e.target.value)} aria-label="חיפוש שיחה" />
        {error && <p className="err-msg" role="alert">{error}</p>}
        <ul className="conv-list">
          {convs && shown.length === 0 && (
            <li className="muted conv-empty">{search ? 'לא נמצאו שיחות.' : 'עדיין אין שיחות. לחצו "שיחה חדשה" כדי לכתוב לעובד או לפתוח קבוצה.'}</li>
          )}
          {shown.map(c => (
            <li key={c.id}>
              <button className={'conv' + (c.id === activeId ? ' on' : '') + (c.unread ? ' unread' : '')} onClick={() => setActiveId(c.id)}>
                <span className={'avatar sm' + (c.kind === 'GROUP' ? ' grp' : '')} aria-hidden>
                  {c.kind === 'GROUP' ? <span className="material-symbols-outlined">group</span> : initials(c.name)}
                </span>
                <span className="conv-main">
                  <span className="conv-top"><b>{c.name}</b>{c.lastMessage && <small className="muted">{listTime(c.lastMessage.createdAt)}</small>}</span>
                  <span className="conv-prev">
                    <span className="muted">
                      {c.lastMessage
                        ? `${c.lastMessage.kind === 'TEXT' && c.kind === 'GROUP' ? `${c.lastMessage.authorId === me.id ? 'אני' : c.lastMessage.authorName}: ` : c.lastMessage.authorId === me.id && c.lastMessage.kind === 'TEXT' ? 'אני: ' : ''}${c.lastMessage.body || (c.lastMessage.files ? '📎 קובץ מצורף' : c.lastMessage.deletedFiles ? '🚫 קובץ נמחק' : '')}`
                        : c.kind === 'GROUP' ? `${c.members.length} משתתפים` : 'שיחה חדשה'}
                    </span>
                    {c.unread > 0 && <span className="badge" aria-label={`${c.unread} הודעות שלא נקראו`}>{c.unread}</span>}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      {active
        ? <Conversation key={active.id} me={me} conv={active} onBack={() => setActiveId(null)} onChanged={reload} onNewTask={onNewTask} />
        : (
          <section className="chat-pane card chat-placeholder">
            <span className="material-symbols-outlined" aria-hidden>forum</span>
            <p>בחרו שיחה מהרשימה, או פתחו שיחה חדשה עם עובד או קבוצה.</p>
          </section>
        )}

      {newOpen && <NewChat me={me} onClose={() => setNewOpen(false)} onOpened={opened} onError={m => notify(m, true)} />}
    </div>
  );
}

/** השורה הראשונה הופכת לכותרת, והודעה ארוכה נשמרת במלואה בתיאור */
function taskFromMessage(m: ChatMessage): NewTaskDraft {
  const body = m.body.trim(), first = body.split('\n')[0].trim();
  const title = first.length > 120 ? `${first.slice(0, 117)}…` : first;
  return { title, description: title === body ? '' : body.slice(0, 2000), source: `${m.authorName}: "${body.length > 400 ? `${body.slice(0, 400)}…` : body}"` };
}

/** חלון השיחה: הודעות, טעינת הודעות קודמות, כתיבה וצירוף קבצים (כפתור, הדבקה או גרירה) */
function Conversation({ me, conv, onBack, onChanged, onNewTask }: { me: Me; conv: ChatConversation; onBack: () => void; onChanged: () => void; onNewTask: (d: NewTaskDraft) => void }) {
  const notify = useToast();
  const [msgs, setMsgs] = useState<ChatMessage[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true); // לגלול לסוף כשמגיעה הודעה (רק אם המשתמש כבר בסוף)
  const keepFrom = useRef<number | null>(null); // שמירת מיקום הגלילה אחרי טעינת הודעות קודמות

  const markRead = useCallback(() => {
    if (isViewingChat(conv.id)) api(`/chat/conversations/${conv.id}/read`, { method: 'POST', body: {} }).catch(() => {});
  }, [conv.id]);

  useEffect(() => {
    let live = true;
    api<{ messages: ChatMessage[]; hasMore: boolean }>(`/chat/conversations/${conv.id}/messages`)
      .then(r => { if (live) { stick.current = true; setMsgs(r.messages); setHasMore(r.hasMore); markRead(); } })
      .catch(e => notify(e.message, true));
    return () => { live = false; };
  }, [conv.id, markRead, notify]);

  // חזרה לחלון (פוקוס) עם הודעות שלא נקראו: מסמנים כנקראו
  useEffect(() => {
    const onFocus = () => { if (conv.unread) markRead(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => { window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onFocus); };
  }, [conv.unread, markRead]);

  useSocketEvent('chat:message', useCallback((m: ChatMessage) => {
    if (m.conversationId !== conv.id) return;
    const el = logRef.current;
    stick.current = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 120 || m.authorId === me.id;
    setMsgs(l => (l && !l.some(x => x.id === m.id) ? [...l, m] : l));
    if (m.authorId !== me.id) markRead();
  }, [conv.id, me.id, markRead]));

  // קובץ נמחק מהודעה (על ידי או על ידי מישהו אחר)
  const replaceMsg = useCallback((m: ChatMessage) => {
    stick.current = false;
    setMsgs(l => l && l.map(x => (x.id === m.id ? m : x)));
  }, []);
  useSocketEvent('chat:message-updated', replaceMsg);
  const removeFile = async (f: Attachment) => {
    if (!window.confirm(`למחוק את "${f.name}"? הקובץ יימחק לכל המשתתפים, ואי אפשר לשחזר אותו.`)) return;
    try { replaceMsg(await api<ChatMessage>(`/chat/conversations/${conv.id}/attachments/${f.id}`, { method: 'DELETE' })); notify('הקובץ נמחק'); onChanged(); }
    catch (e: any) { notify(e.message, true); }
  };
  // קבוצה: היוצר או מנהל מוחק לכולם (אחרים יכולים לעזוב). שיחה אישית: כל צד מוחק רק אצלו.
  const isManager = me.role === 'MANAGER';
  const canDelete = conv.kind === 'DM' || conv.createdBy === me.id || isManager;
  const removeConversation = async () => {
    if (!window.confirm(conv.kind === 'GROUP'
      ? `למחוק את הקבוצה "${conv.name}"? כל ההודעות והקבצים יימחקו לכל המשתתפים, ואי אפשר לשחזר אותם.`
      : `למחוק את השיחה עם ${conv.name}? היא תימחק רק אצלך, ואי אפשר לשחזר אותה. אצל הצד השני היא תישאר.`)) return;
    try { await api(`/chat/conversations/${conv.id}`, { method: 'DELETE' }); notify('השיחה נמחקה'); onBack(); onChanged(); }
    catch (e: any) { notify(e.message, true); }
  };

  useLayoutEffect(() => {
    const el = logRef.current;
    if (!el || !msgs) return;
    if (keepFrom.current !== null) { el.scrollTop = el.scrollHeight - keepFrom.current; keepFrom.current = null; }
    else if (stick.current) el.scrollTop = el.scrollHeight;
  }, [msgs]);

  const loadOlder = async () => {
    if (!msgs?.length) return;
    setLoadingOlder(true);
    try {
      const r = await api<{ messages: ChatMessage[]; hasMore: boolean }>(`/chat/conversations/${conv.id}/messages?before=${encodeURIComponent(msgs[0].createdAt)}`);
      keepFrom.current = logRef.current ? logRef.current.scrollHeight - logRef.current.scrollTop : null;
      setMsgs(l => [...r.messages.filter(m => !l?.some(x => x.id === m.id)), ...(l ?? [])]);
      setHasMore(r.hasMore);
    } catch (e: any) { notify(e.message, true); }
    finally { setLoadingOlder(false); }
  };

  // ----- כתיבה -----
  const [text, setText] = useState('');
  const [pending, setPending] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(0);
  const [sending, setSending] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { textRef.current?.focus(); }, [conv.id]);

  const addFiles = async (files: File[]) => {
    if (!files.length) return;
    setUploading(n => n + files.length);
    for (const file of files) {
      try {
        if (tooBig(file)) { notify(`${file.name}: הקובץ גדול מדי (עד ${MAX_FILE_MB}MB)`, true); continue; }
        const a = await uploadFile<Attachment>(`/chat/conversations/${conv.id}/attachments`, file);
        setPending(p => [...p, a]);
      } catch (err: any) { notify(`${file.name}: ${err.message}`, true); }
      finally { setUploading(n => n - 1); }
    }
  };
  const onPick = (e: ChangeEvent<HTMLInputElement>) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; addFiles(f); };
  /** הדבקת תמונה (למשל צילום מסך) ישירות לתיבת הכתיבה */
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...e.clipboardData.files];
    if (files.length) { e.preventDefault(); addFiles(files.map((f, i) => (f.name === 'image.png' ? new File([f], `צילום מסך ${timeOf(new Date().toISOString()).replace(':', '-')}${i ? `-${i}` : ''}.png`, { type: f.type }) : f))); }
  };
  const onDrop = (e: DragEvent) => { e.preventDefault(); setDragOver(false); addFiles([...e.dataTransfer.files]); };
  const dropPending = async (f: Attachment) => {
    setPending(p => p.filter(x => x.id !== f.id));
    try { await api(`/attachments/${f.id}`, { method: 'DELETE' }); } catch { /* קובץ יתום לא מזיק */ }
  };

  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    if ((!text.trim() && !pending.length) || sending || uploading) return;
    setSending(true);
    try {
      const m = await api<ChatMessage>(`/chat/conversations/${conv.id}/messages`, { body: { body: text, attachmentIds: pending.map(f => f.id) } });
      stick.current = true;
      setMsgs(l => (l && !l.some(x => x.id === m.id) ? [...l, m] : l));
      setText('');
      setPending([]);
      onChanged();
    } catch (err: any) { notify(err.message, true); }
    finally { setSending(false); textRef.current?.focus(); }
  };
  /** Enter שולח, Shift+Enter שורה חדשה */
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
  };

  const other = conv.kind === 'DM' ? conv.members.find(m => m.id !== me.id) : undefined;
  const subtitle = conv.kind === 'GROUP'
    ? conv.members.map(m => (m.id === me.id ? 'אני' : m.name)).join(', ')
    : other && !other.active ? 'העובד אינו פעיל במערכת' : 'שיחה אישית';

  return (
    <section className={'chat-pane card' + (dragOver ? ' drag' : '')} aria-label={`שיחה: ${conv.name}`}
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragOver(true); } }}
      onDragLeave={e => { if (e.currentTarget === e.target) setDragOver(false); }}
      onDrop={onDrop}>
      <header className="chat-pane-head">
        <button className="icon-btn chat-back" onClick={onBack} aria-label="חזרה לרשימת השיחות"><span className="material-symbols-outlined flip" aria-hidden>arrow_back</span></button>
        <span className={'avatar sm' + (conv.kind === 'GROUP' ? ' grp' : '')} aria-hidden>
          {conv.kind === 'GROUP' ? <span className="material-symbols-outlined">group</span> : initials(conv.name)}
        </span>
        <div className="chat-pane-title">
          <b>{conv.name}</b>
          <small className="muted" title={subtitle}>{subtitle}</small>
        </div>
        {conv.kind === 'GROUP' && (
          <button className="btn sm gh" onClick={() => setInfoOpen(true)} title="פרטי הקבוצה" aria-label="פרטי הקבוצה"><span className="material-symbols-outlined" aria-hidden>group</span><span className="lbl">פרטי הקבוצה</span></button>
        )}
        {canDelete && (
          <button className="btn sm gh dn" onClick={removeConversation} title="מחיקת השיחה" aria-label="מחיקת השיחה"><span className="material-symbols-outlined" aria-hidden>delete</span><span className="lbl">מחיקה</span></button>
        )}
      </header>

      <div className="chat-log2" ref={logRef} role="log" aria-live="polite">
        {hasMore && (
          <button className="btn sm gh older" onClick={loadOlder} disabled={loadingOlder}>{loadingOlder ? 'טוען…' : 'טעינת הודעות קודמות'}</button>
        )}
        {!msgs && <p className="muted center-msg">טוען…</p>}
        {msgs?.length === 0 && <p className="muted center-msg">אין עדיין הודעות. כתבו את ההודעה הראשונה 👋</p>}
        {msgs?.map((m, i) => {
          const prev = msgs[i - 1];
          const newDay = !prev || dayKey(prev.createdAt) !== dayKey(m.createdAt);
          // הודעות רצופות של אותו כותב בתוך 5 דקות מוצגות בלי כותרת חוזרת
          const cont = !newDay && prev && prev.kind === 'TEXT' && m.kind === 'TEXT' && prev.authorId === m.authorId
            && Date.parse(m.createdAt) - Date.parse(prev.createdAt) < 5 * 60_000;
          const mine = m.authorId === me.id;
          return (
            <div key={m.id} className="cm-wrap">
              {newDay && <div className="cm-day"><span>{dayLabel(m.createdAt)}</span></div>}
              {m.kind === 'SYSTEM'
                ? <div className="cm-system">{m.body} · {timeOf(m.createdAt)}</div>
                : (
                  <div className={'cm' + (mine ? ' mine' : '') + (cont ? ' cont' : '')}>
                    {!cont && (
                      <div className="cm-head">
                        {conv.kind === 'GROUP' && !mine && <b>{m.authorName}</b>}
                        <small className="muted">{timeOf(m.createdAt)}</small>
                      </div>
                    )}
                    {m.body && <p><Linkify text={m.body} /></p>}
                    <MessageFiles files={m.attachments} deleted={m.deletedFiles} onRemove={mine || isManager ? removeFile : undefined} />
                    {m.body && (
                      <button type="button" className="cm-task" onClick={() => onNewTask(taskFromMessage(m))} title="פתיחת משימה חדשה עם תוכן ההודעה">
                        <span className="material-symbols-outlined" style={{ fontSize: 15 }} aria-hidden>add_task</span>משימה מההודעה
                      </button>
                    )}
                  </div>
                )}
            </div>
          );
        })}
      </div>

      <form className="chat-compose" onSubmit={send}>
        {pending.length > 0 && (
          <div className="pending">
            {pending.map(f => (
              <span key={f.id} className="pending-file">
                {isImage(f.name) ? <img src={`/api/attachments/${f.id}`} alt="" /> : <span className="material-symbols-outlined" aria-hidden>description</span>}
                <span className="pf-name" title={f.name}>{f.name}</span>
                <button type="button" className="icon-btn" onClick={() => dropPending(f)} aria-label={`הסרת ${f.name}`}><span className="material-symbols-outlined" aria-hidden>close</span></button>
              </span>
            ))}
          </div>
        )}
        <div className="compose-row">
          <input ref={fileInput} type="file" multiple onChange={onPick} hidden />
          <button type="button" className="icon-btn" onClick={() => fileInput.current?.click()} disabled={sending} title="צירוף קבצים ותמונות" aria-label="צירוף קבצים ותמונות">
            <span className="material-symbols-outlined" aria-hidden>attach_file</span>
          </button>
          <textarea ref={textRef} value={text} onChange={e => setText(e.target.value)} onKeyDown={onKey} onPaste={onPaste}
            rows={Math.min(6, Math.max(1, text.split('\n').length))} maxLength={4000}
            placeholder="כתבו הודעה…" title="Enter לשליחה, Shift+Enter לשורה חדשה" aria-label="תוכן ההודעה" />
          <button className="btn sm send" disabled={sending || uploading > 0 || (!text.trim() && !pending.length)} aria-label="שליחה">
            <span className="material-symbols-outlined flip" aria-hidden>send</span>
          </button>
        </div>
        {uploading > 0 && <small className="muted">מעלה {uploading} קבצים…</small>}
      </form>
      {dragOver && <div className="drop-hint" aria-hidden>שחררו כאן כדי לצרף</div>}

      {infoOpen && <GroupInfo me={me} conv={conv} onClose={() => setInfoOpen(false)} onChanged={onChanged} onLeft={() => { setInfoOpen(false); onBack(); onChanged(); }} />}
    </section>
  );
}

type Colleague = { id: string; name: string };

/** רשימת עובדים לבחירה, עם חיפוש */
function PeoplePicker({ people, selected, onToggle, single }: { people: Colleague[]; selected: Set<string>; onToggle: (id: string) => void; single?: boolean }) {
  const [q, setQ] = useState('');
  const shown = people.filter(p => p.name.includes(q.trim()));
  return (
    <div className="people">
      <input type="search" placeholder="חיפוש עובד…" value={q} onChange={e => setQ(e.target.value)} aria-label="חיפוש עובד" autoFocus />
      <ul>
        {shown.length === 0 && <li className="muted">לא נמצאו עובדים.</li>}
        {shown.map(p => (
          <li key={p.id}>
            {single
              ? <button type="button" className="person" onClick={() => onToggle(p.id)}><span className="avatar sm" aria-hidden>{initials(p.name)}</span>{p.name}</button>
              : (
                <label className="person">
                  <input type="checkbox" checked={selected.has(p.id)} onChange={() => onToggle(p.id)} />
                  <span className="avatar sm" aria-hidden>{initials(p.name)}</span>{p.name}
                </label>
              )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function NewChat({ onClose, onOpened, onError }: { me: Me; onClose: () => void; onOpened: (c: ChatConversation) => void; onError: (m: string) => void }) {
  const { data: people } = useLoad<Colleague[]>(() => api('/colleagues'), []);
  const [mode, setMode] = useState<'DM' | 'GROUP'>('DM');
  const [name, setName] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const toggle = (id: string) => setSel(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const openDm = async (userId: string) => {
    setBusy(true);
    try { onOpened(await api('/chat/conversations', { body: { kind: 'DM', userId } })); }
    catch (e: any) { onError(e.message); setBusy(false); }
  };
  const createGroup = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try { onOpened(await api('/chat/conversations', { body: { kind: 'GROUP', name, memberIds: [...sel] } })); }
    catch (err: any) { onError(err.message); setBusy(false); }
  };

  return (
    <Modal title="שיחה חדשה" onClose={onClose}>
      <div className="seg" role="tablist">
        <button role="tab" aria-selected={mode === 'DM'} className={mode === 'DM' ? 'on' : ''} onClick={() => setMode('DM')}>👤 שיחה אישית</button>
        <button role="tab" aria-selected={mode === 'GROUP'} className={mode === 'GROUP' ? 'on' : ''} onClick={() => setMode('GROUP')}>👥 קבוצה חדשה</button>
      </div>
      {!people ? <p className="muted">טוען…</p> : mode === 'DM'
        ? (
          <fieldset className="plain" disabled={busy}>
            <p className="muted">בחרו עובד כדי לפתוח איתו שיחה:</p>
            <PeoplePicker people={people} selected={sel} onToggle={openDm} single />
          </fieldset>
        )
        : (
          <form onSubmit={createGroup}>
            <fieldset className="plain" disabled={busy}>
              <label>שם הקבוצה<input value={name} onChange={e => setName(e.target.value)} required maxLength={80} placeholder="למשל: צוות פיתוח" /></label>
              <p className="muted">משתתפים ({sel.size} נבחרו):</p>
              <PeoplePicker people={people} selected={sel} onToggle={toggle} />
              <div className="btns">
                <button className="btn sm go" disabled={!name.trim() || !sel.size}>יצירת הקבוצה</button>
                <button type="button" className="btn sm gh" onClick={onClose}>ביטול</button>
              </div>
            </fieldset>
          </form>
        )}
    </Modal>
  );
}

/** פרטי קבוצה: משתתפים, שינוי שם, הוספת משתתפים ועזיבה */
function GroupInfo({ me, conv, onClose, onChanged, onLeft }: { me: Me; conv: ChatConversation; onClose: () => void; onChanged: () => void; onLeft: () => void }) {
  const notify = useToast();
  const { data: people } = useLoad<Colleague[]>(() => api('/colleagues'), []);
  const [name, setName] = useState(conv.name);
  const [adding, setAdding] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try { await fn(); if (ok) notify(ok); onChanged(); }
    catch (e: any) { notify(e.message, true); }
    finally { setBusy(false); }
  };
  const rename = (e: FormEvent) => { e.preventDefault(); run(() => api(`/chat/conversations/${conv.id}`, { method: 'PATCH', body: { name } }), 'שם הקבוצה עודכן'); };
  const add = () => run(async () => { await api(`/chat/conversations/${conv.id}/members`, { body: { memberIds: [...sel] } }); setAdding(false); setSel(new Set()); }, 'המשתתפים נוספו');
  const leave = async () => {
    if (!window.confirm(`לעזוב את הקבוצה "${conv.name}"? לא תוכלו לראות אותה יותר, אלא אם יוסיפו אתכם מחדש.`)) return;
    try { await api(`/chat/conversations/${conv.id}/members/me`, { method: 'DELETE' }); onLeft(); }
    catch (e: any) { notify(e.message, true); }
  };
  const inGroup = new Set(conv.members.map(m => m.id));
  const candidates = (people ?? []).filter(p => !inGroup.has(p.id));

  return (
    <Modal title="פרטי הקבוצה" onClose={onClose}>
      <fieldset className="plain" disabled={busy}>
        <form onSubmit={rename} className="row2 center">
          <label className="grow">שם הקבוצה<input value={name} onChange={e => setName(e.target.value)} required maxLength={80} /></label>
          <button className="btn sm gh" disabled={!name.trim() || name.trim() === conv.name}>שמירה</button>
        </form>
        <h4>משתתפים ({conv.members.length})</h4>
        <ul className="people-static">
          {conv.members.map(m => (
            <li key={m.id}><span className="avatar sm" aria-hidden>{initials(m.name)}</span>{m.id === me.id ? `${m.name} (אני)` : m.name}{!m.active && <small className="muted"> · לא פעיל</small>}</li>
          ))}
        </ul>
        {adding
          ? (
            <>
              <PeoplePicker people={candidates} selected={sel} onToggle={id => setSel(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; })} />
              <div className="btns">
                <button type="button" className="btn sm go" onClick={add} disabled={!sel.size}>הוספה ({sel.size})</button>
                <button type="button" className="btn sm gh" onClick={() => { setAdding(false); setSel(new Set()); }}>ביטול</button>
              </div>
            </>
          )
          : (
            <div className="btns">
              <button type="button" className="btn sm gh" onClick={() => setAdding(true)} disabled={!people || !candidates.length}>➕ הוספת משתתפים</button>
              <button type="button" className="btn sm gh dn" onClick={leave}>🚪 עזיבת הקבוצה</button>
              <button type="button" className="btn sm" onClick={onClose}>סגירה</button>
            </div>
          )}
      </fieldset>
    </Modal>
  );
}
