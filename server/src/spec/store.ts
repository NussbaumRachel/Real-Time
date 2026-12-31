import type { Server as IOServer } from 'socket.io';
import { DB, newId, Row } from '../db';
import { HttpError } from '../errors';
import type { AgentContext, QuestionDraft } from '../services/aiSpec';
import { Answer, answerText, hasContent } from './answers';

export type Audit = (actor: string, entity: string, entityId: string, action: string, before?: unknown, after?: unknown) => void;
export const MAX_QUESTIONS = 100;
export const MAX_SECTIONS = 60;
export const now = () => new Date().toISOString();
export const clientActor = (clientId: string) => `client:${clientId}`;

const SPEC_SELECT = `SELECT s.*, p.name project_name, p.spec project_spec, c.name creator_name, a.name approver_name FROM project_specs s
  JOIN projects p ON p.id=s.project_id LEFT JOIN employees c ON c.id=s.created_by_id LEFT JOIN employees a ON a.id=s.approved_by_id`;

export const draftOfRow = (q: Row): QuestionDraft => ({
  topic: q.topic, text: q.text, hint: q.hint, audience: q.audience, required: !!q.required, type: q.type,
  options: JSON.parse(q.options) as string[], allowOther: !!q.allow_other,
});
/**
 * התשובה של מי שהשאלה מופנית אליו כרגע. שאלה שעברה מהלקוח למפתח (או להפך) לפני הגשה
 * שומרת את הטיוטה של הצד הקודם, אבל לא מציגה אותה לצד השני.
 */
export const answerOf = (q: Row): Answer | null =>
  q.answer && (q.audience === 'CLIENT') === String(q.answered_by).startsWith('client:') ? JSON.parse(q.answer) as Answer : null;
export const isAnswered = (q: Row, files: Row[]) => {
  const a = answerOf(q);
  return (!!a && hasContent(a)) || (q.audience === 'CLIENT' && files.length > 0);
};
export const fileOut = (f: Row) => ({ id: f.id, kind: f.kind, name: f.name, size: f.size ?? null, url: f.url ?? null });

