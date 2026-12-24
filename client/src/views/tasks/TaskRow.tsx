import { CSSProperties, KeyboardEvent, MouseEvent } from 'react';
import { fmtHMS, today } from '../../util';
import { useTick } from '../TaskTimers';
import TaskBody from './TaskBody';
import { Icon } from './parts';
import { addDays, Change, greg, heb, hm, initials, isLater, Person, PRIO, Status, STATUS, Task } from './model';

export interface Conflict { id: string; field: string; value: any; message: string; mine: Change }
/** כל מה ששורה צריכה מהמסך: נתונים משותפים ופעולות */
export interface Board {
  me: Person; isM: boolean; people: Person[]; projects: { id: string; name: string; active: boolean }[]; tasks: Task[];
  canEdit: (t: Task) => boolean;
  /** שינוי שדות, עם "ביטול". base: מה היה בשדה כשהתחילו לערוך (ברירת המחדל: מה שמוצג עכשיו). */
  patch: (t: Task, change: Change, o?: { msg?: string; base?: Record<string, unknown> }) => void;
  /** פעולה אחרת. אם היא מחזירה פונקציה, זו פעולת הביטול. */
  act: (fn: () => Promise<unknown>, msg?: string) => void;
  claim: (t: Task) => void; release: (t: Task) => void; pin: (t: Task) => void; split: (t: Task) => void; toggleTimer: (t: Task) => void;
  goto: (id: string) => void; markRead: (id: string) => void; seconds: (t: Task) => number;
  conflict: Conflict | null; clearConflict: () => void; drafts: Map<string, string>;
}

/** השעון של המשימה. רק שעון רץ מתרענן כל שנייה, ולא כל הרשימה. */
function Running({ t, board }: { t: Task; board: Board }) { useTick(); return <span className="run">{fmtHMS(board.seconds(t))}</span>; }

