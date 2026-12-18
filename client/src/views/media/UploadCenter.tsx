import { DragEvent, useEffect, useRef, useState } from 'react';
import { useToast } from '../../toast';
import { Modal } from '../TaskTimers';
import { ChunkedUpload, UploadState } from './uploader';
import { Category, fmtBytes, MediaConfig } from './types';

interface Item {
  key: string; file: File; title: string; state: UploadState; sent: number; error?: string; duplicate?: string;
  up?: ChunkedUpload; result?: { videoId?: string };
}
export interface UploadDefaults { projectId?: string | null; customer?: string; categoryId?: string | null }

/**
 * מרכז העלאה: גרירה ושחרור של כמה קבצים, התקדמות לכל קובץ, ביטול, ניסיון חוזר (ממשיך מהמקום שנעצר) וזיהוי כפילויות.
 * הקבצים עולים אחד אחרי השני, כדי לא להעמיס על השרת.
 */
export default function UploadCenter({ config, categories, projects, customers, versionOf, defaults, onClose, onUploaded }: {
  config: MediaConfig; categories: Category[]; projects: { id: string; name: string }[]; customers: string[];
  /** העלאת גרסה חדשה לסרטון קיים (קובץ אחד) */
  versionOf?: { id: string; title: string };
  defaults?: UploadDefaults; onClose: () => void; onUploaded: (videoId: string) => void;
}) {
  const notify = useToast();
  const [items, setItems] = useState<Item[]>([]);
  const [drag, setDrag] = useState(false);
  const [meta, setMeta] = useState({ projectId: defaults?.projectId ?? '', categoryId: defaults?.categoryId ?? '', customer: defaults?.customer ?? '', status: 'DRAFT', language: 'he' });
  const [version, setVersion] = useState({ label: '', description: '' });
  const [running, setRunning] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const accept = config.videoExts.map(e => '.' + e).join(',');
  const patch = (key: string, p: Partial<Item>) => setItems(l => l.map(i => (i.key === key ? { ...i, ...p } : i)));

  const add = (files: FileList | File[]) => {
    const list = [...files];
    const bad: string[] = [];
    const good = list.filter(f => {
      const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
      if (!config.videoExts.includes(ext)) { bad.push(`${f.name}: פורמט לא נתמך`); return false; }
      if (f.size > config.maxFileBytes) { bad.push(`${f.name}: גדול מ-${fmtBytes(config.maxFileBytes)}`); return false; }
      return true;
    });
    if (bad.length) notify(bad.join(' · '), true);
    const take = versionOf ? good.slice(0, 1) : good;
    setItems(l => [...(versionOf ? [] : l), ...take.map(f => ({
      key: `${f.name}-${f.size}-${f.lastModified}-${Math.random()}`, file: f, title: f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim(),
      state: 'queued' as UploadState, sent: 0,
    }))]);
  };
  const onDrop = (e: DragEvent) => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files.length) add(e.dataTransfer.files); };

  const runOne = async (it: Item, force = false) => {
    const start = versionOf
      ? { purpose: 'VERSION' as const, videoId: versionOf.id, label: version.label || null, description: version.description || null }
      : {
        purpose: 'NEW_VIDEO' as const,
        video: {
          title: it.title.trim() || it.file.name, projectId: meta.projectId || null, categoryId: meta.categoryId || null,
          customer: meta.customer.trim() || null, status: meta.status, language: meta.language,
        },
      };
    const up = it.up ?? new ChunkedUpload(it.file, start, sent => patch(it.key, { sent }));
    patch(it.key, { up, state: 'uploading', error: undefined, duplicate: undefined });
    try {
      const r = await up.run(force);
      patch(it.key, { state: 'done', sent: it.file.size, result: r });
      if (r.videoId) onUploaded(r.videoId);
    } catch (e: any) {
      if (e.status === -1) return patch(it.key, { state: 'cancelled' });
      if (e.status === 409 && e.data?.duplicate) return patch(it.key, { state: 'duplicate', duplicate: e.message });
      patch(it.key, { state: 'error', error: e.message });
    }
  };
  const startAll = async () => {
    setRunning(true);
    for (const it of itemsRef.current) if (it.state === 'queued') await runOne(itemsRef.current.find(x => x.key === it.key)!);
    setRunning(false);
  };
  const doneCount = items.filter(i => i.state === 'done').length;
  useEffect(() => {
    if (!running && items.length > 0 && doneCount === items.length) notify(versionOf ? 'הגרסה החדשה הועלתה ✔ העיבוד ממשיך ברקע.' : `${doneCount} סרטונים הועלו ✔ העיבוד ממשיך ברקע.`);
  }, [running, doneCount]); // eslint-disable-line react-hooks/exhaustive-deps

  const busy = items.some(i => i.state === 'uploading');
  const close = () => {
    if (busy && !confirm('יש העלאה שעדיין רצה. לסגור ולבטל אותה?')) return;
    items.filter(i => i.state === 'uploading').forEach(i => i.up?.cancel());
    onClose();
  };
  const total = items.reduce((s, i) => s + i.file.size, 0);
  const sent = items.reduce((s, i) => s + (i.state === 'done' ? i.file.size : i.sent), 0);

  return (
    <Modal title={versionOf ? `העלאת גרסה חדשה: ${versionOf.title}` : 'מרכז העלאת סרטונים'} onClose={close} wide>
      <div
        className={'ml-drop' + (drag ? ' over' : '')} onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={onDrop}
        onClick={() => input.current?.click()} role="button" tabIndex={0} onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && input.current?.click()}
        aria-label="גרירת קבצי וידאו לכאן או לחיצה לבחירה"
      >
        <span className="material-symbols-outlined ml-drop-ic" aria-hidden>cloud_upload</span>
        <b>{versionOf ? 'גררו לכאן את קובץ הגרסה החדשה' : 'גררו לכאן קבצי וידאו'}</b>
        <span className="muted">או לחצו לבחירה · {config.videoExts.map(e => e.toUpperCase()).join(' · ')} · עד {fmtBytes(config.maxFileBytes)} לקובץ</span>
        <input ref={input} type="file" accept={accept} multiple={!versionOf} hidden onChange={e => { if (e.target.files) add(e.target.files); e.target.value = ''; }} />
      </div>

      {versionOf ? (
        <div className="row2 mt-s">
          <label className="grow">תווית הגרסה<input value={version.label} onChange={e => setVersion({ ...version, label: e.target.value })} placeholder="לדוגמה: תיקוני לקוח" maxLength={80} /></label>
          <label className="grow">מה השתנה<input value={version.description} onChange={e => setVersion({ ...version, description: e.target.value })} placeholder="החלפת לוגו, עדכון קריינות…" maxLength={2000} /></label>
        </div>
      ) : (
        <fieldset className="ml-meta" disabled={running}>
          <legend className="muted">פרטים משותפים לכל הקבצים (אפשר לערוך אחר כך)</legend>
          <label>פרויקט
            <select value={meta.projectId} onChange={e => setMeta({ ...meta, projectId: e.target.value })}>
              <option value="">ללא פרויקט</option>{projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label>קטגוריה
            <select value={meta.categoryId} onChange={e => setMeta({ ...meta, categoryId: e.target.value })}>
              <option value="">ללא קטגוריה</option>{categories.filter(c => c.active).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label>לקוח
            <input list="ml-customers" value={meta.customer} onChange={e => setMeta({ ...meta, customer: e.target.value })} placeholder="שם הלקוח" maxLength={120} />
            <datalist id="ml-customers">{customers.map(c => <option key={c} value={c} />)}</datalist>
          </label>
          <label>סטטוס התחלתי
            <select value={meta.status} onChange={e => setMeta({ ...meta, status: e.target.value })}>
              <option value="DRAFT">טיוטה</option><option value="IN_DEVELOPMENT">בפיתוח</option><option value="IN_REVIEW">ממתין לבדיקה</option><option value="AWAITING_APPROVAL">ממתין לאישור</option>
            </select>
          </label>
        </fieldset>
      )}

      {items.length > 0 && (
        <>
          <div className="ml-up-sum">
            <span>{doneCount} / {items.length} הושלמו · {fmtBytes(sent)} מתוך {fmtBytes(total)}</span>
            <div className="prog-bar"><i style={{ width: `${total ? (sent / total) * 100 : 0}%` }} /></div>
          </div>
          <ul className="ml-up-list">
            {items.map(it => {
              const pct = it.state === 'done' ? 100 : Math.round((it.sent / it.file.size) * 100);
              return (
                <li key={it.key} className={'ml-up ' + it.state}>
                  <span className="material-symbols-outlined ml-up-ic" aria-hidden>
                    {{ queued: 'schedule', uploading: 'upload', processing: 'hourglass_top', done: 'check_circle', error: 'error', cancelled: 'cancel', duplicate: 'content_copy' }[it.state]}
                  </span>
                  <div className="ml-up-body">
                    {!versionOf && it.state === 'queued'
                      ? <input className="ml-up-title" value={it.title} onChange={e => patch(it.key, { title: e.target.value })} aria-label={`כותרת עבור ${it.file.name}`} maxLength={200} />
                      : <b>{versionOf ? it.file.name : it.title}</b>}
                    <small className="muted">{it.file.name} · {fmtBytes(it.file.size)}{it.state === 'uploading' && ` · ${pct}%`}</small>
                    {(it.state === 'uploading' || it.state === 'done') && <div className="prog-bar"><i style={{ width: `${pct}%` }} /></div>}
                    {it.error && <small className="dn" role="alert">{it.error}</small>}
                    {it.duplicate && <small className="warn" role="alert">{it.duplicate}</small>}
                  </div>
                  <div className="ml-up-acts">
                    {it.state === 'uploading' && <button type="button" className="btn sm gh" onClick={() => it.up?.cancel()}>ביטול</button>}
                    {(it.state === 'error' || it.state === 'cancelled') && <button type="button" className="btn sm gh" onClick={() => runOne(it)}>נסו שוב</button>}
                    {it.state === 'duplicate' && <button type="button" className="btn sm gh" onClick={() => runOne(it, true)}>להעלות בכל זאת</button>}
                    {['queued', 'cancelled', 'error', 'duplicate'].includes(it.state) && (
                      <button type="button" className="icon-btn" onClick={() => { it.up?.cancel(); setItems(l => l.filter(x => x.key !== it.key)); }} aria-label={`הסרת ${it.file.name}`}>
                        <span className="material-symbols-outlined" aria-hidden>close</span>
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
      <div className="btns">
        <button className="btn sm go" onClick={startAll} disabled={running || !items.some(i => i.state === 'queued')}>
          <span className="material-symbols-outlined" aria-hidden>upload</span> {running ? 'מעלה…' : `העלאה${items.filter(i => i.state === 'queued').length > 1 ? ` (${items.filter(i => i.state === 'queued').length})` : ''}`}
        </button>
        <button className="btn sm gh" onClick={close}>{doneCount && !busy ? 'סיום' : 'סגירה'}</button>
      </div>
      <p className="muted ml-fine">הקבצים נבדקים בשרת לפי התוכן, לא לפי השם. אחרי ההעלאה המערכת מחלצת נתונים טכניים ויוצרת תמונה ממוזערת ברקע.</p>
    </Modal>
  );
}
