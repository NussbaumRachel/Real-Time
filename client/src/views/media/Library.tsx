import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import { useLoad, useSocketEvent } from '../../util';
import { useToast } from '../../toast';
import { Modal } from '../TaskTimers';
import type { Me } from '../../App';
import Player from './Player';
import UploadCenter, { UploadDefaults } from './UploadCenter';
import VideoPage from './VideoPage';
import MediaAdmin from './MediaAdmin';
import { Category, fmtBytes, fmtDate, fmtDur, fmtRelative, MediaConfig, resolution, STATUS, STATUS_ORDER, Video, VideoPerm } from './types';

export interface LibCtx {
  config: MediaConfig; categories: Category[]; projects: { id: string; name: string; active: boolean }[]; customers: string[];
  people: { id: string; name: string }[]; can: (p: VideoPerm) => boolean; me: Me; reloadMeta: () => void;
}

type Sort = 'updated' | 'created' | 'title' | 'duration' | 'size' | 'status';
const SORTS: { id: Sort; label: string }[] = [
  { id: 'updated', label: 'עודכן לאחרונה' }, { id: 'created', label: 'נוצר לאחרונה' }, { id: 'title', label: 'שם' },
  { id: 'duration', label: 'משך' }, { id: 'size', label: 'גודל' }, { id: 'status', label: 'סטטוס' },
];
const PAGE = 24;

const hashVideo = () => /^#\/videos\/([A-Za-z0-9]+)/.exec(location.hash)?.[1] ?? null;

/** ספריית סרטונים: מרכז סרטוני הדמיה ותדמית */
export default function Library({ me, stamp }: { me: Me; stamp: number }) {
  const notify = useToast();
  const [metaStamp, setMetaStamp] = useState(0);
  const reloadMeta = useCallback(() => setMetaStamp(s => s + 1), []);
  const { data: config, error: cfgErr } = useLoad<MediaConfig>(() => api('/media/config'), []);
  const { data: categories } = useLoad<Category[]>(() => api('/media/categories'), [metaStamp]);
  const { data: projects } = useLoad<any[]>(() => api('/projects'), [metaStamp]);
  const { data: customers } = useLoad<string[]>(() => api('/media/customers'), [metaStamp]);
  const { data: colleagues } = useLoad<{ id: string; name: string }[]>(() => api('/colleagues'), []);
  const [videoId, setVideoId] = useState<string | null>(hashVideo);
  const [view, setView] = useState<'library' | 'trash' | 'admin'>('library');

  useEffect(() => {
    const onHash = () => setVideoId(hashVideo());
    const onOpen = (e: Event) => { const id = (e as CustomEvent).detail.id as string; location.hash = `#/videos/${id}`; setVideoId(id); };
    window.addEventListener('hashchange', onHash);
    window.addEventListener('rt:open-video', onOpen);
    return () => { window.removeEventListener('hashchange', onHash); window.removeEventListener('rt:open-video', onOpen); };
  }, []);
  const open = (id: string | null) => {
    if (id) location.hash = `#/videos/${id}`;
    else history.replaceState(null, '', location.pathname + location.search);
    setVideoId(id);
    window.scrollTo({ top: 0 });
  };

  if (cfgErr) return <p className="err-msg" role="alert">{cfgErr}</p>;
  if (!config || !categories || !projects || !customers || !colleagues) return <LibrarySkeleton />;
  const perms = new Set(config.perms);
  const ctx: LibCtx = {
    config, categories, projects, customers, me, reloadMeta, can: p => perms.has(p),
    people: [{ id: me.id, name: me.name }, ...colleagues].sort((a, b) => a.name.localeCompare(b.name, 'he')),
  };
  if (videoId) return <VideoPage id={videoId} ctx={ctx} stamp={stamp} onBack={() => open(null)} onOpen={open} notify={notify} />;
  return (
    <div className="ml">
      <header className="ml-head">
        <div>
          <span className="ml-eyebrow"><span className="material-symbols-outlined" aria-hidden>video_library</span>ספריית סרטונים</span>
          <h1>מרכז סרטוני הדמיה ותדמית</h1>
          <p className="sub">כל סרטוני ההדמיה, התדמית, ההדרכה וההדגמה של כונן מחשבים ו-Real-Time Developments — במקום אחד, עם גרסאות, אישורים וחומרי מקור.</p>
        </div>
        {(ctx.can('videos:delete') || ctx.can('videos:manage')) && (
          <div className="seg flat ml-views" role="tablist" aria-label="תצוגה">
            <button role="tab" aria-selected={view === 'library'} className={view === 'library' ? 'on' : ''} onClick={() => setView('library')}>ספרייה</button>
            {ctx.can('videos:delete') && <button role="tab" aria-selected={view === 'trash'} className={view === 'trash' ? 'on' : ''} onClick={() => setView('trash')}>סל מחזור</button>}
            {ctx.can('videos:manage') && <button role="tab" aria-selected={view === 'admin'} className={view === 'admin' ? 'on' : ''} onClick={() => setView('admin')}>ניהול</button>}
          </div>
        )}
      </header>
      {view === 'admin' ? <MediaAdmin ctx={ctx} /> : <Browse ctx={ctx} stamp={stamp} trash={view === 'trash'} onOpen={open} key={view} />}
    </div>
  );
}

