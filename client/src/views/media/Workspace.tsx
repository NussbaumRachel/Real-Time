import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { useLoad } from '../../util';
import { Modal } from '../TaskTimers';
import { ChunkedUpload } from './uploader';
import type { LibCtx } from './Library';
import { ASSET_KIND, fmtBytes, fmtDate, PROMPT_KIND, VideoDetail } from './types';

interface Prompt { id: string; kind: string; title: string; body: string; rev: number; versionId: string | null; updatedAt: string; createdByName: string | null; language: string | null }
interface Rev { rev: number; body: string; note: string | null; authorName: string; createdAt: string; redactions: number }

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
/** הדגשת תחביר קלה: כותרות Markdown, בלוקי קוד, מפתחות ומחרוזות JSON, הערות ומספרים. הטקסט עובר escape לפני כל הדגשה. */
function highlight(text: string, query: string) {
  let inFence = false;
  const q = query.trim().toLowerCase();
  return text.split('\n').map(line => {
    let h = esc(line);
    if (/^\s*```/.test(line)) { inFence = !inFence; return `<span class="hl-fence">${h}</span>`; }
    if (inFence) h = `<span class="hl-code">${h.replace(/(&quot;.*?&quot;)/g, '<span class="hl-str">$1</span>')}</span>`;
    else if (/^\s*#{1,6}\s/.test(line)) h = `<span class="hl-h">${h}</span>`;
    else if (/^\s*(\/\/|--|;)/.test(line)) h = `<span class="hl-cm">${h}</span>`;
    else h = h
      .replace(/(&quot;[^&]*?&quot;)(\s*:)/g, '<span class="hl-key">$1</span>$2')
      .replace(/\b(\d+(?:\.\d+)?)(px|ms|s|fps|%)?\b/g, '<span class="hl-num">$1$2</span>')
      .replace(/(\[REDACTED\])/g, '<span class="hl-red">$1</span>')
      .replace(/^(\s*[-*]\s)/, '<span class="hl-li">$1</span>');
    if (q) {
      // הדגשת תוצאות חיפוש רק מחוץ לתגיות
      h = h.replace(/(^|>)([^<]+)/g, (_m, a, txt) => a + txt.replace(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), (x: string) => `<mark>${x}</mark>`));
    }
    return h || ' ';
  });
}
/** השוואת שורות (LCS) בין שתי גרסאות של מסמך */
function diffLines(a: string, b: string): { t: ' ' | '+' | '-'; s: string }[] | null {
  const A = a.split('\n'), B = b.split('\n');
  if (A.length * B.length > 4_000_000) return null;
  const dp = Array.from({ length: A.length + 1 }, () => new Uint32Array(B.length + 1));
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: { t: ' ' | '+' | '-'; s: string }[] = [];
  let i = 0, j = 0;
  while (i < A.length && j < B.length) {
    if (A[i] === B[j]) { out.push({ t: ' ', s: A[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ t: '-', s: A[i++] });
    else out.push({ t: '+', s: B[j++] });
  }
  while (i < A.length) out.push({ t: '-', s: A[i++] });
  while (j < B.length) out.push({ t: '+', s: B[j++] });
  return out;
}

/** סטודיו יצירה: פרומפטים, תסריטים, הוראות הפקה וחומרי מקור של הסרטון */
export default function Workspace({ v, ctx, notify }: { v: VideoDetail; ctx: LibCtx; notify: (m: string, e?: boolean) => void }) {
  const [stamp, setStamp] = useState(0);
  const { data: prompts } = useLoad<Prompt[]>(() => api(`/media/videos/${v.id}/prompts`), [v.id, stamp]);
  const { data: assets } = useLoad<any[]>(() => api(`/media/videos/${v.id}/assets`), [v.id, stamp]);
  const [sel, setSel] = useState<string | 'new' | null>(null);
  const canEdit = ctx.can('videos:manage_sources');
  useEffect(() => { if (prompts?.length && sel === null) setSel(prompts[0].id); }, [prompts, sel]);
  const cur = prompts?.find(p => p.id === sel);

  return (
    <div className="ws">
      <div className="ws-grid">
        <section className="ws-list card" aria-label="מסמכי הפקה">
          <div className="card-head"><h3>מסמכי הפקה</h3>{canEdit && <button className="btn sm" onClick={() => setSel('new')}>+ חדש</button>}</div>
          {!prompts ? <p className="muted">טוען…</p> : prompts.length === 0 ? (
            <p className="muted">אין עדיין פרומפטים או תסריטים. שמרו כאן את הפרומפט המקורי, תסריט הקריינות, הסטוריבורד והוראות ההפקה.</p>
          ) : (
            <ul>
              {prompts.map(p => (
                <li key={p.id}>
                  <button className={sel === p.id ? 'on' : ''} onClick={() => setSel(p.id)}>
                    <span className="material-symbols-outlined" aria-hidden>{PROMPT_KIND[p.kind]?.icon ?? 'description'}</span>
                    <span><b>{p.title}</b><small>{PROMPT_KIND[p.kind]?.label} · גרסה {p.rev} · {p.body.length.toLocaleString('he-IL')} תווים</small></span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="ws-main">
          {sel === 'new' ? <Editor key="new" videoId={v.id} versions={v.versions} canEdit={canEdit} notify={notify} onSaved={id => { setStamp(s => s + 1); setSel(id); }} />
            : cur ? <Editor key={cur.id} videoId={v.id} prompt={cur} versions={v.versions} canEdit={canEdit} notify={notify} onSaved={() => setStamp(s => s + 1)} onDeleted={() => { setSel(null); setStamp(s => s + 1); }} />
              : <div className="ml-empty sm"><span className="material-symbols-outlined" aria-hidden>auto_awesome</span><p className="muted">בחרו מסמך מהרשימה{canEdit ? ' או צרו חדש' : ''}.</p></div>}
        </section>
      </div>
      <Assets v={v} ctx={ctx} assets={assets ?? []} notify={notify} onChange={() => setStamp(s => s + 1)} />
    </div>
  );
}

function Editor({ videoId, prompt, versions, canEdit, notify, onSaved, onDeleted }: {
  videoId: string; prompt?: Prompt; versions: VideoDetail['versions']; canEdit: boolean; notify: (m: string, e?: boolean) => void;
  onSaved: (id: string) => void; onDeleted?: () => void;
}) {
  const [editing, setEditing] = useState(!prompt);
  const [d, setD] = useState({ kind: prompt?.kind ?? 'PROMPT', title: prompt?.title ?? '', body: prompt?.body ?? '', versionId: prompt?.versionId ?? '', note: '' });
  const [q, setQ] = useState('');
  const [secrets, setSecrets] = useState<{ name: string; preview: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [revsOpen, setRevsOpen] = useState(false);
  const lines = useMemo(() => highlight(prompt?.body ?? '', q), [prompt?.body, q]);
  const hits = q.trim() ? (prompt?.body.toLowerCase().split(q.trim().toLowerCase()).length ?? 1) - 1 : 0;
  const mono = ['RENDER', 'GIT_REF', 'SOURCE_LOCATION', 'PROMPT'].includes(d.kind);

  const save = async (redact = false) => {
    setBusy(true);
    try {
      const body = { kind: d.kind, title: d.title, body: d.body, versionId: d.versionId || null, note: d.note || null, redact };
      const r = prompt ? await api(`/media/prompts/${prompt.id}`, { method: 'PUT', body }) : await api(`/media/videos/${videoId}/prompts`, { body });
      setSecrets(null); setEditing(false);
      notify(r.redactions ? `נשמר ✔ ${r.redactions} סודות הוחלפו ב-[REDACTED]` : 'נשמר ✔');
      onSaved(r.id);
    } catch (e: any) {
      // 422: נמצאו סודות. מציגים ומציעים החלפה אוטומטית
      if (e.status === 422) {
        setSecrets(e.data?.secrets ?? []);
      } else notify(e.message, true);
    } finally { setBusy(false); }
  };
  const copy = async () => { await navigator.clipboard?.writeText(prompt?.body ?? d.body); notify('הועתק ללוח'); };
  const del = async () => {
    if (!prompt || !confirm(`למחוק את "${prompt.title}"?`)) return;
    try { await api(`/media/prompts/${prompt.id}`, { method: 'DELETE' }); onDeleted?.(); } catch (e: any) { notify(e.message, true); }
  };

  if (editing) return (
    <div className="card ws-edit">
      <div className="ml-form-grid">
        <label>סוג<select value={d.kind} onChange={e => setD({ ...d, kind: e.target.value })}>{Object.entries(PROMPT_KIND).map(([k, x]) => <option key={k} value={k}>{x.label}</option>)}</select></label>
        <label>כותרת<input value={d.title} onChange={e => setD({ ...d, title: e.target.value })} maxLength={120} required placeholder="לדוגמה: פרומפט מקורי ל-Claude Code" /></label>
        <label>שייך לגרסה<select value={d.versionId} onChange={e => setD({ ...d, versionId: e.target.value })}><option value="">כל הסרטון</option>{versions.map(x => <option key={x.id} value={x.id}>V{x.number}{x.label ? ` — ${x.label}` : ''}</option>)}</select></label>
      </div>
      <label className="mt-s">תוכן
        <textarea className={'ws-text' + (mono ? ' mono' : '')} value={d.body} onChange={e => setD({ ...d, body: e.target.value })} spellCheck={!mono} dir="auto"
          placeholder="הדביקו כאן את הפרומפט, התסריט או ההוראות. מפתחות API וסיסמאות נחסמים אוטומטית." />
      </label>
      <small className="muted">{d.body.length.toLocaleString('he-IL')} / 500,000 תווים</small>
      {prompt && <label className="mt-s">מה השתנה (לא חובה)<input value={d.note} onChange={e => setD({ ...d, note: e.target.value })} maxLength={300} placeholder="עדכון לפי הערות הלקוח" /></label>}
      {secrets && (
        <div className="ml-warn mt-s" role="alert">
          <span className="material-symbols-outlined" aria-hidden>key</span>
          <div>
            <b>נמצאו פרטים רגישים בטקסט:</b> {secrets.map(s => `${s.name} (${s.preview})`).join(', ')}
            <p>אין לשמור מפתחות, טוקנים או סיסמאות בספרייה. אפשר להסיר אותם ידנית, או להחליף אוטומטית.</p>
            <button className="btn sm br" onClick={() => save(true)} disabled={busy}>החלפה אוטומטית ב-[REDACTED] ושמירה</button>
          </div>
        </div>
      )}
      <div className="btns start">
        <button className="btn sm go" onClick={() => save(false)} disabled={busy || !d.title.trim() || !d.body.trim()}>{busy ? 'שומר…' : 'שמירה'}</button>
        <button className="btn sm gh" onClick={() => { if (prompt) { setEditing(false); setSecrets(null); setD({ ...d, body: prompt.body, title: prompt.title, kind: prompt.kind }); } else onDeleted?.(); }}>ביטול</button>
      </div>
    </div>
  );
  if (!prompt) return null;
  return (
    <div className="card ws-view">
      <div className="ws-bar">
        <div>
          <h3>{prompt.title}</h3>
          <small className="muted">{PROMPT_KIND[prompt.kind]?.label} · גרסה {prompt.rev} · עודכן {fmtDate(prompt.updatedAt, true)}{prompt.versionId && ` · V${versions.find(x => x.id === prompt.versionId)?.number}`}</small>
        </div>
        <div className="ws-tools">
          <label className="ml-search sm"><span className="material-symbols-outlined" aria-hidden>search</span><input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="חיפוש בטקסט" aria-label="חיפוש בטקסט" /></label>
          {q.trim() && <small className="muted">{hits} תוצאות</small>}
          <button className="btn sm gh" onClick={copy}><span className="material-symbols-outlined" aria-hidden>content_copy</span>העתקה</button>
          <button className="btn sm gh" onClick={() => setRevsOpen(true)}><span className="material-symbols-outlined" aria-hidden>history</span>גרסאות ({prompt.rev})</button>
          {canEdit && <button className="btn sm" onClick={() => setEditing(true)}><span className="material-symbols-outlined" aria-hidden>edit</span>עריכה</button>}
          {canEdit && <button className="icon-btn" onClick={del} aria-label="מחיקת המסמך"><span className="material-symbols-outlined" aria-hidden>delete</span></button>}
        </div>
      </div>
      <pre className={'ws-code' + (mono ? ' mono' : '')} dir="auto">
        {lines.map((h, i) => <div key={i} className="ws-line"><span className="ws-ln" aria-hidden>{i + 1}</span><span dangerouslySetInnerHTML={{ __html: h }} /></div>)}
      </pre>
      {revsOpen && <Revisions prompt={prompt} onClose={() => setRevsOpen(false)} canEdit={canEdit} notify={notify} onRestored={() => { setRevsOpen(false); onSaved(prompt.id); }} />}
    </div>
  );
}

function Revisions({ prompt, onClose, canEdit, notify, onRestored }: { prompt: Prompt; onClose: () => void; canEdit: boolean; notify: (m: string, e?: boolean) => void; onRestored: () => void }) {
  const { data: revs } = useLoad<Rev[]>(() => api(`/media/prompts/${prompt.id}/revisions`), [prompt.id]);
  const [pick, setPick] = useState<number | null>(null);
  const r = revs?.find(x => x.rev === pick) ?? revs?.[1] ?? revs?.[0];
  const diff = useMemo(() => (r ? diffLines(r.body, prompt.body) : null), [r, prompt.body]);
  const restore = async () => {
    if (!r) return;
    try { await api(`/media/prompts/${prompt.id}`, { method: 'PUT', body: { body: r.body, note: `שחזור גרסה ${r.rev}` } }); notify(`גרסה ${r.rev} שוחזרה כגרסה חדשה`); onRestored(); }
    catch (e: any) { notify(e.message, true); }
  };
  return (
    <Modal title={`היסטוריית גרסאות: ${prompt.title}`} onClose={onClose} wide>
      {!revs ? <p className="muted">טוען…</p> : (
        <div className="ws-revs">
          <ul>
            {revs.map(x => (
              <li key={x.rev}><button className={r?.rev === x.rev ? 'on' : ''} onClick={() => setPick(x.rev)}>
                <b>גרסה {x.rev}{x.rev === prompt.rev && ' (נוכחית)'}</b><small>{x.authorName} · {fmtDate(x.createdAt, true)}</small>{x.note && <small>{x.note}</small>}
              </button></li>
            ))}
          </ul>
          <div className="ws-diff">
            {r && r.rev !== prompt.rev && <p className="muted">השינויים מגרסה {r.rev} לגרסה הנוכחית ({prompt.rev}):</p>}
            {r && r.rev === prompt.rev ? <pre className="ws-code">{r.body}</pre>
              : diff ? <pre className="ws-code">{diff.map((l, i) => <div key={i} className={'df df' + (l.t === '+' ? 'a' : l.t === '-' ? 'd' : 's')}><span aria-hidden>{l.t}</span>{l.s || ' '}</div>)}</pre>
                : <p className="muted">המסמך גדול מדי להשוואה.</p>}
            {canEdit && r && r.rev !== prompt.rev && <button className="btn sm gh mt-s" onClick={restore}>שחזור גרסה {r.rev}</button>}
          </div>
        </div>
      )}
    </Modal>
  );
}

function Assets({ v, ctx, assets, notify, onChange }: { v: VideoDetail; ctx: LibCtx; assets: any[]; notify: (m: string, e?: boolean) => void; onChange: () => void }) {
  const [kind, setKind] = useState('SUBTITLE');
  const [versionId, setVersionId] = useState('');
  const [lang, setLang] = useState('he');
  const [prog, setProg] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const exts = ctx.config.assetKinds[kind] ?? [];
  const canKind = (k: string) => ctx.can(k === 'SUBTITLE' ? 'videos:edit' : 'videos:manage_sources');
  const up = async (f: File) => {
    setProg(0);
    try {
      await new ChunkedUpload(f, { purpose: 'ASSET', videoId: v.id, kind, versionId: versionId || null, lang: kind === 'SUBTITLE' ? lang : null }, (s, t) => setProg(Math.round((s / t) * 100))).run();
      notify('הקובץ הועלה ✔'); onChange();
    } catch (e: any) { notify(e.message, true); } finally { setProg(null); }
  };
  const del = async (a: any) => {
    if (!confirm(`למחוק את "${a.originalName}"? הקובץ יימחק מהשרת.`)) return;
    try { await api(`/media/assets/${a.id}`, { method: 'DELETE' }); onChange(); } catch (e: any) { notify(e.message, true); }
  };
  return (
    <section className="card mt" aria-label="קבצים מצורפים">
      <div className="card-head"><h3><span className="material-symbols-outlined" aria-hidden>attach_file</span>קבצים מצורפים: כתוביות, אודיו, מסמכים וקוד מקור</h3></div>
      {(canKind('SUBTITLE') || canKind('DOCUMENT')) && (
        <div className="row2 center">
          <label>סוג<select value={kind} onChange={e => setKind(e.target.value)}>{Object.entries(ASSET_KIND).filter(([k]) => canKind(k)).map(([k, x]) => <option key={k} value={k}>{x.label}</option>)}</select></label>
          {kind === 'SUBTITLE' && <label>שפה<select value={lang} onChange={e => setLang(e.target.value)}><option value="he">עברית</option><option value="en">אנגלית</option><option value="ar">ערבית</option></select></label>}
          <label>גרסה<select value={versionId} onChange={e => setVersionId(e.target.value)}><option value="">כל הגרסאות</option>{v.versions.map(x => <option key={x.id} value={x.id}>V{x.number}</option>)}</select></label>
          <button className="btn sm" onClick={() => input.current?.click()} disabled={prog !== null}>{prog !== null ? `מעלה… ${prog}%` : 'העלאת קובץ'}</button>
          <small className="muted">{exts.map(e => '.' + e).join(' ')}</small>
          <input ref={input} type="file" hidden accept={exts.map(e => '.' + e).join(',')} onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) up(f); }} />
        </div>
      )}
      {assets.length === 0 ? <p className="muted">אין קבצים מצורפים.</p> : (
        <ul className="ws-assets">
          {assets.map(a => (
            <li key={a.id}>
              <span className="material-symbols-outlined" aria-hidden>{ASSET_KIND[a.kind]?.icon ?? 'draft'}</span>
              <span className="grow"><b>{a.originalName}</b><small className="muted d-block">{ASSET_KIND[a.kind]?.label}{a.lang && ` · ${a.lang}`}{a.versionNumber && ` · V${a.versionNumber}`} · {fmtBytes(a.size)} · {a.uploadedByName} · {fmtDate(a.createdAt)}</small></span>
              <a className="btn sm gh" href={a.url}>הורדה</a>
              {canKind(a.kind) && <button className="icon-btn" onClick={() => del(a)} aria-label={`מחיקת ${a.originalName}`}><span className="material-symbols-outlined" aria-hidden>delete</span></button>}
            </li>
          ))}
        </ul>
      )}
      <p className="muted ml-fine">קבצים מצורפים לעולם אינם מוצגים או מורצים בדפדפן — הם יורדים כקובץ בלבד. אל תצרפו קבצים שמכילים מפתחות או סיסמאות.</p>
    </section>
  );
}
