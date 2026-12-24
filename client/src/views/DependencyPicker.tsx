export interface TaskRef { id: string; code: string | null; title: string; done?: boolean }

export const refLabel = (t: TaskRef) => `${t.code ? `${t.code} · ` : ''}${t.title}`;

/** בחירת המשימות שצריך להשלים קודם: כל משימה שנבחרת הופכת לתגית שאפשר להסיר, והבורר נשאר להוספת עוד */
export default function DependencyPicker({ options, value, onChange, label: caption = 'תלויה במשימות' }: { options: TaskRef[]; value: string[]; onChange: (ids: string[]) => void; label?: string }) {
  const byId = new Map(options.map(o => [o.id, o]));
  const left = options.filter(o => !o.done && !value.includes(o.id));
  return (
    <div className="deps">
      <label>{caption}
        <select className="dep-select" value="" onChange={e => e.target.value && onChange([...value, e.target.value])} disabled={!left.length}
          title="המשימה תופיע לעובדים רק כשכל המשימות שנבחרו יושלמו">
          <option value="">{value.length ? '+ הוספת עוד משימה' : 'בחירת משימה…'}</option>
          {left.map(o => <option key={o.id} value={o.id}>{refLabel(o)}</option>)}
        </select>
      </label>
      {value.length > 0 && (
        <ul className="dep-chips" aria-label="המשימות שצריך להשלים קודם">
          {value.map(id => {
            const o = byId.get(id);
            const label = o ? refLabel(o) : 'משימה';
            return (
              <li key={id} className={'dep-chip' + (o?.done ? ' done' : '')}>
                <span>{o?.done ? '✔ ' : '⏳ '}{label}</span>
                <button type="button" className="link close" onClick={() => onChange(value.filter(x => x !== id))} aria-label={`הסרת התלות ב${label}`}>✕</button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
