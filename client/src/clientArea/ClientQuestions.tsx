import { useEffect, useReducer, useRef, useState } from 'react';
import { AnswerField } from './AnswerField';
import { answerText, EMPTY_ANSWER, fitAnswer, hasAnswer } from './answers';
import { AnswerSaver } from './answerSaver';
import { ClientApiError, continueTopic, fileUrl, removeFile, submitAnswers, uploadAnswerFile } from './clientApi';
import type { Answer, ClientProject, ClientQuestion, SpecFile } from './types';
import './client.css';

export interface ClientQuestionsProps {
  project: ClientProject;
  /** תצוגה מקדימה למפתח: כל השדות נעולים ושום דבר לא נשלח לשרת */
  preview: boolean;
  /** משהו השתנה בשרת, או שהמסך לא מעודכן: צריך לטעון את הפרויקט מחדש */
  onChange: () => void;
  /** performance.now() שבו יצאה הבקשה שהביאה את project */
  loadedAt?: number;
  /** מעבר ללשונית הבקשות, מדף התודה */
  onRequest?: () => void;
}

const EXTENSIONS = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'txt', 'png', 'jpg', 'jpeg', 'webp'];
const MAX_MB = 20;
const MAX_FILES = 10;
const UPDATED = 'השאלות התעדכנו בזמן שעניתם, ולכן עוד לא שלחנו. התשובות שלכם שמורות. כדאי לעבור שוב ואז ללחוץ "סיימתי".';

/** כל כמה זמן בודקים אם שאלות ההמשך מוכנות, ומתי מפסיקים לחכות להן */
const POLL_MS = 2500;
const MAX_WAIT_MS = 75_000;
/** מחכים לשאלות ההמשך של נושא. ids: השאלות שהיו כשלחצו "המשך". since: performance.now() */
interface Waiting { topic: string; ids: ReadonlySet<string>; since: number }

interface FilesState { list: SpecFile[] | null; at: number; uploading: string[]; busy: boolean; error: string }
const NO_FILES: FilesState = { list: null, at: 0, uploading: [], busy: false, error: '' };


