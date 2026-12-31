import { useRef } from 'react';
import { useSpecPage } from './context';
import { useDraftsVersion } from './drafts';
import QuestionCard, { editorKey } from './QuestionCard';
import QuestionEditor, { emptyForm } from './QuestionEditor';
import type { Question } from './types';

const NEW = 'q:new:';

export default function QuestionsTab() {
  const { spec, drafts, locked, act, call, isBusy } = useSpecPage();
  useDraftsVersion(drafts); // עורכים שנפתחים ונסגרים
  const justOpened = useRef(''); // רק עורך שנפתח עכשיו מקבל את הסמן, לא כזה שהיה פתוח קודם

  const topics = new Map<string, Question[]>();
  for (const q of spec.questions) topics.set(q.topic, [...(topics.get(q.topic) ?? []), q]);

  const setDirect = (topic: string, direct: boolean) => act(`topic:${topic}`, () => call('/topics', { method: 'PUT', body: { topic, direct } }));
  const add = (topic: string) => {
    const key = NEW + topic;
    justOpened.current = key;
    if (drafts.get(key)) return document.getElementById(key)?.querySelector('textarea')?.focus();
    const f = emptyForm(topic);
    drafts.hold(key, f, f);
  };
  const editor = (key: string, removed = false) => (
    <div key={key} id={key}><QuestionEditor id={key} question={null} removed={removed} autoFocus={justOpened.current === key} onClose={() => { justOpened.current = ''; }} /></div>
  );
  const shown = new Set([...spec.questions.map(q => editorKey(q.id)), ...[...topics.keys()].map(t => NEW + t)]);
  // עורך של שאלה או נושא שכבר לא קיימים: מה שהוקלד לא נמחק
  const loose = drafts.keys('q:').filter(k => !shown.has(k));
  const answers = spec.questions.filter(q => q.audience === 'CLIENT' && q.submitted).length;

  return (
    <>
      {spec.stage === 'REVIEW' && answers > 0 && !spec.run && (
        <p className="sa-info"><b>התקבלו תשובות מהלקוח.</b> הן מופיעות מתחת לשאלות{spec.questions.some(q => q.isNew) ? ', והסוכן הוסיף שאלות המשך לבדיקה שלך' : ''}.</p>
      )}
      {!spec.questions.length && !loose.length && (
        <div className="sa-card"><p>אין כרגע שאלות.</p>{!locked && <p className="muted">אפשר להוסיף שאלה, או לבקש מהסוכן בצ'אט.</p>}</div>
      )}
      {[...topics].map(([topic, list]) => {
        const setting = spec.topics.find(t => t.topic === topic);
        return (
        <section key={topic} aria-label={topic}>
          <div className="sa-topic">
            <h2>{topic}</h2>
            {!locked && <button type="button" className="sa-tbtn sa-end" onClick={() => add(topic)}>+ שאלה בנושא הזה</button>}
          </div>
          {setting && list.some(q => q.audience === 'CLIENT') && (
            <div className="sa-direct">
              <label className="sa-check">
                <input type="checkbox" checked={setting.direct} disabled={locked || isBusy(`topic:${topic}`)} onChange={e => void setDirect(topic, e.target.checked)} />
                <span>שאלות המשך ישירות ללקוח</span>
              </label>
              <p className="muted sa-small">{setting.direct
                ? 'כשהלקוח מסיים את הנושא, הסוכן קורא את התשובות ויכול לשאול אותו עוד או לדלג על שאלות מיותרות, בלי אישור שלך.'
                : 'שאלות ההמשך בנושא הזה מחכות כאן לבדיקה שלך, ונשלחות רק כשתשלחו אותן.'}</p>
              {setting.working && <p className="sa-small" role="status">⏳ הסוכן קורא את התשובות ומכין שאלות המשך.</p>}
            </div>
          )}
          {list.map((q, i) => <QuestionCard key={q.id} q={q} first={i === 0} last={i === list.length - 1} justOpened={justOpened} />)}
          {!locked && drafts.get(NEW + topic) && editor(NEW + topic)}
        </section>
        );
      })}
      {!locked && loose.map(k => editor(k, !k.startsWith(NEW)))}
      {!locked && <button type="button" className="btn sm gh sa-gap" onClick={() => add('')}>+ שאלה בנושא חדש</button>}
    </>
  );
}
