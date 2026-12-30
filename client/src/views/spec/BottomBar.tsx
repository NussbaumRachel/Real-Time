import { ReactNode } from 'react';
import { useSpecPage } from './context';
import { useStageActions } from './stageActions';
import { count, fmtTime, openAtClient, readyAnswers, unsentQuestions } from './types';

interface Action { label: string; run: () => void }

/** איפה עומדים ומה הצעד הבא: כפתור ראשי אחד, והשאר משניים */
export default function BottomBar({ error, onDismiss }: { error: string; onDismiss: () => void }) {
  const { spec, aiEnabled, isBusy, setPreview, goTab } = useSpecPage();
  const { send, submitAnswers, approve, retryUpdate, analyzeAgain } = useStageActions();
  const unsent = unsentQuestions(spec).length;
  const open = openAtClient(spec);
  const answers = readyAnswers(spec).length;
  const waiting = spec.requests.filter(r => r.status === 'WAITING').length;
  const actions: Action[] = [];

  if (!spec.run && spec.stage !== 'APPROVED') {
    if (spec.pendingWork && aiEnabled) actions.push({ label: 'שהסוכן ינסה שוב', run: retryUpdate });
    if (spec.ideaChanged && spec.stage === 'REVIEW' && aiEnabled) actions.push({ label: 'ניתוח מחדש', run: analyzeAgain });
    if (unsent) actions.push({ label: 'שליחה ללקוח', run: send });
    if (answers) actions.push({ label: `שליחת התשובות שלי לסוכן (${answers})`, run: submitAnswers });
    if (spec.stage === 'REVIEW' && !spec.blockers.length) actions.push({ label: 'אישור האפיון', run: approve });
    if (!actions.length && waiting) actions.push({ label: 'מעבר לבקשות', run: () => goTab('requests') });
  }
  const [main, ...others] = actions;

  let message: ReactNode;
  if (spec.stage === 'APPROVED') message = <><b>האפיון אושר.</b> {spec.approvedByName}{spec.approvedAt && ` · ${fmtTime(spec.approvedAt)}`}</>;
  else if (spec.run) message = <b>⏳ הסוכן עובד. אפשר לצאת ולחזור.</b>;
  else if (spec.pendingWork) message = <b>הסוכן עוד לא שילב את כל התשובות והבקשות.</b>;
  else if (unsent) message = <b>{count(unsent, 'שאלה אחת מוכנה', 'שאלות מוכנות')} ללקוח</b>;
  else if (open.length) message = <><b>ממתינים ללקוח:</b> {open.filter(q => q.answered).length} מתוך {open.length} נענו</>;
  else if (waiting) message = <b>{count(waiting, 'בקשה אחת מהלקוח ממתינה', 'בקשות מהלקוח ממתינות')} להחלטה שלך</b>;
  else if (!spec.blockers.length) message = <><b>הכול מוכן.</b> אפשר לאשר את האפיון.</>;
  else message = <b>{spec.blockers[0]}</b>;

  return (
    <footer className="sa-bar">
      {error && <div className="err-msg sa-row" role="alert"><span>{error}</span><button type="button" className="sa-tbtn sa-end" onClick={onDismiss}>סגירה</button></div>}
      <div className="sa-row">
        <div className="sa-msg" role="status">
          <p>{message}</p>
          {spec.stage !== 'APPROVED' && !spec.run && spec.blockers.length > 0 && (
            <details className="sa-blockers">
              <summary>מה חסר לאישור ({spec.blockers.length})</summary>
              <ul>{spec.blockers.map(b => <li key={b}>{b}</li>)}</ul>
            </details>
          )}
        </div>
        <div className="sa-row sa-end">
          {others.map(a => <button key={a.label} type="button" className="btn sm gh" onClick={a.run} disabled={isBusy('stage')}>{a.label}</button>)}
          {unsent > 0 && !spec.run && spec.stage !== 'APPROVED' && <button type="button" className="btn sm gh" onClick={() => setPreview(true)}>תצוגה כלקוח</button>}
          {main && <button type="button" className="btn" onClick={main.run} disabled={isBusy('stage')}>{isBusy('stage') ? 'רגע…' : main.label}</button>}
        </div>
      </div>
    </footer>
  );
}
