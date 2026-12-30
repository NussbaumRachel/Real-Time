import { newId, Row } from '../db';
import { HttpError } from '../errors';
import { ChatResult, cleanQuestion, ProposalOp, QuestionDraft } from '../services/aiSpec';
import { SplitError } from '../services/aiSplit';
import type { Content } from './content';
import { draftOfRow, now, Store } from './store';

interface Item { title: string; before: string | null; after: string | null }
/** base: מה שהיה בשאלה או בסעיף כשהשיחה התחילה. אם זה השתנה מאז, ההצעה כבר לא מתאימה. */
interface Proposal { ops: { op: ProposalOp; base: string | null }[]; items: Item[] }

const TYPE_NAMES: Record<QuestionDraft['type'], string> = {
  TEXT: 'טקסט חופשי', SINGLE: 'בחירה אחת', MULTI: 'בחירה מרובה', YESNO: 'כן או לא', NUMBER: 'מספר', DATE: 'תאריך',
};
/** שורות שמוצגות רק כשהן השתנו, כדי ששינוי של נושא או של "חובה" לא ייראה כאילו לא קרה כלום */
const extras = (q: QuestionDraft): Record<string, string> => ({
  topic: `נושא: ${q.topic}`, hint: `הסבר: ${q.hint || '(אין)'}`, audience: `מי עונה: ${q.audience === 'CLIENT' ? 'הלקוח' : 'המפתח'}`, required: q.required ? 'חובה' : 'לא חובה',
});
const questionText = (q: QuestionDraft, other?: QuestionDraft) => [
  q.text, TYPE_NAMES[q.type], ...q.options, ...(q.allowOther ? ['אחר'] : []),
  ...Object.entries(extras(q)).filter(([k, line]) => other && extras(other)[k] !== line).map(([, line]) => line),
].join('\n');
/** בשאלה חדשה מציגים הכול: מה שלא מוצג כאן היה נכנס בלי שהמפתח ראה */
const newQuestionText = (q: QuestionDraft) => {
  const x = extras(q);
  return [questionText(q), ...(q.hint ? [x.hint] : []), x.audience, x.required].join('\n');
};
const sectionText = (title: string, body: string) => (body ? `${title}\n${body}` : title);

const questionBase = (q: Row) => JSON.stringify([draftOfRow(q), !!q.submitted_at]);
const sectionBase = (x: Row) => JSON.stringify([x.title, x.body, x.revision]);
const invalid = () => new SplitError(502, 'לא הצלחנו לקרוא את ההצעה של הסוכן. נסו שוב.');

/** השאלות והסעיפים כפי שהיו כשהשיחה עם הסוכן התחילה */
export const chatSnapshot = (store: Store, specId: string) => ({
  questions: new Map(store.questions(specId).map(q => [q.id as string, q])), sections: new Map(store.sections(specId).map(x => [x.id as string, x])),
});
type Snapshot = ReturnType<typeof chatSnapshot>;

