import { FormEvent, useState } from 'react';
import { api } from '../../api';
import { useToast } from '../../toast';
import DependencyPicker from '../DependencyPicker';
import { Icon, Swatches } from './parts';
import { estimateOf, greg, isLater, NewTaskDraft, Person, PRIO, restDay, Task } from './model';

/** טופס משימה חדשה, עם כל האפשרויות כבר ביצירה: תלות, צבע, הצגה מתאריך וסעיפים קטנים */
export default function NewTask({ preset, isM, meId, people, projects, tasks, onClose, onCreated }: {
  preset: NewTaskDraft; isM: boolean; meId: string; people: Person[]; projects: { id: string; name: string }[]; tasks: Task[]; onClose: () => void; onCreated: (t: Task) => void;
}) {
  const notify = useToast();
  const [f, setF] = useState({
    title: preset.title ?? '', description: preset.description ?? '', dueDate: preset.dueDate ?? '', priority: 2, projectId: preset.projectId ?? '', estimateH: '',
    showFrom: '', color: null as string | null, assigneeIds: preset.assigneeIds ?? [meId], dependsOnIds: [] as string[], checks: [] as string[], source: preset.source ?? '',
  });
  const [check, setCheck] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<typeof f>) => setF(x => ({ ...x, ...patch }));
  const addCheck = () => { if (check.trim()) set({ checks: [...f.checks, check.trim()] }); setCheck(''); };
  const toggle = (id: string) => set({ assigneeIds: f.assigneeIds.includes(id) ? f.assigneeIds.filter(x => x !== id) : [...f.assigneeIds, id] });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const open = !f.assigneeIds.length;
      const t = await api<Task>('/tasks', { body: {
        title: f.title, description: f.description.trim() || null, dueDate: f.dueDate || null, priority: f.priority, projectId: f.projectId || null, estimateMin: estimateOf(f.estimateH),
        showFrom: f.showFrom || null, color: f.color, open, assigneeIds: open ? undefined : f.assigneeIds, dependsOnIds: f.dependsOnIds,
        checks: [...f.checks, check.trim()].filter(Boolean), source: f.source || null, status: f.dependsOnIds.length ? 'TODO' : preset.status,
      } });
      notify(t.waitingFor ? `המשימה נפתחה, ותופיע בלוח אחרי שיושלמו ${t.waitingFor.map(d => d.code).join(', ')}`
        : isLater(t) ? `המשימה נפתחה, ותופיע בלוח ב־${greg(t.showFrom!)}` : 'המשימה נפתחה');
      onCreated(t);
    } catch (err: any) { notify(err.message, true); setBusy(false); }
  };

  return (
    <form className="tk-new" onSubmit={submit} onKeyDown={e => { if (e.key === 'Escape') onClose(); }} aria-label="משימה חדשה">
      {f.source && (
        <div className="tk-note ok mb-m"><Icon n="forum" /><span>הפרטים מולאו מהודעה בצ'אט. ההודעה תוצג לכל מי שרואה את המשימה.</span>
          <button type="button" className="btn sm gh" onClick={() => set({ source: '' })}>בלי ההודעה המקורית</button></div>
      )}
      <div className="tk-f">
        <label className="w">מה צריך לעשות?<input value={f.title} onChange={e => set({ title: e.target.value })} required maxLength={200} autoFocus /></label>
        <label className="w">תיאור<textarea rows={2} value={f.description} onChange={e => set({ description: e.target.value })} maxLength={2000} /></label>
        <label>תאריך יעד<input type="date" value={f.dueDate} onChange={e => set({ dueDate: e.target.value })} /></label>
        <label>עדיפות<select value={f.priority} onChange={e => set({ priority: +e.target.value })}>{Object.entries(PRIO).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label>הערכת זמן (שעות)<input type="number" min={0} max={100} step="any" value={f.estimateH} onChange={e => set({ estimateH: e.target.value })} /></label>
        {restDay(f.dueDate) && <div className="tk-note w"><Icon n="event_busy" />תאריך היעד חל ב{restDay(f.dueDate)}. אפשר להשאיר, זו רק התראה.</div>}
        <label>פרויקט<select value={f.projectId} onChange={e => set({ projectId: e.target.value })}><option value="">ללא</option>{projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label>להציג רק מתאריך<input type="date" value={f.showFrom} onChange={e => set({ showFrom: e.target.value })} /></label>
        <div className="tk-lb">צבע<Swatches value={f.color} onPick={color => set({ color })} /></div>
        <div className="w tk-lb">למי
          <div className="tk-tog">
            {people.filter(p => isM || p.id === meId).map(p => <button key={p.id} type="button" aria-pressed={f.assigneeIds.includes(p.id)} onClick={() => toggle(p.id)}>{p.name}</button>)}
            <button type="button" aria-pressed={!f.assigneeIds.length} onClick={() => set({ assigneeIds: [] })}>פתוחה לכולם</button>
          </div>
        </div>
        <div className="w"><DependencyPicker label="תופיע רק אחרי שיושלמו" options={tasks.filter(t => !t.archived).map(t => ({ id: t.id, code: t.code, title: t.title, done: t.status === 'DONE' }))} value={f.dependsOnIds} onChange={dependsOnIds => set({ dependsOnIds })} /></div>
        <div className="w tk-lb">סעיפים קטנים
          {f.checks.map((c, i) => (
            <div key={i} className="tk-li"><Icon n="radio_button_unchecked" /><span>{c}</span><button type="button" className="link" onClick={() => set({ checks: f.checks.filter((_, j) => j !== i) })} aria-label={`הסרת הסעיף ${c}`}>✕</button></div>
          ))}
          <div className="tk-add">
            <input value={check} onChange={e => setCheck(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addCheck(); } }} maxLength={200} placeholder="סעיף חדש, ואז Enter" aria-label="סעיף חדש" />
            <button type="button" className="btn sm gh" onClick={addCheck}>הוספה</button>
          </div>
        </div>
      </div>
      <div className="btns start">
        <button className="btn sm" disabled={busy}>{busy ? 'פותח…' : 'פתיחת המשימה'}</button>
        <button type="button" className="btn sm gh" onClick={onClose}>ביטול</button>
      </div>
    </form>
  );
}
