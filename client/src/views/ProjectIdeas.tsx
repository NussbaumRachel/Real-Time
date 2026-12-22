import { FormEvent, useCallback, useState } from 'react';
import { api } from '../api';
import { useLoad, useSocketEvent } from '../util';
import { useToast } from '../toast';
import { Modal } from './TaskTimers';
import type { Me } from '../App';

const PRIO = ['', 'נמוכה', 'רגילה', 'גבוהה'];
const OPEN = '__open';
interface Idea {
  id: string; title: string; description: string | null; priority: number; source: 'MANUAL' | 'AI';
  createdByName: string | null; createdAt: string; taskCode: string | null; canEdit: boolean;
}
type Draft = { title: string; description: string; priority: number };
const EMPTY: Draft = { title: '', description: '', priority: 2 };

/** שדות הרעיון, משותפים להוספה, לעריכה ולהצעת AI */
function IdeaFields({ value, onChange, disabled }: { value: Draft; onChange: (d: Draft) => void; disabled?: boolean }) {
  return (
    <>
      <label>כותרת<input value={value.title} onChange={e => onChange({ ...value, title: e.target.value })} required maxLength={200} disabled={disabled} /></label>
      <label className="mt-s">פירוט
        <textarea value={value.description} onChange={e => onChange({ ...value, description: e.target.value })} maxLength={2000} rows={5} disabled={disabled} />
      </label>
      <label className="mt-s">עדיפות
        <select value={value.priority} onChange={e => onChange({ ...value, priority: +e.target.value })} disabled={disabled}>
          {[1, 2, 3].map(p => <option key={p} value={p}>{PRIO[p]}</option>)}
        </select>
      </label>
    </>
  );
}

function IdeaDialog({ projectId, idea, onClose, onSaved }: { projectId: string; idea: Idea | null; onClose: () => void; onSaved: () => void }) {
  const notify = useToast();
  const [d, setD] = useState<Draft>(idea ? { title: idea.title, description: idea.description ?? '', priority: idea.priority } : EMPTY);
  const [busy, setBusy] = useState(false);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      if (idea) await api(`/ideas/${idea.id}`, { method: 'PATCH', body: d });
      else await api(`/projects/${projectId}/ideas`, { body: d });
      notify('הרעיון נשמר');
      onSaved();
    } catch (err: any) { notify(err.message, true); setBusy(false); }
  };
  return (
    <Modal title={idea ? 'עריכת רעיון' : '💡 רעיון חדש לעתיד'} onClose={onClose}>
      <form onSubmit={save}>
        <IdeaFields value={d} onChange={setD} />
        <div className="btns">
          <button className="btn sm go" disabled={busy || !d.title.trim()}>{busy ? 'שומר…' : 'שמירה'}</button>
          <button type="button" className="btn sm gh" onClick={onClose}>ביטול</button>
        </div>
      </form>
    </Modal>
  );
}

type Round = { title: string; description: string; feedback: string };
/**
 * הצעת רעיון מה-AI: מציע אחד, מבקש משוב, ומתקן לפי ההערות. אפשר לערוך את ההצעה ישירות,
 * ואז גם ה-AI ממשיך מהנוסח הערוך. שום דבר לא נשמר עד הלחיצה על "קבלת הרעיון".
 */
