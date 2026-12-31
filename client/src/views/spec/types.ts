// הטיפוסים של סוכן האפיון בצד המפתח, לפי docs/spec-agent/contract.md
import type { Answer, QuestionType, SpecFile } from '../../clientArea/types';
export type { Answer, QuestionType, SpecFile };

export type Stage = 'IDEA' | 'REVIEW' | 'CLIENT' | 'APPROVED';
export type Audience = 'CLIENT' | 'DEVELOPER';

export interface Section { id: string; title: string; body: string; revision: number; updatedByAgent: boolean }
export interface Question {
  id: string; topic: string; text: string; hint: string; audience: Audience; required: boolean;
  type: QuestionType; options: string[]; allowOther: boolean; isNew: boolean; requestId: string | null;
  sent: boolean; answered: boolean; submitted: boolean; integrated: boolean;
  /** שאלת המשך שהסוכן שלח ישירות ללקוח */
  followUp: boolean;
  /** הסוכן דילג על השאלה לפי תשובה אחרת, וזו הסיבה */
  skipNote: string | null;
  answer: Answer | null; answerText: string | null; askedText: string | null; files: (SpecFile & { agentUnread: boolean })[];
}
/** direct: שאלות ההמשך של הנושא עוברות ישירות ללקוח. working: הסוכן מכין אותן עכשיו */
export interface Topic { topic: string; direct: boolean; working: boolean }
export interface ClientRequest {
  id: string; clientName: string; text: string; finalText: string | null;
  status: 'WAITING' | 'ACCEPTED' | 'NEEDS_INFO' | 'INTEGRATED' | 'REJECTED'; note: string | null; questionId: string | null; createdAt: string;
}
export interface Client { id: string; name: string; email: string; active: boolean; invitedAt: string | null; lastLoginAt: string | null }
export interface Spec {
  projectId: string; projectName: string; idea: string; ideaChanged: boolean; guidance: string;
  stage: Stage; run: { kind: 'ANALYZE' | 'UPDATE' } | null; runError: string | null; pendingWork: boolean;
  revision: number; blockers: string[]; shareStatus: boolean;
  conclusions: string[]; sections: Section[]; questions: Question[]; topics: Topic[]; requests: ClientRequest[];
  clients: Client[]; sharedFiles: SpecFile[];
  analyzedAt: string | null; approvedAt: string | null; approvedByName: string | null; createdByName: string | null; updatedAt: string;
}
export interface SpecState { aiEnabled: boolean; mailEnabled: boolean; spec: Spec | null }
export interface Version { id: string; number: number; reason: string; approved: boolean; createdByName: string | null; createdAt: string }
export interface VersionContent extends Version { content: { conclusions: string[]; sections: { title: string; body: string }[] } }
export interface Mail { id: string; to: string; subject: string; body: string; status: 'SAVED' | 'SENT' | 'FAILED'; error: string | null; createdAt: string }
export interface Message {
  id: string; role: 'DEVELOPER' | 'AGENT'; authorName: string | null; text: string; failed: boolean; createdAt: string;
  proposal: { status: 'PENDING' | 'APPLIED' | 'DISMISSED'; items: { title: string; before: string | null; after: string | null }[] } | null;
}
export interface ChatState { running: boolean; messages: Message[] }

export type Tab = 'questions' | 'spec' | 'requests' | 'idea' | 'client';

export const IDEA_MAX = 20_000;
export const GUIDANCE_MAX = 5_000;

export const TYPE_NAME: Record<QuestionType, string> = { TEXT: 'טקסט חופשי', SINGLE: 'בחירה אחת', MULTI: 'בחירה מרובה', YESNO: 'כן / לא', NUMBER: 'מספר', DATE: 'תאריך' };

export const hasOptions = (t: QuestionType) => t === 'SINGLE' || t === 'MULTI';
/** שאלות שמוכנות ללקוח ועוד לא נשלחו */
export const unsentQuestions = (s: Spec) => s.questions.filter(q => q.audience === 'CLIENT' && !q.sent && !q.submitted && q.skipNote === null);
/** שאלות שנמצאות עכשיו אצל הלקוח */
export const openAtClient = (s: Spec) => s.questions.filter(q => q.audience === 'CLIENT' && q.sent && !q.submitted);
/** תשובות של המפתח שעוד לא נשלחו לסוכן */
export const readyAnswers = (s: Spec) => s.questions.filter(q => q.audience === 'DEVELOPER' && q.answered && !q.submitted);

export const count = (n: number, one: string, many: string) => (n === 1 ? one : `${n.toLocaleString('he-IL')} ${many}`);
export const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' });