/** קריאה ופעולות בסיס על אפיון. הפונקציות לא פותחות טרנזקציה: זה תפקיד הקורא. */
export function createStore(db: DB, io: () => IOServer | undefined, audit: Audit) {
  const byProject = (projectId: string) => db.get(`${SPEC_SELECT} WHERE s.project_id=?`, [projectId]);
  const byId = (id: string) => db.get(`${SPEC_SELECT} WHERE s.id=?`, [id])!;
  const questions = (specId: string) => db.all('SELECT * FROM spec_questions WHERE spec_id=? AND deleted_at IS NULL ORDER BY position, rowid', [specId]);
  const sections = (specId: string) => db.all('SELECT * FROM spec_sections WHERE spec_id=? AND deleted_at IS NULL ORDER BY position, rowid', [specId]);
  const requests = (specId: string) =>
    db.all('SELECT r.*, c.name client_name FROM spec_requests r JOIN spec_clients c ON c.id=r.client_id WHERE r.spec_id=? ORDER BY r.created_at, r.rowid', [specId]);
  /** הקבצים שצורפו לתשובות, לפי שאלה */
  const answerFiles = (specId: string) => {
    const map = new Map<string, Row[]>();
    for (const f of db.all('SELECT * FROM spec_files WHERE spec_id=? AND question_id IS NOT NULL ORDER BY created_at, rowid', [specId]))
      map.set(f.question_id, [...(map.get(f.question_id) ?? []), f]);
    return (questionId: string) => map.get(questionId) ?? [];
  };
  const filesOf = (questionId: string) => db.all('SELECT * FROM spec_files WHERE question_id=? ORDER BY created_at, rowid', [questionId]);
  const sharedFiles = (specId: string) => db.all('SELECT * FROM spec_files WHERE spec_id=? AND employee_id IS NOT NULL ORDER BY created_at, rowid', [specId]);

  /** ההגדרה והמצב של נושא. נושא בלי שורה מקבל את ברירת המחדל. */
  const topicOf = (specId: string, topic: string): Row =>
    db.get('SELECT * FROM spec_topics WHERE spec_id=? AND topic=?', [specId, topic]) ?? { spec_id: specId, topic, direct: 1, run_id: null, runs: 0, asked_hash: null };
  const setDirect = (specId: string, topic: string, direct: boolean) =>
    db.run('INSERT INTO spec_topics(spec_id,topic,direct) VALUES(?,?,?) ON CONFLICT(spec_id,topic) DO UPDATE SET direct=excluded.direct', [specId, topic, direct ? 1 : 0]);

  /** עבודה שהסוכן עוד לא שילב: תשובות שהוגשו ובקשות שאושרו */
  const pending = (specId: string) => ({
    answers: questions(specId).filter(q => q.submitted_at && !q.integrated_at),
    requests: db.all(`SELECT * FROM spec_requests WHERE spec_id=? AND status='ACCEPTED' ORDER BY created_at, rowid`, [specId]),
  });
  const hasPending = (specId: string) => { const p = pending(specId); return p.answers.length + p.requests.length > 0; };

  const blockers = (s: Row): string[] => {
    const qs = questions(s.id), rs = requests(s.id), open = qs.filter(q => !q.submitted_at && q.skip_note === null);
    return [
      s.run_id && 'הסוכן עדיין עובד.',
      hasPending(s.id) && 'יש תשובות או בקשות שעוד לא שולבו באפיון.',
      s.idea_changed && 'הרעיון השתנה אחרי הניתוח. צריך לנתח שוב.',
      rs.some(r => r.status === 'WAITING') && 'יש בקשה מהלקוח שמחכה להחלטה.',
      rs.some(r => r.status === 'NEEDS_INFO') && 'יש בקשה מהלקוח שחסר בה מידע.',
      open.some(q => q.audience === 'CLIENT') && 'יש שאלות ללקוח שעוד לא נענו.',
      open.some(q => q.audience === 'DEVELOPER' && q.required) && 'יש שאלות חובה שמחכות לתשובה שלך.',
    ].filter((x): x is string => typeof x === 'string');
  };

  const specOut = (s: Row) => {
    const qs = questions(s.id), files = answerFiles(s.id);
    return {
      projectId: s.project_id, projectName: s.project_name, idea: s.idea, ideaChanged: !!s.idea_changed, guidance: s.guidance, stage: s.stage,
      run: s.run_id ? { kind: s.run_kind } : null, runError: s.run_error ?? null, pendingWork: hasPending(s.id),
      revision: s.revision, blockers: blockers(s), shareStatus: !!s.share_status,
      conclusions: JSON.parse(s.conclusions) as string[],
      sections: sections(s.id).map(x => ({ id: x.id, title: x.title, body: x.body, revision: x.revision, updatedByAgent: !!x.updated_by_agent })),
      questions: qs.map(q => {
        const submitted = !!q.submitted_at, visible = submitted || q.audience === 'DEVELOPER';
        const answer = visible ? answerOf(q) : null;
        return {
          id: q.id, ...draftOfRow(q), isNew: !!q.is_new, requestId: q.request_id ?? null, sent: !!q.sent_at, answered: isAnswered(q, files(q.id)),
          submitted, integrated: !!q.integrated_at, followUp: !!q.follow_up, skipNote: q.skip_note ?? null, answer,
          answerText: submitted ? q.answer_text ?? null : answerText(draftOfRow(q), answer, false), askedText: q.asked_text ?? null,
          files: submitted ? files(q.id).map(f => ({ ...fileOut(f), agentUnread: !!f.agent_unread })) : [],
        };
      }),
      topics: [...new Set(qs.map(q => q.topic as string))].map(topic => {
        const t = topicOf(s.id, topic);
        return { topic, direct: !!t.direct, working: s.stage === 'CLIENT' && !!t.run_id };
      }),
      requests: requests(s.id).map(r => ({
        id: r.id, clientName: r.client_name, text: r.text, finalText: r.final_text ?? null, status: r.status, note: r.note ?? null,
        questionId: qs.filter(q => q.request_id === r.id).sort((a, b) => (a.created_at < b.created_at ? -1 : 1)).at(-1)?.id ?? null, createdAt: r.created_at,
      })),
      clients: db.all('SELECT * FROM spec_clients WHERE spec_id=? ORDER BY created_at, rowid', [s.id]).map(c => ({
        id: c.id, name: c.name, email: c.email, active: !!c.active, invitedAt: c.invited_at ?? null, lastLoginAt: c.last_login_at ?? null,
      })),
      sharedFiles: sharedFiles(s.id).map(fileOut),
      analyzedAt: s.analyzed_at ?? null, approvedAt: s.approved_at ?? null, approvedByName: s.approver_name ?? null,
      createdByName: s.creator_name ?? null, updatedAt: s.updated_at,
    };
  };

  /** מה שהסוכן מקבל. טיוטות של תשובות לא נכללות. */
  const agentContext = (s: Row, qs = questions(s.id)): AgentContext => ({
    projectName: s.project_name, existingSpec: s.project_spec, idea: s.idea, guidance: s.guidance, conclusions: JSON.parse(s.conclusions) as string[],
    sections: sections(s.id).map(x => ({ id: x.id, title: x.title, body: x.body })),
    questions: qs.map(q => ({
      id: q.id, ...draftOfRow(q), submitted: !!q.submitted_at, sent: !!q.sent_at, answerText: q.answer_text ?? null, askedText: q.asked_text ?? null,
    })),
    requests: requests(s.id).map(r => ({ text: r.final_text ?? r.text, status: r.status })),
  });

  const touch = (specId: string) => db.run('UPDATE project_specs SET updated_at=? WHERE id=?', [now(), specId]);
  /** שינוי של מסקנות, סעיפים או שאלות */
  const bump = (specId: string) => db.run('UPDATE project_specs SET revision=revision+1, updated_at=? WHERE id=?', [now(), specId]);
  /**
   * אחרי עריכה: בלי שאלה פתוחה אצל הלקוח חוזרים לשלב הבדיקה, אחרת שני הצדדים נתקעים.
   * מחוץ לשלב הלקוח אין שאלה "שנשלחה" ועוד לא נענתה, למשל שאלה שנמחקה ושוחזרה.
   */
  const settleStage = (specId: string) => {
    db.run(`UPDATE project_specs SET stage='REVIEW' WHERE id=? AND stage='CLIENT' AND NOT EXISTS(SELECT 1 FROM spec_questions
            WHERE spec_id=project_specs.id AND audience='CLIENT' AND sent_at IS NOT NULL AND submitted_at IS NULL AND deleted_at IS NULL)`, [specId]);
    db.run(`UPDATE spec_questions SET sent_at=NULL WHERE spec_id=? AND submitted_at IS NULL AND (SELECT stage FROM project_specs WHERE id=?)<>'CLIENT'`, [specId, specId]);
    if (byId(specId).stage !== 'CLIENT') dropFollowUps(specId);
  };
  /** השאלות כבר לא אצל הלקוח: שאלות המשך שבהכנה נזרקות, והתשובות ייקראו שוב אחרי השליחה הבאה */
  const dropFollowUps = (specId: string) => db.run('UPDATE spec_topics SET run_id=NULL, asked_hash=NULL WHERE spec_id=?', [specId]);
  const changed = (projectId: string) => io()?.to('all').emit('project:spec', { projectId });
  const notice = (s: Row, message: string) => io()?.to(`user:${s.created_by_id}`).emit('spec:notice', { projectId: s.project_id, message });

  const saveVersion = (s: Row, reason: string, approved: boolean, employeeId: string | null) => {
    const content = { conclusions: JSON.parse(s.conclusions) as string[], sections: sections(s.id).map(x => ({ title: x.title, body: x.body })) };
    db.run('INSERT INTO spec_versions(id,spec_id,number,reason,approved,content,created_by_id,created_at) VALUES(?,?,(SELECT COALESCE(MAX(number),0)+1 FROM spec_versions WHERE spec_id=?),?,?,?,?,?)',
      [newId(), s.id, s.id, reason, approved ? 1 : 0, JSON.stringify(content), employeeId, now()]);
  };

  /** מגיש תשובות: הנוסח שנשאל והתשובה קופאים, ובקשה שחיכתה לתשובה חוזרת לעבודה */
  const submit = (specId: string, list: Row[], actor: string) => {
    const at = now();
    for (const q of list) {
      db.run('UPDATE spec_questions SET submitted_at=?, asked_text=?, answer_text=?, is_new=0, updated_at=? WHERE id=?',
        [at, q.text, answerText(draftOfRow(q), answerOf(q), q.audience === 'CLIENT' && filesOf(q.id).length > 0), at, q.id]);
      if (q.request_id) db.run(`UPDATE spec_requests SET status='ACCEPTED' WHERE id=? AND status='NEEDS_INFO'`, [q.request_id]);
    }
    bump(specId);
    audit(actor, 'project_spec', specId, 'submit_answers', undefined, { questionIds: list.map(q => q.id) });
  };

  const assertEditable = (s: Row) => {
    if (s.stage === 'APPROVED') throw new HttpError(409, 'האפיון אושר. חזרו לשלב העריכה כדי לשנות אותו.');
  };

  return {
    db, audit, byProject, byId, questions, sections, requests, answerFiles, filesOf, sharedFiles, topicOf, setDirect, pending, hasPending, blockers, specOut, agentContext,
    touch, bump, settleStage, dropFollowUps, changed, notice, saveVersion, submit, assertEditable,
  };
}
export type Store = ReturnType<typeof createStore>;
