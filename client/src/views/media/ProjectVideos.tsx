import { useState } from 'react';
import { api } from '../../api';
import { useLoad } from '../../util';
import { useToast } from '../../toast';
import { Modal } from '../TaskTimers';
import UploadCenter from './UploadCenter';
import { Category, fmtDur, MediaConfig, openVideo, STATUS, Video } from './types';

/**
 * "סרטוני הפרויקט" — מוצג בתוך כל פרויקט: הסרטונים שלו, מצב ההפקה, העלאה ישירה וקישור סרטון קיים.
 * משתמש במזהה הפרויקט הקיים; לא יוצר רשומות כפולות.
 */
export default function ProjectVideos({ project }: { project: { id: string; name: string; active: boolean } }) {
  const notify = useToast();
  const { data: cfg } = useLoad<MediaConfig | null>(() => api('/media/config').catch(() => null), []);
  const [stamp, setStamp] = useState(0);
  const { data, error } = useLoad<{ items: Video[]; total: number }>(() => api(`/media/videos?projectId=${project.id}&pageSize=50&sort=updated`), [project.id, stamp]);
  const [uploading, setUploading] = useState(false);
  const [linking, setLinking] = useState(false);
  const { data: cats } = useLoad<Category[]>(() => (uploading ? api('/media/categories') : Promise.resolve([])), [uploading]);
  if (!cfg) return null; // אין הרשאת צפייה בסרטונים
  const can = (p: string) => cfg.perms.includes(p as never);
  const items = data?.items ?? [];
  const done = items.filter(v => ['APPROVED', 'FINAL', 'SENT_TO_CLIENT'].includes(v.status)).length;
  return (
    <section className="ml-proj" aria-label={`סרטוני הפרויקט ${project.name}`}>
      <div className="ml-proj-head">
        <h4><span className="material-symbols-outlined" aria-hidden>video_library</span>סרטוני הפרויקט <span className="muted">· {items.length ? `${done} מתוך ${items.length} מאושרים` : 'אין סרטונים'}</span></h4>
        <div className="row2 center">
          {can('videos:upload') && <button className="btn sm" onClick={() => setUploading(true)}><span className="material-symbols-outlined" aria-hidden>cloud_upload</span>העלאה לפרויקט</button>}
          {can('videos:edit') && <button className="btn sm gh" onClick={() => setLinking(true)}><span className="material-symbols-outlined" aria-hidden>link</span>קישור סרטון קיים</button>}
        </div>
      </div>
      {error && <p className="err-msg">{error}</p>}
      {items.length > 0 && (
        <ul className="ml-proj-list">
          {items.map(v => (
            <li key={v.id}>
              <button onClick={() => openVideo(v.id)} className="ml-proj-item">
                <span className="ml-th sm">{v.thumbUrl ? <img src={v.thumbUrl} alt="" loading="lazy" /> : <span className="ml-th-ph"><span className="material-symbols-outlined" aria-hidden>movie</span></span>}</span>
                <span className="grow"><b>{v.title}</b>
                  <small className="muted d-block">{[v.current && `V${v.current.number}`, v.current?.durationSec && fmtDur(v.current.durationSec), v.responsibleName && `אחראי: ${v.responsibleName}`, v.openComments && `${v.openComments} הערות פתוחות`].filter(Boolean).join(' · ')}</small>
                </span>
                <span className={'ml-st t-' + STATUS[v.status].tone}>{STATUS[v.status].label}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {uploading && cats && (
        <UploadCenter config={cfg} categories={cats} projects={[project]} customers={[]} defaults={{ projectId: project.id }}
          onClose={() => { setUploading(false); setStamp(s => s + 1); }} onUploaded={() => setStamp(s => s + 1)} />
      )}
      {linking && <LinkDialog project={project} onClose={() => setLinking(false)} onLinked={() => { setLinking(false); setStamp(s => s + 1); notify('הסרטון קושר לפרויקט'); }} />}
    </section>
  );
}

function LinkDialog({ project, onClose, onLinked }: { project: { id: string; name: string }; onClose: () => void; onLinked: () => void }) {
  const notify = useToast();
  const [q, setQ] = useState('');
  const { data } = useLoad<{ items: Video[] }>(() => api(`/media/videos?pageSize=30${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`), [q]);
  const link = async (v: Video) => {
    try { await api(`/media/videos/${v.id}`, { method: 'PATCH', body: { projectId: project.id } }); onLinked(); } catch (e: any) { notify(e.message, true); }
  };
  return (
    <Modal title={`קישור סרטון לפרויקט "${project.name}"`} onClose={onClose}>
      <input className="w100" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="חיפוש סרטון…" autoFocus aria-label="חיפוש סרטון לקישור" />
      <ul className="ml-proj-list mt-s">
        {(data?.items ?? []).filter(v => v.projectId !== project.id).map(v => (
          <li key={v.id}><button className="ml-proj-item" onClick={() => link(v)}>
            <span className="grow"><b>{v.title}</b><small className="muted d-block">{v.projectName ? `כרגע בפרויקט: ${v.projectName}` : 'ללא פרויקט'}{v.customer && ` · ${v.customer}`}</small></span>
            <span className="material-symbols-outlined" aria-hidden>add_link</span>
          </button></li>
        ))}
      </ul>
    </Modal>
  );
}
