import { useState } from 'react';
import { api } from '../api';
import { useToast } from '../toast';
import { fmtMin } from '../util';
import { Modal } from './TaskTimers';

const PRIO = ['', 'נמוכה', 'רגילה', 'גבוהה'];
type Target = 'me' | 'open';
interface Draft { key: number; include: boolean; title: string; description: string; priority: number; target: Target; estimateMin: number | null }
/** הסבר קצר על היחס בין זמן בפועל להערכה */
const ratioText = (r: number) =>
  r >= 1.1 ? `בדרך כלל משימות לוקחות כאן פי ${r.toFixed(1)} מההערכה, וה-AI מתקן לפי זה.`
  : r <= 0.9 ? `בדרך כלל משימות מסתיימות כאן מהר מההערכה (פי ${r.toFixed(1)}), וה-AI מתקן לפי זה.`
  : 'ההערכות עד כה היו מדויקות למדי.';
let keySeq = 0;
const draft = (s: Partial<Draft> = {}): Draft => ({ key: ++keySeq, include: true, title: '', description: '', priority: 2, target: 'me', estimateMin: null, ...s });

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
  // על כמה משימות שהושלמו ה-AI התבסס, וכמה הצוות חורג בדרך כלל מההערכות
  const [learned, setLearned] = useState<{ count: number; ratio: number | null } | null>(null);

  const suggest = async () => {
    setBusy('suggest');
    setError('');
    try {
      const r = await api<{ subtasks: { title: string; description: string; priority: number; estimateMin: number }[]; learnedFrom?: number; calibration?: { medianRatio: number } | null }>(`/tasks/${task.id}/split/suggest`, { body: { projectId } });
      setLearned({ count: r.learnedFrom ?? 0, ratio: r.calibration?.medianRatio ?? null });
      setItems(r.subtasks.map(s => draft({ title: s.title, description: s.description, priority: s.priority, estimateMin: s.estimateMin ?? null })));
    } catch (e: any) { setError(e.message); }
    finally { setBusy(null); }
  };
  const set = (key: number, patch: Partial<Draft>) => setItems(list => list!.map(i => (i.key === key ? { ...i, ...patch } : i)));
  const setAll = (target: Target) => setItems(list => list!.map(i => ({ ...i, target })));
  const chosen = items?.filter(i => i.include && i.title.trim()) ?? [];
  const totalMin = chosen.reduce((s, i) => s + (i.estimateMin ?? 0), 0);

  const save = async () => {
    setBusy('save');
    try {
      await api(`/tasks/${task.id}/subtasks`, {
        body: { items: chosen.map(i => ({ title: i.title.trim(), description: i.description.trim() || null, priority: i.priority, target: i.target, estimateMin: i.estimateMin })) },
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
        <div className="row2">
          <label className="grow">לפי האפיון של הפרויקט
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
      {items && learned && (
        <p className="learned" role="note">
          📈 {learned.count
            ? <>ההערכות מבוססות גם על {learned.count} משימות שהושלמו וכמה זמן הן לקחו בפועל.{learned.ratio !== null && <> {ratioText(learned.ratio)}</>}</>
            : 'עדיין אין משימות שהושלמו עם זמן מדוד, ולכן ההערכות כלליות. הן ישתפרו ככל שיצטברו נתונים מהשעונים.'}
        </p>
      )}

      {items && (
        <>
          <div className="row2 center mt-s">
            <span className="muted grow">אפשר לערוך, להסיר ולהוסיף לפני השמירה.</span>
            <button className="btn sm gh" onClick={() => setAll('open')}>🙋 הכול ללוח</button>
            <button className="btn sm gh" onClick={() => setAll('me')}>👤 הכול אליי</button>
          </div>
          {items.map((i, n) => (
            <div key={i.key} className={'task sub-item' + (i.include ? '' : ' off')}>
              <input type="checkbox" checked={i.include} onChange={e => set(i.key, { include: e.target.checked })} aria-label={`לכלול את תת־משימה ${n + 1}`} />
              <div>
                <input value={i.title} onChange={e => set(i.key, { title: e.target.value })} maxLength={200} placeholder="כותרת" aria-label="כותרת" className="w100 bold" />
                <textarea value={i.description} onChange={e => set(i.key, { description: e.target.value })} maxLength={2000} placeholder="תיאור (לא חובה)" aria-label="תיאור" className="mt-xs" />
                <div className="row">
                  <div className="seg flat" role="radiogroup" aria-label="למי תת־המשימה">
                    <button type="button" className={i.target === 'me' ? 'on' : ''} onClick={() => set(i.key, { target: 'me' })}>👤 אליי</button>
                    <button type="button" className={i.target === 'open' ? 'on' : ''} onClick={() => set(i.key, { target: 'open' })}>🙋 ללוח הפתוח</button>
                  </div>
                  <select value={i.priority} onChange={e => set(i.key, { priority: +e.target.value })} aria-label="עדיפות">
                    {[1, 2, 3].map(p => <option key={p} value={p}>עדיפות {PRIO[p]}</option>)}
                  </select>
                  <label className="inline" title="הערכת זמן עבודה נטו">⏱ הערכה
                    <input type="number" min={1} max={6000} step={5} value={i.estimateMin ?? ''} aria-label="הערכת זמן בדקות" className="num"
                      onChange={e => set(i.key, { estimateMin: e.target.value ? Math.min(6000, Math.max(1, Math.round(+e.target.value))) : null })} />
                    דק׳
                  </label>
                </div>
              </div>
            </div>
          ))}
          <button className="btn sm gh" onClick={() => setItems(list => [...list!, draft()])}>➕ הוספת תת־משימה</button>
          {totalMin > 0 && <p className="muted">סך ההערכה לתתי־המשימות שנבחרו: <b>{fmtMin(totalMin)}</b></p>}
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