export function buildProposal(ops: ChatResult['proposal'], snap: Snapshot): Proposal | null {
  if (!ops.length) return null;
  const out: Proposal = { ops: [], items: [] };
  const add = (op: ProposalOp, base: string | null, item: Item) => { out.ops.push({ op, base }); out.items.push(item); };
  const clean = (q: QuestionDraft) => { const c = cleanQuestion(q); if (!c) throw invalid(); return c; };
  const sectionFields = (title: string, body: string) => {
    if (!title.trim() || title.trim().length > 200 || body.length > 50_000) throw invalid();
    return { title: title.trim(), body };
  };
  const known = (map: Map<string, Row>, id: string) => { const r = map.get(id); if (!r) throw invalid(); return r; };
  for (const op of ops) {
    switch (op.op) {
      case 'ADD_QUESTION': {
        const question = clean(op.question);
        add({ op: op.op, question }, null, { title: `שאלה חדשה בנושא "${question.topic}"`, before: null, after: newQuestionText(question) });
        break;
      }
      case 'UPDATE_QUESTION': {
        const q = known(snap.questions, op.questionId), old = draftOfRow(q), question = clean(op.question);
        add({ op: op.op, questionId: op.questionId, question }, questionBase(q), { title: 'שינוי בשאלה', before: questionText(old, question), after: questionText(question, old) });
        break;
      }
      case 'DELETE_QUESTION': {
        const q = known(snap.questions, op.questionId);
        add(op, questionBase(q), { title: 'מחיקת שאלה', before: questionText(draftOfRow(q)), after: null });
        break;
      }
      case 'ADD_SECTION': {
        const f = sectionFields(op.title, op.body);
        add({ op: op.op, ...f }, null, { title: `סעיף חדש: ${f.title}`, before: null, after: sectionText(f.title, f.body) });
        break;
      }
      case 'UPDATE_SECTION': {
        const x = known(snap.sections, op.sectionId), f = sectionFields(op.title, op.body);
        add({ op: op.op, sectionId: op.sectionId, ...f }, sectionBase(x), { title: `שינוי בסעיף "${x.title}"`, before: sectionText(x.title, x.body), after: sectionText(f.title, f.body) });
        break;
      }
      case 'DELETE_SECTION': {
        const x = known(snap.sections, op.sectionId);
        add(op, sectionBase(x), { title: `מחיקת הסעיף "${x.title}"`, before: sectionText(x.title, x.body), after: null });
        break;
      }
      default: throw invalid();
    }
  }
  return out;
}

/** מחיל את כל השינויים או אף אחד. חובה לקרוא מתוך טרנזקציה: חריגה מבטלת את מה שכבר הוחל. */
export function applyProposal(content: Content, specId: string, json: string) {
  const { ops } = JSON.parse(json) as Proposal;
  const stale = new HttpError(409, 'משהו מההצעה השתנה בינתיים, ולכן אי אפשר להחיל אותה. אפשר לבקש מהסוכן הצעה חדשה.');
  const rows = ops.map(({ op, base }): Row | null => {
    if (base === null) return null;
    const isQuestion = 'questionId' in op;
    const row = isQuestion ? content.questions(specId).find(q => q.id === op.questionId) : content.sections(specId).find(x => 'sectionId' in op && x.id === op.sectionId);
    if (!row || (isQuestion ? questionBase(row) : sectionBase(row)) !== base) throw stale;
    return row;
  });
  // מחיקות קודם, כדי שהגבול על מספר השאלות והסעיפים ייבדק מול המצב הסופי
  ops.forEach(({ op }, i) => {
    if (op.op === 'DELETE_QUESTION') content.deleteQuestion(rows[i]!);
    if (op.op === 'DELETE_SECTION') content.deleteSection(rows[i]!);
  });
  ops.forEach(({ op }, i) => {
    if (op.op === 'ADD_QUESTION') content.addQuestion(specId, op.question, { edited: true });
    if (op.op === 'UPDATE_QUESTION') content.updateQuestion(rows[i]!, op.question);
    if (op.op === 'ADD_SECTION') content.addSection(specId, op.title, op.body);
    if (op.op === 'UPDATE_SECTION') content.updateSection(rows[i]!, op.title, op.body);
  });
}

export const addMessage = (store: Store, specId: string, m: { role: 'DEVELOPER' | 'AGENT'; authorId?: string; text: string; failed?: boolean; proposal?: Proposal | null }) =>
  store.db.run('INSERT INTO spec_messages(id,spec_id,role,author_id,text,failed,proposal,proposal_status,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
    [newId(), specId, m.role, m.authorId ?? null, m.text, m.failed ? 1 : 0, m.proposal ? JSON.stringify(m.proposal) : null, m.proposal ? 'PENDING' : null, now()]);

export const chatOut = (store: Store, s: Row) => ({
  running: !!s.chat_run_id,
  messages: store.db.all('SELECT m.*, e.name author_name FROM spec_messages m LEFT JOIN employees e ON e.id=m.author_id WHERE m.spec_id=? ORDER BY m.created_at, m.rowid', [s.id]).map(m => ({
    id: m.id, role: m.role, authorName: m.author_name ?? null, text: m.text, failed: !!m.failed, createdAt: m.created_at,
    proposal: m.proposal ? { status: m.proposal_status, items: (JSON.parse(m.proposal) as Proposal).items } : null,
  })),
});
