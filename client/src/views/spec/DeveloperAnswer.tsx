import { AnswerField } from '../../clientArea/AnswerField';
import { useSpecPage } from './context';
import { isLocal, useDraft } from './drafts';
import SaveState from './SaveState';
import type { Answer, Question } from './types';

const token = (q: Question | undefined) => JSON.stringify(q?.answer ?? null);
export const answerKey = (questionId: string) => `a:${questionId}`;

/** תשובה של המפתח, נשמרת לבד. הסוכן מקבל אותה רק אחרי "שליחה לסוכן" */
export default function DeveloperAnswer({ question: q, labelledBy }: { question: Question; labelledBy: string }) {
  const { drafts, call, locked } = useSpecPage();
  const key = answerKey(q.id);
  const draft = useDraft<Answer>(drafts, key);
  const local = draft && isLocal(draft, token(q)) ? draft : undefined;
  const save = async (a: Answer) => token((await call(`/questions/${q.id}/answer`, { method: 'PUT', body: a })).questions.find(x => x.id === q.id));
  return (
    <div className="sa-answer">
      <AnswerField question={q} value={local ? local.value : q.answer} disabled={locked} labelledBy={labelledBy}
        onChange={a => drafts.edit(key, a, token(q), save)} />
      <SaveState draft={local} drafts={drafts} id={key} />
    </div>
  );
}
