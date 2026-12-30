import { ChangeEvent, FormEvent, useCallback, useRef, useState } from 'react';
import { readFileText, SPEC_FILE_ACCEPT } from '../fileText';
import { api } from '../api';
import { fmtMin, useLoad, useSocketEvent } from '../util';
import { useToast } from '../toast';
import { ProjectFiles } from './Files';
import type { Me } from '../App';
import ProjectVideos from './media/ProjectVideos';
import ProjectIdeas from './ProjectIdeas';
import ProjectSpecAgent from './spec/ProjectSpecAgent';
import SpecAgentCard from './spec/SpecAgentCard';
import { openSpecPage, useSpecRoute } from './spec/route';

/** פרויקטים ואפיון: ה-AI מפרק משימות לפי האפיון ששמור כאן. רק מנהל עורך; כל הצוות יכול לקרוא. */
const SPEC_MAX = 100_000;

const HEALTH: Record<string, string> = { EMPTY: 'אין משימות', NOT_STARTED: 'טרם התחיל', IN_PROGRESS: 'בתהליך', OVERDUE: 'יש איחורים', DONE: 'הושלם' };

const HEALTH_PILL: Record<string, string> = { EMPTY: 'pm', NOT_STARTED: 'pm', IN_PROGRESS: 'pb', OVERDUE: 'pr', DONE: 'pg' };

type Editing = { id: string | null; name: string; spec: string; active: boolean; bufferPct: number; targetDate: string };

interface Forecast {
  openTasks: number; unestimated: number; fallbackEstimateMin: number; ratio: number; samples: number; bufferPct: number;
  remainingMin: number; remainingWithBufferMin: number; endDateNoBuffer: string | null; endDate: string | null;
  targetDate: string | null; status: 'done' | 'on_track' | 'tight' | 'late' | 'no_target';
  people: { id: string | null; name: string; projectMin: number; otherMin: number; endDate: string }[];
}

const fmtDay = (day: string) =>
  new Date(day + 'T12:00:00').toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

const STATUS: Record<Forecast['status'], { text: string; cls: string } | null> = {
  done: null,
  no_target: null,
  on_track: { text: '✅ בזמן, כולל מרווח הביטחון', cls: 'up' },
  tight: { text: '⚠️ צמוד: עומד ביעד רק בלי מרווח הביטחון', cls: 'warn' },
  late: { text: '🔴 בסיכון: צפוי לחרוג מתאריך היעד', cls: 'dn' },
};

