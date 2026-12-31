// הטיפוסים של אזור הלקוח, לפי docs/spec-agent/contract.md. משותף גם למסך המפתח.
export type QuestionType = 'TEXT' | 'SINGLE' | 'MULTI' | 'YESNO' | 'NUMBER' | 'DATE';

export interface Answer { value: string | string[] | null; other: string | null; note: string; unsure: boolean }

export interface SpecFile { id: string; kind: 'FILE' | 'LINK'; name: string; size: number | null; url: string | null }

export interface ClientQuestion {
  id: string;
  /** משתנה כשהמפתח משנה את השאלה. נשלח בהגשה, כדי שלא תוגש תשובה לנוסח שהלקוח לא ראה. */
  stamp: string;
  topic: string; text: string; hint: string; required: boolean; type: QuestionType;
  options: string[]; allowOther: boolean; answer: Answer | null; answered: boolean; files: SpecFile[];
}

export type ClientRequestStatus = 'RECEIVED' | 'IN_PROGRESS' | 'INTEGRATED' | 'REJECTED';
export interface ClientProjectRequest { id: string; text: string; finalText: string | null; status: ClientRequestStatus; createdAt: string }

export interface ClientProject {
  projectName: string; clientName: string;
  statusText: string | null;
  questions: ClientQuestion[];
  submittedCount: number;
  /** נושאים שבסיום שלהם הסוכן קורא את התשובות ואולי מוסיף שאלות */
  liveTopics: string[];
  /** נושאים שהסוכן מכין להם שאלות ברגע זה */
  thinking: string[];
  requests: ClientProjectRequest[];
  files: SpecFile[];
}