function LibrarySkeleton() {
  return (
    <div className="ml" aria-busy="true" aria-label="טוען את ספריית הסרטונים">
      <div className="sk sk-h1" /><div className="sk sk-line" />
      <div className="ml-kpis">{[0, 1, 2, 3, 4].map(i => <div key={i} className="sk sk-kpi" />)}</div>
      <div className="ml-grid">{[0, 1, 2, 3, 4, 5].map(i => <div key={i} className="sk sk-card" />)}</div>
    </div>
  );
}

function Dashboard({ stamp, onOpen, onStatus }: { stamp: number; onOpen: (id: string) => void; onStatus: (s: string) => void }) {
  const { data: d } = useLoad<any>(() => api('/media/dashboard'), [stamp]);
  if (!d) return <div className="ml-kpis">{[0, 1, 2, 3, 4].map(i => <div key={i} className="sk sk-kpi" />)}</div>;
  const pct = d.storage.quota ? Math.min(100, (d.storage.used / d.storage.quota) * 100) : 0;
  const kpis = [
    { label: 'סך הכול סרטונים', value: d.total, icon: 'movie', tone: 'a', status: '' },
    { label: 'בהפקה', value: d.inProduction, icon: 'construction', tone: 'info', status: 'DRAFT,IN_DEVELOPMENT,IN_REVIEW,CHANGES_REQUIRED' },
    { label: 'ממתינים לאישור', value: d.awaitingApproval, icon: 'hourglass_top', tone: 'gold', status: 'AWAITING_APPROVAL' },
    { label: 'מאושרים', value: d.approved, icon: 'verified', tone: 'good', status: 'APPROVED,FINAL,SENT_TO_CLIENT' },
  ];
  return (
    <>
      <div className="ml-kpis">
        {kpis.map(k => (
          <button key={k.label} className={'ml-kpi t-' + k.tone} onClick={() => onStatus(k.status)} aria-label={`${k.label}: ${k.value}. סינון`}>
            <span className="material-symbols-outlined" aria-hidden>{k.icon}</span>
            <span><small>{k.label}</small><b>{k.value.toLocaleString('he-IL')}</b></span>
          </button>
        ))}
        <div className="ml-kpi t-store">
          <span className="material-symbols-outlined" aria-hidden>hard_drive</span>
          <span className="grow0">
            <small>נפח אחסון</small><b>{fmtBytes(d.storage.used)}</b>
            <span className="ml-meter" role="meter" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label="ניצול מכסת האחסון"><i style={{ width: `${pct}%` }} className={pct > 85 ? 'hot' : ''} /></span>
            <small>מתוך {fmtBytes(d.storage.quota)}{d.storage.diskFree !== null && ` · פנוי בדיסק ${fmtBytes(d.storage.diskFree)}`}</small>
          </span>
        </div>
      </div>
      {d.storage.warnings.map((w: string) => <p key={w} className="ml-warn" role="alert"><span className="material-symbols-outlined" aria-hidden>warning</span>{w}</p>)}
      {(d.recentUploads.length > 0 || d.recentUpdated.length > 0) && (
        <div className="ml-recent">
          <Strip title="הועלו לאחרונה" icon="schedule" list={d.recentUploads} onOpen={onOpen} />
          <Strip title="עודכנו לאחרונה" icon="update" list={d.recentUpdated} onOpen={onOpen} />
        </div>
      )}
    </>
  );
}
function Strip({ title, icon, list, onOpen }: { title: string; icon: string; list: Video[]; onOpen: (id: string) => void }) {
  if (!list.length) return null;
  return (
    <section className="ml-strip" aria-label={title}>
      <h3><span className="material-symbols-outlined" aria-hidden>{icon}</span>{title}</h3>
      <ul>
        {list.slice(0, 5).map(v => (
          <li key={v.id}>
            <button onClick={() => onOpen(v.id)}>
              <Thumb v={v} small />
              <span><b>{v.title}</b><small>{[v.customer, fmtRelative(v.updatedAt)].filter(Boolean).join(' · ')}</small></span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function StatusPill({ s }: { s: keyof typeof STATUS }) {
  const st = STATUS[s];
  return <span className={'ml-st t-' + st.tone}><span className="material-symbols-outlined" aria-hidden>{st.icon}</span>{st.label}</span>;
}

/** תמונה ממוזערת עם רקע ממותג כשאין תמונה, ותג משך */
export function Thumb({ v, small, onPlay }: { v: Video; small?: boolean; onPlay?: () => void }) {
  const [broken, setBroken] = useState(false);
  const processing = v.current?.processing === 'PENDING';
  return (
    <span className={'ml-th' + (small ? ' sm' : '')}>
      {v.thumbUrl && !broken
        ? <img src={v.thumbUrl} alt="" loading="lazy" onError={() => setBroken(true)} />
        : <span className="ml-th-ph" aria-hidden><span className="material-symbols-outlined">{processing ? 'hourglass_top' : v.current ? 'movie' : 'video_file'}</span></span>}
      {!small && v.current?.durationSec ? <span className="ml-dur">{fmtDur(v.current.durationSec)}</span> : null}
      {!small && processing && <span className="ml-proc"><i />מעבד…</span>}
      {!small && v.current && (
        <span className="ml-ver">V{v.current.number}{v.current.isFinal && <span className="material-symbols-outlined" aria-label="גרסה סופית">workspace_premium</span>}</span>
      )}
      {onPlay && v.current && !processing && (
        <button className="ml-play" onClick={e => { e.stopPropagation(); onPlay(); }} aria-label={`ניגון מהיר: ${v.title}`}>
          <span className="material-symbols-outlined" aria-hidden>play_arrow</span>
        </button>
      )}
    </span>
  );
}

function Browse({ ctx, stamp, trash, onOpen }: { ctx: LibCtx; stamp: number; trash: boolean; onOpen: (id: string) => void }) {
  const notify = useToast();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [f, setF] = useState({ status: '', categoryId: '', projectId: '', customer: '', tag: '', responsibleId: '' });
  const [sort, setSort] = useState<{ by: Sort; dir: 'asc' | 'desc' }>({ by: 'updated', dir: 'desc' });
  const [layout, setLayout] = useState<'grid' | 'list'>(() => (localStorage.getItem('ml-layout') as 'grid' | 'list') || 'grid');
  const [page, setPage] = useState(1);
  const [showFilters, setShowFilters] = useState(false);
  const [uploading, setUploading] = useState<null | { versionOf?: { id: string; title: string }; defaults?: UploadDefaults }>(null);
  const [quick, setQuick] = useState<Video | null>(null);
  const [live, setLive] = useState(0);
  const { data: tags } = useLoad<string[]>(() => api('/media/tags'), [live]);

  useEffect(() => { const t = setTimeout(() => setDebounced(q), 300); return () => clearTimeout(t); }, [q]);
  useEffect(() => setPage(1), [debounced, f, sort]);
  useEffect(() => localStorage.setItem('ml-layout', layout), [layout]);
  // עדכון חי: עיבוד הסתיים, סרטון חדש וכו'. מרוכך כדי לא לרענן בכל אירוע.
  const liveTimer = useRef(0);
  useSocketEvent('video:updated', useCallback(() => { clearTimeout(liveTimer.current); liveTimer.current = window.setTimeout(() => setLive(x => x + 1), 400); }, []));

  const params = useMemo(() => {
    const p = new URLSearchParams({ sort: sort.by, dir: sort.dir, page: String(page), pageSize: String(PAGE), deleted: trash ? '1' : '0' });
    if (debounced.trim()) p.set('q', debounced.trim());
    Object.entries(f).forEach(([k, v]) => v && p.set(k, v));
    return p.toString();
  }, [debounced, f, sort, page, trash]);
  const { data, error, loading, reload } = useLoad<{ items: Video[]; total: number }>(() => api(`/media/videos?${params}`), [params, stamp, live]);
  const activeFilters = Object.values(f).filter(Boolean).length;
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE)) : 1;

  const restore = async (v: Video) => {
    try { await api(`/media/videos/${v.id}/restore`, { body: {} }); notify(`"${v.title}" שוחזר ✔`); reload(); }
    catch (e: any) { notify(e.message, true); }
  };
  const purge = async (v: Video) => {
    if (!confirm(`למחוק לצמיתות את "${v.title}" עם כל הגרסאות, הקבצים וחומרי המקור? אי אפשר לבטל את הפעולה.`)) return;
    try { await api(`/media/videos/${v.id}/purge`, { method: 'DELETE' }); notify('הסרטון נמחק לצמיתות.'); reload(); }
    catch (e: any) { notify(e.message, true); }
  };
  const remove = async (v: Video) => {
    if (!confirm(`להעביר את "${v.title}" לסל המחזור? אפשר לשחזר אותו במשך ${30} יום.`)) return;
    try { await api(`/media/videos/${v.id}`, { method: 'DELETE' }); notify('הסרטון הועבר לסל המחזור.'); reload(); }
    catch (e: any) { notify(e.message, true); }
  };
  const menu = (v: Video): MenuItem[] => trash ? [
    { label: 'שחזור', icon: 'restore_from_trash', run: () => restore(v) },
    ...(ctx.can('videos:manage') ? [{ label: 'מחיקה לצמיתות', icon: 'delete_forever', run: () => purge(v), danger: true }] : []),
  ] : [
    { label: 'פתיחת עמוד הסרטון', icon: 'open_in_new', run: () => onOpen(v.id) },
    ...(v.current ? [{ label: 'ניגון מהיר', icon: 'play_circle', run: () => setQuick(v) }] : []),
    ...(ctx.can('videos:upload') ? [{ label: 'העלאת גרסה חדשה', icon: 'upload', run: () => setUploading({ versionOf: { id: v.id, title: v.title } }) }] : []),
    ...(ctx.can('videos:download') && v.current ? [{ label: 'הורדה', icon: 'download', run: () => { location.href = `/api/media/versions/${v.current!.id}/download`; } }] : []),
    { label: 'העתקת קישור פנימי', icon: 'link', run: () => { navigator.clipboard?.writeText(`${location.origin}/#/videos/${v.id}`); notify('הקישור הועתק'); } },
    ...(ctx.can('videos:delete') ? [{ label: 'העברה לסל המחזור', icon: 'delete', run: () => remove(v), danger: true }] : []),
  ];

  return (
    <>
      {!trash && <Dashboard stamp={stamp + live} onOpen={onOpen} onStatus={s => setF({ ...f, status: s })} />}
      {trash && <p className="ml-note"><span className="material-symbols-outlined" aria-hidden>info</span>סרטונים בסל המחזור נמחקים לצמיתות אוטומטית אחרי תקופת השמירה. קישורי השיתוף שלהם בוטלו.</p>}

      <div className="ml-toolbar">
        <label className="ml-search">
          <span className="material-symbols-outlined" aria-hidden>search</span>
          <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="חיפוש לפי שם, לקוח, פרויקט, תגית…" aria-label="חיפוש סרטונים" />
        </label>
        <button className={'btn sm gh ml-fbtn' + (showFilters || activeFilters ? ' on' : '')} onClick={() => setShowFilters(s => !s)} aria-expanded={showFilters}>
          <span className="material-symbols-outlined" aria-hidden>tune</span>סינון{activeFilters ? ` (${activeFilters})` : ''}
        </button>
        <label className="ml-sort">
          <span className="material-symbols-outlined" aria-hidden>sort</span>
          <select value={sort.by} onChange={e => setSort({ by: e.target.value as Sort, dir: e.target.value === 'title' ? 'asc' : 'desc' })} aria-label="מיון">
            {SORTS.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
          <button className="icon-btn" onClick={() => setSort(s => ({ ...s, dir: s.dir === 'asc' ? 'desc' : 'asc' }))} aria-label={sort.dir === 'asc' ? 'סדר עולה' : 'סדר יורד'} title={sort.dir === 'asc' ? 'סדר עולה' : 'סדר יורד'}>
            <span className="material-symbols-outlined" aria-hidden>{sort.dir === 'asc' ? 'arrow_upward' : 'arrow_downward'}</span>
          </button>
        </label>
        <div className="seg flat ml-layout" role="group" aria-label="סוג תצוגה">
          <button className={layout === 'grid' ? 'on' : ''} onClick={() => setLayout('grid')} aria-pressed={layout === 'grid'} title="רשת"><span className="material-symbols-outlined" aria-hidden>grid_view</span></button>
          <button className={layout === 'list' ? 'on' : ''} onClick={() => setLayout('list')} aria-pressed={layout === 'list'} title="טבלה"><span className="material-symbols-outlined" aria-hidden>table_rows</span></button>
        </div>
        {!trash && ctx.can('videos:upload') && (
          <button className="btn ml-upload" onClick={() => setUploading({})}>
            <span className="material-symbols-outlined" aria-hidden>cloud_upload</span>העלאת סרטונים
          </button>
        )}
      </div>

      {showFilters && (
        <div className="ml-filters card">
          <label>סטטוס
            <select value={f.status} onChange={e => setF({ ...f, status: e.target.value })}>
              <option value="">הכול</option>
              {STATUS_ORDER.map(s => <option key={s} value={s}>{STATUS[s].label}</option>)}
              {f.status.includes(',') && <option value={f.status}>קבוצה מהדשבורד</option>}
            </select>
          </label>
          <label>קטגוריה
            <select value={f.categoryId} onChange={e => setF({ ...f, categoryId: e.target.value })}>
              <option value="">הכול</option>{ctx.categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label>פרויקט
            <select value={f.projectId} onChange={e => setF({ ...f, projectId: e.target.value })}>
              <option value="">הכול</option><option value="none">ללא פרויקט</option>{ctx.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label>לקוח
            <select value={f.customer} onChange={e => setF({ ...f, customer: e.target.value })}>
              <option value="">הכול</option>{ctx.customers.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <label>תגית
            <select value={f.tag} onChange={e => setF({ ...f, tag: e.target.value })}>
              <option value="">הכול</option>{(tags ?? []).map(t => <option key={t} value={t}>{t}</option>)}
            </select>
          </label>
          <label>אחראי
            <select value={f.responsibleId} onChange={e => setF({ ...f, responsibleId: e.target.value })}>
              <option value="">הכול</option>{ctx.people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <button className="btn sm gh" onClick={() => setF({ status: '', categoryId: '', projectId: '', customer: '', tag: '', responsibleId: '' })} disabled={!activeFilters}>ניקוי</button>
        </div>
      )}

      {error && <p className="err-msg" role="alert">{error}</p>}
      <div className="ml-count muted" aria-live="polite">{data ? `${data.total.toLocaleString('he-IL')} סרטונים` : ''}{loading && data ? ' · מתעדכן…' : ''}</div>

      {!data ? (
        <div className="ml-grid">{[0, 1, 2, 3, 4, 5].map(i => <div key={i} className="sk sk-card" />)}</div>
      ) : data.items.length === 0 ? (
        <Empty trash={trash} filtered={!!(debounced || activeFilters)} canUpload={ctx.can('videos:upload')} onUpload={() => setUploading({})}
          onClear={() => { setQ(''); setF({ status: '', categoryId: '', projectId: '', customer: '', tag: '', responsibleId: '' }); }} />
      ) : layout === 'grid' ? (
        <ul className="ml-grid">
          {data.items.map(v => (
            <li key={v.id} className="ml-card">
              <div className="ml-card-in" onClick={() => !trash && onOpen(v.id)} role={trash ? undefined : 'link'} tabIndex={trash ? undefined : 0}
                onKeyDown={e => e.key === 'Enter' && !trash && onOpen(v.id)} aria-label={trash ? undefined : `פתיחת ${v.title}`}>
                <Thumb v={v} onPlay={trash ? undefined : () => setQuick(v)} />
                <div className="ml-card-b">
                  <div className="ml-card-top">
                    <StatusPill s={v.status} />
                    <Menu items={menu(v)} label={v.title} />
                  </div>
                  <h3 title={v.title}>{v.title}</h3>
                  <p className="ml-card-sub">{v.customer ?? <span className="muted">ללא לקוח</span>}{v.projectName && <> · <span>{v.projectName}</span></>}</p>
                  <div className="ml-card-meta">
                    {v.categoryName && <span className="tag">{v.categoryName}</span>}
                    {v.openComments > 0 && <span className="ml-cm" title="הערות פתוחות"><span className="material-symbols-outlined" aria-hidden>chat_bubble</span>{v.openComments}</span>}
                    <span className="muted ms-auto" title={fmtDate(v.updatedAt, true)}>{fmtRelative(v.updatedAt)}</span>
                  </div>
                </div>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <div className="card tablewrap ml-table">
          <table>
            <thead><tr><th>סרטון</th><th>לקוח / פרויקט</th><th>קטגוריה</th><th>סטטוס</th><th>גרסה</th><th>משך</th><th>רזולוציה</th><th>גודל</th><th>עודכן</th><th><span className="sr">פעולות</span></th></tr></thead>
            <tbody>
              {data.items.map(v => {
                const res = resolution(v.current?.width ?? null, v.current?.height ?? null);
                return (
                  <tr key={v.id} className={trash ? '' : 'clickable'} onClick={() => !trash && onOpen(v.id)}>
                    <td><div className="ml-row-t"><Thumb v={v} small /><b>{v.title}</b></div></td>
                    <td>{v.customer ?? '—'}{v.projectName && <small className="d-block muted">{v.projectName}</small>}</td>
                    <td>{v.categoryName ?? '—'}</td>
                    <td><StatusPill s={v.status} /></td>
                    <td>{v.current ? `V${v.current.number}` : '—'}{v.current?.isFinal && ' ★'}</td>
                    <td className="num-c">{fmtDur(v.current?.durationSec)}</td>
                    <td>{res ? <span title={res.text}>{res.tag}</span> : '—'}</td>
                    <td className="num-c">{fmtBytes(v.current?.size)}</td>
                    <td title={fmtDate(v.updatedAt, true)}>{fmtRelative(v.updatedAt)}</td>
                    <td onClick={e => e.stopPropagation()}><Menu items={menu(v)} label={v.title} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {data && pages > 1 && (
        <nav className="ml-pages" aria-label="עמודים">
          <button className="btn sm gh" disabled={page <= 1} onClick={() => setPage(p => p - 1)}><span className="material-symbols-outlined flip" aria-hidden>chevron_left</span>הקודם</button>
          <span>עמוד {page} מתוך {pages}</span>
          <button className="btn sm gh" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>הבא<span className="material-symbols-outlined flip" aria-hidden>chevron_right</span></button>
        </nav>
      )}

      {uploading && (
        <UploadCenter config={ctx.config} categories={ctx.categories} projects={ctx.projects.filter(p => p.active)} customers={ctx.customers}
          versionOf={uploading.versionOf} defaults={uploading.defaults} onClose={() => { setUploading(null); reload(); ctx.reloadMeta(); }} onUploaded={() => setLive(x => x + 1)} />
      )}
      {quick && <QuickPlay v={quick} ctx={ctx} onClose={() => setQuick(null)} onOpen={() => { setQuick(null); onOpen(quick.id); }} />}
    </>
  );
}

function Empty({ trash, filtered, canUpload, onUpload, onClear }: { trash: boolean; filtered: boolean; canUpload: boolean; onUpload: () => void; onClear: () => void }) {
  return (
    <div className="ml-empty">
      <span className="material-symbols-outlined" aria-hidden>{trash ? 'delete_sweep' : filtered ? 'search_off' : 'video_library'}</span>
      {trash ? <><h3>סל המחזור ריק</h3><p className="muted">סרטונים שיימחקו יופיעו כאן ואפשר יהיה לשחזר אותם.</p></>
        : filtered ? <><h3>לא נמצאו סרטונים</h3><p className="muted">נסו מילת חיפוש אחרת או נקו את הסינון.</p><button className="btn sm gh" onClick={onClear}>ניקוי חיפוש וסינון</button></>
          : <>
            <h3>הספרייה עדיין ריקה</h3>
            <p className="muted">העלו את סרטון ההדמיה, התדמית או ההדרכה הראשון. אפשר לגרור כמה קבצים בבת אחת.</p>
            {canUpload && <button className="btn ml-upload" onClick={onUpload}><span className="material-symbols-outlined" aria-hidden>cloud_upload</span>העלאת סרטון ראשון</button>}
          </>}
    </div>
  );
}

interface MenuItem { label: string; icon: string; run: () => void; danger?: boolean }
export function Menu({ items, label }: { items: MenuItem[]; label: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div className="ml-menu" ref={ref} onClick={e => e.stopPropagation()}>
      <button className="icon-btn" onClick={() => setOpen(o => !o)} aria-haspopup="menu" aria-expanded={open} aria-label={`פעולות עבור ${label}`}>
        <span className="material-symbols-outlined" aria-hidden>more_vert</span>
      </button>
      {open && (
        <ul role="menu">
          {items.map(i => (
            <li key={i.label} role="none">
              <button role="menuitem" className={i.danger ? 'danger' : ''} onClick={() => { setOpen(false); i.run(); }}>
                <span className="material-symbols-outlined" aria-hidden>{i.icon}</span>{i.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function QuickPlay({ v, ctx, onClose, onOpen }: { v: Video; ctx: LibCtx; onClose: () => void; onOpen: () => void }) {
  const cur = v.current!;
  return (
    <Modal title={v.title} onClose={onClose} wide>
      {cur.playable === false && <p className="ml-warn">הפורמט של הגרסה הזו אולי לא נתמך בדפדפן. אם הניגון לא עובד, פתחו את עמוד הסרטון להורדה או להמרה.</p>}
      <Player src={`/api/media/versions/${cur.id}/stream`} poster={v.thumbUrl} autoPlay title={v.title}
        downloadUrl={ctx.can('videos:download') ? `/api/media/versions/${cur.id}/download` : null} />
      <div className="btns">
        <button className="btn sm" onClick={onOpen}>מעבר לעמוד הסרטון</button>
        <button className="btn sm gh" onClick={onClose}>סגירה</button>
      </div>
    </Modal>
  );
}