export default function TaskRow({ t, board, open, dragging, onToggle, onMove }: {
  t: Task; board: Board; open: boolean; dragging?: boolean; onToggle: () => void; onMove?: (dir: -1 | 1) => void;
}) {
  const { me } = board;
  const edit = board.canEdit(t), done = t.status === 'DONE', day = today(), sec = board.seconds(t);
  const mine = t.assignees.some(a => a.id === me.id);
  const click = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest('button:not(.tk-title),select,input,a')) onToggle(); };
  const key = (e: KeyboardEvent) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    onMove?.(e.key === 'ArrowUp' ? -1 : 1);
  };
  return (
    <div className={'tk-row' + (open ? ' open' : '') + (done ? ' done' : '') + (dragging ? ' drag' : '')} data-task={t.id} style={t.color ? { '--rc': `var(--c-${t.color})` } as CSSProperties : undefined}>
      <div className="tk-head" onClick={click}>
        <Icon n="drag_indicator" c="tk-grip" />
        {t.archived ? <span /> : (
          <button type="button" className={'tk-ck' + (done ? ' on' : '')} disabled={!edit} aria-pressed={done} aria-label={`סימון בוצע: ${t.title}`}
            onClick={() => board.patch(t, { status: done ? 'TODO' : 'DONE' }, { msg: done ? 'המשימה נפתחה מחדש' : 'הושלם' })}><Icon n="check" /></button>
        )}
        <span className="tk-code">{t.code}</span>
        <div className="tk-tt">
          <button type="button" className="tk-title" aria-expanded={open} onKeyDown={key} title={onMove ? 'Alt עם חץ למעלה או למטה מזיז את המשימה' : undefined}>{t.pinned && <Icon n="local_fire_department" c="tk-pin" />}{t.title}</button>
          <div className="tk-meta">
            {t.parentTitle && <span className="b"><Icon n="subdirectory_arrow_left" />{t.parentTitle}</span>}
            {t.projectName && <span>{t.projectName}</span>}
            {t.checks.length > 0 && <span className="b" title="סעיפים שבוצעו"><Icon n="checklist" />{t.checks.filter(c => c.done).length}/{t.checks.length}</span>}
            {t.subtasks && <span className="b" title="תתי־משימות שהושלמו"><Icon n="account_tree" />{t.subtasks.done}/{t.subtasks.total}</span>}
            {t.fileCount > 0 && <span className="b" title="קבצים"><Icon n="attach_file" />{t.fileCount}</span>}
            {t.unread > 0 ? <span className="b new"><Icon n="mark_chat_unread" />{t.unread === 1 ? 'הודעה חדשה' : `${t.unread} הודעות חדשות`}</span>
              : t.commentCount > 0 && <span className="b" title="הודעות"><Icon n="chat_bubble" />{t.commentCount}</span>}
            {t.waitingFor && <span className="wt">ממתינה ל־{t.waitingFor.map(d => d.code).join(', ')}</span>}
            {t.hidden && <span className="wt">הוסתרה ידנית</span>}
            {isLater(t) && <span className="wt">תוצג מ־{greg(t.showFrom!)}</span>}
          </div>
        </div>
        <div className="tk-who">
          {t.assignees.length ? <div className="tk-av">{t.assignees.slice(0, 3).map(a => <span key={a.id} title={a.name}>{initials(a.name)}<span className="tk-sr">{a.name}</span></span>)}
            {t.assignees.length > 3 && <span title={t.assignees.slice(3).map(a => a.name).join(', ')}>+{t.assignees.length - 3}</span>}</div>
            : !done && !t.archived && <button type="button" className="tk-take" disabled={!!t.waitingFor} onClick={() => board.claim(t)}>אני לוקח/ת</button>}
        </div>
        <div className={'tk-due' + (t.overdue ? ' late' : '')}>
          {t.dueDate ? <>{t.overdue ? 'באיחור · ' : t.dueDate === day ? 'היום · ' : t.dueDate === addDays(day, 1) ? 'מחר · ' : ''}{greg(t.dueDate)}<small>{heb(t.dueDate)}</small></> : <small>בלי תאריך</small>}
        </div>
        <div className="tk-tm">
          {mine && !done && !t.archived && !t.waitingFor
            ? <button type="button" onClick={() => board.toggleTimer(t)} aria-label={t.myRunningSince ? 'עצירת השעון' : 'הפעלת השעון'} title={t.myAutoStopAt ? 'השעון ייעצר אוטומטית' : undefined}>
                <Icon n={t.myRunningSince ? 'pause_circle' : 'play_circle'} />{t.myRunningSince ? <Running t={t} board={board} /> : hm(sec)}</button>
            : (sec > 0 || t.estimateMin) && hm(sec)}
          {t.estimateMin && <> / {hm(t.estimateMin * 60)}<i title={sec > t.estimateMin * 60 ? 'הזמן שנמדד עבר את ההערכה' : 'הזמן שנמדד מתוך ההערכה'}><u className={sec > t.estimateMin * 60 ? 'ov' : ''} style={{ width: `${Math.min(100, sec / t.estimateMin / 0.6)}%` }} /></i></>}
        </div>
        <span className={`tk-pr p${t.priority}`}>{PRIO[t.priority]}</span>
        <div className="tk-stc">
          {t.archived ? edit && <button type="button" className="tk-take" onClick={() => board.patch(t, { archived: false }, { msg: 'המשימה שוחזרה' })}>שחזור</button> : (
            <select className={`tk-st ${t.status}`} value={t.status} disabled={!edit} aria-label="סטטוס" onChange={e => board.patch(t, { status: e.target.value as Status }, { msg: `הסטטוס: ${STATUS[e.target.value as Status]}` })}>
              {Object.entries(STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          )}
        </div>
        <Icon n="expand_more" c="tk-chev" />
      </div>
      {open && <TaskBody t={t} board={board} />}
    </div>
  );
}
