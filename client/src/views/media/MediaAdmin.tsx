import { useState } from 'react';
import { api } from '../../api';
import { useLoad } from '../../util';
import { useToast } from '../../toast';
import type { LibCtx } from './Library';
import { fmtBytes, fmtDate, PERM_LABEL, VideoPerm } from './types';

/** ניהול הספרייה (מנהלים): קטגוריות, הרשאות פר עובד ובריאות האחסון והעיבוד */
export default function MediaAdmin({ ctx }: { ctx: LibCtx }) {
  return (
    <div className="ml-admin">
      <Health />
      <div className="grid g2 mt">
        <Categories ctx={ctx} />
        <Permissions />
      </div>
    </div>
  );
}

function Health() {
  const { data: h, error, reload } = useLoad<any>(() => api('/media/health'), []);
  if (error) return <p className="err-msg">{error}</p>;
  if (!h) return <div className="sk sk-kpi" />;
  const s = h.storage;
  const jobs = Object.fromEntries(h.jobs.map((j: any) => [j.state, j.n]));
  return (
    <section className="card" aria-label="מצב המערכת">
      <div className="card-head"><h3><span className="material-symbols-outlined" aria-hidden>monitor_heart</span>מצב האחסון והעיבוד</h3><button className="btn sm gh" onClick={reload}>רענון</button></div>
      <div className="ml-health">
        <div><small>ffprobe / ffmpeg</small><b className={h.tools.ffprobe && h.tools.ffmpeg ? 'up' : 'dn'}>{h.tools.ffprobe ? '✔' : '✖'} / {h.tools.ffmpeg ? '✔' : '✖'}</b></div>
        <div><small>נפח בשימוש</small><b>{fmtBytes(s.used)}</b><small>מכסה {fmtBytes(s.quota)}</small></div>
        <div><small>פנוי בדיסק</small><b className={s.disk && s.disk.free < s.minFree * 1.5 ? 'dn' : ''}>{s.disk ? fmtBytes(s.disk.free) : '—'}</b><small>שמור לשרת: {fmtBytes(s.minFree)}</small></div>
        <div><small>עבודות עיבוד</small><b>{jobs.QUEUED ?? 0} בתור · {jobs.RUNNING ?? 0} רצות</b><small className={jobs.FAILED ? 'dn' : ''}>{jobs.FAILED ?? 0} נכשלו</small></div>
        <div><small>העלאות פתוחות</small><b>{h.openUploads}</b></div>
        <div><small>קבצים יתומים / חסרים</small><b className={h.orphanFiles || h.missingFiles.length ? 'dn' : 'up'}>{h.orphanFiles} / {h.missingFiles.length}</b></div>
      </div>
      <p className="muted mt-s">
        שיתוף חיצוני: <b>{h.config.sharingEnabled ? 'פעיל' : 'כבוי'}</b> · המרת וידאו: <b>{h.config.transcodeEnabled ? 'פעילה' : 'כבויה'}</b> ·
        מקסימום לקובץ: {fmtBytes(h.config.maxFile)} · שמירה בסל המחזור: {h.config.trashRetentionDays} ימים
      </p>
      {s.warnings.map((w: string) => <p key={w} className="ml-warn">{w}</p>)}
      {h.failedJobs.length > 0 && (
        <details className="mt-s"><summary>עבודות שנכשלו ({h.failedJobs.length})</summary>
          <ul>{h.failedJobs.map((j: any) => <li key={j.id}><b>{j.kind}</b> · {fmtDate(j.finished_at, true)} · <span className="muted">{j.error}</span></li>)}</ul>
        </details>
      )}
    </section>
  );
}