function SuggestDialog({ projectId, projectName, onClose, onSaved }: { projectId: string; projectName: string; onClose: () => void; onSaved: () => void }) {
  const notify = useToast();
  const [focus, setFocus] = useState('');
  const [d, setD] = useState<Draft | null>(null);
  const [ai, setAi] = useState({ reason: '', question: '' });
  const [rounds, setRounds] = useState<Round[]>([]);
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState<'suggest' | 'save' | null>(null);
  const [error, setError] = useState('');

  const ask = async (text: string) => {
    // השרת מקבל עד 20 סבבים; בשיחה ארוכה שומרים את האחרונים
    const next = d ? [...rounds, { title: d.title.trim() || '(ללא כותרת)', description: d.description, feedback: text.trim() }].slice(-20) : rounds;
    setBusy('suggest');
    setError('');
    try {
      const r = await api<Draft & { reason: string; question: string }>(`/projects/${projectId}/ideas/suggest`, { body: { focus, rounds: next } });
      setD({ title: r.title, description: r.description, priority: r.priority });
      setAi({ reason: r.reason, question: r.question });
      setRounds(next);
      setFeedback('');
    } catch (e: any) { setError(e.message); }
    finally { setBusy(null); }
  };
  const accept = async () => {
    setBusy('save');
    try {
      await api(`/projects/${projectId}/ideas`, { body: { ...d, source: 'AI' } });
      notify('הרעיון נשמר בכרטיס הפרויקט');
      onSaved();
    } catch (e: any) { notify(e.message, true); setBusy(null); }
  };
  const notes = rounds.filter(r => r.feedback);
  // לחיצה בטעות מחוץ לחלון לא מוחקת הצעה שעוד לא נשמרה
  const askClose = () => { if (!d || window.confirm('ההצעה עוד לא נשמרה. לסגור בלי לשמור?')) onClose(); };

  return (
    <Modal title={`✨ רעיון לעתיד עבור "${projectName}"`} onClose={askClose} wide>
      {!d ? (
        <>
          <p className="muted">ה-AI יציע שדרוג או פיתוח לפי שם הפרויקט, האפיון והמשימות. אחר כך אפשר לכתוב הערות ולמקד אותו.</p>
          <label className="mt-s">במה להתמקד? (לא חובה)
            <input value={focus} onChange={e => setFocus(e.target.value)} maxLength={1000} placeholder="לדוגמה: חיסכון בזמן לעובדים" disabled={!!busy} />
          </label>
          {error && <p className="err-msg mt-s" role="alert">{error}</p>}
          <div className="btns">
            <button type="button" className="btn sm" onClick={() => ask('')} disabled={!!busy}>{busy ? 'ה-AI חושב…' : '✨ הצעת רעיון'}</button>
          </div>
        </>
      ) : (
        <>
          {ai.reason && <p className="learned mb-m"><b>למה כדאי:</b> {ai.reason}</p>}
          <IdeaFields value={d} onChange={setD} disabled={!!busy} />
          <div className="btns start">
            <button type="button" className="btn sm go" onClick={accept} disabled={!!busy || !d.title.trim()}>{busy === 'save' ? 'שומר…' : '✔ קבלת הרעיון'}</button>
            <button type="button" className="btn sm gh" onClick={() => ask('')} disabled={!!busy}>🎲 רעיון אחר</button>
            <button type="button" className="btn sm gh" onClick={askClose} disabled={busy === 'save'}>סגירה</button>
          </div>
          <div className="idea-feedback">
            <label>
              <span>💬 <b>מה דעתך?</b> {ai.question}</span>
              <textarea value={feedback} onChange={e => setFeedback(e.target.value)} maxLength={1000} rows={3} disabled={!!busy}
                placeholder="הערות, תשובה לשאלה או כיוון אחר. ה-AI יתקן את ההצעה לפיהן." />
            </label>
            <button type="button" className="btn sm mt-s" onClick={() => ask(feedback)} disabled={!!busy || !feedback.trim()}>
              {busy === 'suggest' ? 'ה-AI חושב…' : 'תיקון ההצעה לפי ההערות'}
            </button>
            {error && <p className="err-msg mt-s" role="alert">{error}</p>}
            {notes.length > 0 && (
              <>
                <small className="muted d-block mt-s">ההערות שלך עד עכשיו:</small>
                <ul className="proj-list muted">{notes.map((r, i) => <li key={i}>{r.feedback}</li>)}</ul>
              </>
            )}
          </div>
        </>
      )}
    </Modal>
  );
}

function ToTaskDialog({ idea, me, onClose, onSaved }: { idea: Idea; me: Me; onClose: () => void; onSaved: () => void }) {
  const notify = useToast();
  const isM = me.role === 'MANAGER';
  const { data: emps } = useLoad<any[]>(() => (isM ? api('/employees') : Promise.resolve([])), []);
  const [target, setTarget] = useState(OPEN);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const r = await api<Idea>(`/ideas/${idea.id}/to-task`, { body: target === OPEN ? { open: true } : { assigneeId: target } });
      notify(`נוצרה משימה ${r.taskCode}`);
      onSaved();
    } catch (e: any) { notify(e.message, true); setBusy(false); }
  };
  return (
    <Modal title={`הפיכה למשימה: "${idea.title}"`} onClose={onClose}>
      <p className="muted">הרעיון ייכנס ללוח המשימות עם הפירוט והעדיפות שלו, ויסומן כאן כרעיון שיצא לדרך.</p>
      <label className="mt-s">למי
        <select value={target} onChange={e => setTarget(e.target.value)}>
          <option value={OPEN}>🙋 פתוחה לכולם</option>
          <option value={me.id}>אליי</option>
          {emps?.filter(e => e.active && e.id !== me.id).map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
        </select>
      </label>
      <div className="btns">
        <button type="button" className="btn sm go" onClick={save} disabled={busy}>{busy ? 'יוצר…' : 'יצירת המשימה'}</button>
        <button type="button" className="btn sm gh" onClick={onClose}>ביטול</button>
      </div>
    </Modal>
  );
}

