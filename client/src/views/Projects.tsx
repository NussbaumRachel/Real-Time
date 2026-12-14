import { ChangeEvent, FormEvent, useCallback, useRef, useState } from 'react';
import { readFileText, SPEC_FILE_ACCEPT } from '../fileText';
import { api } from '../api';
import { useLoad, useSocketEvent } from '../util';
import { useToast } from '../toast';
import type { Me } from '../App';

/** פרויקטים ואפיון: ה-AI מפרק משימות לפי האפיון ששמור כאן. רק מנהל עורך; כל הצוות יכול לקרוא. */
const SPEC_MAX = 100_000;

const HEALTH: Record<string, string> = { EMPTY: 'אין משימות', NOT_STARTED: 'טרם התחיל', IN_PROGRESS: 'בתהליך', OVERDUE: 'יש איחורים', DONE: 'הושלם' };

export default function Projects({ me }: { me: Me; stamp: number }) {
  const notify = useToast();
  const isM = me.role === 'MANAGER';
  const { data: projects, error, reload, setData: setProjects } = useLoad<any[]>(() => api('/projects'), []);
  // סיכום המצב מתעדכן ברקע אחרי שמשימה הושלמה: מקבלים את הפרויקט המעודכן בלי לרענן
  const onStatus = useCallback((p: any) => setProjects(list => list && list.map(x => (x.id === p.id ? p : x))), [setProjects]);
  useSocketEvent('project:status', onStatus);
  const refreshStatus = async (id: string) => {
    try { onStatus(await api(`/projects/${id}/status/refresh`, { method: 'POST', body: {} })); }
    catch (err: any) { notify(err.message, true); }
  };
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
          <label className="mt-s">אפיון
            <textarea className="spec" value={editing.spec} onChange={e => setEditing({ ...editing, spec: e.target.value })}
              placeholder="מטרת המערכת, המסכים, המשתמשים, הטכנולוגיות, כללים עסקיים, מה כבר קיים…" />
          </label>
          <div className="row2 center mt-xs">
            <input ref={fileInput} type="file" accept={SPEC_FILE_ACCEPT} onChange={onFile} hidden />
            <button type="button" className="btn sm gh" onClick={() => fileInput.current?.click()} disabled={reading}>
              {reading ? 'קורא את הקובץ…' : '📄 העלאת קובץ אפיון'}
            </button>
            <small className="muted">Word ‏(.docx), PDF או טקסט</small>
            <small className={(tooLong ? 'dn' : 'muted') + ' ms-auto'}>
              {editing.spec.length.toLocaleString('he-IL')} / {SPEC_MAX.toLocaleString('he-IL')} תווים{tooLong && ' · ארוך מדי, יש לקצר'}
            </small>
          </div>
          {imported && (
            <div className="task mt-s" role="alert">
              <b>נקראו {imported.text.length.toLocaleString('he-IL')} תווים מ-{imported.name}.</b> כבר יש אפיון. מה לעשות?
              <div className="seg">
                <button type="button" onClick={() => applyImport(imported.text, 'replace', imported.name)}>להחליף את האפיון הקיים</button>
                <button type="button" onClick={() => applyImport(imported.text, 'append', imported.name)}>להוסיף בסוף</button>
                <button type="button" onClick={() => setImported(null)}>ביטול</button>
              </div>
            </div>
          )}
          <label className="check mt-s">
            <input type="checkbox" checked={editing.active} onChange={e => setEditing({ ...editing, active: e.target.checked })} />
            פרויקט פעיל (מופיע לעובדים)
          </label>
          <div className="btns">
            <button className="btn sm go" disabled={busy || reading || tooLong}>{busy ? 'שומר…' : 'שמירה'}</button>
            <button type="button" className="btn sm gh" onClick={() => setEditing(null)}>ביטול</button>
          </div>
        </form>
      )}

      {projects?.length === 0 && !editing && <p className="muted mt">עדיין אין פרויקטים.{isM ? '' : ' מנהל יכול להוסיף.'}</p>}
      {projects?.map(p => (
        <details key={p.id} className="card">
          <summary>
            <b>{p.name}</b> {!p.active && <span className="tag">לא פעיל</span>}{' '}
            <span className={'tag'}>{HEALTH[p.progress.health]}</span>{' '}
            <span className="muted">· {p.progress.total ? `${p.progress.done} מתוך ${p.progress.total} משימות (${p.progress.percent}%)` : 'אין משימות'}</span>
            {p.progress.total > 0 && <div className="bar mt-xs" role="progressbar" aria-valuenow={p.progress.percent} aria-valuemin={0} aria-valuemax={100} aria-label={`התקדמות ${p.name}`}><i style={{ width: `${p.progress.percent}%` }} /></div>}
          </summary>
          <h4 className="mt-s">מצב הפרויקט</h4>
          <p className="muted">
            {p.progress.total > 0 && `${p.progress.todo} לביצוע · ${p.progress.doing} בתהליך · ${p.progress.done} הושלמו${p.progress.overdue ? ` · ${p.progress.overdue} באיחור` : ''}`}
          </p>
          {p.aiStatus.summary
            ? <p className="pre">{p.aiStatus.summary}</p>
            : <p className="muted">{p.aiStatus.enabled ? 'הסיכום יופיע אחרי שמשימה בפרויקט תושלם.' : 'סיכום אוטומטי בעזרת AI לא הוגדר בשרת.'}</p>}
          {p.aiStatus.remaining.length > 0 && (
            <>
              <b>מה נשאר:</b>
              <ul>{p.aiStatus.remaining.map((r: string, i: number) => <li key={i}>{r}</li>)}</ul>
            </>
          )}
          <p className="muted">
            {p.aiStatus.updating ? '⏳ מעדכן את הסיכום…' : p.aiStatus.updatedAt && `הסיכום עודכן ${new Date(p.aiStatus.updatedAt).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' })}`}
            {p.aiStatus.error && <span className="dn" role="alert"> · העדכון האחרון נכשל: {p.aiStatus.error}</span>}
            {isM && p.aiStatus.enabled && !p.aiStatus.updating && <> <button className="btn sm gh" onClick={() => refreshStatus(p.id)}>🔄 עדכן עכשיו</button></>}
          </p>
          <h4>אפיון <span className="muted">· {p.spec.trim() ? `${p.spec.length.toLocaleString('he-IL')} תווים` : 'אין אפיון'}</span></h4>
          <p className="pre mt-s mb-s">{p.spec || <span className="muted">לא נכתב אפיון.</span>}</p>
          {isM && <button className="btn sm gh" onClick={() => setEditing({ id: p.id, name: p.name, spec: p.spec, active: p.active })}>✏️ עריכה</button>}
        </details>
      ))}
    </>
  );
}
