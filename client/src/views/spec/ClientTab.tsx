import { ChangeEvent, FormEvent, useEffect, useRef, useState } from 'react';
import { api, uploadFile } from '../../api';
import { useLoad } from '../../util';
import { MAX_FILE_MB, tooBig } from '../Files';
import { useSpecPage } from './context';
import { FileLink } from './Files';
import { Client, fmtTime, Mail } from './types';

function Person({ c }: { c: Client }) {
  const { base, call, act, isBusy, confirm, notify, mailEnabled } = useSpecPage();
  const [name, setName] = useState<string | null>(null); // לא null: בעריכה
  const [error, setError] = useState('');
  const key = `client:${c.id}`;
  const patch = (body: { name?: string; active?: boolean }) => call(`/clients/${c.id}`, { method: 'PATCH', body });

  const invite = () => act(key, async () => {
    setError('');
    await call(`/clients/${c.id}/invite`);
    const mail = (await api<Mail[]>(`${base}/mails`).catch(() => [])).find(m => m.to === c.email);
    if (mail?.status === 'FAILED') setError('שליחת המייל נכשלה. אפשר לנסות שוב.');
    else notify(mailEnabled ? `ההזמנה נשלחה אל ${c.name}` : 'ההזמנה נשמרה ברשימת המיילים למטה, ולא נשלחה.');
  }, setError);
  const toggle = () => {
    const run = () => act(key, async () => { setError(''); await patch({ active: !c.active }); notify(c.active ? `הגישה של ${c.name} בוטלה` : `${c.name} שוב פעיל. כדי להיכנס צריך הזמנה חדשה.`); }, setError);
    if (!c.active) return run();
    confirm({ title: `לבטל את הגישה של ${c.name}?`, text: 'הקישור שנשלח יפסיק לעבוד, ומי שמחובר עכשיו ינותק. התשובות נשמרות, ואפשר להפעיל שוב בהמשך.', ok: 'ביטול הגישה', run });
  };
  const rename = async (e: FormEvent) => {
    e.preventDefault();
    if (!name?.trim()) return setError('צריך לכתוב שם.');
    if (await act(key, () => patch({ name: name.trim() }), setError)) { setName(null); setError(''); }
  };

  return (
    <li>
      {name !== null ? (
        <form className="sa-row sa-add" onSubmit={rename}>
          <label className="sa-grow">שם<input value={name} onChange={e => setName(e.target.value)} maxLength={120} autoFocus /></label>
          <button className="btn sm" disabled={isBusy(key)}>שמירה</button>
          <button type="button" className="btn sm gh" onClick={() => { setName(null); setError(''); }}>ביטול</button>
        </form>
      ) : (
        <div className="sa-row">
          <span className="sa-person"><b>{c.name}</b> <span className="muted" dir="ltr">{c.email}</span>
            <small className="muted d-block">{!c.active ? 'אין גישה' : c.lastLoginAt ? `כניסה אחרונה: ${fmtTime(c.lastLoginAt)}` : c.invitedAt ? `הוזמן ב-${fmtTime(c.invitedAt)}, עוד לא נכנס` : 'עוד לא הוזמן'}</small>
          </span>
          {!c.active && <span className="sa-pill">לא פעיל</span>}
          <span className="sa-row sa-end sa-tight">
            {c.active && <button type="button" className="btn sm gh" onClick={invite} disabled={isBusy(key)}>{c.invitedAt ? 'שליחת הזמנה שוב' : 'שליחת הזמנה'}</button>}
            <button type="button" className="sa-tbtn" onClick={() => setName(c.name)}>שינוי שם</button>
            <button type="button" className={'sa-tbtn' + (c.active ? ' sa-del' : '')} onClick={toggle} disabled={isBusy(key)}>{c.active ? 'ביטול גישה' : 'הפעלה מחדש'}</button>
          </span>
        </div>
      )}
      {error && <p className="err-msg" role="alert">{error}</p>}
    </li>
  );
}

function People() {
  const { spec, call, act, isBusy, needClient, notify } = useSpecPage();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const nameInput = useRef<HTMLInputElement>(null);
  const missing = needClient && !spec.clients.some(c => c.active);
  useEffect(() => { if (missing && !spec.clients.length) nameInput.current?.focus(); }, [missing, spec.clients.length]);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !email.trim()) return setError('צריך למלא שם ומייל.');
    setError('');
    if (await act('add-client', () => call('/clients', { body: { name: name.trim(), email: email.trim() } }), setError)) {
      setName(''); setEmail('');
      notify(needClient ? 'נוסף. עכשיו אפשר לשלוח ללקוח.' : 'נוסף. הקישור יישלח עם השאלות, או בלחיצה על "שליחת הזמנה".');
    }
  };
  return (
    <section className="sa-card">
      <h2>מי עונה אצל הלקוח</h2>
      {missing && (
        <p className="sa-note" role="alert"><b>כדי לשלוח צריך למי.</b> {spec.clients.length ? 'אין כרגע איש קשר פעיל. אפשר להפעיל מישהו מהרשימה או להוסיף אדם חדש.' : 'הוסיפו שם ומייל, ואז לחצו שוב על "שליחה ללקוח".'}</p>
      )}
      <ul className="sa-rows">{spec.clients.map(c => <Person key={c.id} c={c} />)}</ul>
      <form className="sa-row sa-add" onSubmit={add} noValidate>
        <label className="sa-grow">שם<input ref={nameInput} value={name} onChange={e => { setName(e.target.value); setError(''); }} maxLength={120} autoComplete="off" /></label>
        <label className="sa-grow">מייל<input type="email" dir="ltr" value={email} onChange={e => { setEmail(e.target.value); setError(''); }} maxLength={254} autoComplete="off" placeholder="name@example.com" /></label>
        <button className={'btn sm' + (missing ? '' : ' gh')} disabled={isBusy('add-client')}>הוספה</button>
      </form>
      {error && <p className="err-msg" role="alert">{error}</p>}
      <p className="muted sa-small">כל אחד מקבל קישור אישי, ונכנס עם קוד שנשלח למייל שלו. כולם רואים את אותן תשובות.</p>
    </section>
  );
}

