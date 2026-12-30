import { KeyboardEvent, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Me } from '../../App';
import { useToast } from '../../toast';
import { Modal } from '../TaskTimers';
import BottomBar from './BottomBar';
import ChatPanel, { composeAbout, emptyComposer } from './ChatPanel';
import ClientPreview from './ClientPreview';
import ClientTab from './ClientTab';
import { Act, Confirmation, SpecContext, SpecPageContext, useSpecPage } from './context';
import { answerKey } from './DeveloperAnswer';
import { draftsOf } from './drafts';
import IdeaForm from './IdeaForm';
import QuestionsTab from './QuestionsTab';
import RequestsTab from './RequestsTab';
import SpecTab from './SpecTab';
import { useStageActions } from './stageActions';
import Steps from './Steps';
import type { Tab } from './types';
import { useSpec } from './useSpec';
import './spec.css';

const noop = () => {};

/** סוכן האפיון כדף מלא: מרעיון, דרך שאלות ללקוח, לאפיון מאושר. צריך key לפי הפרויקט */
export default function ProjectSpecAgent({ projectId, projectName, me, onBack }: { projectId: string; projectName: string; me: Me; onBack: () => void }) {
  const notify = useToast();
  const { base, data, error, stamp, latest, alive, reload, call } = useSpec(projectId);
  const drafts = useMemo(() => draftsOf(me.id, projectId), [me.id, projectId]);
  const [tab, setTab] = useState<Tab>('questions');
  const [preview, setPreviewState] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [composer, setComposer] = useState(emptyComposer);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [needClient, setNeedClient] = useState(false);
  const [actionError, setActionError] = useState('');
  const busy = useRef(new Set<string>()); // חוסם לחיצה כפולה עוד לפני שהמסך מתעדכן
  const [, setBusyStamp] = useState(0);
  const spec = data?.spec ?? null;

  useEffect(() => { window.scrollTo({ top: 0 }); }, [preview]);
  // תשובה לשאלה שנמחקה או כבר נשלחה: אין מה לשמור יותר
  useEffect(() => {
    if (!spec) return;
    const open = new Set(spec.questions.filter(q => !q.submitted).map(q => answerKey(q.id)));
    drafts.keys('a:').filter(k => !open.has(k)).forEach(drafts.drop.bind(drafts));
  }, [spec, drafts]);

  const act = useCallback<Act>(async (key, fn, onError = setActionError) => {
    if (busy.current.has(key)) return false;
    busy.current.add(key);
    setBusyStamp(s => s + 1);
    onError('');
    try { await fn(); return true; }
    catch (e: any) {
      if (alive.current) { onError(e.message); reload(); } // ייתכן שהמסך כבר לא עדכני
      return false;
    } finally { busy.current.delete(key); if (alive.current) setBusyStamp(s => s + 1); }
  }, [alive, reload]);
  const isBusy = (key: string) => busy.current.has(key);
  const closeChat = useCallback(() => setChatOpen(false), []);
  const setPreview = (on: boolean) => { setActionError(''); setPreviewState(on); };
  const goTab = (t: Tab) => { setTab(t); setActionError(''); if (t !== 'client') setNeedClient(false); };

  const head = (action?: ReactNode) => (
    <header>
      <button type="button" className="sa-tbtn sa-back" onClick={onBack}>→ חזרה לפרויקטים</button>
      <div className="sa-row"><h1>{spec?.projectName ?? projectName}</h1><span className="muted">סוכן האפיון</span>{action}</div>
    </header>
  );
  const refreshError = error && data && <p className="err-msg sa-row" role="alert"><span>לא הצלחנו לרענן: {error}</span><button type="button" className="btn sm gh sa-end" onClick={reload}>לנסות שוב</button></p>;

  if (!data) return (
    <div className="sa-page">
      {head()}
      {error ? <div className="err-msg sa-row" role="alert"><span>{error}</span><button type="button" className="btn sm gh sa-end" onClick={reload}>לנסות שוב</button></div> : <p className="muted" role="status">טוען…</p>}
    </div>
  );

  if (!spec || spec.stage === 'IDEA') return (
    <div className="sa-page sa-start">
      {head()}
      <Steps stage="IDEA" />
      {refreshError}
      {!spec && <p className="sa-intro">כותבים רעיון במילים פשוטות. הסוכן מחזיר אפיון ראשון ושאלות, ואתם עוברים עליהם ושולחים ללקוח רק מה שאישרתם.</p>}
      <div role="status">{spec?.run && <p className="sa-info"><b>⏳ הסוכן מנתח את הרעיון.</b> זה יכול לקחת כמה דקות. אפשר לצאת ולחזור, והתוצאות יופיעו כאן לבד.</p>}</div>
      {spec?.runError && !spec.run && <p className="err-msg" role="alert">{spec.runError}</p>}
      {!data.aiEnabled && <p className="sa-note">שירות ה-AI לא הוגדר בשרת. אפשר לשמור את הרעיון ולנתח אותו בהמשך.</p>}
      <IdeaForm spec={spec} aiEnabled={data.aiEnabled} drafts={drafts} call={call} act={act} isBusy={isBusy} />
    </div>
  );

  const ctx: SpecPageContext = {
    spec, latest, aiEnabled: data.aiEnabled, mailEnabled: data.mailEnabled, base, stamp, drafts, locked: spec.stage === 'APPROVED',
    call, reload, act, isBusy, confirm: setConfirmation, notify, goTab, setPreview, needClient,
    askAgent: q => { setComposer(c => composeAbout(c, q)); setChatOpen(true); },
    leadToClient: () => { setPreview(false); setTab('client'); setNeedClient(true); },
  };
  return (
    <SpecContext.Provider value={ctx}>
      <div className="sa-page">
        {preview ? <><ClientPreview />{actionError && <p className="err-msg" role="alert">{actionError}</p>}</> : (
          <>
            <div className="sa-cols">
              <div className="sa-main">
                {head(<button type="button" className="btn sm gh sa-end sa-narrow" onClick={() => setChatOpen(true)}>💬 צ'אט עם הסוכן</button>)}
                {refreshError}
                <Workspace tab={tab} />
              </div>
              <ChatPanel open={chatOpen} onClose={closeChat} composer={composer} setComposer={setComposer} />
            </div>
            <BottomBar error={actionError} onDismiss={() => setActionError('')} />
          </>
        )}
        {confirmation && (
          <Modal title={confirmation.title} onClose={() => setConfirmation(null)}>
            <p>{confirmation.text}</p>
            <div className="btns start">
              <button type="button" className="btn sm" autoFocus onClick={() => { setConfirmation(null); confirmation.run(); }}>{confirmation.ok}</button>
              <button type="button" className="btn sm gh" onClick={() => setConfirmation(null)}>ביטול</button>
            </div>
          </Modal>
        )}
      </div>
    </SpecContext.Provider>
  );
}

/** השלבים, ההודעות והלשוניות */
function Workspace({ tab }: { tab: Tab }) {
  const { spec, goTab, drafts, call, act, isBusy, aiEnabled, locked } = useSpecPage();
  const { back, analyzeAgain } = useStageActions();
  const waiting = spec.requests.filter(r => r.status === 'WAITING' || r.status === 'NEEDS_INFO').length;
  const tabs: [Tab, string][] = [
    ['questions', `שאלות (${spec.questions.length})`], ['spec', 'האפיון'], ['requests', `בקשות מהלקוח${waiting ? ` (${waiting})` : ''}`], ['idea', 'רעיון והנחיות'], ['client', 'הלקוח'],
  ];
  const onKey = (e: KeyboardEvent) => {
    const step = { ArrowLeft: 1, ArrowRight: -1 }[e.key]; // מימין לשמאל
    if (!step) return;
    e.preventDefault();
    const next = tabs[(tabs.findIndex(t => t[0] === tab) + step + tabs.length) % tabs.length][0];
    goTab(next);
    document.getElementById(`sa-tab-${next}`)?.focus();
  };
  return (
    <>
      <Steps stage={spec.stage} onIdea={() => goTab('idea')} onReview={spec.stage === 'REVIEW' ? () => goTab('questions') : isBusy('stage') ? noop : back} />
      <div role="status">
        {spec.run && <p className="sa-info"><b>{spec.run.kind === 'ANALYZE' ? '⏳ הסוכן מנתח את הרעיון.' : '⏳ הסוכן משלב באפיון את התשובות והבקשות שאושרו.'}</b> זה יכול לקחת כמה דקות.</p>}
        {locked && <p className="sa-info"><b>האפיון אושר ונעול.</b> כדי לשנות אותו לוחצים למעלה על "בדיקה ועריכה".</p>}
        {spec.ideaChanged && !spec.run && !locked && <p className="sa-note">הרעיון השתנה אחרי הניתוח, והאפיון שייך לנוסח הקודם. צריך לנתח מחדש לפני האישור.</p>}
      </div>
      {spec.runError && !spec.run && (
        <div className="err-msg sa-row" role="alert">
          <span>{spec.runError}</span>
          {!spec.pendingWork && !spec.ideaChanged && spec.stage === 'REVIEW' && aiEnabled && <button type="button" className="btn sm gh sa-end" onClick={analyzeAgain}>ניתוח מחדש</button>}
        </div>
      )}
      <div className="sa-tabs" role="tablist" aria-label="חלקי האפיון" onKeyDown={onKey}>
        {tabs.map(([id, label]) => (
          <button key={id} id={`sa-tab-${id}`} type="button" role="tab" aria-selected={tab === id} aria-controls="sa-panel" tabIndex={tab === id ? 0 : -1} onClick={() => goTab(id)}>{label}</button>
        ))}
      </div>
      <div id="sa-panel" role="tabpanel" aria-labelledby={`sa-tab-${tab}`}>
        {tab === 'questions' && <QuestionsTab />}
        {tab === 'spec' && <SpecTab />}
        {tab === 'requests' && <RequestsTab />}
        {tab === 'idea' && <IdeaForm spec={spec} aiEnabled={aiEnabled} drafts={drafts} call={call} act={act} isBusy={isBusy} onAnalyzeAgain={analyzeAgain} />}
        {tab === 'client' && <ClientTab />}
      </div>
    </>
  );
}
