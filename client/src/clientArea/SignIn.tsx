import { FormEvent, useEffect, useRef, useState } from 'react';
import { ClientApiError, requestCode, tabStore, verifyCode } from './clientApi';

const WAIT_MS = 30_000;
const CODE_MS = 10 * 60_000;
const CODE_KEY = 'ca-code';
interface Sent { invite: string; hint: string; name: string; at: number }

/** אחרי רענון ממשיכים מהזנת הקוד, כל עוד הקוד שנשלח עדיין תקף */
function restore(invite: string): Sent | null {
  try {
    const s = JSON.parse(tabStore.get(CODE_KEY) ?? 'null') as Sent | null;
    return s && s.invite === invite && Date.now() - s.at < CODE_MS ? s : null;
  } catch { return null; }
}

export function SignIn({ invite, message, onDone, onDead }: { invite: string; message: string; onDone: () => void; onDead: () => void }) {
  const [sent, setSent] = useState(() => restore(invite));
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const [haveCode, setHaveCode] = useState(false);
  const [now, setNow] = useState(Date.now());
  const heading = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const wait = sent ? Math.min(30, Math.ceil((sent.at + WAIT_MS - now) / 1000)) : 0;

  useEffect(() => { heading.current?.focus(); }, [!!sent]);
  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(t);
  }, [wait, now]);

  const remember = (s: Sent) => { tabStore.set(CODE_KEY, JSON.stringify(s)); setNow(Date.now()); setSent(s); };

  const send = async () => {
    if (busy) return;
    setBusy(true); setError(''); setInfo('');
    try {
      const r = await requestCode(invite);
      setCode('');
      if (sent) setInfo('שלחנו קוד חדש. הקוד הקודם כבר לא תקף.');
      remember({ invite, hint: r.emailHint, name: r.name, at: Date.now() });
    } catch (e) {
      const err = e as ClientApiError;
      if (err.status === 404) { tabStore.remove(CODE_KEY); return onDead(); }
      setError(err.message);
      if (err.status === 429) setHaveCode(true); // קוד קודם אולי כבר מחכה במייל
    } finally { setBusy(false); }
  };

  const verify = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setInfo('');
    if (code.length !== 6) { setError('הקוד הוא בן 6 ספרות.'); return input.current?.focus(); }
    setBusy(true); setError('');
    try {
      await verifyCode(invite, code);
      tabStore.remove(CODE_KEY);
      onDone();
    } catch (e) {
      const err = e as ClientApiError;
      if (err.status === 404) { tabStore.remove(CODE_KEY); return onDead(); }
      setError(err.message);
      setBusy(false);
      input.current?.focus();
      input.current?.select();
    }
  };

  const alert = error && <p className="ca-miss" role="alert">{error}</p>;
  if (!sent) {
    return (
      <div className="ca-card ca-sign">
        <h1 className="ca-h1" ref={heading} tabIndex={-1}>ברוכים הבאים</h1>
        {message && <p className="ca-info" role="status">{message}</p>}
        <p className="ca-gap-s">כדי לשמור על הפרטים שלכם, נשלח קוד כניסה למייל שאליו קיבלתם את הקישור.</p>
        {alert}
        <div className="ca-row ca-gap-l">
          <button type="button" className="ca-btn" disabled={busy} onClick={send}>{busy ? 'שולח…' : 'שליחת קוד'}</button>
          {haveCode && <button type="button" className="ca-btn ca-text" onClick={() => { setError(''); remember({ invite, hint: '', name: '', at: Date.now() }); }}>כבר קיבלתי קוד</button>}
        </div>
      </div>
    );
  }
  return (
    <form className="ca-card ca-sign" onSubmit={verify} noValidate>
      <h1 className="ca-h1" ref={heading} tabIndex={-1}>{sent.name ? `שלום ${sent.name}` : 'הזנת הקוד'}</h1>
      <p className="ca-gap-s">{sent.hint ? <>שלחנו קוד בן 6 ספרות אל <bdi dir="ltr">{sent.hint}</bdi>.</> : 'כתבו את הקוד בן 6 הספרות שקיבלתם במייל.'} הקוד תקף ל־10 דקות.</p>
      <label className="ca-label ca-gap-l" htmlFor="ca-code">הקוד מהמייל</label>
      <input id="ca-code" ref={input} className="ca-input ca-code" dir="ltr" type="text" inputMode="numeric" autoComplete="one-time-code" value={code}
        aria-invalid={!!error} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
      {alert}
      <div role="status">{info && <p className="ca-info">{info}</p>}</div>
      <div className="ca-row ca-gap-l">
        <button className="ca-btn" disabled={busy}>{busy ? 'רגע…' : 'כניסה'}</button>
        <button type="button" className="ca-btn ca-text" disabled={busy || wait > 0} onClick={send}>{wait > 0 ? `שליחת קוד חדש בעוד ${wait} שניות` : 'שליחת קוד חדש'}</button>
      </div>
      <p className="ca-small ca-muted ca-gap-m">לא הגיע? כדאי לבדוק גם בתיקיית הספאם.</p>
    </form>
  );
}
