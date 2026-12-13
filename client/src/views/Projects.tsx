import { FormEvent, useState } from 'react';
import { api } from '../api';
import { useLoad } from '../util';
import { useToast } from '../toast';
import type { Me } from '../App';

/** פרויקטים ואפיון: ה-AI מפרק משימות לפי האפיון ששמור כאן. רק מנהל עורך; כל הצוות יכול לקרוא. */
export default function Projects({ me }: { me: Me; stamp: number }) {
  const notify = useToast();
  const isM = me.role === 'MANAGER';
  const { data: projects, error, reload } = useLoad<any[]>(() => api('/projects'), []);
  const [editing, setEditing] = useState<{ id: string | null; name: string; spec: string; active: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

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
            <textarea className="spec" value={editing.spec} onChange={e => setEditing({ ...editing, spec: e.target.value })} maxLength={40000}
              placeholder="מטרת המערכת, המסכים, המשתמשים, הטכנולוגיות, כללים עסקיים, מה כבר קיים…" />
          </label>
          <small className="muted">{editing.spec.length.toLocaleString('he-IL')} / 40,000 תווים</small>
          <label style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 }}>
            <input type="checkbox" checked={editing.active} onChange={e => setEditing({ ...editing, active: e.target.checked })} style={{ minHeight: 'auto' }} />
            פרויקט פעיל (מופיע לעובדים)
          </label>
          <div className="btns">
            <button className="btn sm go" disabled={busy}>{busy ? 'שומר…' : 'שמירה'}</button>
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
