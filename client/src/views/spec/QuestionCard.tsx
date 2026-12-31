import { useSpecPage } from './context';
import DeveloperAnswer, { answerKey } from './DeveloperAnswer';
import { useDraft } from './drafts';
import { FileLink } from './Files';
import QuestionEditor, { formOf } from './QuestionEditor';
import { hasOptions, Question, TYPE_NAME } from './types';

export const editorKey = (questionId: string) => `q:${questionId}`;

function SubmittedAnswer({ q, base }: { q: Question; base: string }) {
  return (
    <div className="sa-ans">
      {q.askedText && q.askedText !== q.text && <p className="sa-small">נשאלה בנוסח: {q.askedText}</p>}
      <p><b>{q.audience === 'CLIENT' ? 'תשובת הלקוח:' : 'התשובה שלך:'}</b> {q.answerText || 'לא נענתה'}</p>
      {q.files.length > 0 && <div className="sa-row">{q.files.map(f => <FileLink key={f.id} file={f} base={base} />)}</div>}
      {q.files.some(f => f.agentUnread) && <p className="sa-small">הסוכן לא הצליח לקרוא: {q.files.filter(f => f.agentUnread).map(f => f.name).join(', ')}. כדאי לפתוח ולעדכן את האפיון לפי מה שכתוב שם.</p>}
    </div>
  );
}

/** שאלה אחת. לחיצה על הטקסט פותחת עריכה במקום */
export default function QuestionCard({ q, first, last, justOpened }: { q: Question; first: boolean; last: boolean; justOpened: { current: string } }) {
  const { base, call, act, isBusy, drafts, notify, locked, askAgent, goTab } = useSpecPage();
  const key = editorKey(q.id);
  const editing = !!useDraft(drafts, key);
  const textId = `sa-q-${q.id}`;

  if (editing && !locked) return (
    <QuestionEditor id={key} question={q} autoFocus={justOpened.current === key}
      onClose={() => { justOpened.current = ''; requestAnimationFrame(() => document.getElementById(textId)?.focus()); }} />
  );

  const edit = () => { justOpened.current = key; const f = formOf(q); drafts.hold(key, f, f); };
  const move = (direction: -1 | 1) => act('move', () => call(`/questions/${q.id}/move`, { body: { direction } }));
  const remove = () => act(key, async () => {
    await drafts.flush(answerKey(q.id)); // שהביטול יחזיר גם את מה שהוקלד עכשיו
    await call(`/questions/${q.id}`, { method: 'DELETE' });
    drafts.drop(answerKey(q.id));
    notify('השאלה נמחקה', false, { label: 'ביטול הפעולה', run: () => act(key, () => call(`/questions/${q.id}/restore`)) });
  });
  const inRequests = !!q.requestId && q.audience === 'DEVELOPER' && !q.submitted;

  return (
    <article className="sa-q">
      {locked
        ? <p className="sa-text" id={textId}>{q.text}</p>
        : <button type="button" className="sa-text" id={textId} onClick={edit} title="לחיצה לעריכה">{q.text}</button>}
      {q.hint && <p className="muted sa-small">{q.hint}</p>}
      {hasOptions(q.type) && (
        <ul className="sa-options" aria-label="אפשרויות התשובה">
          {[...q.options, ...(q.allowOther ? ['אחר'] : [])].map((o, i) => <li key={i}><span aria-hidden>{q.type === 'MULTI' ? '☐' : '○'}</span> {o}</li>)}
        </ul>
      )}
      {q.submitted && <SubmittedAnswer q={q} base={base} />}
      {q.skipNote !== null && (
        <div className="sa-note sa-row">
          <span><b>הסוכן דילג על השאלה:</b> {q.skipNote}</span>
          {!locked && <button type="button" className="btn sm gh" disabled={isBusy(key)} onClick={() => act(key, () => call(`/questions/${q.id}/unskip`))}>לשאול בכל זאת</button>}
        </div>
      )}
      {inRequests && (
        <div className="sa-note sa-row">
          <span>השאלה שייכת לבקשה של הלקוח, ועונים עליה שם.</span>
          <button type="button" className="btn sm gh" onClick={() => goTab('requests')}>מעבר לבקשה</button>
        </div>
      )}
      {q.audience === 'DEVELOPER' && !q.submitted && !inRequests && (
        <div className="sa-mine"><b className="sa-small">התשובה שלך</b><DeveloperAnswer question={q} labelledBy={textId} /></div>
      )}
      <div className="sa-row sa-acts">
        <span className={'sa-pill' + (q.audience === 'CLIENT' ? ' cl' : '')}>{q.audience === 'CLIENT' ? 'לקוח' : 'מפתח'}</span>
        <span className="sa-pill">{TYPE_NAME[q.type]}</span>
        {q.required && <span className="sa-pill rq">חובה</span>}
        {q.sent && !q.submitted && <span className="sa-pill">{q.answered ? 'הלקוח התחיל לענות, עוד לא הגיש' : 'נשלחה, ממתינה לתשובה'}</span>}
        {q.followUp && <span className="sa-pill new">שאלת המשך של הסוכן</span>}
        {q.isNew && <span className="sa-pill new">חדשה מהסוכן</span>}
        <span className="sa-row sa-end sa-tight">
          <button type="button" className="sa-tbtn" onClick={() => askAgent(q)}>💬 לשאול את הסוכן</button>
          {!locked && (
            <>
              <button type="button" className="sa-tbtn sa-sq" onClick={() => move(-1)} disabled={first} aria-label="הזזת השאלה למעלה" title="למעלה">↑</button>
              <button type="button" className="sa-tbtn sa-sq" onClick={() => move(1)} disabled={last} aria-label="הזזת השאלה למטה" title="למטה">↓</button>
              <button type="button" className="sa-tbtn" onClick={edit}>עריכה</button>
              <button type="button" className="sa-tbtn sa-del" onClick={remove} disabled={isBusy(key)}>מחיקה</button>
            </>
          )}
        </span>
      </div>
    </article>
  );
}
