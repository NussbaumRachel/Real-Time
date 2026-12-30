import { useState } from 'react';
import { useSpecPage } from './context';
import DeveloperAnswer from './DeveloperAnswer';
import { useDraft } from './drafts';
import { useStageActions } from './stageActions';
import { ClientRequest, count, fmtTime, Question, readyAnswers } from './types';

const STATUS: Record<ClientRequest['status'], { text: string; cls: string }> = {
  WAITING: { text: 'ממתינה להחלטה שלך', cls: ' rq' },
  ACCEPTED: { text: 'אושרה, ממתינה לסוכן', cls: '' },
  NEEDS_INFO: { text: 'הסוכן צריך תשובה', cls: ' rq' },
  INTEGRATED: { text: 'הסוכן שילב באפיון', cls: ' cl' },
  REJECTED: { text: 'נדחתה', cls: '' },
};

/** מה שחסר לסוכן כדי לשלב בקשה שאושרה */
function MissingInfo({ q }: { q: Question }) {
  const { spec, isBusy, goTab } = useSpecPage();
  const { submitAnswers } = useStageActions();
  const id = `sa-rq-${q.id}`;
  if (q.audience === 'CLIENT') return (
    <div className="sa-note">
      <b>הסוכן צריך לשאול את הלקוח:</b> {q.text}
      <p className="sa-small">{q.sent ? 'השאלה נשלחה. הסוכן ימשיך כשהלקוח יענה.' : 'השאלה נוספה לשאלות. אפשר לערוך אותה ואז לשלוח ללקוח.'}</p>
      {!q.sent && <button type="button" className="btn sm gh" onClick={() => goTab('questions')}>מעבר לשאלות</button>}
    </div>
  );
  const others = readyAnswers(spec).filter(x => x.id !== q.id).length;
  return (
    <div className="sa-note">
      <p><b>הסוכן שואל אותך:</b> <span id={id}>{q.text}</span></p>
      {q.hint && <p className="sa-small">{q.hint}</p>}
      <DeveloperAnswer question={q} labelledBy={id} />
      <button type="button" className="btn sm" disabled={!q.answered || isBusy('stage')} onClick={submitAnswers}>שליחה לסוכן</button>
      {others > 0 && <p className="sa-small">{count(others, 'תשובה נוספת שכתבת תישלח', 'תשובות נוספות שכתבת יישלחו')} יחד איתה.</p>}
    </div>
  );
}

function RequestCard({ r }: { r: ClientRequest }) {
  const { spec, drafts, locked, call, act, isBusy, confirm, notify, goTab } = useSpecPage();
  const key = `req:${r.id}`;
  const draft = useDraft<string>(drafts, key);
  const [error, setError] = useState('');
  const working = r.status === 'ACCEPTED' && spec.run?.kind === 'UPDATE';
  const question = r.questionId ? spec.questions.find(q => q.id === r.questionId) : undefined;
  const busy = isBusy(key);

  const accept = (text: string) => {
    const run = () => act(key, async () => {
      await call(`/requests/${r.id}/accept`, { body: { text } });
      drafts.drop(key);
      notify('הבקשה אושרה והועברה לסוכן');
    }, setError);
    if (!locked) return run();
    confirm({ title: 'לאשר את הבקשה?', text: 'האפיון כבר אושר. אישור הבקשה יפתח אותו שוב לעריכה, והגרסה המאושרת תישמר.', ok: 'אישור הבקשה', run });
  };
  const reject = () => act(key, async () => {
    await call(`/requests/${r.id}/reject`);
    drafts.drop(key);
    notify('הבקשה נדחתה', false, { label: 'ביטול הפעולה', run: reopen });
  }, setError);
  const reopen = () => { act(key, () => call(`/requests/${r.id}/reopen`), setError); };

  return (
    <article className="sa-card">
      <div className="sa-row">
        <b>בקשה מ{r.clientName}</b><small className="muted">{fmtTime(r.createdAt)}</small>
        <span className={'sa-pill sa-end' + STATUS[r.status].cls}>{working ? '⏳ הסוכן משלב באפיון' : STATUS[r.status].text}</span>
      </div>
      <p className="sa-body">{r.text}</p>
      {r.finalText && r.finalText !== r.text && <div className="sa-ans"><b>הנוסח שאושר:</b> {r.finalText}</div>}
      {r.status === 'NEEDS_INFO' && question && <MissingInfo q={question} />}
      {r.status === 'INTEGRATED' && <div className="sa-row muted"><span>{r.note}</span><button type="button" className="sa-tbtn" onClick={() => goTab('spec')}>לצפייה באפיון</button></div>}
      {error && <p className="err-msg" role="alert">{error}</p>}
      {r.status === 'WAITING' && (draft ? (
        <form className="sa-form" onSubmit={e => { e.preventDefault(); const t = draft.value.trim(); if (t) accept(t); else setError('צריך לכתוב את הנוסח.'); }}>
          <label>הנוסח שיעבור לסוכן. הלקוח יראה אותו
            <textarea value={draft.value} maxLength={5000} rows={4} autoFocus onChange={e => { setError(''); drafts.hold(key, e.target.value, r.text); }} />
          </label>
          <div className="sa-row">
            <button className="btn sm" disabled={busy}>אישור הנוסח</button>
            <button type="button" className="btn sm gh" onClick={() => drafts.drop(key)} disabled={busy}>ביטול</button>
          </div>
        </form>
      ) : (
        <div className="sa-row">
          <button type="button" className="btn sm" onClick={() => accept(r.text)} disabled={busy}>אישור והעברה לסוכן</button>
          <button type="button" className="btn sm gh" onClick={() => drafts.hold(key, r.text, r.text)} disabled={busy}>שינוי ואישור</button>
          <button type="button" className="sa-tbtn sa-del" onClick={reject} disabled={busy}>דחייה</button>
        </div>
      ))}
      {r.status === 'NEEDS_INFO' && <button type="button" className="sa-tbtn sa-del" onClick={reject} disabled={busy}>דחיית הבקשה</button>}
      {r.status === 'REJECTED' && <button type="button" className="sa-tbtn" onClick={reopen} disabled={busy}>החזרה לבדיקה</button>}
    </article>
  );
}

const needsMe = (r: ClientRequest) => r.status === 'WAITING' || r.status === 'NEEDS_INFO';

export default function RequestsTab() {
  const { spec } = useSpecPage();
  if (!spec.requests.length) return (
    <div className="sa-card">
      <p>עוד לא הגיעו בקשות.</p>
      <p className="muted">הלקוח יכול לשלוח דרישה או הערה בכל עת. אחרי אישור שלך הסוכן ישלב אותה באפיון, ואם חסר לו מידע הוא ישאל אותך או את הלקוח.</p>
    </div>
  );
  return <>{[...spec.requests.filter(needsMe), ...spec.requests.filter(r => !needsMe(r))].map(r => <RequestCard key={r.id} r={r} />)}</>;
}
