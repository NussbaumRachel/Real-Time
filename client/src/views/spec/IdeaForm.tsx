import { FormEvent, useState } from 'react';
import type { Act, Call } from './context';
import { Drafts, useDraft } from './drafts';
import { GUIDANCE_MAX, IDEA_MAX, Spec } from './types';

function LongText({ label, hint, value, max, rows, readOnly, changedInServer, onChange }: {
  label: string; hint: string; value: string; max: number; rows: number; readOnly?: boolean; changedInServer: boolean; onChange: (v: string) => void;
}) {
  const length = value.trim().length;
  return (
    <div>
      <label>{label}
        <textarea value={value} rows={rows} readOnly={readOnly} aria-invalid={length > max} onChange={e => onChange(e.target.value)} />
        <small className="muted">{hint}</small>
      </label>
      {length > max && <p className="err-msg" role="alert">הטקסט ארוך מדי: {length.toLocaleString('he-IL')} תווים מתוך {max.toLocaleString('he-IL')} מותרים.</p>}
      {changedInServer && <p className="sa-note">הנוסח השמור השתנה בזמן שהקלדת. שמירה תחליף אותו בנוסח שלך.</p>}
    </div>
  );
}

/** הרעיון וההנחיות: בהתחלה, לפני שיש אפיון, וגם אחר כך בלשונית. נשמר בלחיצה, כי שינוי ברעיון מצריך ניתוח חדש */
export default function IdeaForm({ spec, aiEnabled, drafts, call, act, isBusy, onAnalyzeAgain }: {
  spec: Spec | null; aiEnabled: boolean; drafts: Drafts; call: Call; act: Act; isBusy: (k: string) => boolean; onAnalyzeAgain?: () => void;
}) {
  const [error, setError] = useState('');
  const savedIdea = spec?.idea ?? '', savedGuidance = spec?.guidance ?? '';
  const ideaDraft = useDraft<string>(drafts, 'idea'), guidanceDraft = useDraft<string>(drafts, 'guidance');
  const idea = ideaDraft?.value ?? savedIdea, guidance = guidanceDraft?.value ?? savedGuidance;
  const first = !spec || spec.stage === 'IDEA';
  const ideaLocked = !!spec && (!!spec.run || spec.stage === 'APPROVED');
  const ideaChanged = !ideaLocked && idea.trim() !== savedIdea;
  const guidanceChanged = guidance.trim() !== savedGuidance;
  const changed = ideaChanged || guidanceChanged;
  const busy = isBusy('idea') || isBusy('stage');

  const set = (key: 'idea' | 'guidance', saved: string) => (v: string) => { setError(''); if (v === saved) drafts.drop(key); else drafts.hold(key, v, saved); };
  const invalid = () => {
    if (!ideaLocked && !idea.trim()) return 'צריך לכתוב את הרעיון.';
    return idea.trim().length > IDEA_MAX || guidance.trim().length > GUIDANCE_MAX ? 'הטקסט ארוך מדי.' : '';
  };
  /** מנקה רק אם לא המשיכו להקליד בזמן השמירה */
  const settle = (key: string, sent: string) => { if (drafts.get(key)?.value === sent) drafts.drop(key); };

  const save = async () => {
    if (!spec) await call('', { body: { idea: idea.trim(), guidance: guidance.trim() } });
    else if (changed) await call('', { method: 'PATCH', body: { ...(ideaChanged && { idea: idea.trim() }), ...(guidanceChanged && { guidance: guidance.trim() }) } });
    if (!ideaLocked) settle('idea', idea);
    settle('guidance', guidance);
  };
  const run = (fn: () => Promise<unknown>) => {
    const p = invalid();
    setError(p);
    if (!p) act('idea', fn, setError);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    // בפעם הראשונה הניתוח מתחיל לבד עם השמירה, ובניסיון חוזר מבקשים אותו
    run(async () => { await save(); if (spec?.stage === 'IDEA' && aiEnabled && !spec.run) await call('/analyze'); });
  };

  return (
    <form className="sa-card sa-form" onSubmit={submit}>
      <LongText label="הרעיון" hint={spec?.run ? 'אי אפשר לשנות את הרעיון בזמן שהסוכן עובד.' : ideaLocked ? 'האפיון אושר, ולכן הרעיון נעול.' : 'מה רוצים לבנות, עבור מי ולמה. אפשר לכתוב חופשי.'}
        value={idea} max={IDEA_MAX} rows={7} readOnly={ideaLocked} onChange={set('idea', savedIdea)}
        changedInServer={!!ideaDraft && ideaChanged && ideaDraft.base !== JSON.stringify(savedIdea)} />
      <LongText label="הנחיות לסוכן (לא חובה)" hint="הלקוח לא רואה אותן. למשל: לשמור על פשטות, עדיפות לטלפון."
        value={guidance} max={GUIDANCE_MAX} rows={3} onChange={set('guidance', savedGuidance)}
        changedInServer={!!guidanceDraft && guidanceChanged && guidanceDraft.base !== JSON.stringify(savedGuidance)} />
      {error && <p className="err-msg" role="alert">{error}</p>}
      {first ? (
        !spec?.run && <div className="sa-row"><button className="btn" disabled={busy || (!aiEnabled && !!spec && !changed)}>
          {isBusy('idea') ? 'רגע…' : !aiEnabled ? 'שמירת הרעיון' : spec ? 'התחלת הניתוח' : '✨ להתחיל'}
        </button></div>
      ) : (
        <div className="sa-row">
          <button type="button" className="btn sm" onClick={() => run(save)} disabled={busy || !changed}>{isBusy('idea') ? 'שומר…' : 'שמירה'}</button>
          {changed && <button type="button" className="btn sm gh" onClick={() => { setError(''); drafts.drop('idea'); drafts.drop('guidance'); }} disabled={busy}>ביטול השינויים</button>}
          {spec.stage === 'REVIEW' && !spec.run && aiEnabled && <button type="button" className="btn sm gh sa-end" onClick={onAnalyzeAgain} disabled={busy || changed} title={changed ? 'קודם שומרים את השינויים' : undefined}>✨ ניתוח מחדש</button>}
          {spec.stage === 'CLIENT' && <small className="muted">אפשר לנתח מחדש אחרי חזרה לשלב "בדיקה ועריכה".</small>}
        </div>
      )}
    </form>
  );
}
