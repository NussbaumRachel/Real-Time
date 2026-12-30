import { FormEvent, useId, useState } from 'react';
import { useSpecPage } from './context';
import { useDraft } from './drafts';
import { Audience, hasOptions, Question, QuestionType, TYPE_NAME } from './types';

/** options הוא הטקסט כמו שהוקלד, אפשרות בכל שורה */
export interface QuestionForm { text: string; hint: string; topic: string; audience: Audience; required: boolean; type: QuestionType; options: string; allowOther: boolean }

export const formOf = (q: Question): QuestionForm => ({
  text: q.text, hint: q.hint, topic: q.topic, audience: q.audience, required: q.required, type: q.type,
  options: q.options.join('\n'), allowOther: hasOptions(q.type) ? q.allowOther : true,
});
export const emptyForm = (topic: string): QuestionForm => ({ text: '', hint: '', topic, audience: 'CLIENT', required: false, type: 'TEXT', options: '', allowOther: true });

const optionList = (s: string) => [...new Set(s.split('\n').map(o => o.trim()).filter(Boolean))];

function problem(f: QuestionForm): string {
  if (!f.text.trim()) return 'צריך לכתוב את השאלה.';
  if (!f.topic.trim()) return 'צריך לכתוב נושא.';
  if (!hasOptions(f.type)) return '';
  const list = optionList(f.options);
  if (list.length < 2) return 'לשאלת בחירה צריך לפחות שתי אפשרויות שונות, כל אחת בשורה משלה.';
  if (list.length > 12) return `אפשר עד 12 אפשרויות, ויש כאן ${list.length}.`;
  const long = list.find(o => o.length > 200);
  return long ? `האפשרות "${long.slice(0, 30)}…" ארוכה מ-200 תווים.` : '';
}

const payload = (f: QuestionForm) => ({
  text: f.text.trim(), hint: f.hint.trim(), topic: f.topic.trim(), audience: f.audience, required: f.required,
  type: f.type, options: hasOptions(f.type) ? optionList(f.options) : [], allowOther: hasOptions(f.type) && f.allowOther,
});

/** רק מה שהשתנה, כדי לא לדרוס שינוי שמישהו אחר עשה בינתיים בשדה אחר */
function changes(before: QuestionForm, after: QuestionForm) {
  const a = payload(before), b = payload(after);
  const { type, options, allowOther, ...rest } = b;
  const body: Record<string, unknown> = {};
  for (const k of Object.keys(rest) as (keyof typeof rest)[]) if (a[k] !== b[k]) body[k] = b[k];
  if (JSON.stringify([a.type, a.options, a.allowOther]) !== JSON.stringify([type, options, allowOther])) Object.assign(body, { type, options, allowOther });
  return body;
}

/** עריכת שאלה במקום. id הוא מפתח הטיוטה, ולכן מה שהוקלד נשמר גם במעבר לשונית */
export default function QuestionEditor({ id, question, removed, autoFocus, onClose }: {
  id: string; question: Question | null; removed?: boolean; autoFocus: boolean; onClose: () => void;
}) {
  const { spec, drafts, act, isBusy, call, notify } = useSpecPage();
  const draft = useDraft<QuestionForm>(drafts, id);
  const [error, setError] = useState('');
  const uid = useId();
  if (!draft) return null;
  const f = draft.value;
  const set = (p: Partial<QuestionForm>) => { setError(''); drafts.hold(id, { ...f, ...p }, f); };
  const fixed = !!question?.submitted; // אחרי שניתנה תשובה הסוג, האפשרויות ומי עונה נעולים
  const live = !!question?.sent && !question.submitted;
  const close = () => { drafts.drop(id); onClose(); };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const p = problem(f);
    if (p) return setError(p);
    await act(id, async () => {
      if (question) {
        const body = changes(JSON.parse(draft.base), f);
        if (Object.keys(body).length) await call(`/questions/${question.id}`, { method: 'PATCH', body });
      } else await call('/questions', { body: payload(f) });
      notify('השאלה נשמרה');
      close();
    }, setError);
  };

  return (
    <form className="sa-q sa-editing" onSubmit={save} aria-label={question ? 'עריכת שאלה' : 'שאלה חדשה'}>
      {removed && <p className="sa-note" role="status">השאלה הוסרה בזמן העריכה. שמירה תוסיף אותה כשאלה חדשה.</p>}
      {live && <p className="sa-info">השאלה כבר אצל הלקוח, והשינוי יופיע אצלו מיד.</p>}
      <label>השאלה
        <textarea value={f.text} onChange={e => set({ text: e.target.value })} maxLength={2000} rows={2} autoFocus={autoFocus} aria-required />
      </label>
      <label>הסבר או דוגמה, מוצג מתחת לשאלה (לא חובה)
        <textarea value={f.hint} onChange={e => set({ hint: e.target.value })} maxLength={1000} rows={1} />
      </label>
      <div className="sa-grid2">
        <label>נושא
          <input value={f.topic} onChange={e => set({ topic: e.target.value })} maxLength={100} list={uid + 't'} aria-required />
        </label>
        <label>מי עונה
          <select value={f.audience} disabled={fixed} onChange={e => set({ audience: e.target.value as Audience })}>
            <option value="CLIENT">הלקוח</option><option value="DEVELOPER">המפתח</option>
          </select>
        </label>
        <label>סוג התשובה
          <select value={f.type} disabled={fixed} onChange={e => set({ type: e.target.value as QuestionType })}>
            {Object.entries(TYPE_NAME).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
          </select>
        </label>
        <label className="sa-check sa-at-end">
          <input type="checkbox" checked={f.required} onChange={e => set({ required: e.target.checked })} />חובה לענות
        </label>
      </div>
      <datalist id={uid + 't'}>{[...new Set(spec.questions.map(q => q.topic))].map(t => <option key={t} value={t} />)}</datalist>
      {hasOptions(f.type) && (
        <>
          <label>האפשרויות, אחת בכל שורה
            <textarea value={f.options} disabled={fixed} rows={Math.max(4, f.options.split('\n').length)} onChange={e => set({ options: e.target.value })} />
          </label>
          <label className="sa-check">
            <input type="checkbox" checked={f.allowOther} disabled={fixed} onChange={e => set({ allowOther: e.target.checked })} />להוסיף גם "אחר" עם מקום לכתיבה
          </label>
        </>
      )}
      {fixed && <p className="muted">כבר ניתנה תשובה, ולכן סוג התשובה ומי עונה נעולים. אפשר לשנות את הניסוח, או להוסיף שאלה חדשה.</p>}
      {live && f.audience === 'DEVELOPER' && <p className="sa-note">השאלה תוסר ממסך הלקוח.</p>}
      {error && <p className="err-msg" role="alert">{error}</p>}
      <div className="sa-row">
        <button className="btn sm" disabled={isBusy(id)}>{isBusy(id) ? 'שומר…' : 'שמירה'}</button>
        <button type="button" className="btn sm gh" onClick={close} disabled={isBusy(id)}>ביטול</button>
      </div>
    </form>
  );
}