function Shared() {
  const { spec, base, call, reload, act, isBusy, notify } = useSpecPage();
  const input = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');

  const pick = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = '';
    if (!files.length) return;
    setError('');
    await act('upload', async () => {
      const failed: string[] = [];
      for (const f of files) {
        if (tooBig(f)) { failed.push(`${f.name}: הקובץ גדול מדי (עד ${MAX_FILE_MB}MB)`); continue; }
        try { await uploadFile(`${base}/files`, f); } catch (err: any) { failed.push(`${f.name}: ${err.message}`); }
      }
      await reload();
      if (failed.length) throw new Error(failed.join(' · '));
      notify('השיתוף עודכן');
    }, setError);
  };
  const addLink = async (e: FormEvent) => {
    e.preventDefault();
    const u = url.trim();
    if (!title.trim() || !u) return setError('צריך למלא שם וכתובת.');
    if (!/^https?:\/\//i.test(u)) return setError('הכתובת צריכה להתחיל ב-https:// או http://');
    setError('');
    if (await act('add-link', () => call('/links', { body: { title: title.trim(), url: u } }), setError)) { setTitle(''); setUrl(''); }
  };
  const remove = (id: string, name: string) => {
    if (window.confirm(`להסיר את "${name}"? הלקוח לא יראה אותו יותר.`)) act(`file:${id}`, () => call(`/files/${id}`, { method: 'DELETE' }), setError);
  };

  return (
    <section className="sa-card">
      <h2>קבצים וקישורים ללקוח</h2>
      <p className="muted">כל מה שכאן מוצג ללקוח בלשונית "קבצים ודמו".</p>
      <ul className="sa-rows">
        {spec.sharedFiles.map(f => (
          <li key={f.id} className="sa-row"><FileLink file={f} base={base} />
            <button type="button" className="sa-tbtn sa-del sa-end" onClick={() => remove(f.id, f.name)} disabled={isBusy(`file:${f.id}`)} aria-label={`הסרת ${f.name}`}>הסרה</button>
          </li>
        ))}
      </ul>
      <input ref={input} type="file" multiple hidden onChange={pick} />
      <button type="button" className="btn sm gh" onClick={() => input.current?.click()} disabled={isBusy('upload')}>{isBusy('upload') ? 'מעלה…' : 'העלאת קבצים'}</button>
      <form className="sa-row sa-add" onSubmit={addLink} noValidate>
        <label className="sa-grow">שם הקישור<input value={title} onChange={e => { setTitle(e.target.value); setError(''); }} maxLength={200} placeholder="דמו של המסך הראשי" /></label>
        <label className="sa-grow">כתובת<input type="url" dir="ltr" value={url} onChange={e => { setUrl(e.target.value); setError(''); }} maxLength={2000} placeholder="https://" /></label>
        <button className="btn sm gh" disabled={isBusy('add-link')}>הוספת קישור</button>
      </form>
      {error && <p className="err-msg" role="alert">{error}</p>}
    </section>
  );
}

const MAIL_STATUS: Record<Mail['status'], { text: string; cls: string }> = {
  SAVED: { text: 'נשמר במערכת, לא נשלח', cls: ' rq' }, SENT: { text: 'נשלח', cls: ' cl' }, FAILED: { text: 'השליחה נכשלה', cls: ' er' },
};

function Mails() {
  const { base, stamp, mailEnabled } = useSpecPage();
  const { data, error } = useLoad<Mail[]>(() => api(`${base}/mails`), [base, stamp]);
  return (
    <section className="sa-card">
      <h2>מיילים</h2>
      {!mailEnabled && <p className="sa-note">שירות המייל עוד לא הוגדר. המיילים נשמרים כאן ולא נשלחים, ואפשר להעתיק מהם את הקישור האישי או את קוד הכניסה.</p>}
      {error && <p className="err-msg" role="alert">{error}</p>}
      {data?.length === 0 && <p className="muted">עוד אין מיילים.</p>}
      {data?.map(m => (
        <details key={m.id} className="sa-mail">
          <summary>
            <span className="sa-row"><b>{m.subject}</b><span className={'sa-pill sa-end' + MAIL_STATUS[m.status].cls}>{MAIL_STATUS[m.status].text}</span></span>
            <small className="muted"><span dir="ltr">{m.to}</span> · {fmtTime(m.createdAt)}</small>
          </summary>
          {m.error && <p className="err-msg">{m.error}</p>}
          <p className="sa-body">{m.body}</p>
        </details>
      ))}
    </section>
  );
}

export default function ClientTab() {
  const { spec, call, act, isBusy } = useSpecPage();
  return (
    <>
      <People />
      <section className="sa-card">
        <h2>מה הלקוח רואה</h2>
        <label className="sa-check">
          <input type="checkbox" checked={spec.shareStatus} disabled={isBusy('share')} onChange={e => { const shareStatus = e.target.checked; act('share', () => call('', { method: 'PATCH', body: { shareStatus } })); }} />
          להציג ללקוח באיזה שלב הפרויקט
        </label>
      </section>
      <Shared />
      <Mails />
    </>
  );
}
