import { ChangeEvent, FormEvent, useRef, useState } from 'react';
import { readFileText, SPEC_FILE_ACCEPT } from '../fileText';
import { api } from '../api';
import { useLoad } from '../util';
import { useToast } from '../toast';
import type { Me } from '../App';

/** פרויקטים ואפיון: ה-AI מפרק משימות לפי האפיון ששמור כאן. רק מנהל עורך; כל הצוות יכול לקרוא. */
const SPEC_MAX = 100_000;

export default function Projects({ me }: { me: Me; stamp: number }) {
  const notify = useToast();
  const isM = me.role === 'MANAGER';
  const { data: projects, error, reload } = useLoad<any[]>(() => api('/projects'), []);
  const [editing, setEditing] = useState<{ id: string | null; name: string; spec: string; active: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  // טקסט שנקרא מקובץ, כשכבר יש אפיון: מחכה להחלטה אם להחליף או להוסיף בסוף
  const [imported, setImported] = useState<{ name: string; text: string } | null>(null);
  const [reading, setReading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // כדי שאפשר יהיה לבחור שוב את אותו קובץ
    if (!file || !editing) return;
    setReading(true);
    try {
      const text = await readFileText(file);
      if (editing.spec.trim()) setImported({ name: file.name, text });
      else applyImport(text, 'replace', file.name);
    } catch (err: any) { notify(err.message, true); }
    finally { setReading(false); }
  };
  const applyImport = (text: string, mode: 'replace' | 'append', name: string) => {
    setEditing(ed => {
      if (!ed) return ed;
      const spec = mode === 'replace' ? text : `${ed.spec.trimEnd()}\n\n${text}`;
      return { ...ed, spec, name: ed.name.trim() ? ed.name : name.replace(/\.[^.]+$/, '') };
    });
    setImported(null);
    notify(`האפיון נטען מ-${name}. אפשר לעבור עליו ולתקן לפני השמירה.`);
  };
  const tooLong = (editing?.spec.length ?? 0) > SPEC_MAX;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setBusy(true);
    try {
      const body = { name: editing.name, spec: editing.spec, active: editing.active };
      if (editing.id) await api(`/projects/${editing.id}`, { method: 'PUT', body });
      else await api('/projects', { body });
      notify('הפרויקט נשמר');
      setEditing(null);
      reload();
    } catch (err: any) { notify(err.message, true); }
    finally { setBusy(false); }
  };

  if (error) return <p className="err-msg" role="alert">{error}</p>;
  return (
    <>
      <h1>פרויקטים</h1>
      <p className="sub">
        האפיון של כל פרויקט משמש את ה-AI כשמפרקים משימה לתתי־משימות. ככל שהאפיון מפורט יותר, הפירוק מדויק יותר.
      </p>
      {isM && !editing && (
        <button className="btn sm" onClick={() => setEditing({ id: null, name: '', spec: '', active: true })}>➕ פרויקט חדש</button>
      )}

      {editing && (
        <form className="card" onSubmit={save}>
          <h3>{editing.id ? 'עריכת פרויקט' : 'פרויקט חדש'}</h3>
          <label>שם הפרויקט<input value={editing.name} onChange={e => setEditing({ ...editing, name: e.target.value })} required maxLength={120} autoFocus /></label>
          <label style={{ marginTop: 10 }}>אפיון
            <textarea className="spec" value={editing.spec} onChange={e => setEditing({ ...editing, spec: e.target.value })}
              placeholder="מטרת המערכת, המסכים, המשתמשים, הטכנולוגיות, כללים עסקיים, מה כבר קיים…" />
          </label>
          <div className="row2" style={{ alignItems: 'center', marginTop: 6 }}>
            <input ref={fileInput} type="file" accept={SPEC_FILE_ACCEPT} onChange={onFile} hidden />
            <button type="button" className="btn sm gh" onClick={() => fileInput.current?.click()} disabled={reading}>
              {reading ? 'קורא את הקובץ…' : '📄 העלאת קובץ אפיון'}
            </button>
            <small className="muted">Word ‏(.docx), PDF או טקסט</small>
            <small className={tooLong ? 'dn' : 'muted'} style={{ marginInlineStart: 'auto' }}>
              {editing.spec.length.toLocaleString('he-IL')} / {SPEC_MAX.toLocaleString('he-IL')} תווים{tooLong && ' · ארוך מדי, יש לקצר'}
            </small>
          </div>
          {imported && (
            <div className="task" role="alert" style={{ marginTop: 10 }}>
              <b>נקראו {imported.text.length.toLocaleString('he-IL')} תווים מ-{imported.name}.</b> כבר יש אפיון. מה לעשות?
              <div className="seg">
                <button type="button" onClick={() => applyImport(imported.text, 'replace', imported.name)}>להחליף את האפיון הקיים</button>
                <button type="button" onClick={() => applyImport(imported.text, 'append', imported.name)}>להוסיף בסוף</button>
                <button type="button" onClick={() => setImported(null)}>ביטול</button>
              </div>
            </div>
          )}
          <label style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 }}>
            <input type="checkbox" checked={editing.active} onChange={e => setEditing({ ...editing, active: e.target.checked })} style={{ minHeight: 'auto' }} />
            פרויקט פעיל (מופיע לעובדים)
          </label>
          <div className="btns">
            <button className="btn sm go" disabled={busy || reading || tooLong}>{busy ? 'שומר…' : 'שמירה'}</button>
            <button type="button" className="btn sm gh" onClick={() => setEditing(null)}>ביטול</button>
          </div>
        </form>
      )}

      {projects?.length === 0 && !editing && <p className="muted" style={{ marginTop: 12 }}>עדיין אין פרויקטים.{isM ? '' : ' מנהל יכול להוסיף.'}</p>}
      {projects?.map(p => (
        <details key={p.id} className="card">
          <summary style={{ cursor: 'pointer' }}>
            <b>{p.name}</b> {!p.active && <span className="tag">לא פעיל</span>}{' '}
            <span className="muted">· {p.spec.trim() ? `${p.spec.length.toLocaleString('he-IL')} תווי אפיון` : 'אין אפיון'}</span>
          </summary>
          <p style={{ whiteSpace: 'pre-wrap', marginTop: 10 }}>{p.spec || <span className="muted">לא נכתב אפיון.</span>}</p>
          {isM && <button className="btn sm gh" onClick={() => setEditing({ id: p.id, name: p.name, spec: p.spec, active: p.active })}>✏️ עריכה</button>}
        </details>
      ))}
    </>
  );
}
