import { useState } from 'react';
import { api } from '../../api';
import { useLoad } from '../../util';
import { Modal } from '../TaskTimers';
import type { LibCtx } from './Library';
import { fmtDate, fmtDur, VideoDetail } from './types';

const STATE: Record<string, { label: string; tone: string }> = {
  ACTIVE: { label: 'פעיל', tone: 'good' }, EXPIRED: { label: 'פג תוקף', tone: 'mute' }, REVOKED: { label: 'בוטל', tone: 'bad' }, EXHAUSTED: { label: 'מכסת צפיות הסתיימה', tone: 'mute' },
};

/** שיתוף גרסה מאושרת עם לקוח חיצוני. כבוי בשרת עד שיוגדר פרסום HTTPS מאובטח. */
export default function SharePanel({ v, notify }: { v: VideoDetail; ctx: LibCtx; notify: (m: string, e?: boolean) => void }) {
  const [stamp, setStamp] = useState(0);
  const { data } = useLoad<{ enabled: boolean; links: any[] }>(() => api(`/media/videos/${v.id}/shares`), [v.id, stamp]);
  const approved = v.versions.filter(x => x.approval === 'APPROVED' || x.isFinal);
  const [f, setF] = useState({ versionId: approved[0]?.id ?? '', expiresInDays: 14, password: '', allowDownload: false, allowFeedback: true, maxViews: '', description: '' });
  const [created, setCreated] = useState<{ url: string } | null>(null);
  const [activity, setActivity] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);

  if (!data) return <p className="muted">טוען…</p>;
  const create = async () => {
    setBusy(true);
    try {
      const r = await api(`/media/versions/${f.versionId}/shares`, { body: {
        expiresInDays: f.expiresInDays || null, password: f.password || null, allowDownload: f.allowDownload, allowFeedback: f.allowFeedback,
        maxViews: f.maxViews ? Number(f.maxViews) : null, description: f.description || null,
      } });
      setCreated({ url: r.url ?? location.origin + r.path });
      setStamp(s => s + 1);
    } catch (e: any) { notify(e.message, true); } finally { setBusy(false); }
  };
  const revoke = async (id: string) => {
    if (!confirm('לבטל את הקישור? הלקוח לא יוכל לצפות יותר.')) return;
    try { await api(`/media/shares/${id}/revoke`, { body: {} }); notify('הקישור בוטל'); setStamp(s => s + 1); } catch (e: any) { notify(e.message, true); }
  };
  const openActivity = async (id: string) => {
    try { setActivity(await api(`/media/shares/${id}/activity`)); } catch (e: any) { notify(e.message, true); }
  };

  return (
    <div className="ml-share">
      {!data.enabled && (
        <div className="ml-note lock">
          <span className="material-symbols-outlined" aria-hidden>lock</span>
          <div>
            <b>שיתוף חיצוני כבוי בשרת הזה</b>
            <p>המערכת רצה ברשת פנימית (192.168.12.16) ואינה חשופה לאינטרנט. השיתוף יופעל רק אחרי שתוגדר ותאושר דרך פרסום מאובטחת ב-HTTPS
              (MEDIA_SHARING_ENABLED=1 ו-MEDIA_PUBLIC_BASE_URL). הכול כבר מוכן: קישורים עם טוקן חזק, סיסמה, תפוגה, מגבלת צפיות וביטול.</p>
          </div>
        </div>
      )}
      {data.enabled && (
        <div className="card">
          <h3>קישור שיתוף חדש</h3>
          {approved.length === 0 ? <p className="muted">אפשר לשתף רק גרסה שאושרה או סומנה כסופית.</p> : (
            <>
              <div className="ml-form-grid">
                <label>גרסה<select value={f.versionId} onChange={e => setF({ ...f, versionId: e.target.value })}>{approved.map(x => <option key={x.id} value={x.id}>V{x.number}{x.label ? ` — ${x.label}` : ''}{x.isFinal ? ' ★' : ''}</option>)}</select></label>
                <label>תוקף<select value={f.expiresInDays} onChange={e => setF({ ...f, expiresInDays: Number(e.target.value) })}><option value={1}>יום</option><option value={7}>שבוע</option><option value={14}>שבועיים</option><option value={30}>חודש</option><option value={90}>3 חודשים</option><option value={0}>ללא תפוגה</option></select></label>
                <label>סיסמה (לא חובה)<input type="text" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} minLength={6} maxLength={100} autoComplete="off" placeholder="6 תווים לפחות" /></label>
                <label>מגבלת צפיות (לא חובה)<input type="number" min={1} value={f.maxViews} onChange={e => setF({ ...f, maxViews: e.target.value })} /></label>
              </div>
              <label className="mt-s">תיאור ללקוח<textarea value={f.description} onChange={e => setF({ ...f, description: e.target.value })} rows={2} maxLength={2000} placeholder="מוצג ללקוח מעל הסרטון. הערות פנימיות לא מוצגות לעולם." /></label>
              <div className="row2 mt-s">
                <label className="check"><input type="checkbox" checked={f.allowDownload} onChange={e => setF({ ...f, allowDownload: e.target.checked })} /> לאפשר הורדה</label>
                <label className="check"><input type="checkbox" checked={f.allowFeedback} onChange={e => setF({ ...f, allowFeedback: e.target.checked })} /> לאפשר משוב מהלקוח</label>
              </div>
              <div className="btns start"><button className="btn sm go" onClick={create} disabled={busy || !f.versionId || (!!f.password && f.password.length < 6)}>{busy ? 'יוצר…' : 'יצירת קישור'}</button></div>
            </>
          )}
        </div>
      )}
      <div className="card mt">
        <h3>קישורים קיימים</h3>
        {data.links.length === 0 ? <p className="muted">לא נוצרו קישורי שיתוף.</p> : (
          <div className="tablewrap">
            <table>
              <thead><tr><th>גרסה</th><th>מצב</th><th>תוקף</th><th>צפיות</th><th>הגדרות</th><th>נוצר</th><th /></tr></thead>
              <tbody>
                {data.links.map(l => (
                  <tr key={l.id}>
                    <td>V{l.versionNumber}</td>
                    <td><span className={'ml-ap t-' + STATE[l.state].tone}>{STATE[l.state].label}</span></td>
                    <td>{l.expiresAt ? fmtDate(l.expiresAt) : 'ללא'}</td>
                    <td>{l.views}{l.maxViews ? ` / ${l.maxViews}` : ''}</td>
                    <td className="muted">{[l.hasPassword && '🔒 סיסמה', l.allowDownload && 'הורדה', l.allowFeedback && 'משוב'].filter(Boolean).join(' · ') || '—'}</td>
                    <td>{fmtDate(l.createdAt)}<small className="d-block muted">{l.createdByName}</small></td>
                    <td className="acts">
                      <button className="btn sm gh" onClick={() => openActivity(l.id)}>פעילות{l.feedbackCount ? ` (${l.feedbackCount})` : ''}</button>
                      {l.state === 'ACTIVE' && <button className="btn sm gh" onClick={() => revoke(l.id)}>ביטול</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {created && (
        <Modal title="הקישור נוצר" onClose={() => setCreated(null)}>
          <p>העתיקו את הקישור עכשיו — מטעמי אבטחה הוא מוצג פעם אחת בלבד ונשמר במערכת רק כ-hash.</p>
          <input className="w100 mt-s" readOnly value={created.url} dir="ltr" onFocus={e => e.target.select()} aria-label="קישור השיתוף" />
          <div className="btns"><button className="btn sm go" onClick={() => { navigator.clipboard?.writeText(created.url); notify('הקישור הועתק'); }}>העתקה</button><button className="btn sm gh" onClick={() => setCreated(null)}>סגירה</button></div>
        </Modal>
      )}
      {activity && (
        <Modal title="פעילות בקישור" onClose={() => setActivity(null)}>
          <p className="muted">{activity.events.map((e: any) => `${({ VIEW: 'צפיות', DOWNLOAD: 'הורדות', FEEDBACK: 'משובים', BAD_PASSWORD: 'סיסמה שגויה' } as Record<string, string>)[e.event] ?? e.event}: ${e.n}`).join(' · ') || 'אין פעילות עדיין.'}</p>
          {activity.feedback.map((fb: any) => (
            <div key={fb.id} className="msg mt-s"><div className="msg-head"><b>{fb.name || 'לקוח'}</b>{fb.timecodeSec !== null && <span dir="ltr">{fmtDur(fb.timecodeSec)}</span>}<small className="muted">{fmtDate(fb.createdAt, true)}</small></div><p>{fb.body}</p></div>
          ))}
        </Modal>
      )}
    </div>
  );
}
