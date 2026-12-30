import { useId, useRef, useState } from 'react';
import { cleanDate, cleanNumber, EMPTY_ANSWER, isChoice, YES_NO } from './answers';
import type { Answer, ClientQuestion } from './types';
import './client.css';

export interface AnswerFieldProps {
  question: Pick<ClientQuestion, 'id' | 'type' | 'options' | 'allowOther'>;
  value: Answer | null;
  onChange: (a: Answer) => void;
  disabled: boolean;
  /** id של האלמנט שבו כתובה השאלה */
  labelledBy: string;
}

/** שדה התשובה לפי סוג השאלה, משותף ללקוח ולמפתח. onChange מקבל תמיד תשובה שהשרת יכול לשמור. */
export function AnswerField(props: AnswerFieldProps) {
  // סוג אחר הוא שדה אחר, בלי שאריות הקלדה מהקודם
  return <Field key={props.question.id + props.question.type} {...props} />;
}
export default AnswerField;

function Field({ question: q, value, onChange, disabled, labelledBy }: AnswerFieldProps) {
  const a = value ?? EMPTY_ANSWER;
  const name = useId();
  // מה שהוקלד עד עכשיו, גם כשהוא עוד לא תשובה שלמה ("3." או "אחר" בלי פירוט)
  const [raw, setRaw] = useState('');
  const [otherOn, setOtherOn] = useState(false);
  const [otherRaw, setOtherRaw] = useState(a.other ?? '');
  const otherInput = useRef<HTMLInputElement>(null);
  const text = typeof a.value === 'string' ? a.value : '';

  if (q.type === 'TEXT') {
    return <div className="ca-field"><textarea className="ca-input ca-textarea" aria-labelledby={labelledBy} placeholder="התשובה שלכם" maxLength={10_000}
      value={text} disabled={disabled} onChange={e => onChange({ ...a, value: e.target.value, other: null, note: '' })} /></div>;
  }

  const note = (
    <input type="text" className="ca-input ca-note-input" aria-label="הערה לשאלה" aria-describedby={labelledBy} placeholder="הערה (לא חובה)" maxLength={2000}
      value={a.note} disabled={disabled} onChange={e => onChange({ ...a, note: e.target.value })} />
  );

  if (!isChoice(q.type)) {
    const isNumber = q.type === 'NUMBER';
    const clean = isNumber ? cleanNumber : cleanDate;
    const shown = clean(raw) === text ? raw : text;
    const change = (v: string) => { setRaw(v); onChange({ ...a, value: clean(v) || null, other: null }); };
    return (
      <div className="ca-field">
        {isNumber
          ? <input type="text" inputMode="decimal" dir="ltr" autoComplete="off" className="ca-input ca-short" aria-labelledby={labelledBy} maxLength={20} value={shown} disabled={disabled}
              onChange={e => { const v = e.target.value.replace(/[,\s]/g, ''); if (/^-?\d*\.?\d*$/.test(v)) change(v); }} />
          : <input type="date" min="1900-01-01" max="9999-12-31" className="ca-input ca-short" aria-labelledby={labelledBy} value={shown} disabled={disabled} onChange={e => change(e.target.value)} />}
        {note}
      </div>
    );
  }

  const multi = q.type === 'MULTI';
  const kind = multi ? 'checkbox' : 'radio';
  const options = q.type === 'YESNO' ? YES_NO : q.options;
  const picked = Array.isArray(a.value) ? a.value : a.value ? [a.value] : [];
  const withOther = q.allowOther && q.type !== 'YESNO';
  const otherChecked = a.other !== null || (otherOn && (multi || !picked.length));
  const otherText = a.other !== null && a.other.trim() !== otherRaw.trim() ? a.other : otherRaw;

  const pick = (o: string, on: boolean) => {
    if (multi) return onChange({ ...a, value: options.filter(x => (x === o ? on : picked.includes(x))) });
    setOtherOn(false);
    onChange({ ...a, value: o, other: null });
  };
  const setOther = (on: boolean, t: string) => {
    setOtherOn(on);
    setOtherRaw(t);
    onChange({ ...a, value: multi ? picked : on ? null : a.value, other: on && t.trim() ? t : null });
  };

  return (
    <div className="ca-field">
      <div className={'ca-opts' + (q.type === 'YESNO' ? ' ca-yesno' : '')} role={multi ? 'group' : 'radiogroup'} aria-labelledby={labelledBy}>
        {options.map(o => (
          <label key={o} className="ca-opt">
            <input type={kind} className="ca-tick" name={name} checked={picked.includes(o)} disabled={disabled} onChange={e => pick(o, e.target.checked)} />
            <span>{o}</span>
          </label>
        ))}
        {withOther && (
          <div className="ca-opt">
            <label className="ca-other">
              <input type={kind} className="ca-tick" name={name} checked={otherChecked} disabled={disabled}
                onChange={e => { setOther(e.target.checked, otherText); if (e.target.checked) otherInput.current?.focus(); }} />
              <span>אחר:</span>
            </label>
            <input ref={otherInput} type="text" className="ca-input ca-other-input" aria-label="פירוט של אחר" maxLength={1000} value={otherText} disabled={disabled}
              onChange={e => setOther(otherChecked || !!e.target.value, e.target.value)} />
          </div>
        )}
      </div>
      {note}
    </div>
  );
}
