import { ReactNode, useRef, useState } from 'react';
import { COLORS } from './model';

export const Icon = ({ n, c = '' }: { n: string; c?: string }) => <span className={`material-symbols-outlined tk-i ${c}`} aria-hidden>{n}</span>;

export function Swatches({ value, onPick }: { value: string | null; onPick: (c: string | null) => void }) {
  return (
    <div className="tk-sw" role="group" aria-label="צבע">
      <button type="button" className="no" aria-pressed={!value} aria-label="בלי צבע" title="בלי צבע" onClick={() => onPick(null)} />
      {Object.entries(COLORS).map(([c, label]) => (
        <button key={c} type="button" style={{ background: `var(--c-${c})` }} aria-pressed={value === c} aria-label={label} title={label} onClick={() => onPick(c)} />
      ))}
    </div>
  );
}

/**
 * שדה שנשמר לבד: טקסט ביציאה מהשדה, תאריך ברגע שנבחר תאריך שלם.
 * base הוא מה שהיה בשדה כשהתחילו לערוך, כדי שהשרת יזהה אם מישהו אחר שינה אותו בינתיים.
 */
export function AutoField({ label, value, onSave, type = 'text', rows, required, className, ...rest }: {
  label: ReactNode; value: string; onSave: (value: string, base: string) => void; type?: string; rows?: number; required?: boolean; className?: string;
  maxLength?: number; min?: number; max?: number; step?: string; placeholder?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const base = useRef(value);
  const commit = (v: string | null) => {
    setDraft(null);
    if (v === null || v.trim() === base.current || (required && !v.trim())) return;
    const from = base.current;
    base.current = v.trim();
    onSave(v.trim(), from);
  };
  const common = {
    value: draft ?? value,
    onFocus: () => { base.current = value; },
    onBlur: () => commit(draft),
    ...rest,
  };
  return (
    <label className={className}>{label}
      {rows
        ? <textarea rows={rows} {...common} onChange={e => setDraft(e.target.value)} />
        : <input type={type} {...common}
            onChange={e => {
              const v = e.target.value;
              setDraft(v);
              // הקלדת שנה עוברת דרך 0002, 0020… ולכן מחכים לשנה מלאה
              if (type === 'date' && v >= '2000') commit(v);
            }}
            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />}
    </label>
  );
}