export function ClientQuestions({ project, preview, onChange, loadedAt = 0, onRequest }: ClientQuestionsProps) {
  const [, update] = useReducer((x: number) => x + 1, 0);
  const [step, setStep] = useState<{ topic: string | null; index: number }>({ topic: null, index: 0 });
  const [summary, setSummary] = useState(false);
  const [submitted, setSubmitted] = useState<ReadonlySet<string>>(new Set());
  const [focused, setFocused] = useState<string | null>(null);
  const [files, setFiles] = useState<Record<string, FilesState>>({});
  const [changed, setChanged] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState('');
  const [fresh, setFresh] = useState<{ id: string; text: string } | null>(null); // השאלה החדשה שאליה עברנו, ולמה
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState('');

  const root = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const review = useRef<ReadonlyMap<string, string> | null>(null); // השאלות שהיו בסיכום כשהשליחה נעצרה, עם הגרסה שלהן
  const fileQueue = useRef<Record<string, Promise<void>>>({});
  const latest = useRef({ project, onChange });
  latest.current = { project, onChange };

  const [saver] = useState(() => new AnswerSaver({
    update,
    stale: () => latest.current.onChange(),
    prepare: (id, a) => { const q = latest.current.project.questions.find(x => x.id === id); return q ? fitAnswer(q, a) : a; },
  }));

  const list = project.questions.filter(q => !submitted.has(q.id));
  const topics = [...new Set(list.map(q => q.topic))];
  const filesOf = (q: ClientQuestion) => { const f = files[q.id]; return f?.list && f.at >= loadedAt ? f.list : q.files; };
  const answerOf = (q: ClientQuestion): Answer => {
    const a = saver.local(q.id, loadedAt, focused === q.id) ?? q.answer ?? EMPTY_ANSWER;
    return q.type === 'TEXT' ? { ...a, value: typeof a.value === 'string' ? a.value : null, other: null } : fitAnswer(q, a);
  };
  const answered = (q: ClientQuestion) => hasAnswer(answerOf(q), filesOf(q));
  const uploading = Object.values(files).some(f => f.busy);

  // נשארים באותו נושא גם אם שאלות נוספו או הוסרו בינתיים
  const found = step.topic === null ? -1 : topics.indexOf(step.topic);
  const index = summary ? topics.length : found >= 0 ? found : Math.max(0, Math.min(step.index, topics.length - 1));
  const last = index === topics.length;
  const done = list.filter(answered).length;
  const missing = list.filter(q => q.required && !answered(q));

  useEffect(() => {
    if (preview) return;
    saver.start();
    saver.restore(new Set(latest.current.project.questions.map(q => q.id)));
    const hidden = () => { if (document.visibilityState === 'hidden') saver.leave(); };
    const leave = () => saver.leave();
    const online = () => saver.retry();
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', leave);
    window.addEventListener('online', online);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('online', online);
      saver.stop();
    };
  }, [preview, saver]);

  // הדפדפן שואל לפני סגירה רק כשמשהו באמת עלול ללכת לאיבוד
  const atRisk = !preview && (!!saver.state.error || uploading);
  useEffect(() => {
    if (!atRisk) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [atRisk]);

  // מעבר שלב: הכותרת החדשה מקבלת את הפוקוס, כדי שגם קורא מסך יתחיל משם.
  // לפני האפקט של עדכון מהשרת: מעבר שמתחיל שם מטופל רק אחרי שהמסך החדש מצויר
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    const question = fresh ? document.getElementById(`ca-l-${fresh.id}`) : null;
    (question?.parentElement ?? root.current)?.scrollIntoView({ block: 'start' });
    (question ?? heading.current)?.focus({ preventScroll: true });
  });

  // עדכון מהשרת: מה נוסף, הוסר או השתנה בזמן שעונים
  const before = useRef(project);
  useEffect(() => {
    const old = before.current;
    before.current = project;
    if (preview || old === project) return;
    const now = new Map(project.questions.map(q => [q.id, q]));
    saver.release(new Set(now.keys()));
    saver.retry();
    if (!project.questions.length) setSummary(false);
    const open = old.questions.filter(q => !submitted.has(q.id));
    const edited = open.filter(q => { const n = now.get(q.id); return n && q.stamp !== n.stamp && (saver.touched(q.id) || q.answered); });
    if (edited.length) setChanged(s => new Set([...s, ...edited.map(q => q.id)]));
    if (waiting && !list.length) setWaiting(null);
    else if (waiting) {
      // טעינה שיצאה לפני שהסוכן התחיל עוד לא יודעת שהוא עובד
      if (loadedAt >= waiting.since && !project.thinking.includes(waiting.topic)) proceed(waiting);
      return;
    }
    const gone = open.filter(q => !now.has(q.id));
    const added = project.questions.filter(q => !old.questions.some(o => o.id === q.id));
    const sent = review.current;
    const updated = !!sent && (project.questions.length !== sent.size || project.questions.some(q => sent.get(q.id) !== q.stamp));
    if (updated) {
      review.current = null;
      // שאלה ששונתה דורשת מבט גם אם יש בה תשובה. שאלה חדשה, רק אם עוד לא נענתה.
      const next = project.questions.find(q => (sent.has(q.id) ? sent.get(q.id) !== q.stamp : !hasAnswer(saver.local(q.id, loadedAt, false) ?? q.answer, q.files)));
      if (next) {
        moved.current = true;
        setNotice('');
        setFresh({ id: next.id, text: UPDATED });
        setSummary(false);
        setStep({ topic: next.topic, index: 0 });
      } else setNotice(UPDATED);
    } else if (gone.length && project.submittedCount > old.submittedCount) setNotice('התשובות כבר נשלחו, כנראה על ידי מישהו נוסף מטעמכם.');
    else if (gone.length) setNotice(gone.length === 1 ? 'שאלה אחת הוסרה בינתיים, ואין צורך לענות עליה.' : 'כמה שאלות הוסרו בינתיים, ואין צורך לענות עליהן.');
    else if (added.length && open.length) setNotice(added.length === 1 ? 'נוספה שאלה חדשה.' : 'נוספו שאלות חדשות.');
    else if (edited.length) setNotice(edited.length === 1 ? 'שאלה אחת שעניתם עליה עודכנה. כדאי לבדוק שהתשובה עדיין מתאימה.' : 'כמה שאלות שעניתם עליהן עודכנו. כדאי לבדוק שהתשובות עדיין מתאימות.');
  }, [project, preview, saver, submitted, loadedAt, waiting]);

  const go = (to: number) => {
    moved.current = true;
    review.current = null;
    setFresh(null);
    setNotice('');
    setSubmitError('');
    if (!preview) void saver.flush();
    setSummary(to >= topics.length);
    setStep({ topic: topics[to] ?? null, index: Math.max(0, Math.min(to, topics.length - 1)) });
  };

  /** ממשיכים מהנושא שהסתיים: לשאלת ההמשך הראשונה, ואם אין אז לנושא הבא */
  const proceed = (w: Waiting) => {
    setWaiting(null);
    if (!topics.length) return;
    const added = list.filter(q => !w.ids.has(q.id));
    const at = topics.indexOf(w.topic);
    // רק שאלות בנושא הזה או בהבא אחריו: נושא רחוק יותר יגיע בתורו
    const first = added.find(q => topics.indexOf(q.topic) <= at + 1);
    go(first ? topics.indexOf(first.topic) : at < 0 ? Math.min(step.index, topics.length - 1) : at + 1);
    if (first) setFresh({ id: first.id, text: added.length === 1 ? 'לפי מה שעניתם, יש לנו עוד שאלה אחת:' : 'לפי מה שעניתם, יש לנו עוד כמה שאלות:' });
  };
  const advance = async () => {
    const topic = topics[index];
    if (preview || !project.liveTopics.includes(topic) || !list.some(q => q.topic === topic && answered(q))) return go(index + 1);
    if (busy || uploading) return go(index + 1);
    const ids = new Set(list.map(q => q.id));
    setBusy(true);
    try {
      // הסוכן קורא את מה שנשמר בשרת. בלי שמירה, או כשהבקשה נכשלת, פשוט ממשיכים.
      const working = (await saver.flush()) && (await continueTopic(topic)).thinking.includes(topic);
      if (!working) return go(index + 1);
      moved.current = true;
      setNotice('');
      setFresh(null);
      setStep({ topic, index });
      setWaiting({ topic, ids, since: performance.now() });
    } catch (e) {
      go(index + 1);
      if ([401, 403, 404].includes((e as ClientApiError).status)) onChange();
    } finally {
      setBusy(false);
    }
  };
  const latestProceed = useRef(proceed);
  latestProceed.current = proceed;
  const thinking = !preview && (!!waiting || project.thinking.length > 0);
  useEffect(() => {
    if (!thinking) return;
    const timer = setInterval(() => { if (document.visibilityState === 'visible') latest.current.onChange(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [thinking]);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => latestProceed.current(waiting), MAX_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);

  const edit = (q: ClientQuestion, a: Answer) => {
    if (preview || busy) return;
    if (changed.has(q.id)) setChanged(s => new Set([...s].filter(id => id !== q.id)));
    saver.set(q.id, a);
  };

  const patchFiles = (id: string, f: (s: FilesState) => Partial<FilesState>) =>
    setFiles(all => { const s = all[id] ?? NO_FILES; return { ...all, [id]: { ...s, ...f(s) } }; });

  /** פעולות על הקבצים של שאלה רצות אחת אחרי השנייה, כדי שהרשימה שחוזרת תהיה תמיד העדכנית */
  const queueFile = (id: string, uploadName: string | null, run: () => Promise<ClientQuestion>) => {
    patchFiles(id, s => ({ busy: true, uploading: uploadName ? [...s.uploading, uploadName] : s.uploading }));
    const task = (fileQueue.current[id] ?? Promise.resolve()).then(async () => {
      let result: Partial<FilesState> = {};
      try {
        result = { list: (await run()).files, at: performance.now() };
      } catch (e) {
        const err = e as ClientApiError;
        result = { error: uploadName ? `הקובץ "${uploadName}" לא עלה. ${err.message}` : `הקובץ לא הוסר. ${err.message}` };
        if ([401, 403, 404, 409].includes(err.status)) latest.current.onChange();
      }
      const isLast = fileQueue.current[id] === task;
      patchFiles(id, s => {
        const i = uploadName ? s.uploading.indexOf(uploadName) : -1;
        return { ...result, busy: !isLast, uploading: s.uploading.filter((_, k) => k !== i) };
      });
    });
    fileQueue.current[id] = task;
  };

  const addFiles = (q: ClientQuestion, picked: File[]) => {
    const problems: string[] = [];
    let room = MAX_FILES - filesOf(q).length - (files[q.id]?.uploading.length ?? 0);
    const good = picked.filter(f => {
      const ext = f.name.includes('.') ? f.name.split('.').pop()!.toLowerCase() : '';
      const problem = !EXTENSIONS.includes(ext) ? 'אי אפשר לצרף קובץ מהסוג הזה. אפשר לצרף PDF, Word, Excel, טקסט או תמונה.'
        : f.size > MAX_MB * 1024 * 1024 ? `הקובץ גדול מדי. אפשר לצרף עד ${MAX_MB} מגה.`
        : f.size === 0 ? 'הקובץ ריק.'
        : room <= 0 ? `אפשר לצרף עד ${MAX_FILES} קבצים לשאלה.` : '';
      if (problem) problems.push(`"${f.name}": ${problem}`);
      else room--;
      return !problem;
    });
    patchFiles(q.id, () => ({ error: problems.join('\n') }));
    for (const f of good) queueFile(q.id, f.name, () => uploadAnswerFile(q.id, f));
  };

  const finish = async () => {
    if (busy || preview) return;
    setTried(true);
    setSubmitError('');
    if (missing.length || uploading) return;
    setBusy(true);
    try {
      if (!(await saver.flush())) return; // הודעת הכישלון כבר מוצגת
      const after = await submitAnswers(list.map(q => ({ id: q.id, stamp: q.stamp })));
      const open = new Set(after.questions.map(q => q.id));
      moved.current = true;
      setSubmitted(s => new Set([...s, ...list.filter(q => !open.has(q.id)).map(q => q.id)]));
      setSummary(false);
      setStep({ topic: null, index: 0 });
      setTried(false);
      setNotice('');
      onChange();
    } catch (e) {
      const err = e as ClientApiError;
      if (err.status === 409 && err.data?.changed) {
        review.current = new Map(list.map(q => [q.id, q.stamp]));
        setNotice(UPDATED);
      }
      // 409 אחר: מישהו כבר שלח. בכל מקרה הטעינה מחדש מציגה את המצב הנכון.
      if (err.status >= 400 && err.status < 500 && err.status !== 429) onChange();
      if (err.status !== 409) setSubmitError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const noticeBox = <div role="status">{notice && <p className="ca-info">{notice}</p>}</div>;

  if (!list.length) {
    const thanks = submitted.size > 0;
    return (
      <div className="ca-root" ref={root}>
        {!thanks && noticeBox}
        <div className="ca-card ca-center">
          <h2 className="ca-big" ref={heading} tabIndex={-1}>{thanks ? 'תודה, התשובות התקבלו!' : 'אין כרגע שאלות שמחכות לכם.'}</h2>
          <p className="ca-muted ca-gap-s">{thanks ? 'אנחנו עוברים עליהן. אם יהיו שאלות נוספות, תקבלו מייל.' : 'כשתהיה שאלה חדשה, תקבלו מייל.'}</p>
          {onRequest && <button type="button" className="ca-btn ca-ghost ca-gap-l" onClick={onRequest}>להוסיף דרישה או הערה</button>}
        </div>
      </div>
    );
  }

  if (waiting) return (
    <div className="ca-root" ref={root}>
      <div className="ca-card ca-center">
        <h2 className="ca-big" ref={heading} tabIndex={-1}>רגע, קוראים את התשובות</h2>
        <p className="ca-muted ca-gap-s" role="status">מכינים את השאלות הבאות לפי מה שעניתם. בדרך כלל זה לוקח פחות מדקה.</p>
        <div className="ca-wait ca-gap-l" aria-hidden="true"><i /></div>
        <button type="button" className="ca-btn ca-ghost ca-gap-l" onClick={() => { proceed(waiting); onChange(); }}>להמשיך בלי לחכות</button>
      </div>
    </div>
  );

  const save = saver.state;
  return (
    <div className="ca-root" ref={root}>
      {noticeBox}
      <div className="ca-card">
        <div className="ca-row">
          <h2 className="ca-step" ref={heading} tabIndex={-1}>{last ? 'בדיקה ושליחה' : `נושא ${index + 1} מתוך ${topics.length}: ${topics[index]}`}</h2>
          <span className="ca-end ca-small ca-muted">{done} מתוך {list.length} נענו</span>
        </div>
        <div className="ca-progress" aria-hidden="true"><i style={{ width: `${(done / list.length) * 100}%` }} /></div>

        {!last && list.filter(q => q.topic === topics[index]).map(q => (
          <Question key={q.id} question={q} answer={answerOf(q)} files={filesOf(q)} fileState={files[q.id] ?? NO_FILES} changed={changed.has(q.id)} fresh={fresh?.id === q.id ? fresh.text : ''}
            disabled={preview || busy} preview={preview}
            onEdit={a => edit(q, a)} onFiles={f => addFiles(q, f)}
            onRemove={id => { patchFiles(q.id, () => ({ error: '' })); queueFile(q.id, null, () => removeFile(id)); }}
            onFocus={on => setFocused(cur => (on ? q.id : cur === q.id ? null : cur))} />
        ))}

        {last && list.map(q => {
          const ok = answered(q);
          return (
            <div key={q.id} className="ca-q ca-sum">
              <b id={`ca-s-${q.id}`} className="ca-wrap">{q.text}</b>
              {changed.has(q.id) && <p className="ca-info">השאלה עודכנה בינתיים. כדאי לבדוק שהתשובה עדיין מתאימה.</p>}
              <div className="ca-row">
                <span className={'ca-grow ca-wrap ' + (!ok && q.required ? 'ca-miss' : 'ca-muted')}>
                  {ok ? answerText(q, answerOf(q), filesOf(q)) : q.required ? 'חסרה תשובה' : 'לא נענתה (לא חובה)'}
                </span>
                <button type="button" className="ca-btn ca-text" aria-describedby={`ca-s-${q.id}`} disabled={busy} onClick={() => go(topics.indexOf(q.topic))}>{ok ? 'שינוי' : 'למענה'}</button>
              </div>
            </div>
          );
        })}
        {last && tried && missing.length > 0 && <p className="ca-miss" role="alert">כדי לסיים צריך לענות על השאלות שמסומנות "חסרה תשובה". אפשר גם לסמן "אין לי תשובה כרגע".</p>}
        {last && tried && uploading && <p className="ca-miss" role="alert">קובץ עדיין עולה. אפשר לסיים כשההעלאה תיגמר.</p>}
        {last && submitError && <p className="ca-miss" role="alert">{submitError}</p>}

        {save.error && (
          <div className="ca-warn ca-row" role="alert">
            <span className="ca-grow"><b>לא הצלחנו לשמור.</b> {save.error} מה שכתבתם עדיין מופיע כאן.</span>
            <button type="button" className="ca-btn ca-ghost" onClick={() => saver.retry(true)}>לנסות שוב</button>
          </div>
        )}
        <div className="ca-row ca-nav">
          {index > 0 && <button type="button" className="ca-btn ca-ghost" disabled={busy} onClick={() => go(index - 1)}>הקודם</button>}
          <span className="ca-small ca-muted" role="status">{save.error ? '' : save.saving ? 'שומר…' : save.saved ? '✓ נשמר' : ''}</span>
          <span className="ca-end" />
          {last
            ? <button type="button" className="ca-btn" disabled={preview || busy} onClick={finish}>{busy ? 'שולח…' : 'סיימתי'}</button>
            : <button type="button" className="ca-btn" disabled={busy} onClick={advance}>{busy ? 'רגע…' : 'המשך'}</button>}
        </div>
      </div>
      {!last && <p className="ca-small ca-muted ca-center ca-gap-m">התשובות נשמרות לבד. אפשר לצאת ולהמשיך אחר כך.</p>}
    </div>
  );
}
export default ClientQuestions;

function Question({ question: q, answer, files, fileState, changed, fresh, disabled, preview, onEdit, onFiles, onRemove, onFocus }: {
  question: ClientQuestion; answer: Answer; files: SpecFile[]; fileState: FilesState; changed: boolean; fresh: string; disabled: boolean; preview: boolean;
  onEdit: (a: Answer) => void; onFiles: (files: File[]) => void; onRemove: (id: string) => void; onFocus: (on: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const label = `ca-l-${q.id}`;
  return (
    <div className="ca-q" onFocus={() => onFocus(true)} onBlur={() => onFocus(false)}>
      {fresh && <p className="ca-info ca-fresh" id={`${label}-new`}>{fresh}</p>}
      <div className="ca-big ca-wrap" id={label} tabIndex={-1} aria-describedby={fresh ? `${label}-new` : undefined}>{q.text}{!q.required && <> <span className="ca-small ca-muted ca-plain">(לא חובה)</span></>}</div>
      {q.hint && <p className="ca-muted ca-wrap">{q.hint}</p>}
      {changed && <p className="ca-info">השאלה עודכנה בינתיים. כדאי לבדוק שהתשובה עדיין מתאימה.</p>}
      <AnswerField question={q} value={answer} onChange={onEdit} disabled={disabled} labelledBy={label} />
      <div className="ca-row ca-gap-s">
        <button type="button" className="ca-btn ca-ghost" aria-describedby={label} disabled={disabled} onClick={() => input.current?.click()}>📎 צירוף קובץ</button>
        <input ref={input} type="file" hidden multiple accept={EXTENSIONS.map(e => '.' + e).join(',')} aria-label="צירוף קובץ"
          onChange={e => { const picked = [...(e.target.files ?? [])]; e.target.value = ''; if (picked.length) onFiles(picked); }} />
        <label className="ca-check">
          <input type="checkbox" className="ca-tick" aria-describedby={label} checked={answer.unsure} disabled={disabled} onChange={e => onEdit({ ...answer, unsure: e.target.checked })} />
          <span>אין לי תשובה כרגע</span>
        </label>
      </div>
      {(files.length > 0 || fileState.uploading.length > 0) && (
        <ul className="ca-files">
          {files.map(f => (
            <li key={f.id} className="ca-file">
              {preview ? <span>{f.name}</span> : <a href={fileUrl(f.id)} target="_blank" rel="noopener noreferrer">{f.name}</a>}
              <button type="button" className="ca-btn ca-text ca-del ca-x" aria-label={`הסרת ${f.name}`} disabled={disabled || fileState.busy} onClick={() => onRemove(f.id)}>✕</button>
            </li>
          ))}
          {fileState.uploading.map((name, i) => <li key={`${name}-${i}`} className="ca-file ca-muted" role="status">מעלה את {name}…</li>)}
        </ul>
      )}
      {fileState.error && <p className="ca-miss ca-lines" role="alert">{fileState.error}</p>}
    </div>
  );
}