/** תחזית סיום לפרויקט: הזמן שנשאר מכויל לקצב האמיתי של הצוות, ועוד מרווח ביטחון */
function ForecastPanel({ projectId, version }: { projectId: string; version: string }) {
  // version משתנה בכל שמירה של הפרויקט (מרווח, יעד) ובכל עדכון מהשרת, ואז התחזית נטענת מחדש
  const { data: f, error, loading } = useLoad<Forecast>(() => api(`/projects/${projectId}/forecast`), [projectId, version]);
  if (error) return <p className="err-msg mt-s" role="alert">{error}</p>;
  if (!f) return loading ? <p className="muted mt-s">מחשב תחזית…</p> : null;
  if (f.status === 'done') return <div className="forecast mt-s"><b>🎉 אין משימות פתוחות בפרויקט.</b></div>;
  const st = STATUS[f.status];
  const showPeople = f.people.length > 1 || f.people.some(x => x.otherMin > 0);
  return (
    <div className="forecast mt-s">
      <h4>📅 תחזית סיום</h4>
      <p className="big">{fmtDay(f.endDate!)}</p>
      {f.endDateNoBuffer !== f.endDate && (
        <small className="muted">בלי מרווח הביטחון: {fmtDay(f.endDateNoBuffer!)}</small>
      )}
      {st && <p className={st.cls + ' mt-xs'}><b>{st.text}</b> (יעד: {fmtDay(f.targetDate!)})</p>}
      <ul className="facts mt-s">
        <li>{f.openTasks} משימות פתוחות · נשארו כ-{fmtMin(f.remainingMin)} עבודה</li>
        <li>מרווח ביטחון {f.bufferPct}% · סה״כ {fmtMin(f.remainingWithBufferMin)}</li>
        <li>
          {f.samples
            ? `קצב הצוות: משימות לוקחות בפועל פי ${f.ratio.toLocaleString('he-IL')} מההערכה (לפי ${f.samples} משימות שהושלמו)`
            : 'עדיין אין משימות שהושלמו עם הערכה ומדידה, לכן ההערכות נלקחות כמו שהן'}
        </li>
        {f.unestimated > 0 && (
          <li className="warn">ל-{f.unestimated} משימות אין הערכת זמן. חושב להן {fmtMin(f.fallbackEstimateMin)} לכל אחת. כדאי להוסיף הערכה.</li>
        )}
      </ul>
      {showPeople && (
        <div className="tablewrap mt-s">
          <table>
            <thead><tr><th>עובד</th><th>בפרויקט</th><th>בפרויקטים אחרים</th><th>מסיים</th></tr></thead>
            <tbody>
              {f.people.map(x => (
                <tr key={x.id ?? 'team'}>
                  <td>{x.name}</td><td>{fmtMin(x.projectMin)}</td><td>{x.otherMin ? fmtMin(x.otherMin) : '—'}</td><td>{fmtDay(x.endDate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <small className="muted d-block mt-xs">
        מבוסס על הערכות הזמן, על הזמן שכבר נמדד ועל ימי העבודה (בלי שבתות, חגים וחופשות מאושרות; שישי וערב חג כחצי יום).
      </small>
    </div>
  );
}

export default function Projects({ me, stamp }: { me: Me; stamp: number }) {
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
  const [editing, setEditing] = useState<Editing | null>(null);
  const [busy, setBusy] = useState(false);
  // תחזית נטענת רק לפרויקט שנפתח
  const [openIds, setOpenIds] = useState<Set<string>>(new Set());
  // סוכן האפיון נפתח כדף מלא במקום רשימת הפרויקטים
  const { projectId: specId, close: closeSpec } = useSpecRoute();
  const { data: attention, reload: reloadAttention } = useLoad<{ projectId: string; text: string }[]>(() => api('/spec-agent/attention'), []);
  useSocketEvent('project:spec', reloadAttention);
  const backFromSpec = () => {
    closeSpec();
    requestAnimationFrame(() => document.getElementById(`proj-${specId}`)?.scrollIntoView({ block: 'center' }));
  };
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
      const body = { name: editing.name, spec: editing.spec, active: editing.active, bufferPct: editing.bufferPct, targetDate: editing.targetDate || null };
      if (editing.id) await api(`/projects/${editing.id}`, { method: 'PUT', body });
      else await api('/projects', { body });
      notify('הפרויקט נשמר');
      setEditing(null);
      reload();
    } catch (err: any) { notify(err.message, true); }
    finally { setBusy(false); }
  };

  if (error) return <p className="err-msg" role="alert">{error}</p>;
  if (specId) {
    if (!projects) return <p className="muted" role="status">טוען…</p>;
    const p = projects.find(x => x.id === specId);
    if (p) return <ProjectSpecAgent key={p.id} projectId={p.id} projectName={p.name} me={me} onBack={backFromSpec} />;
    return <><p className="err-msg" role="alert">הפרויקט לא נמצא, או שאין לך גישה אליו.</p><button className="btn sm gh" onClick={closeSpec}>חזרה לפרויקטים</button></>;
  }
  return (
    <>
      <h1>פרויקטים</h1>
      <p className="sub">
        האפיון של כל פרויקט משמש את ה-AI כשמפרקים משימה לתתי־משימות. ככל שהאפיון מפורט יותר, הפירוק מדויק יותר.
      </p>
      {isM && !editing && (
        <button className="btn sm" onClick={() => setEditing({ id: null, name: '', spec: '', active: true, bufferPct: 15, targetDate: '' })}>➕ פרויקט חדש</button>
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
          <div className="row2 mt-s">
            <label>מרווח ביטחון (ספייר) %
              <input type="number" min={0} max={200} step={5} value={editing.bufferPct}
                onChange={e => setEditing({ ...editing, bufferPct: Math.max(0, Math.min(200, Math.round(Number(e.target.value) || 0))) })} />
            </label>
            <label>תאריך יעד (לא חובה)
              <input type="date" value={editing.targetDate} onChange={e => setEditing({ ...editing, targetDate: e.target.value })} />
            </label>
          </div>
          <small className="muted">המרווח מתווסף לזמן שנשאר בתחזית הסיום, למקרה שמשהו יתעכב.</small>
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
        <details key={p.id} id={`proj-${p.id}`} open={openIds.has(p.id)} className={'card proj' + (p.active ? '' : ' inactive')} onToggle={e => {
          const open = (e.currentTarget as HTMLDetailsElement).open;
          setOpenIds(s => { const n = new Set(s); if (open) n.add(p.id); else n.delete(p.id); return n; });
        }}>
          <summary>
            <div className="proj-head">
              <b className="proj-name">{p.name}</b>
              {!p.active && <span className="pill pm">לא פעיל</span>}
              <span className={'pill ' + (HEALTH_PILL[p.progress.health] ?? 'pm')}>{HEALTH[p.progress.health]}</span>
              {attention?.filter(a => a.projectId === p.id).map(a => (
                <button key={a.text} type="button" className="pill po sa-attention" title="פתיחת סוכן האפיון" onClick={e => { e.preventDefault(); openSpecPage(p.id); }}>🧭 {a.text}</button>
              ))}
              <span className="material-symbols-outlined proj-chev" aria-hidden="true">expand_more</span>
            </div>
            <div className="proj-meta">
              <span>{p.progress.total ? `${p.progress.done} מתוך ${p.progress.total} משימות` : 'אין משימות'}</span>
              {p.targetDate && <span>🎯 יעד: {fmtDay(p.targetDate)}</span>}
            </div>
            {p.progress.total > 0 && (
              <div className="proj-prog">
                <div className={'bar' + (p.progress.overdue ? ' late' : '')} role="progressbar" aria-valuenow={p.progress.percent} aria-valuemin={0} aria-valuemax={100} aria-label={`התקדמות ${p.name}`}>
                  <i style={{ width: `${p.progress.percent}%` }} />
                </div>
                <b>{p.progress.percent}%</b>
              </div>
            )}
          </summary>

          <div className="proj-body">
            {p.progress.total > 0 && (
              <div className="proj-stats">
                <div><b>{p.progress.todo}</b><small>לביצוע</small></div>
                <div><b>{p.progress.doing}</b><small>בתהליך</small></div>
                <div><b className="up">{p.progress.done}</b><small>הושלמו</small></div>
                <div><b className={p.progress.overdue ? 'dn' : ''}>{p.progress.overdue}</b><small>באיחור</small></div>
              </div>
            )}

            {openIds.has(p.id) && <ForecastPanel projectId={p.id} version={`${p.updatedAt}|${stamp}`} />}

            <section className="proj-sec">
              <h4>🤖 סיכום מצב</h4>
              {p.aiStatus.summary
                ? <p className="pre">{p.aiStatus.summary}</p>
                : <p className="muted">{p.aiStatus.enabled ? 'הסיכום יופיע אחרי שמשימה בפרויקט תושלם.' : 'סיכום אוטומטי בעזרת AI לא הוגדר בשרת.'}</p>}
              {p.aiStatus.remaining.length > 0 && (
                <>
                  <b>מה נשאר:</b>
                  <ul className="proj-list">{p.aiStatus.remaining.map((r: string, i: number) => <li key={i}>{r}</li>)}</ul>
                </>
              )}
              <p className="muted proj-foot">
                {p.aiStatus.updating ? '⏳ מעדכן את הסיכום…' : p.aiStatus.updatedAt && `הסיכום עודכן ${new Date(p.aiStatus.updatedAt).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' })}`}
                {p.aiStatus.error && <span className="dn" role="alert"> · העדכון האחרון נכשל: {p.aiStatus.error}</span>}
                {isM && p.aiStatus.enabled && !p.aiStatus.updating && <button className="btn sm gh" onClick={() => refreshStatus(p.id)}>🔄 עדכן עכשיו</button>}
              </p>
            </section>

            {openIds.has(p.id) && <ProjectIdeas project={p} me={me} />}

            {openIds.has(p.id) && <SpecAgentCard projectId={p.id} onOpen={() => openSpecPage(p.id)} />}

            <section className="proj-sec">
              <h4>📄 אפיון <span className="muted">· {p.spec.trim() ? `${p.spec.length.toLocaleString('he-IL')} תווים` : 'אין אפיון'}</span></h4>
              <div className="proj-spec pre">{p.spec || <span className="muted">לא נכתב אפיון.</span>}</div>
            </section>

            {openIds.has(p.id) && <ProjectFiles projectId={p.id} canEdit={isM} />}
            {openIds.has(p.id) && <ProjectVideos project={p} />}

            {isM && (
              <div className="proj-actions">
                <button className="btn sm gh" onClick={() => setEditing({ id: p.id, name: p.name, spec: p.spec, active: p.active, bufferPct: p.bufferPct ?? 15, targetDate: p.targetDate ?? '' })}>
                  ✏️ עריכה
                </button>
              </div>
            )}
          </div>
        </details>
      ))}
    </>
  );
}
