import { ClientQuestions } from '../../clientArea/ClientQuestions';
import type { ClientProject } from '../../clientArea/types';
import { useSpecPage } from './context';
import { useStageActions } from './stageActions';
import { unsentQuestions } from './types';

const nothing = () => {};

/** השאלות שעוד לא נשלחו, בדיוק באותם רכיבים שהלקוח רואה */
export default function ClientPreview() {
  const { spec, setPreview, isBusy } = useSpecPage();
  const { send } = useStageActions();
  const project: ClientProject = {
    projectName: spec.projectName, clientName: spec.clients.find(c => c.active)?.name ?? '', statusText: null, submittedCount: 0, liveTopics: [], thinking: [], requests: [], files: [],
    questions: unsentQuestions(spec).map(q => ({
      id: q.id, stamp: '', topic: q.topic, text: q.text, hint: q.hint, required: q.required, type: q.type, options: q.options, allowOther: q.allowOther, answer: null, answered: false, files: [],
    })),
  };
  return (
    <div className="sa-preview">
      <div className="sa-note sa-row">
        <span><b>תצוגה מקדימה.</b> כך הלקוח יראה את השאלות. אי אפשר לענות כאן.</span>
        <span className="sa-row sa-end">
          <button type="button" className="btn sm gh" onClick={() => setPreview(false)} autoFocus>חזרה לעריכה</button>
          {project.questions.length > 0 && !spec.run && <button type="button" className="btn sm" onClick={send} disabled={isBusy('stage')}>שליחה ללקוח</button>}
        </span>
      </div>
      {project.questions.length ? <ClientQuestions project={project} preview onChange={nothing} /> : <p className="muted">אין כרגע שאלות שמחכות לשליחה.</p>}
    </div>
  );
}
