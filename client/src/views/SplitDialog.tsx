import { useState } from 'react';
import { api } from '../api';
import { useToast } from '../toast';
import { Modal } from './TaskTimers';

const PRIO = ['', 'נמוכה', 'רגילה', 'גבוהה'];
type Target = 'me' | 'open';
interface Draft { key: number; include: boolean; title: string; description: string; priority: number; target: Target }
let keySeq = 0;
const draft = (s: Partial<Draft> = {}): Draft => ({ key: ++keySeq, include: true, title: '', description: '', priority: 2, target: 'me', ...s });

/**
 * פירוק משימה לתתי־משימות: ה-AI מציע לפי אפיון הפרויקט, המשתמש עורך, ובוחר לכל תת־משימה
 * אם היא נשארת אצלו או עולה ללוח הפתוח. שום דבר לא נשמר עד הלחיצה על "שמירה".
 */
export default function SplitDialog({ task, projects, onClose, onSaved }: {
  task: any; projects: any[]; onClose: () => void; onSaved: () => void;
}) {
  const notify = useToast();
  const [projectId, setProjectId] = useState<string>(task.projectId ?? projects[0]?.id ?? '');
  const [items, setItems] = useState<Draft[] | null>(null);
  const [busy, setBusy] = useState<'suggest' | 'save' | null>(null);
  const [error, setError] = useState('');

  const suggest = async () => {
    setBusy('suggest');
    setError('');
    try {
      const r = await api<{ subtasks: { title: string; description: string; priority: number }[] }>(`/tasks/${task.id}/split/suggest`, { body: { projectId } });
      setItems(r.subtasks.map(s => draft({ title: s.title, description: s.description, priority: s.priority })));
    } catch (e: any) { setError(e.message); }
    finally { setBusy(null); }
  };
  const set = (key: number, patch: Partial<Draft>) => setItems(list => list!.map(i => (i.key === key ? { ...i, ...patch } : i)));
  const setAll = (target: Target) => setItems(list => list!.map(i => ({ ...i, target })));
  const chosen = items?.filter(i => i.include && i.title.trim()) ?? [];

  const save = async () => {
    setBusy('save');
    try {
      await api(`/tasks/${task.id}/subtasks`, {
        body: { items: chosen.map(i => ({ title: i.title.trim(), description: i.description.trim() || null, priority: i.priority, target: i.target })) },
      });
      const open = chosen.filter(i => i.target === 'open').length;
      notify(`נוספו ${chosen.length} תתי־משימות` + (open ? ` (${open} ללוח הפתוח)` : ''));
      onSaved();
    } catch (e: any) { notify(e.message, true); }
    finally { setBusy(null); }
  };

  return (
    <Modal title={`✨ פירוק המשימה "${task.title}"`} onClose={onClose} wide>
      {projects.length === 0 ? (
        <p className="muted">עדיין אין פרויקטים עם אפיון. מנהל יכול להוסיף פרויקט ואפיון בלשונית "פרויקטים".</p>
      ) : (
        <div className="row2" style={{ alignItems: 'flex-end' }}>
          <label style={{ flex: 1 }}>לפי האפיון של הפרויקט
            <select value={projectId} onChange={e => setProjectId(e.target.value)} disabled={!!busy}>
              {projects.map(p => <option key={p.id} value={p.id}>{p.name}{p.spec.trim() ? '' : ' (אין אפיון)'}</option>)}
            </select>
          </label>
          <button className="btn sm" onClick={suggest} disabled={!!busy || !projectId}>
            {busy === 'suggest' ? 'ה-AI חושב…' : items ? '🔄 הצע מחדש' : '✨ הצע תתי־משימות'}
          </button>
        </div>
      )}
      {busy === 'suggest' && <p className="muted" role="status">זה יכול לקחת כחצי דקה.</p>}
      {error && <p className="err-msg" role="alert">{error}</p>}

      {items && (
        <>
          <div className="row2" style={{ alignItems: 'center', margin: '12px 0 4px' }}>
            <span className="muted" style={{ flex: 1 }}>אפשר לערוך, להסיר ולהוסיף לפני השמירה.</span>
            <button className="btn sm gh" onClick={() => setAll('open')}>🙋 הכול ללוח</button>
            <button className="btn sm gh" onClick={() => setAll('me')}>👤 הכול אליי</button>
          </div>
          {items.map((i, n) => (
            <div key={i.key} className={'task sub-item' + (i.include ? '' : ' off')}>
              <input type="checkbox" checked={i.include} onChange={e => set(i.key, { include: e.target.checked })} aria-label={`לכלול את תת־משימה ${n + 1}`} />
              <div>
                <input value={i.title} onChange={e => set(i.key, { title: e.target.value })} maxLength={200} placeholder="כותרת" aria-label="כותרת" style={{ width: '100%', fontWeight: 700 }} />
                <textarea value={i.description} onChange={e => set(i.key, { description: e.target.value })} maxLength={2000} placeholder="תיאור (לא חובה)" aria-label="תיאור" style={{ marginTop: 6 }} />
                <div className="row" style={{ marginTop: 6 }}>
                  <div className="seg" role="radiogroup" aria-label="למי תת־המשימה" style={{ marginTop: 0 }}>
                    <button type="button" className={i.target === 'me' ? 'on' : ''} onClick={() => set(i.key, { target: 'me' })}>👤 אליי</button>
                    <button type="button" className={i.target === 'open' ? 'on' : ''} onClick={() => set(i.key, { target: 'open' })}>🙋 ללוח הפתוח</button>
                  </div>
                  <select value={i.priority} onChange={e => set(i.key, { priority: +e.target.value })} aria-label="עדיפות">
                    {[1, 2, 3].map(p => <option key={p} value={p}>עדיפות {PRIO[p]}</option>)}
                  </select>
                </div>
              </div>
            </div>
          ))}
          <button className="btn sm gh" onClick={() => setItems(list => [...list!, draft()])}>➕ הוספת תת־משימה</button>
          <div className="btns">
            <button className="btn sm go" onClick={save} disabled={!!busy || chosen.length === 0}>
              {busy === 'save' ? 'שומר…' : `שמירת ${chosen.length} תתי־משימות`}
            </button>
            <button className="btn sm gh" onClick={onClose} disabled={busy === 'save'}>ביטול</button>
          </div>
        </>
      )}
    </Modal>
  );
}