/** רעיונות לעתיד בכרטיס הפרויקט: שדרוגים ופיתוחים ששומרים, ולא עושים עכשיו */
export default function ProjectIdeas({ project, me }: { project: { id: string; name: string }; me: Me }) {
  const notify = useToast();
  const { data: ideas, error, reload } = useLoad<Idea[]>(() => api(`/projects/${project.id}/ideas`), [project.id]);
  const onChange = useCallback((p: { projectId: string }) => { if (p.projectId === project.id) reload(); }, [project.id, reload]);
  useSocketEvent('project:ideas', onChange);
  const [dialog, setDialog] = useState<{ kind: 'edit'; idea: Idea | null } | { kind: 'suggest' } | { kind: 'task'; idea: Idea } | null>(null);
  const close = () => setDialog(null);
  const saved = () => { close(); reload(); };
  const remove = async (i: Idea) => {
    if (!window.confirm(`למחוק את הרעיון "${i.title}"?`)) return;
    try { await api(`/ideas/${i.id}`, { method: 'DELETE' }); } catch (e: any) { notify(e.message, true); }
    reload();
  };
  const waiting = ideas?.filter(i => i.taskCode === null).length ?? 0;

  return (
    <section className="proj-sec">
      <h4>💡 רעיונות לעתיד {ideas && <span className="muted">· {waiting ? `${waiting} שמורים` : 'אין רעיונות שמורים'}</span>}</h4>
      <p className="muted mb-s">שדרוגים ופיתוחים ששומרים לעתיד. הם לא מופיעים במשימות ולא משפיעים על התחזית.</p>
      {error && <p className="err-msg" role="alert">{error}</p>}
      {ideas?.map(i => (
        <div key={i.id} className={'task idea' + (i.taskCode !== null ? ' done' : '')}>
          <b>{i.title}</b>
          {i.description && <p className="pre mt-xs">{i.description}</p>}
          <div className="row">
            <span>
              {i.source === 'AI' && '✨ הצעת AI · '}{i.createdByName && `${i.createdByName} · `}עדיפות {PRIO[i.priority]} · {new Date(i.createdAt).toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem' })}
            </span>
            {i.taskCode !== null && <span className="tag">✔ הפך למשימה {i.taskCode}</span>}
          </div>
          {i.canEdit && (
            <div className="row start">
              <button type="button" className="btn sm gh" onClick={() => setDialog({ kind: 'task', idea: i })}>🚀 להפוך למשימה</button>
              <button type="button" className="btn sm gh" onClick={() => setDialog({ kind: 'edit', idea: i })}>✏️ עריכה</button>
              <button type="button" className="btn sm gh" onClick={() => remove(i)}>🗑️ מחיקה</button>
            </div>
          )}
        </div>
      ))}
      <div className="btns start mt-s">
        <button type="button" className="btn sm" onClick={() => setDialog({ kind: 'suggest' })}>✨ הצעה מה-AI</button>
        <button type="button" className="btn sm gh" onClick={() => setDialog({ kind: 'edit', idea: null })}>➕ הוספה ידנית</button>
      </div>
      {dialog?.kind === 'edit' && <IdeaDialog projectId={project.id} idea={dialog.idea} onClose={close} onSaved={saved} />}
      {dialog?.kind === 'suggest' && <SuggestDialog projectId={project.id} projectName={project.name} onClose={close} onSaved={saved} />}
      {dialog?.kind === 'task' && <ToTaskDialog idea={dialog.idea} me={me} onClose={close} onSaved={saved} />}
    </section>
  );
}
