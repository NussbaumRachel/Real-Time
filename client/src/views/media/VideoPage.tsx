import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { useLoad, useSocketEvent } from '../../util';
import { Modal } from '../TaskTimers';
import Player, { PlayerHandle } from './Player';
import UploadCenter from './UploadCenter';
import Workspace from './Workspace';
import SharePanel from './SharePanel';
import type { LibCtx } from './Library';
import { Menu, StatusPill } from './Library';
import { APPROVAL, fmtBytes, fmtDate, fmtDur, fmtRelative, MediaComment, resolution, STATUS, STATUS_ORDER, Version, VideoDetail } from './types';

type Tab = 'comments' | 'versions' | 'details' | 'sources' | 'share' | 'history';

export default function VideoPage({ id, ctx, stamp, onBack, notify }: {
  id: string; ctx: LibCtx; stamp: number; onBack: () => void; onOpen: (id: string | null) => void; notify: (m: string, err?: boolean) => void;
}) {
  const [live, setLive] = useState(0);
  const { data: v, error, reload } = useLoad<VideoDetail>(() => api(`/media/videos/${id}`), [id, stamp, live]);
  const { data: comments, reload: reloadComments } = useLoad<MediaComment[]>(() => api(`/media/videos/${id}/comments`), [id, live]);
  const { data: assets } = useLoad<any[]>(() => api(`/media/videos/${id}/assets`), [id, live]);
  const [playId, setPlayId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('comments');
  const [uploading, setUploading] = useState(false);
  const [decision, setDecision] = useState<null | 'APPROVED' | 'CHANGES_REQUESTED' | 'REJECTED'>(null);
  const [thumbOpen, setThumbOpen] = useState(false);
  const [now, setNow] = useState(0);
  const player = useRef<PlayerHandle>(null);
  const [focusComment, setFocusComment] = useState<string | null>(null);

  useSocketEvent('video:updated', useCallback((p: { id: string }) => { if (p.id === id) setLive(x => x + 1); }, [id]));
  useSocketEvent('video:comment', useCallback((p: { videoId: string }) => { if (p.videoId === id) reloadComments(); }, [id, reloadComments]));
  // בזמן עיבוד: בדיקה חוזרת עד שהנתונים מוכנים (גם אם אירוע ה-socket פוספס)
  const pending = v?.versions.some(x => x.processing === 'PENDING');
  useEffect(() => { if (!pending) return; const t = setInterval(() => setLive(x => x + 1), 4000); return () => clearInterval(t); }, [pending]);

  if (error) return (
    <div className="ml">
      <button className="btn sm gh" onClick={onBack}><span className="material-symbols-outlined flip" aria-hidden>arrow_back</span>חזרה לספרייה</button>
      <div className="ml-empty"><span className="material-symbols-outlined" aria-hidden>error</span><h3>{error}</h3><p className="muted">ייתכן שהסרטון נמחק או שאין לך הרשאה לצפות בו.</p></div>
    </div>
  );
  if (!v) return <div className="ml" aria-busy="true"><div className="sk sk-h1" /><div className="ml-vp"><div className="sk sk-player" /><div className="sk sk-side" /></div></div>;

  const ver: Version | undefined = v.versions.find(x => x.id === (playId ?? v.current?.id)) ?? v.versions[0];
  const isCurrent = ver && ver.id === v.current?.id;
  const subs = (assets ?? []).filter(a => a.kind === 'SUBTITLE' && (!a.versionId || a.versionId === ver?.id))
    .map(a => ({ src: a.vttUrl, lang: a.lang ?? 'he', label: a.lang === 'en' ? 'English' : a.lang === 'ar' ? 'العربية' : 'עברית' }));
  const markers = (comments ?? []).filter(c => c.timecodeSec !== null && !c.parentId && !c.deleted && (!c.versionId || c.versionId === ver?.id))
    .map(c => ({ id: c.id, sec: c.timecodeSec!, label: c.body.slice(0, 60), resolved: !!c.resolvedAt }));

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try { await fn(); notify(ok); setLive(x => x + 1); } catch (e: any) { notify(e.message, true); }
  };
  const res = ver ? resolution(ver.width, ver.height) : null;
  const tabs: { id: Tab; label: string; icon: string; badge?: number; show: boolean }[] = [
    { id: 'comments', label: 'הערות ובקשות תיקון', icon: 'forum', badge: v.openComments, show: true },
    { id: 'versions', label: 'גרסאות', icon: 'layers', badge: v.versions.length, show: true },
    { id: 'details', label: 'פרטים', icon: 'info', show: true },
    { id: 'sources', label: 'סטודיו יצירה', icon: 'auto_awesome', show: v.canSeeSources },
    { id: 'share', label: 'שיתוף ללקוח', icon: 'share', show: ctx.can('videos:share') },
    { id: 'history', label: 'היסטוריית אישורים', icon: 'history', badge: v.approvals.length, show: true },
  ];

  return (
    <div className="ml ml-page">
      <nav className="ml-crumbs" aria-label="מיקום">
        <button className="link" onClick={onBack}><span className="material-symbols-outlined flip" aria-hidden>arrow_back</span>ספריית סרטונים</button>
        {v.projectName && <><span aria-hidden>/</span><span>{v.projectName}</span></>}
      </nav>
      <header className="ml-vhead">
        <div>
          <div className="ml-vhead-pills">
            <StatusPill s={v.status} />
            {v.categoryName && <span className="tag">{v.categoryName}</span>}
            {v.visibility === 'RESTRICTED' && <span className="tag"><span className="material-symbols-outlined" aria-hidden>lock</span> מוגבל</span>}
            {v.deletedAt && <span className="ml-st t-bad">בסל המחזור</span>}
          </div>
          <h1>{v.title}</h1>
          <p className="sub">{[v.customer, v.projectName, v.responsibleName && `אחראי: ${v.responsibleName}`].filter(Boolean).join(' · ') || 'ללא לקוח ופרויקט'}</p>
        </div>
        <div className="ml-vhead-acts">
          {ctx.can('videos:upload') && !v.deletedAt && (
            <button className="btn sm" onClick={() => setUploading(true)}><span className="material-symbols-outlined" aria-hidden>upload</span>גרסה חדשה</button>
          )}
          {ctx.can('videos:approve') && ver && ver.processing !== 'FAILED' && (
            <>
              <button className="btn sm go" onClick={() => setDecision('APPROVED')}><span className="material-symbols-outlined" aria-hidden>verified</span>אישור</button>
              <button className="btn sm br" onClick={() => setDecision('CHANGES_REQUESTED')}><span className="material-symbols-outlined" aria-hidden>build</span>בקשת תיקונים</button>
            </>
          )}
          <Menu label={v.title} items={[
            ...(ctx.can('videos:approve') && ver && !ver.isFinal ? [{ label: `סימון V${ver.number} כגרסה סופית`, icon: 'workspace_premium', run: () => act(() => api(`/media/versions/${ver.id}/final`, { body: {} }), 'הגרסה סומנה כסופית ✔') }] : []),
            ...(ctx.can('videos:approve') && ver ? [{ label: 'דחיית הגרסה', icon: 'block', run: () => setDecision('REJECTED') }] : []),
            ...(ctx.can('videos:edit') && ver ? [{ label: 'תמונה ממוזערת', icon: 'image', run: () => setThumbOpen(true) }] : []),
            ...(ctx.can('videos:download') && ver ? [{ label: `הורדת V${ver.number}`, icon: 'download', run: () => { location.href = `/api/media/versions/${ver.id}/download`; } }] : []),
            { label: 'העתקת קישור פנימי', icon: 'link', run: () => { navigator.clipboard?.writeText(`${location.origin}/#/videos/${v.id}`); notify('הקישור הועתק'); } },
            ...(ctx.can('videos:delete') && !v.deletedAt ? [{ label: 'העברה לסל המחזור', icon: 'delete', danger: true, run: () => { if (confirm(`להעביר את "${v.title}" לסל המחזור?`)) act(() => api(`/media/videos/${v.id}`, { method: 'DELETE' }), 'הסרטון הועבר לסל המחזור.').then(onBack); } }] : []),
          ]} />
        </div>
      </header>

      <div className="ml-vp">
        <section className="ml-stage" aria-label="נגן">
          {!ver ? (
            <div className="ml-noplay"><span className="material-symbols-outlined" aria-hidden>video_file</span><p>עדיין לא הועלה קובץ לסרטון הזה.</p>
              {ctx.can('videos:upload') && <button className="btn sm" onClick={() => setUploading(true)}>העלאת קובץ</button>}</div>
          ) : ver.processing === 'PENDING' && ver.size === 0 ? (
            <div className="ml-noplay"><span className="pl-spin static"><i /></span><p>הגרסה בהמרה ל-MP4… זה יכול לקחת זמן.</p></div>
          ) : (
            <>
              {ver.playable === false && (
                <div className="ml-warn" role="alert">
                  <span className="material-symbols-outlined" aria-hidden>warning</span>
                  <span>הפורמט ({ver.container.toUpperCase()}{ver.videoCodec ? ` / ${ver.videoCodec}` : ''}) כנראה לא ינוגן בדפדפן.
                    {ctx.config.transcodeEnabled
                      ? <> <button className="link" onClick={() => act(() => api(`/media/versions/${ver.id}/transcode`, { body: {} }), 'ההמרה נוספה לתור. גרסת MP4 חדשה תיווצר.')}>המרה ל-MP4</button></>
                      : ' אפשר להוריד ולהמיר במחשב (למשל ffmpeg -i in.mov -c:v libx264 -c:a aac out.mp4) ולהעלות כגרסה חדשה.'}
                  </span>
                </div>
              )}
              <Player ref={player} key={ver.id} src={ver.streamUrl} poster={ver.thumbUrl ?? v.thumbUrl} tracks={subs} markers={markers} title={v.title}
                downloadUrl={ctx.can('videos:download') ? `/api/media/versions/${ver.id}/download` : null} onTime={setNow}
                onMarker={cid => { setTab('comments'); setFocusComment(cid); }} />
              <div className="ml-verbar">
                <span className="ml-verbar-v">
                  V{ver.number}{ver.label && ` · ${ver.label}`} {isCurrent ? <span className="tag">נוכחית</span> : <span className="tag t-gold">גרסה קודמת</span>}
                  {ver.isFinal && <span className="tag t-good">★ סופית</span>}
                  <span className={'ml-ap t-' + (APPROVAL[ver.approval]?.tone ?? 'mute')}>{APPROVAL[ver.approval]?.label ?? ver.approval}</span>
                </span>
                <span className="ml-tech">
                  {[fmtDur(ver.durationSec), res && `${res.tag} ${res.text}`, ver.fps && `${ver.fps}fps`, ver.videoCodec?.toUpperCase(), fmtBytes(ver.size)].filter(Boolean).join(' · ')}
                  {ver.processing === 'PENDING' && ' · מעבד נתונים…'}
                  {ver.processing === 'FAILED' && <span className="dn"> · העיבוד נכשל: {ver.processingError}</span>}
                </span>
                {!isCurrent && ctx.can('videos:edit') && (
                  <button className="btn sm gh" onClick={() => act(() => api(`/media/versions/${ver.id}/current`, { body: {} }), `V${ver.number} שוחזרה כגרסה הנוכחית ✔`)}>שחזור כנוכחית</button>
                )}
              </div>
              {v.versions.length > 1 && (
                <div className="ml-vchips" role="tablist" aria-label="בחירת גרסה לניגון">
                  {v.versions.map(x => (
                    <button key={x.id} role="tab" aria-selected={x.id === ver.id} className={x.id === ver.id ? 'on' : ''} onClick={() => setPlayId(x.id)}>
                      V{x.number}{x.isFinal && ' ★'}{x.id === v.current?.id && ' •'}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </section>

        <section className="ml-side card" aria-label="פרטי הסרטון">
          <dl className="ml-facts">
            <div><dt>לקוח</dt><dd>{v.customer ?? '—'}</dd></div>
            <div><dt>פרויקט</dt><dd>{v.projectName ?? '—'}</dd></div>
            <div><dt>אחראי</dt><dd>{v.responsibleName ?? '—'}</dd></div>
            <div><dt>משימה</dt><dd>{v.taskTitle ?? '—'}</dd></div>
            <div><dt>שפה</dt><dd>{({ he: 'עברית', en: 'אנגלית', ar: 'ערבית' } as Record<string, string>)[v.language] ?? v.language}</dd></div>
            <div><dt>גרסאות</dt><dd>{v.versions.length}</dd></div>
            <div><dt>נוצר</dt><dd>{fmtDate(v.createdAt)} · {v.createdByName}</dd></div>
            <div><dt>עודכן</dt><dd title={fmtDate(v.updatedAt, true)}>{fmtRelative(v.updatedAt)}</dd></div>
          </dl>
          {v.tags.length > 0 && <div className="ml-tags">{v.tags.map(t => <span key={t} className="tag">#{t}</span>)}</div>}
          {v.description && <p className="pre ml-desc">{v.description}</p>}
          {v.tasks.length > 0 && (
            <div className="ml-linked">
              <h4>משימות מקושרות</h4>
              <ul>{v.tasks.map(t => <li key={t.id}><span className={'tag' + (t.status === 'DONE' ? ' t-good' : '')}>{({ TODO: 'לביצוע', DOING: 'בתהליך', DONE: 'הושלם' } as Record<string, string>)[t.status]}</span> {t.title}{t.assigneeName && <small className="muted"> · {t.assigneeName}</small>}</li>)}</ul>
            </div>
          )}
        </section>
      </div>

      <div className="ml-tabs" role="tablist" aria-label="אזורי הסרטון">
        {tabs.filter(t => t.show).map(t => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
            <span className="material-symbols-outlined" aria-hidden>{t.icon}</span>{t.label}{t.badge ? <span className="ml-badge">{t.badge}</span> : null}
          </button>
        ))}
      </div>
      <div className="ml-tabpanel" role="tabpanel">
        {tab === 'comments' && (
          <Comments v={v} ver={ver} comments={comments ?? []} ctx={ctx} now={now} focus={focusComment} onFocused={() => setFocusComment(null)}
            onSeek={sec => player.current?.seek(sec)} reload={() => { reloadComments(); setLive(x => x + 1); }} notify={notify} />
        )}
        {tab === 'versions' && <Versions v={v} ctx={ctx} playing={ver?.id} onPlay={x => { setPlayId(x); window.scrollTo({ top: 0, behavior: 'smooth' }); }} act={act} />}
        {tab === 'details' && <Details v={v} ctx={ctx} onSaved={() => { reload(); ctx.reloadMeta(); }} notify={notify} />}
        {tab === 'sources' && <Workspace v={v} ctx={ctx} notify={notify} />}
        {tab === 'share' && <SharePanel v={v} ctx={ctx} notify={notify} />}
        {tab === 'history' && <History v={v} />}
      </div>

      {uploading && (
        <UploadCenter config={ctx.config} categories={ctx.categories} projects={ctx.projects} customers={ctx.customers} versionOf={{ id: v.id, title: v.title }}
          onClose={() => { setUploading(false); setPlayId(null); setLive(x => x + 1); }} onUploaded={() => setLive(x => x + 1)} />
      )}
      {decision && ver && <DecisionDialog kind={decision} ver={ver} onClose={() => setDecision(null)} onDone={() => { setDecision(null); setLive(x => x + 1); }} notify={notify} />}
      {thumbOpen && ver && <ThumbDialog v={v} ver={ver} at={now} onClose={() => setThumbOpen(false)} onDone={() => { setThumbOpen(false); setLive(x => x + 1); }} notify={notify} />}
    </div>
  );
}

const fmtTc = (s: number) => fmtDur(s);

function Comments({ v, ver, comments, ctx, now, focus, onFocused, onSeek, reload, notify }: {
  v: VideoDetail; ver?: Version; comments: MediaComment[]; ctx: LibCtx; now: number; focus: string | null; onFocused: () => void;
  onSeek: (sec: number) => void; reload: () => void; notify: (m: string, e?: boolean) => void;
}) {
  const [body, setBody] = useState('');
  const [useTime, setUseTime] = useState(true);
  const [kind, setKind] = useState<'COMMENT' | 'CHANGE_REQUEST'>('COMMENT');
  const [mentions, setMentions] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [showResolved, setShowResolved] = useState(true);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [reply, setReply] = useState('');
  const [taskFor, setTaskFor] = useState<MediaComment | null>(null);
  const roots = comments.filter(c => !c.parentId && (showResolved || !c.resolvedAt));
  const replies = (id: string) => comments.filter(c => c.parentId === id);

  useEffect(() => {
    if (!focus) return;
    document.getElementById(`cm-${focus}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const t = setTimeout(onFocused, 2000);
    return () => clearTimeout(t);
  }, [focus, onFocused]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!body.trim()) return;
    setBusy(true);
    try {
      await api(`/media/videos/${v.id}/comments`, { body: { body, versionId: ver?.id ?? null, timecodeSec: useTime && ver ? Math.round(now * 10) / 10 : null, mentions, kind } });
      setBody(''); setMentions([]); setKind('COMMENT');
      reload();
    } catch (err: any) { notify(err.message, true); }
    finally { setBusy(false); }
  };
  const sendReply = async (parentId: string) => {
    if (!reply.trim()) return;
    try { await api(`/media/videos/${v.id}/comments`, { body: { body: reply, parentId } }); setReply(''); setReplyTo(null); reload(); }
    catch (err: any) { notify(err.message, true); }
  };
  const resolve = async (c: MediaComment) => {
    try { await api(`/media/comments/${c.id}`, { method: 'PATCH', body: { resolved: !c.resolvedAt } }); reload(); } catch (err: any) { notify(err.message, true); }
  };
  const del = async (c: MediaComment) => {
    if (!confirm('למחוק את ההערה?')) return;
    try { await api(`/media/comments/${c.id}`, { method: 'DELETE' }); reload(); } catch (err: any) { notify(err.message, true); }
  };
  const people = ctx.people.filter(p => p.id !== ctx.me.id);

  return (
    <div className="ml-comments">
      <form className="ml-composer card" onSubmit={send}>
        <div className="ml-composer-top">
          <div className="seg flat" role="radiogroup" aria-label="סוג ההערה">
            <button type="button" className={kind === 'COMMENT' ? 'on' : ''} onClick={() => setKind('COMMENT')} aria-pressed={kind === 'COMMENT'}>💬 הערה</button>
            <button type="button" className={kind === 'CHANGE_REQUEST' ? 'on' : ''} onClick={() => setKind('CHANGE_REQUEST')} aria-pressed={kind === 'CHANGE_REQUEST'}>🛠 בקשת תיקון</button>
          </div>
          {ver && (
            <label className="check ml-tc-check">
              <input type="checkbox" checked={useTime} onChange={e => setUseTime(e.target.checked)} />
              בנקודת הזמן <b className="ml-tc" dir="ltr">{fmtTc(now)}</b>
            </label>
          )}
        </div>
        <textarea value={body} onChange={e => setBody(e.target.value)} rows={3} maxLength={4000} placeholder="לדוגמה: להחליף את הלוגו של הלקוח בגרסה המעודכנת" aria-label="תוכן ההערה"
          onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) send(e as unknown as FormEvent); }} />
        <div className="ml-composer-bot">
          <label className="ml-mention">
            <span className="material-symbols-outlined" aria-hidden>alternate_email</span>
            <select value="" onChange={e => e.target.value && setMentions(m => [...new Set([...m, e.target.value])])} aria-label="תיוג עובד">
              <option value="">תיוג עובד…</option>{people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          {mentions.map(mid => (
            <span key={mid} className="tag ml-chip">@{ctx.people.find(p => p.id === mid)?.name}
              <button type="button" onClick={() => setMentions(m => m.filter(x => x !== mid))} aria-label="הסרת תיוג">×</button></span>
          ))}
          <button className="btn sm go ms-auto" disabled={busy || !body.trim()}>{busy ? 'שולח…' : 'הוספה'}</button>
        </div>
      </form>

      <div className="row2 center ml-cm-head">
        <b>{roots.length} הערות</b>
        <label className="check ms-auto"><input type="checkbox" checked={showResolved} onChange={e => setShowResolved(e.target.checked)} /> להציג גם הערות שטופלו</label>
      </div>
      {roots.length === 0 && <div className="ml-empty sm"><span className="material-symbols-outlined" aria-hidden>forum</span><p className="muted">אין עדיין הערות. עצרו את הסרטון בנקודה הרצויה וכתבו מה לתקן.</p></div>}
      <ul className="ml-cm-list">
        {roots.map(c => (
          <li key={c.id} id={`cm-${c.id}`} className={'ml-cm-item' + (c.resolvedAt ? ' done' : '') + (c.kind === 'CHANGE_REQUEST' ? ' req' : '') + (focus === c.id ? ' focus' : '')}>
            <div className="ml-cm-row">
              {c.timecodeSec !== null && <button className="ml-tc" dir="ltr" onClick={() => onSeek(c.timecodeSec!)} aria-label={`מעבר ל-${fmtTc(c.timecodeSec)}`}>▶ {fmtTc(c.timecodeSec)}</button>}
              <b>{c.authorName}</b>
              {c.versionNumber && <span className="tag">V{c.versionNumber}</span>}
              {c.kind === 'CHANGE_REQUEST' && <span className="tag t-bad">בקשת תיקון</span>}
              {c.taskId && <span className={'tag' + (c.taskStatus === 'DONE' ? ' t-good' : ' t-gold')}>משימה: {({ TODO: 'לביצוע', DOING: 'בתהליך', DONE: 'הושלמה' } as Record<string, string>)[c.taskStatus ?? 'TODO']}</span>}
              {c.resolvedAt && <span className="tag t-good">✔ טופל{c.resolvedByName && ` · ${c.resolvedByName}`}</span>}
              <small className="muted ms-auto" title={fmtDate(c.createdAt, true)}>{fmtRelative(c.createdAt)}</small>
            </div>
            <p className="ml-cm-body">{c.deleted ? <i className="muted">ההערה נמחקה</i> : c.body}</p>
            {c.mentions.length > 0 && <small className="muted">תויגו: {c.mentions.map(mid => ctx.people.find(p => p.id === mid)?.name ?? '').filter(Boolean).join(', ')}</small>}
            {!c.deleted && (
              <div className="ml-cm-acts">
                <button className="link" onClick={() => { setReplyTo(replyTo === c.id ? null : c.id); setReply(''); }}>השבה</button>
                {(c.authorId === ctx.me.id || ctx.can('videos:edit')) && <button className="link" onClick={() => resolve(c)}>{c.resolvedAt ? 'פתיחה מחדש' : 'סימון כטופל'}</button>}
                {!c.taskId && ctx.can('videos:edit') && <button className="link" onClick={() => setTaskFor(c)}>יצירת משימת תיקון</button>}
                {(c.authorId === ctx.me.id || ctx.me.role === 'MANAGER') && <button className="link dn" onClick={() => del(c)}>מחיקה</button>}
              </div>
            )}
            {replies(c.id).length > 0 && (
              <ul className="ml-replies">
                {replies(c.id).map(rp => (
                  <li key={rp.id}><b>{rp.authorName}</b> <small className="muted">{fmtRelative(rp.createdAt)}</small><p>{rp.deleted ? <i className="muted">נמחק</i> : rp.body}</p></li>
                ))}
              </ul>
            )}
            {replyTo === c.id && (
              <div className="ml-reply">
                <input value={reply} onChange={e => setReply(e.target.value)} placeholder="כתבו תגובה…" autoFocus maxLength={4000} aria-label="תגובה"
                  onKeyDown={e => e.key === 'Enter' && sendReply(c.id)} />
                <button className="btn sm" onClick={() => sendReply(c.id)} disabled={!reply.trim()}>שליחה</button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {taskFor && <TaskDialog c={taskFor} v={v} ctx={ctx} onClose={() => setTaskFor(null)} onDone={() => { setTaskFor(null); reload(); }} notify={notify} />}
    </div>
  );
}

function TaskDialog({ c, v, ctx, onClose, onDone, notify }: { c: MediaComment; v: VideoDetail; ctx: LibCtx; onClose: () => void; onDone: () => void; notify: (m: string, e?: boolean) => void }) {
  const isM = ctx.me.role === 'MANAGER';
  const [assignee, setAssignee] = useState<string>(v.responsibleId && isM ? v.responsibleId : isM ? '' : ctx.me.id);
  const [due, setDue] = useState('');
  const [priority, setPriority] = useState(2);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const r = await api(`/media/comments/${c.id}/task`, { body: { assigneeId: assignee || null, dueDate: due || null, priority } });
      notify(`נוצרה משימה: ${r.title}`); onDone();
    } catch (e: any) { notify(e.message, true); } finally { setBusy(false); }
  };
  return (
    <Modal title="יצירת משימת תיקון" onClose={onClose}>
      <blockquote className="question">{c.timecodeSec !== null && <b dir="ltr">{fmtTc(c.timecodeSec)} — </b>}{c.body}</blockquote>
      <p className="muted">המשימה תיווצר במודול המשימות{v.projectName ? `, בפרויקט "${v.projectName}"` : ''}, ותקושר להערה.</p>
      <label className="mt-s">אחראי
        <select value={assignee} onChange={e => setAssignee(e.target.value)}>
          <option value="">פתוחה לכל הצוות</option>
          {(isM ? ctx.people : ctx.people.filter(p => p.id === ctx.me.id)).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <div className="row2 mt-s">
        <label>תאריך יעד<input type="date" value={due} onChange={e => setDue(e.target.value)} /></label>
        <label>עדיפות<select value={priority} onChange={e => setPriority(Number(e.target.value))}><option value={1}>נמוכה</option><option value={2}>רגילה</option><option value={3}>גבוהה</option></select></label>
      </div>
      <div className="btns"><button className="btn sm go" onClick={submit} disabled={busy}>{busy ? 'יוצר…' : 'יצירת משימה'}</button><button className="btn sm gh" onClick={onClose}>ביטול</button></div>
    </Modal>
  );
}

function Versions({ v, ctx, playing, onPlay, act }: { v: VideoDetail; ctx: LibCtx; playing?: string; onPlay: (id: string) => void; act: (fn: () => Promise<unknown>, ok: string) => void }) {
  const [cmp, setCmp] = useState<string[]>([]);
  const [edit, setEdit] = useState<Version | null>(null);
  const pair = cmp.length === 2 ? cmp.map(id => v.versions.find(x => x.id === id)!).sort((a, b) => a.number - b.number) : null;
  return (
    <>
      <p className="muted mb-s">כל גרסה נשמרת עם הקובץ המקורי. העלאת גרסה חדשה אף פעם לא דורסת גרסה קודמת. סמנו שתי גרסאות כדי להשוות ביניהן.</p>
      <ul className="ml-versions">
        {v.versions.map(x => {
          const res = resolution(x.width, x.height);
          return (
            <li key={x.id} className={'ml-vitem' + (x.id === playing ? ' on' : '')}>
              <label className="ml-vcmp" title="השוואה"><input type="checkbox" checked={cmp.includes(x.id)} onChange={e => setCmp(c => e.target.checked ? [...c, x.id].slice(-2) : c.filter(y => y !== x.id))} aria-label={`השוואת V${x.number}`} /></label>
              <button className="ml-vthumb" onClick={() => onPlay(x.id)} aria-label={`ניגון V${x.number}`}>
                {x.thumbUrl ? <img src={x.thumbUrl} alt="" loading="lazy" /> : <span className="ml-th-ph"><span className="material-symbols-outlined" aria-hidden>movie</span></span>}
                <span className="ml-ver">V{x.number}</span>
              </button>
              <div className="ml-vinfo">
                <div className="ml-cm-row">
                  <b>V{x.number}{x.label && ` — ${x.label}`}</b>
                  {x.id === v.current?.id && <span className="tag">נוכחית</span>}
                  {x.isFinal && <span className="tag t-good">★ סופית</span>}
                  <span className={'ml-ap t-' + (APPROVAL[x.approval]?.tone ?? 'mute')}>{APPROVAL[x.approval]?.label}</span>
                  {x.derivedFromId && <span className="tag">המרה</span>}
                </div>
                {x.description && <p className="ml-cm-body">{x.description}</p>}
                <small className="muted">{fmtDate(x.createdAt, true)} · {x.uploadedByName} · {x.originalName}</small>
                <small className="muted d-block">{[fmtDur(x.durationSec), res?.text, x.fps && `${x.fps}fps`, x.videoCodec, x.audioCodec, fmtBytes(x.size)].filter(Boolean).join(' · ')}
                  {x.processing === 'PENDING' && ' · בעיבוד…'}{x.processing === 'FAILED' && <span className="dn"> · {x.processingError}</span>}</small>
              </div>
              <Menu label={`V${x.number}`} items={[
                { label: 'ניגון', icon: 'play_arrow', run: () => onPlay(x.id) },
                ...(ctx.can('videos:edit') && x.id !== v.current?.id ? [{ label: 'שחזור כגרסה נוכחית', icon: 'restore', run: () => act(() => api(`/media/versions/${x.id}/current`, { body: {} }), `V${x.number} שוחזרה ✔`) }] : []),
                ...(ctx.can('videos:approve') && !x.isFinal ? [{ label: 'סימון כסופית', icon: 'workspace_premium', run: () => act(() => api(`/media/versions/${x.id}/final`, { body: {} }), 'סומנה כסופית ✔') }] : []),
                ...(ctx.can('videos:edit') ? [{ label: 'עריכת תווית ותיאור', icon: 'edit', run: () => setEdit(x) }] : []),
                ...(ctx.can('videos:download') ? [{ label: 'הורדה', icon: 'download', run: () => { location.href = `/api/media/versions/${x.id}/download`; } }] : []),
              ]} />
            </li>
          );
        })}
      </ul>
      {pair && (
        <div className="card mt">
          <h3>השוואת V{pair[0].number} ↔ V{pair[1].number}</h3>
          <div className="tablewrap">
            <table className="ml-cmp">
              <thead><tr><th>מאפיין</th><th>V{pair[0].number}</th><th>V{pair[1].number}</th></tr></thead>
              <tbody>
                {([
                  ['תווית', (x: Version) => x.label ?? '—'], ['תאריך', (x: Version) => fmtDate(x.createdAt, true)], ['הועלה ע״י', (x: Version) => x.uploadedByName ?? '—'],
                  ['משך', (x: Version) => fmtDur(x.durationSec)], ['רזולוציה', (x: Version) => resolution(x.width, x.height)?.text ?? '—'], ['קצב פריימים', (x: Version) => x.fps ? `${x.fps}` : '—'],
                  ['קודק וידאו', (x: Version) => x.videoCodec ?? '—'], ['קודק אודיו', (x: Version) => x.audioCodec ?? '—'], ['גודל', (x: Version) => fmtBytes(x.size)],
                  ['קצב נתונים', (x: Version) => x.bitrate ? `${Math.round(x.bitrate / 1000).toLocaleString('he-IL')} kbps` : '—'], ['סטטוס אישור', (x: Version) => APPROVAL[x.approval]?.label ?? x.approval],
                  ['תיאור', (x: Version) => x.description ?? '—'],
                ] as [string, (x: Version) => string][]).map(([k, f]) => (
                  <tr key={k} className={f(pair[0]) !== f(pair[1]) ? 'diff' : ''}><td>{k}</td><td>{f(pair[0])}</td><td>{f(pair[1])}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {edit && <EditVersion x={edit} onClose={() => setEdit(null)} onSave={(label, description) => { act(() => api(`/media/versions/${edit.id}`, { method: 'PATCH', body: { label, description } }), 'הגרסה עודכנה'); setEdit(null); }} />}
    </>
  );
}
function EditVersion({ x, onClose, onSave }: { x: Version; onClose: () => void; onSave: (label: string | null, description: string | null) => void }) {
  const [label, setLabel] = useState(x.label ?? '');
  const [desc, setDesc] = useState(x.description ?? '');
  return (
    <Modal title={`עריכת V${x.number}`} onClose={onClose}>
      <label>תווית<input value={label} onChange={e => setLabel(e.target.value)} maxLength={80} autoFocus /></label>
      <label className="mt-s">תיאור השינויים<textarea value={desc} onChange={e => setDesc(e.target.value)} maxLength={2000} rows={4} /></label>
      <div className="btns"><button className="btn sm go" onClick={() => onSave(label || null, desc || null)}>שמירה</button><button className="btn sm gh" onClick={onClose}>ביטול</button></div>
    </Modal>
  );
}

function Details({ v, ctx, onSaved, notify }: { v: VideoDetail; ctx: LibCtx; onSaved: () => void; notify: (m: string, e?: boolean) => void }) {
  const init = useMemo(() => ({
    title: v.title, description: v.description ?? '', customer: v.customer ?? '', projectId: v.projectId ?? '', categoryId: v.categoryId ?? '', status: v.status,
    language: v.language, visibility: v.visibility, responsibleId: v.responsibleId ?? '', notes: v.notes ?? '', tags: v.tags.join(', '), taskId: v.taskId ?? '',
  }), [v]);
  const [f, setF] = useState(init);
  useEffect(() => setF(init), [init]);
  const [busy, setBusy] = useState(false);
  const { data: tasks } = useLoad<any[]>(() => (f.projectId ? api('/tasks') : Promise.resolve([])), [f.projectId]);
  const can = ctx.can('videos:edit');
  const dirty = JSON.stringify(f) !== JSON.stringify(init);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/media/videos/${v.id}`, { method: 'PATCH', body: {
        title: f.title, description: f.description || null, customer: f.customer || null, projectId: f.projectId || null, categoryId: f.categoryId || null,
        status: f.status, language: f.language, visibility: f.visibility, responsibleId: f.responsibleId || null, notes: f.notes || null, taskId: f.taskId || null,
        tags: f.tags.split(',').map(t => t.trim()).filter(Boolean),
      } });
      notify('הפרטים נשמרו ✔'); onSaved();
    } catch (err: any) { notify(err.message, true); } finally { setBusy(false); }
  };
  const statusOptions = STATUS_ORDER.filter(s => ctx.can('videos:approve') || !['APPROVED', 'FINAL'].includes(s) || s === v.status);
  return (
    <form className="card ml-details" onSubmit={save}>
      <fieldset className="plain" disabled={!can || busy}>
        <label>כותרת<input value={f.title} onChange={e => setF({ ...f, title: e.target.value })} required maxLength={200} /></label>
        <label>תיאור<textarea value={f.description} onChange={e => setF({ ...f, description: e.target.value })} rows={3} maxLength={5000} /></label>
        <div className="ml-form-grid">
          <label>לקוח<input list="ml-cust2" value={f.customer} onChange={e => setF({ ...f, customer: e.target.value })} maxLength={120} /><datalist id="ml-cust2">{ctx.customers.map(c => <option key={c} value={c} />)}</datalist></label>
          <label>פרויקט<select value={f.projectId} onChange={e => setF({ ...f, projectId: e.target.value, taskId: '' })}><option value="">ללא פרויקט</option>{ctx.projects.map(p => <option key={p.id} value={p.id}>{p.name}{!p.active ? ' (לא פעיל)' : ''}</option>)}</select></label>
          <label>משימה מקושרת<select value={f.taskId} onChange={e => setF({ ...f, taskId: e.target.value })} disabled={!f.projectId}>
            <option value="">ללא</option>{(tasks ?? []).filter(t => t.projectId === f.projectId || t.id === f.taskId).map(t => <option key={t.id} value={t.id}>{t.title}</option>)}</select></label>
          <label>קטגוריה<select value={f.categoryId} onChange={e => setF({ ...f, categoryId: e.target.value })}><option value="">ללא</option>{ctx.categories.filter(c => c.active || c.id === f.categoryId).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <label>סטטוס<select value={f.status} onChange={e => setF({ ...f, status: e.target.value as typeof f.status })}>{statusOptions.map(s => <option key={s} value={s}>{STATUS[s].label}</option>)}</select></label>
          <label>אחראי<select value={f.responsibleId} onChange={e => setF({ ...f, responsibleId: e.target.value })}><option value="">ללא</option>{ctx.people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          <label>שפה<select value={f.language} onChange={e => setF({ ...f, language: e.target.value })}><option value="he">עברית</option><option value="en">אנגלית</option><option value="ar">ערבית</option><option value="ru">רוסית</option></select></label>
          <label>נראות<select value={f.visibility} onChange={e => setF({ ...f, visibility: e.target.value as 'TEAM' | 'RESTRICTED' })}><option value="TEAM">כל הצוות</option><option value="RESTRICTED">מוגבל (מנהלים, יוצר ואחראי)</option></select></label>
        </div>
        <label>תגיות (מופרדות בפסיקים)<input value={f.tags} onChange={e => setF({ ...f, tags: e.target.value })} placeholder="תורים, AI, מוקד" /></label>
        <label>הערות פנימיות <small className="muted">(לא מוצגות ללקוח לעולם)</small><textarea value={f.notes} onChange={e => setF({ ...f, notes: e.target.value })} rows={3} maxLength={10000} /></label>
      </fieldset>
      {can && <div className="btns start"><button className="btn sm go" disabled={busy || !dirty}>{busy ? 'שומר…' : 'שמירת שינויים'}</button>{dirty && <button type="button" className="btn sm gh" onClick={() => setF(init)}>ביטול שינויים</button>}</div>}
      {!can && <p className="muted mt-s">אין לך הרשאת עריכה לסרטון הזה.</p>}
    </form>
  );
}

function History({ v }: { v: VideoDetail }) {
  if (!v.approvals.length) return <div className="ml-empty sm"><span className="material-symbols-outlined" aria-hidden>history</span><p className="muted">עדיין לא התקבלו החלטות אישור על הסרטון.</p></div>;
  return (
    <ol className="ml-timeline">
      {v.approvals.map(a => (
        <li key={a.id} className={'t-' + (APPROVAL[a.decision]?.tone ?? 'mute')}>
          <span className="ml-tl-dot" aria-hidden />
          <div><b>{APPROVAL[a.decision]?.label ?? a.decision}</b> · V{a.versionNumber} · {a.actorName}<small className="muted d-block">{fmtDate(a.createdAt, true)}</small>{a.note && <p className="pre">{a.note}</p>}</div>
        </li>
      ))}
    </ol>
  );
}

function DecisionDialog({ kind, ver, onClose, onDone, notify }: { kind: 'APPROVED' | 'CHANGES_REQUESTED' | 'REJECTED'; ver: Version; onClose: () => void; onDone: () => void; notify: (m: string, e?: boolean) => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const title = { APPROVED: `אישור V${ver.number}`, CHANGES_REQUESTED: `בקשת תיקונים ל-V${ver.number}`, REJECTED: `דחיית V${ver.number}` }[kind];
  const submit = async () => {
    setBusy(true);
    try { await api(`/media/versions/${ver.id}/decision`, { body: { decision: kind, note: note || null } }); notify(kind === 'APPROVED' ? 'הגרסה אושרה ✔' : 'ההחלטה נרשמה'); onDone(); }
    catch (e: any) { notify(e.message, true); } finally { setBusy(false); }
  };
  return (
    <Modal title={title} onClose={onClose}>
      <label>{kind === 'APPROVED' ? 'הערה (לא חובה)' : 'מה צריך לתקן? (חובה)'}
        <textarea value={note} onChange={e => setNote(e.target.value)} rows={4} maxLength={2000} autoFocus />
      </label>
      <p className="muted mt-s">ההחלטה, שמך והשעה נשמרים בהיסטוריית האישורים.</p>
      <div className="btns">
        <button className={'btn sm ' + (kind === 'APPROVED' ? 'go' : 'stop')} onClick={submit} disabled={busy || (kind !== 'APPROVED' && !note.trim())}>{busy ? 'שומר…' : title}</button>
        <button className="btn sm gh" onClick={onClose}>ביטול</button>
      </div>
    </Modal>
  );
}

function ThumbDialog({ v, ver, at, onClose, onDone, notify }: { v: VideoDetail; ver: Version; at: number; onClose: () => void; onDone: () => void; notify: (m: string, e?: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const fromFrame = async (sec: number) => {
    setBusy(true);
    try { await api(`/media/versions/${ver.id}/thumbnail`, { body: { atSec: Math.max(0, sec) } }); notify('התמונה הממוזערת מתעדכנת…'); onDone(); }
    catch (e: any) { notify(e.message, true); } finally { setBusy(false); }
  };
  const upload = async (f: File) => {
    if (f.size > 5 * 1024 * 1024) return notify('התמונה גדולה מ-5MB.', true);
    setBusy(true);
    try {
      const res = await fetch(`/api/media/videos/${v.id}/thumbnail-upload`, { method: 'POST', body: f, credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' } });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'ההעלאה נכשלה');
      notify('התמונה הממוזערת עודכנה ✔'); onDone();
    } catch (e: any) { notify(e.message, true); } finally { setBusy(false); }
  };
  return (
    <Modal title="תמונה ממוזערת" onClose={onClose}>
      <div className="ml-thumb-now">{v.thumbUrl ? <img src={v.thumbUrl} alt="התמונה הנוכחית" /> : <span className="ml-th-ph"><span className="material-symbols-outlined" aria-hidden>image</span></span>}</div>
      <div className="ml-thumb-acts">
        <button className="btn sm" disabled={busy} onClick={() => fromFrame(at)}><span className="material-symbols-outlined" aria-hidden>screenshot_monitor</span>מהפריים הנוכחי בנגן ({fmtDur(at)})</button>
        <button className="btn sm gh" disabled={busy} onClick={() => fromFrame(Math.min(3, (ver.durationSec ?? 0) * 0.1))}><span className="material-symbols-outlined" aria-hidden>autorenew</span>יצירה מחדש אוטומטית</button>
        <button className="btn sm gh" disabled={busy} onClick={() => file.current?.click()}><span className="material-symbols-outlined" aria-hidden>upload</span>העלאת תמונה (JPG/PNG/WEBP)</button>
        <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload(f); }} />
      </div>
      <p className="muted mt-s">כדי לבחור פריים: עצרו את הנגן בנקודה הרצויה ואז לחצו על הכפתור הראשון.</p>
    </Modal>
  );
}
