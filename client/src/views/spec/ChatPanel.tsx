import { FormEvent, KeyboardEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { useSpecPage } from './context';
import type { ChatState, Message, Question } from './types';

export interface Composer { text: string; prefix: string; questionId: string | null; focus: number }
export const emptyComposer: Composer = { text: '', prefix: '', questionId: null, focus: 0 };
/** פתיחת ההודעה בשאלה שנבחרה, בלי למחוק מה שכבר הוקלד */
export function composeAbout(c: Composer, q: Question): Composer {
  const rest = c.prefix && c.text.startsWith(c.prefix) ? c.text.slice(c.prefix.length) : c.text;
  const short = q.text.length > 200 ? `${q.text.slice(0, 200)}…` : q.text;
  const prefix = `לגבי השאלה "${short}": `;
  return { text: prefix + rest, prefix, questionId: q.id, focus: c.focus + 1 };
}

const CHIPS = ['מה עוד חסר באפיון?', 'לנסח את השאלות פשוט יותר', 'להוסיף שאלות ללקוח'];
const MAX = 4000;
const POLL_MS = 4_000;

function Proposal({ m, disabled, onDone }: { m: Message; disabled: boolean; onDone: () => void }) {
  const { call, act, isBusy, drafts, locked, notify } = useSpecPage();
  const [error, setError] = useState('');
  const p = m.proposal!;
  const key = `proposal:${m.id}`;
  const decide = (what: 'apply' | 'dismiss') => act(key, async () => {
    if (what === 'apply' && !(await drafts.flushAll())) throw new Error('יש טקסט שעוד לא נשמר. שמרו אותו ואז נסו שוב.');
    try { await call(`/chat/${m.id}/${what}`); } finally { onDone(); }
    if (what === 'apply') notify('השינוי הוחל');
  }, setError);
  return (
    <div className="sa-prop">
      {p.items.map((it, i) => (
        <div key={i} className="sa-change">
          <b>{it.title}</b>
          {it.before !== null && <div className="sa-before"><small>{it.after === null ? 'יימחק' : 'לפני'}</small>{it.before}</div>}
          {it.after !== null && <div className="sa-after"><small>{it.before === null ? 'יתווסף' : 'אחרי'}</small>{it.after}</div>}
        </div>
      ))}
      {error && <p className="err-msg" role="alert">{error}</p>}
      {p.status === 'PENDING' ? (
        <div className="sa-row">
          <button type="button" className="btn sm" onClick={() => decide('apply')} disabled={disabled || locked || isBusy(key)}>להחיל</button>
          <button type="button" className="sa-tbtn" onClick={() => decide('dismiss')} disabled={isBusy(key)}>לא עכשיו</button>
          {locked && <small className="muted">כדי להחיל צריך לפתוח את האפיון לעריכה.</small>}
        </div>
      ) : <b className="sa-small">{p.status === 'APPLIED' ? '✓ הוחל' : 'לא הוחל'}</b>}
    </div>
  );
}

export default function ChatPanel({ open, onClose, composer, setComposer }: {
  open: boolean; onClose: () => void; composer: Composer; setComposer: (fn: (c: Composer) => Composer) => void;
}) {
  const { base, stamp, aiEnabled } = useSpecPage();
  const [chat, setChat] = useState<ChatState | null>(null);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const sendingNow = useRef(false); // חוסם לחיצה כפולה עוד לפני שהמסך מתעדכן
  const seq = useRef(0);
  const alive = useRef(true);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const atBottom = useRef(true);

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const load = useCallback(async () => {
    const n = ++seq.current;
    try {
      const c = await api<ChatState>(`${base}/chat`);
      if (alive.current && n === seq.current) { setChat(c); setLoadError(''); }
    } catch (e: any) { if (alive.current && n === seq.current) setLoadError(e.message); }
  }, [base]);
  useEffect(() => { load(); }, [load, stamp]); // גם הודעת צ'אט מגיעה באירוע של האפיון
  const running = !!chat?.running;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [running, load]);

  const toBottom = () => { if (log.current) log.current.scrollTop = log.current.scrollHeight; };
  // לא מקפיצים את מי שגלל למעלה לקרוא
  useLayoutEffect(() => { if (atBottom.current) toBottom(); }, [chat]);
  useLayoutEffect(() => { if (open) toBottom(); }, [open]);
  useEffect(() => {
    if (!composer.focus) return;
    const el = input.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, [composer.focus]);
  useEffect(() => {
    if (!open) return;
    const esc = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.modal-bg')) onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [open, onClose]);

  const send = async (text: string, questionId: string | null, typed: boolean) => {
    if (!text.trim() || sendingNow.current || running || !aiEnabled) return;
    sendingNow.current = true;
    setSending(true);
    setError('');
    atBottom.current = true;
    try {
      const c = await api<ChatState>(`${base}/chat`, { body: { text: text.trim(), ...(questionId && { questionId }) } });
      if (!alive.current) return;
      seq.current++; // רשימה שנטענה לפני השליחה כבר לא עדכנית
      setChat(c);
      if (typed) setComposer(x => (x.text === text ? { ...emptyComposer, focus: x.focus } : x));
    } catch (e: any) { if (alive.current) { setError(e.message); load(); } }
    finally { sendingNow.current = false; if (alive.current) setSending(false); }
  };
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const about = composer.questionId && composer.text.startsWith(composer.prefix) ? composer.questionId : null;
    send(composer.text, about, true);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
  };
  const blocked = sending || running || !aiEnabled;

  return (
    <section className={'sa-chat' + (open ? ' open' : '')} aria-label="צ'אט עם הסוכן">
      <header className="sa-row">
        <div><b>צ'אט עם הסוכן</b><p className="muted sa-small">הלקוח לא רואה את השיחה</p></div>
        <button type="button" className="btn sm gh sa-end sa-narrow" onClick={onClose}>סגירה</button>
      </header>
      <div className="sa-log" ref={log} role="log" aria-live="polite" tabIndex={0} aria-label="ההודעות"
        onScroll={e => { const el = e.currentTarget; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}>
        {loadError && !chat && <p className="err-msg" role="alert">{loadError} <button type="button" className="link" onClick={load}>לנסות שוב</button></p>}
        {chat && !chat.messages.length && <p className="muted">אפשר לבקש מהסוכן כל שינוי: ניסוח, סוג שאלה, אפשרויות או סעיף באפיון. הוא מציע, ושום דבר לא משתנה עד שלוחצים "להחיל".</p>}
        {chat?.messages.map(m => (
          <div key={m.id} className={'sa-m ' + (m.role === 'DEVELOPER' ? 'me' : 'ag') + (m.failed ? ' failed' : '')}>
            {m.role === 'DEVELOPER' && m.authorName && <small>{m.authorName}</small>}
            {m.text}
            {m.proposal && <Proposal m={m} disabled={running} onDone={load} />}
          </div>
        ))}
        {running && <div className="sa-m ag muted">הסוכן כותב…</div>}
      </div>
      <div className="sa-chips">{CHIPS.map(c => <button key={c} type="button" onClick={() => send(c, null, false)} disabled={blocked}>{c}</button>)}</div>
      {error && <p className="err-msg" role="alert">{error}</p>}
      {!aiEnabled && <p className="muted sa-small sa-pad">שירות ה-AI לא הוגדר בשרת, ולכן הצ'אט לא פעיל.</p>}
      <form className="sa-compose" onSubmit={submit}>
        <textarea ref={input} value={composer.text} rows={2} maxLength={MAX} aria-label="הודעה לסוכן" placeholder="הודעה לסוכן" onKeyDown={onKey}
          onChange={e => { const text = e.target.value; setComposer(c => ({ ...c, text })); }} />
        <button className="btn sm" disabled={blocked || !composer.text.trim()}>שליחה</button>
      </form>
    </section>
  );
}
