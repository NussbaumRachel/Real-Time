import { FormEvent, useEffect, useRef, useState } from 'react';
import { Logo } from '../../Logo';
import Player, { PlayerHandle } from './Player';
import { fmtDur } from './types';

interface Info { title: string; description: string | null; durationSec: number | null; allowDownload: boolean; allowFeedback: boolean; requiresPassword: boolean; unlocked: boolean; playable: boolean }

/**
 * דף צפייה ללקוח חיצוני (/share/<token>). בלי התחברות ובלי גישה למערכת הפנימית:
 * רק הסרטון, הכותרת והתיאור שנכתב ללקוח, ומשוב אם הופעל.
 */
export default function SharePage({ token }: { token: string }) {
  const [info, setInfo] = useState<Info | null>(null);
  const [err, setErr] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const base = `/api/share/${encodeURIComponent(token)}`;
  const call = async (path = '', init?: RequestInit) => {
    const r = await fetch(base + path, { credentials: 'same-origin', ...init });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error ?? 'הקישור אינו זמין.');
    return d;
  };
  useEffect(() => { document.title = 'צפייה בסרטון · Real-Time Developments'; call().then(setInfo).catch(e => setErr(e.message)); }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  const unlock = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try { setInfo(await call('/unlock', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) })); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <div className="sh">
      <header className="sh-head">
        <Logo className="sh-logo" />
        <div><b>Real-Time Developments</b><small>כונן מחשבים</small></div>
      </header>
      <main className="sh-main">
        {err && !info?.unlocked && !(info?.requiresPassword && !info.unlocked) && (
          <div className="sh-msg"><span className="material-symbols-outlined" aria-hidden>link_off</span><h1>{err}</h1><p>לקבלת קישור חדש, פנו לאיש הקשר שלכם ב-Real-Time Developments.</p></div>
        )}
        {!info && !err && <div className="sh-msg"><span className="pl-spin static"><i /></span></div>}
        {info && info.requiresPassword && !info.unlocked && (
          <form className="sh-lock card" onSubmit={unlock}>
            <span className="material-symbols-outlined" aria-hidden>lock</span>
            <h1>{info.title}</h1>
            <p className="muted">הסרטון מוגן בסיסמה. הזינו את הסיסמה שקיבלתם.</p>
            <input type="password" value={pw} onChange={e => setPw(e.target.value)} autoFocus required aria-label="סיסמה" dir="ltr" autoComplete="off" />
            {err && <p className="err-msg" role="alert">{err}</p>}
            <button className="btn" disabled={busy || !pw}>{busy ? 'בודק…' : 'צפייה בסרטון'}</button>
          </form>
        )}
        {info?.unlocked && <Viewer info={info} base={base} />}
      </main>
      <footer className="sh-foot">הסרטון נשלח אליכם באופן אישי. נא לא להעביר את הקישור לגורמים אחרים.</footer>
    </div>
  );
}

function Viewer({ info, base }: { info: Info; base: string }) {
  const player = useRef<PlayerHandle>(null);
  const [now, setNow] = useState(0);
  const [fb, setFb] = useState({ name: '', body: '', withTime: true });
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState('');
  const send = async (e: FormEvent) => {
    e.preventDefault(); setErr('');
    const r = await fetch(base + '/feedback', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: fb.name || null, body: fb.body, timecodeSec: fb.withTime ? Math.round(now) : null }),
    });
    if (r.ok) { setSent(true); setFb({ ...fb, body: '' }); } else setErr((await r.json().catch(() => ({}))).error ?? 'השליחה נכשלה.');
  };
  return (
    <div className="sh-view">
      <h1>{info.title}</h1>
      {info.durationSec && <p className="muted">משך: {fmtDur(info.durationSec)}</p>}
      {info.description && <p className="sh-desc pre">{info.description}</p>}
      <Player ref={player} src={`${base}/stream`} poster={`${base}/thumbnail`} onTime={setNow} downloadUrl={info.allowDownload ? `${base}/download` : null} title={info.title} />
      {info.allowFeedback && (
        <form className="card sh-fb" onSubmit={send}>
          <h3>משוב על הסרטון</h3>
          {sent && <p className="up" role="status">תודה! המשוב נשלח לצוות.</p>}
          <label>שם (לא חובה)<input value={fb.name} onChange={e => setFb({ ...fb, name: e.target.value })} maxLength={80} /></label>
          <label className="mt-s">הערות<textarea value={fb.body} onChange={e => setFb({ ...fb, body: e.target.value })} rows={3} maxLength={3000} required /></label>
          <label className="check mt-s"><input type="checkbox" checked={fb.withTime} onChange={e => setFb({ ...fb, withTime: e.target.checked })} /> לצרף את נקודת הזמן בסרטון ({fmtDur(now)})</label>
          {err && <p className="err-msg">{err}</p>}
          <div className="btns start"><button className="btn sm go" disabled={!fb.body.trim()}>שליחה</button></div>
        </form>
      )}
    </div>
  );
}