function Categories({ ctx }: { ctx: LibCtx }) {
  const notify = useToast();
  const [name, setName] = useState('');
  const add = async () => {
    try { await api('/media/categories', { body: { name } }); setName(''); ctx.reloadMeta(); notify('הקטגוריה נוספה'); } catch (e: any) { notify(e.message, true); }
  };
  const toggle = async (id: string, active: boolean) => {
    try { await api(`/media/categories/${id}`, { method: 'PATCH', body: { active } }); ctx.reloadMeta(); } catch (e: any) { notify(e.message, true); }
  };
  const rename = async (id: string, cur: string) => {
    const n = prompt('שם חדש לקטגוריה', cur)?.trim();
    if (!n || n === cur) return;
    try { await api(`/media/categories/${id}`, { method: 'PATCH', body: { name: n } }); ctx.reloadMeta(); } catch (e: any) { notify(e.message, true); }
  };
  return (
    <section className="card" aria-label="קטגוריות">
      <h3><span className="material-symbols-outlined" aria-hidden>category</span>קטגוריות</h3>
      <ul className="ml-cats">
        {ctx.categories.map(c => (
          <li key={c.id} className={c.active ? '' : 'off'}>
            <span className="grow">{c.name}</span>
            <button className="icon-btn" onClick={() => rename(c.id, c.name)} aria-label={`שינוי שם ${c.name}`}><span className="material-symbols-outlined" aria-hidden>edit</span></button>
            <label className="check"><input type="checkbox" checked={c.active} onChange={e => toggle(c.id, e.target.checked)} /> פעילה</label>
          </li>
        ))}
      </ul>
      <div className="row2 mt-s">
        <input className="grow" value={name} onChange={e => setName(e.target.value)} placeholder="קטגוריה חדשה" maxLength={60} aria-label="שם קטגוריה חדשה" onKeyDown={e => e.key === 'Enter' && name.trim() && add()} />
        <button className="btn sm" onClick={add} disabled={!name.trim()}>הוספה</button>
      </div>
    </section>
  );
}

function Permissions() {
  const notify = useToast();
  const { data, reload } = useLoad<{ all: VideoPerm[]; employeeDefault: VideoPerm[]; employees: any[] }>(() => api('/media/permissions'), []);
  const [edit, setEdit] = useState<{ id: string; perms: Set<VideoPerm> } | null>(null);
  if (!data) return <div className="card"><p className="muted">טוען…</p></div>;
  const save = async (perms: VideoPerm[] | null) => {
    try { await api(`/media/permissions/${edit!.id}`, { method: 'PUT', body: { perms } }); setEdit(null); reload(); notify('ההרשאות עודכנו'); } catch (e: any) { notify(e.message, true); }
  };
  return (
    <section className="card" aria-label="הרשאות">
      <h3><span className="material-symbols-outlined" aria-hidden>admin_panel_settings</span>הרשאות ספריית הסרטונים</h3>
      <p className="muted mb-s">למנהלים יש תמיד את כל ההרשאות. לעובדים יש ברירת מחדל ({data.employeeDefault.map(p => PERM_LABEL[p]).join(', ')}), ואפשר להתאים לכל עובד.</p>
      <ul className="ml-perms">
        {data.employees.filter(e => e.active).map(e => (
          <li key={e.id}>
            <div className="ml-perm-row">
              <b>{e.name}</b>
              {e.role === 'MANAGER' ? <span className="tag">מנהל · הכול</span> : <span className={'tag' + (e.custom ? ' t-gold' : '')}>{e.custom ? 'מותאם' : 'ברירת מחדל'}</span>}
              {e.role !== 'MANAGER' && <button className="link ms-auto" onClick={() => setEdit(edit?.id === e.id ? null : { id: e.id, perms: new Set(e.perms) })}>{edit?.id === e.id ? 'סגירה' : 'עריכה'}</button>}
            </div>
            {edit && edit.id === e.id ? (
              <div className="ml-perm-edit">
                {data.all.map(p => (
                  <label key={p} className="check"><input type="checkbox" checked={edit.perms.has(p)} onChange={ev => {
                    const n = new Set(edit.perms); ev.target.checked ? n.add(p) : n.delete(p); setEdit({ ...edit, perms: n });
                  }} /> {PERM_LABEL[p]}</label>
                ))}
                <div className="btns start">
                  <button className="btn sm go" onClick={() => save([...edit.perms])}>שמירה</button>
                  <button className="btn sm gh" onClick={() => save(null)}>חזרה לברירת המחדל</button>
                </div>
              </div>
            ) : e.role !== 'MANAGER' && <small className="muted">{e.perms.map((p: VideoPerm) => PERM_LABEL[p]).join(' · ') || 'ללא גישה'}</small>}
          </li>
        ))}
      </ul>
    </section>
  );
}
