import { useCallback } from 'react';
import { api } from '../../api';
import { useLoad, useSocketEvent } from '../../util';
import { count, openAtClient, Spec, SpecState, Stage, unsentQuestions } from './types';

const STAGE: Record<Stage, { text: string; pill: string }> = {
  IDEA: { text: 'הרעיון נשמר', pill: 'pm' }, REVIEW: { text: 'בבדיקה ועריכה', pill: 'pb' }, CLIENT: { text: 'אצל הלקוח', pill: 'pb' }, APPROVED: { text: 'אפיון מאושר', pill: 'pg' },
};

function summary(s: Spec) {
  if (s.run) return 'הסוכן עובד עכשיו.';
  if (s.runError) return 'הפעולה האחרונה של הסוכן לא הצליחה.';
  if (s.stage === 'APPROVED') return 'האפיון אושר.';
  const open = openAtClient(s), ready = unsentQuestions(s).length;
  if (open.length) return `ממתינים ללקוח: ${open.filter(q => q.answered).length} מתוך ${open.length} נענו.`;
  return ready ? `${count(ready, 'שאלה אחת מוכנה', 'שאלות מוכנות')} ללקוח.` : '';
}

/** מצב קצר בכרטיס הפרויקט, וכניסה לדף המלא */
export default function SpecAgentCard({ projectId, onOpen }: { projectId: string; onOpen: () => void }) {
  const { data, error, reload } = useLoad<SpecState>(() => api(`/projects/${projectId}/spec-agent`), [projectId]);
  useSocketEvent('project:spec', useCallback((p: { projectId: string }) => { if (p.projectId === projectId) reload(); }, [projectId, reload]));
  const spec = data?.spec;
  return (
    <section className="proj-sec">
      <h4>🧭 סוכן האפיון {spec && <span className={'pill ' + STAGE[spec.stage].pill}>{STAGE[spec.stage].text}</span>}</h4>
      {error && <p className="err-msg" role="alert">{error}</p>}
      {data && <p className="muted">{spec ? summary(spec) : 'מרעיון כתוב לאפיון מאושר, עם שאלות שהלקוח עונה עליהן.'}</p>}
      <button type="button" className="btn sm mt-s" onClick={onOpen}>{data && !spec ? 'להתחיל אפיון' : 'פתיחת סוכן האפיון'}</button>
    </section>
  );
}
