import { FormEvent, useState } from 'react';
import { api } from '../../api';
import { fmtMin, useLoad } from '../../util';
import { useToast } from '../../toast';
import DependencyPicker, { refLabel, TaskRef } from '../DependencyPicker';
import TaskChat from './TaskChat';
import { AutoField, Icon, Swatches } from './parts';
import type { Board } from './TaskRow';
import { Change, COLORS, estimateOf, greg, PRIO, restDay, STATUS, Task } from './model';

type Pick = { employeeId: string; name: string; reason: string };

/** משימה פתוחה: פעולות, שדות שנשמרים לבד, סעיפים קטנים, תתי־משימות, שיחה והיסטוריה */
export default function TaskBody({ t, board }: { t: Task; board: Board }) {
  const { me, isM, people, projects, tasks, patch, act, canEdit } = board;
  const notify = useToast();
  const edit = canEdit(t);
  const locked = !edit || t.archived;
  const mine = t.assignees.some(a => a.id === me.id);
  const canDepend = isM || t.createdById === me.id;
  const { data: subtasks } = useLoad<Task[]>(() => (t.subtasks ? api(`/tasks/${t.id}/subtasks`) : Promise.resolve([])), [t.id, t.subtasks?.total, t.subtasks?.done]);
  const [histOpen, setHistOpen] = useState(false);
  const { data: history } = useLoad<{ at: string; byName: string; text: string }[] | null>(() => (histOpen ? api(`/tasks/${t.id}/history`) : Promise.resolve(null)), [histOpen, t]);
  const [check, setCheck] = useState('');

  const [advice, setAdvice] = useState<Pick[] | null>(null);
  const [advising, setAdvising] = useState(false);
  const askAdvice = async () => {
    setAdvising(true);
    try { const r = await api<{ best: Pick; alternatives: Pick[] }>(`/tasks/${t.id}/suggest-assignee`, { body: {} }); setAdvice([r.best, ...r.alternatives]); }
    catch (e: any) { notify(e.message, true); }
    finally { setAdvising(false); }
  };

  /** שמירת שדה אחד. ריק נשלח כ-null, גם בערך שעליו התבססה העריכה. */
  const save = (k: keyof Change, v: unknown, base: unknown) => patch(t, { [k]: v === '' ? null : v } as Change, { base: { [k]: base === '' ? null : base } });
  const checks = (path: string, method: string, body?: unknown) => api(`/tasks/${t.id}/checks${path}`, { method, body });
  const addCheck = (e: FormEvent) => {
    e.preventDefault();
    const title = check.trim();
    if (!title) return;
    setCheck('');
    act(async () => {
      const out = await api<Task>(`/tasks/${t.id}/checks`, { body: { title } });
      return () => checks(`/${out.checks[out.checks.length - 1].id}`, 'DELETE');
    }, 'הסעיף נוסף');
  };
  const done = t.checks.filter(c => c.done).length;
  const cf = board.conflict?.id === t.id ? board.conflict : null;
  const depOptions: TaskRef[] = [...t.dependsOn.map(d => ({ ...d, done: d.done || d.archived })), ...tasks
    .filter(x => x.id !== t.id && x.id !== t.parentId && !x.archived && !t.dependsOn.some(d => d.id === x.id))
    .map(x => ({ id: x.id, code: x.code, title: x.title, done: x.status === 'DONE' }))];
  const off = restDay(t.dueDate);
  const btn = (label: string, icon: string, onClick: () => void, extra: { c?: string; disabled?: boolean; title?: string } = {}) => (
    <button type="button" className={`btn sm gh ${extra.c ?? ''}`} onClick={onClick} disabled={extra.disabled} title={extra.title}><Icon n={icon} />{label}</button>
  );
  const show = (k: string, v: any): string =>
    v === null || v === '' ? 'ריק' : k === 'priority' ? PRIO[v] : k === 'status' ? STATUS[v as Task['status']] : k === 'color' ? COLORS[v]
    : k === 'projectId' ? projects.find(p => p.id === v)?.name ?? 'פרויקט אחר' : k === 'dueDate' || k === 'showFrom' ? greg(v) : k === 'estimateMin' ? fmtMin(v)
    : k === 'assigneeIds' ? v.map((id: string) => people.find(p => p.id === id)?.name ?? 'עובד').join(', ') || 'פתוחה לכולם'
    : k === 'dependsOnIds' ? `${v.length} משימות` : `"${String(v).slice(0, 80)}"`;

  return (
    <div className="tk-body">
      {cf && (
        <div className="tk-note full" role="alert">
          <Icon n="sync_problem" /><span>{cf.message} עכשיו כתוב שם: <b>{show(cf.field, cf.value)}</b>.</span>
          <button type="button" className="btn sm" onClick={board.clearConflict}>לקבל את השינוי</button>
          <button type="button" className="btn sm gh" onClick={() => { board.clearConflict(); patch(t, cf.mine, { base: { [cf.field]: cf.value } }); }}>להשאיר את שלי: {show(cf.field, cf.mine[cf.field as keyof Change])}</button>
        </div>
      )}
      {t.waitingFor && <div className="tk-note full"><Icon n="hourglass_top" /><span>המשימה מוסתרת מהעובדים עד שיושלמו: <b>{t.waitingFor.map(refLabel).join(', ')}</b>.</span></div>}

      <div className="tk-acts full">
        {t.archived ? (edit && btn('שחזור מהארכיון', 'unarchive', () => patch(t, { archived: false }, { msg: 'המשימה שוחזרה' }))) : <>
          {t.open && t.status !== 'DONE' && btn('אני לוקח/ת', 'front_hand', () => board.claim(t), { disabled: !!t.waitingFor })}
          {edit && t.status === 'TODO' && !t.waitingFor && !t.open && btn('התחלתי', 'play_arrow', () => patch(t, { status: 'DOING' }, { msg: 'התחלת לעבוד על המשימה' }))}
          {isM && btn(t.pinned ? 'ביטול הקפצה' : 'הקפצה', 'local_fire_department', () => board.pin(t), { c: t.pinned ? 'on' : '', title: 'המשימה עולה לראש הרשימה, והאחראים מקבלים התראה' })}
          {edit && t.status !== 'DONE' && btn('פירוק עם AI', 'auto_awesome', () => board.split(t), { title: 'פירוק לתתי־משימות לפי אפיון הפרויקט' })}
          {isM && t.status !== 'DONE' && btn(advising ? 'ה-AI בודק…' : 'הצעת עובד', 'person_search', askAdvice, { disabled: advising, title: 'לפי ניסיון במשימות דומות, תפקיד ועומס' })}
          {(isM || mine) && !t.open && t.status !== 'DONE' && btn(!isM && t.assignees.length > 1 ? 'יציאה מהמשימה' : 'החזרה לכולם', 'undo', () => board.release(t))}
          {edit && btn(t.hidden ? 'החזרה ללוח' : 'הסתרה עד שרלוונטי', t.hidden ? 'visibility' : 'visibility_off', () => patch(t, { hidden: !t.hidden }, { msg: t.hidden ? 'חזרה ללוח' : 'עברה ל"מוסתרות וממתינות"' }))}
          {edit && btn('לארכיון', 'archive', () => patch(t, { archived: true }, { msg: 'המשימה עברה לארכיון' }), { c: 'bad' })}
        </>}
        {!edit && <span className="muted">רק מנהל, האחראים או מי שפתח את המשימה יכולים לערוך. אפשר להשתתף בשיחה.</span>}
      </div>
      {advice && (
        <div className="advice full" role="status">
          <div className="advice-head"><b>הצעת ה-AI</b><button type="button" className="link close" onClick={() => setAdvice(null)} aria-label="סגירת ההצעה">✕</button></div>
          {advice.map((p, i) => (
            <div key={p.employeeId} className="advice-row">
              <div><b>{i === 0 ? '⭐ ' : ''}{p.name}</b><p className="muted">{p.reason}</p></div>
              <button type="button" className={'btn sm ' + (i === 0 ? '' : 'gh')} disabled={t.assignees.some(a => a.id === p.employeeId)}
                onClick={() => { setAdvice(null); patch(t, { assigneeIds: [p.employeeId] }, { msg: `המשימה שויכה ל${p.name}` }); }}>
                {t.assignees.some(a => a.id === p.employeeId) ? 'כבר אחראי/ת' : 'לשייך'}
              </button>
            </div>
          ))}
        </div>
      )}

      <div>
        <fieldset disabled={locked} className="tk-f">
          <AutoField className="w" label="כותרת" value={t.title} required maxLength={200} onSave={(v, b) => save('title', v, b)} />
          <AutoField className="w" label="תיאור" value={t.description ?? ''} rows={3} maxLength={2000} onSave={(v, b) => save('description', v, b)} />
          <AutoField label="תאריך יעד" type="date" value={t.dueDate ?? ''} onSave={(v, b) => save('dueDate', v, b)} />
          <label>עדיפות<select value={t.priority} onChange={e => patch(t, { priority: +e.target.value })}>{Object.entries(PRIO).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <AutoField label="הערכת זמן (שעות)" type="number" min={0} max={100} step="any" value={t.estimateMin ? String(Math.round(t.estimateMin / 60 * 100) / 100) : ''}
            onSave={v => save('estimateMin', estimateOf(v), t.estimateMin)} />
          {off && <div className="tk-note w"><Icon n="event_busy" />תאריך היעד חל ב{off}. אפשר להשאיר, זו רק התראה.</div>}
          <label className="w2">פרויקט
            <select value={t.projectId ?? ''} onChange={e => patch(t, { projectId: e.target.value || null })}>
              <option value="">ללא</option>{projects.filter(p => p.active || p.id === t.projectId).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <AutoField label="להציג רק מתאריך" type="date" value={t.showFrom ?? ''} onSave={(v, b) => save('showFrom', v, b)} />
          <div className="w tk-lb">{isM ? 'אחראים (אפשר כמה)' : 'אחראים'}
            {isM ? (
              <div className="tk-tog">
                {[...people, ...t.assignees.filter(a => !people.some(p => p.id === a.id))].map(p => {
                  const ids = t.assignees.map(a => a.id), on = ids.includes(p.id);
                  return <button key={p.id} type="button" aria-pressed={on} onClick={() => patch(t, { assigneeIds: on ? ids.filter(x => x !== p.id) : [...ids, p.id] })}>{p.name}</button>;
                })}
              </div>
            ) : <span>{t.assignees.map(a => a.name).join(', ') || 'פתוחה לכולם'}</span>}
          </div>
          <div className="w tk-lb">צבע<Swatches value={t.color} onPick={color => patch(t, { color })} /></div>
          <div className="w">
            {canDepend ? <DependencyPicker label="תופיע רק אחרי שיושלמו" options={depOptions} value={t.dependsOn.map(d => d.id)} onChange={ids => patch(t, { dependsOnIds: ids }, { msg: 'התלות עודכנה' })} />
              : t.dependsOn.length > 0 && <p className="muted">באה אחרי: {t.dependsOn.map(d => `${refLabel(d)}${d.done ? ' ✓' : ''}`).join(', ')}</p>}
          </div>
          {t.status === 'DONE' && <AutoField className="w" label="מה בוצע (לא חובה, עוזר לעדכן את מצב הפרויקט)" value={t.doneNote ?? ''} rows={2} maxLength={2000} onSave={(v, b) => save('doneNote', v, b)} />}
        </fieldset>
        {t.source && <p className="muted tk-src"><Icon n="forum" /> נפתחה מהודעה בצ'אט: {t.source}</p>}
        {t.parentId && <p className="muted tk-src">תת־משימה של <button type="button" className="link" onClick={() => board.goto(t.parentId!)}>{t.parentTitle}</button></p>}
        {t.createdByName && <p className="muted tk-src">נפתחה על ידי {t.createdByName}</p>}
      </div>

      <div>
        <h3>סעיפים קטנים{t.checks.length > 0 && <small>{done}/{t.checks.length}</small>}</h3>
        {t.checks.length > 0 && <div className="tk-pg"><u style={{ width: `${done / t.checks.length * 100}%` }} /></div>}
        {t.checks.map(c => (
          <div key={c.id} className={'tk-li' + (c.done ? ' x' : '')}>
            <button type="button" className={'tk-ck' + (c.done ? ' on' : '')} aria-pressed={c.done} aria-label={c.title} disabled={locked}
              onClick={() => act(async () => { await checks(`/${c.id}`, 'PATCH', { done: !c.done }); return () => checks(`/${c.id}`, 'PATCH', { done: c.done }); }, c.done ? 'הסימון בוטל' : 'הסעיף בוצע')}><Icon n="check" /></button>
            <span>{c.title}</span>
            {!locked && <button type="button" className="link tk-del" aria-label={`מחיקת הסעיף ${c.title}`} title="מחיקה"
              onClick={() => act(async () => { await checks(`/${c.id}`, 'DELETE'); return () => checks('', 'POST', { title: c.title, done: c.done }); }, 'הסעיף נמחק')}>✕</button>}
          </div>
        ))}
        {!locked && <form className="tk-add" onSubmit={addCheck}><input value={check} onChange={e => setCheck(e.target.value)} placeholder="סעיף חדש" aria-label="סעיף חדש" maxLength={200} /><button className="btn sm gh">הוספה</button></form>}

        {!!subtasks?.length && (
          <div className="tk-sec"><h3>תתי־משימות{t.subtasks && <small>{t.subtasks.done}/{t.subtasks.total}</small>}</h3>
            {subtasks.map(s => (
              <div key={s.id} className={'tk-li' + (s.status === 'DONE' ? ' x' : '')}><Icon n={s.status === 'DONE' ? 'check_circle' : 'radio_button_unchecked'} />
                <button type="button" className="link" onClick={() => board.goto(s.id)}>{s.title}</button><small className="muted">{s.assignees.map(a => a.name).join(', ') || 'פתוחה לכולם'}</small></div>
            ))}
          </div>
        )}
        <TaskChat meId={me.id} taskId={t.id} people={people} drafts={board.drafts} onRead={() => board.markRead(t.id)} />
      </div>

      <details className="tk-hist full" onToggle={e => setHistOpen(e.currentTarget.open)}>
        <summary>היסטוריית שינויים</summary>
        {history?.map((h, i) => (
          <div key={i}>{new Date(h.at).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' })} · <b>{h.byName}</b> · {h.text}</div>
        ))}
      </details>
    </div>
  );
}
