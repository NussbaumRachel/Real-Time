import { newId, Row } from '../db';
import { HttpError } from '../errors';
import type { QuestionDraft } from '../services/aiSpec';
import { Answer, answerFits } from './answers';
import { draftOfRow, MAX_QUESTIONS, MAX_SECTIONS, now, Store } from './store';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * עריכת שאלות וסעיפים. משמש את המסך, את הסוכן ואת החלת ההצעות, ולכן הכללים נמצאים במקום אחד.
 * הפונקציות לא פותחות טרנזקציה ולא מעלות revision: זה תפקיד הקורא.
 */
export function createContent({ db, questions, sections, topicOf, setDirect }: Store) {
  const count = (table: 'spec_questions' | 'spec_sections', specId: string) =>
    db.get(`SELECT COUNT(*) n FROM ${table} WHERE spec_id=? AND deleted_at IS NULL`, [specId])!.n as number;
  const roomForQuestion = (specId: string) => {
    if (count('spec_questions', specId) >= MAX_QUESTIONS) throw new HttpError(409, `אפשר לשמור עד ${MAX_QUESTIONS} שאלות באפיון. מחקו שאלות שלא צריך ונסו שוב.`);
  };
  const roomForSection = (specId: string) => {
    if (count('spec_sections', specId) >= MAX_SECTIONS) throw new HttpError(409, `אפשר לשמור עד ${MAX_SECTIONS} סעיפים באפיון. מחקו סעיפים שלא צריך ונסו שוב.`);
  };
  const question = (specId: string, id: string, deleted = false): Row => {
    const q = db.get(`SELECT * FROM spec_questions WHERE id=? AND spec_id=? AND deleted_at IS ${deleted ? 'NOT NULL' : 'NULL'}`, [id, specId]);
    if (!q) throw new HttpError(404, 'השאלה לא נמצאה.');
    return q;
  };
  const section = (specId: string, id: string, deleted = false): Row => {
    const s = db.get(`SELECT * FROM spec_sections WHERE id=? AND spec_id=? AND deleted_at IS ${deleted ? 'NOT NULL' : 'NULL'}`, [id, specId]);
    if (!s) throw new HttpError(404, 'הסעיף לא נמצא.');
    return s;
  };

  /** ממקם שאלה אחרי השאלה האחרונה באותו נושא, או בסוף. גם שאלות מחוקות שומרות על מקומן, בשביל השחזור. */
  const placeInTopic = (specId: string, id: string, topic: string) => {
    const rows = db.all('SELECT id, topic, deleted_at FROM spec_questions WHERE spec_id=? AND id<>? ORDER BY position, rowid', [specId, id]);
    const last = rows.map(r => r.topic === topic && !r.deleted_at).lastIndexOf(true);
    const ids = rows.map(r => r.id as string);
    ids.splice(last < 0 ? ids.length : last + 1, 0, id);
    ids.forEach((x, i) => db.run('UPDATE spec_questions SET position=? WHERE id=? AND position<>?', [i, x, i]));
  };
  const addQuestion = (specId: string, d: QuestionDraft, from: { edited?: boolean; isNew?: boolean; requestId?: string; followUp?: boolean } = {}) => {
    roomForQuestion(specId);
    const id = newId(), at = now();
    db.run(`INSERT INTO spec_questions(id,spec_id,position,topic,text,hint,audience,required,type,options,allow_other,edited,is_new,request_id,follow_up,sent_at,created_at,updated_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, specId, -1, d.topic, d.text, d.hint, d.audience, d.required ? 1 : 0, d.type, JSON.stringify(d.options), d.allowOther ? 1 : 0,
        from.edited ? 1 : 0, from.isNew ? 1 : 0, from.requestId ?? null, from.followUp ? 1 : 0, from.followUp ? at : null, at, at]);
    placeInTopic(specId, id, d.topic);
    return id;
  };
  /** next הוא הערך המלא החדש. מחזיר false אם לא השתנה כלום. */
  const updateQuestion = (q: Row, next: QuestionDraft) => {
    const cur = draftOfRow(q);
    if (same(cur, { ...cur, ...next })) return false;
    const shapeChanged = cur.type !== next.type || cur.allowOther !== next.allowOther || !same(cur.options, next.options);
    if (q.submitted_at && (shapeChanged || cur.audience !== next.audience)) throw new HttpError(409, 'כבר ניתנה תשובה. אפשר להוסיף שאלה חדשה.');
    const keep = q.answer && (!shapeChanged || answerFits(next, JSON.parse(q.answer) as Answer));
    db.run(`UPDATE spec_questions SET topic=?, text=?, hint=?, audience=?, required=?, type=?, options=?, allow_other=?, answer=?, answered_by=?, sent_at=?,
            edited=1, is_new=0, skip_note=NULL, updated_at=? WHERE id=?`,
      [next.topic, next.text, next.hint, next.audience, next.required ? 1 : 0, next.type, JSON.stringify(next.options), next.allowOther ? 1 : 0,
        keep ? q.answer : null, keep ? q.answered_by : null, next.audience === 'DEVELOPER' ? null : q.sent_at, now(), q.id]);
    if (cur.topic !== next.topic) {
      // נושא חדש, למשל אחרי שינוי שם, ממשיך עם ההגדרה של הנושא הקודם ולא חוזר בשקט לברירת המחדל
      const known = questions(q.spec_id).some(x => x.id !== q.id && x.topic === next.topic);
      if (!known) setDirect(q.spec_id, next.topic, !!topicOf(q.spec_id, cur.topic).direct);
      placeInTopic(q.spec_id, q.id, next.topic);
    }
    return true;
  };
  /** המפתח רוצה לשאול בכל זאת שאלה שהסוכן דילג עליה. היא מחכה לשליחה הבאה. */
  const unskipQuestion = (q: Row) => {
    if (q.skip_note === null) return false;
    db.run('UPDATE spec_questions SET skip_note=NULL, edited=1, updated_at=? WHERE id=?', [now(), q.id]);
    return true;
  };
  const deleteQuestion = (q: Row) => {
    if (q.request_id && db.get(`SELECT 1 x FROM spec_requests WHERE id=? AND status='NEEDS_INFO'`, [q.request_id]))
      throw new HttpError(409, 'השאלה נחוצה לבקשה של הלקוח. אפשר לענות עליה, או לדחות את הבקשה.');
    db.run('UPDATE spec_questions SET deleted_at=? WHERE id=?', [now(), q.id]);
  };
  const restoreQuestion = (q: Row) => {
    roomForQuestion(q.spec_id);
    db.run('UPDATE spec_questions SET deleted_at=NULL WHERE id=?', [q.id]);
  };
  const moveQuestion = (q: Row, direction: 1 | -1) => {
    const list = questions(q.spec_id).filter(x => x.topic === q.topic);
    const other = list[list.findIndex(x => x.id === q.id) + direction];
    if (!other) return false;
    db.run('UPDATE spec_questions SET position=? WHERE id=?', [other.position, q.id]);
    db.run('UPDATE spec_questions SET position=? WHERE id=?', [q.position, other.id]);
    return true;
  };

  const addSection = (specId: string, title: string, body: string, byAgent = false) => {
    roomForSection(specId);
    const id = newId();
    db.run(`INSERT INTO spec_sections(id,spec_id,position,title,body,updated_by_agent,updated_at)
            VALUES(?,?,(SELECT COALESCE(MAX(position),-1)+1 FROM spec_sections WHERE spec_id=?),?,?,?,?)`, [id, specId, specId, title, body, byAgent ? 1 : 0, now()]);
    return id;
  };
  const updateSection = (x: Row, title: string, body: string, byAgent = false) => {
    if (x.title === title && x.body === body) return false;
    db.run('UPDATE spec_sections SET title=?, body=?, updated_by_agent=?, revision=revision+1, updated_at=? WHERE id=?', [title, body, byAgent ? 1 : 0, now(), x.id]);
    return true;
  };
  const deleteSection = (x: Row) => db.run('UPDATE spec_sections SET deleted_at=? WHERE id=?', [now(), x.id]);
  const restoreSection = (x: Row) => {
    roomForSection(x.spec_id);
    db.run('UPDATE spec_sections SET deleted_at=NULL WHERE id=?', [x.id]);
  };

  return {
    question, section, questions, sections, addQuestion, updateQuestion, unskipQuestion, deleteQuestion, restoreQuestion, moveQuestion,
    addSection, updateSection, deleteSection, restoreSection,
  };
}
export type Content = ReturnType<typeof createContent>;
