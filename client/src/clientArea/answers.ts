import type { Answer, ClientQuestion, QuestionType } from './types';

export type AnswerShape = Pick<ClientQuestion, 'type' | 'options' | 'allowOther'>;

export const EMPTY_ANSWER: Answer = { value: null, other: null, note: '', unsure: false };
export const YES_NO = ['כן', 'לא'];
export const isChoice = (type: QuestionType) => type === 'SINGLE' || type === 'MULTI' || type === 'YESNO';

/** מה שהוקלד כמספר, בצורה שהשרת מקבל. ריק אם עוד אין מספר שלם. */
export function cleanNumber(raw: string): string {
  const s = raw.trim().replace(/\.$/, '').replace(/^(-?)\./, '$10.');
  return /^-?\d+(\.\d+)?$/.test(s) && s.length <= 20 ? s : '';
}

/** תאריך אמיתי בטווח סביר. בזמן הקלדת שנה הדפדפן מחזיר לרגע שנים כמו 0002. */
export function cleanDate(raw: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || raw < '1900') return '';
  const d = new Date(raw + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(raw) ? raw : '';
}

/** התאמת תשובה לשאלה כפי שהיא עכשיו: מה שלא מתאים לסוג או לאפשרויות יורד */
export function fitAnswer(q: AnswerShape, a: Answer): Answer {
  const one = typeof a.value === 'string' ? a.value : null;
  const other = q.allowOther && (q.type === 'SINGLE' || q.type === 'MULTI') && a.other?.trim() ? a.other : null;
  let value: Answer['value'] = null;
  if (q.type === 'TEXT') value = one?.trim() ? one : null;
  else if (q.type === 'NUMBER') value = cleanNumber(one ?? '') || null;
  else if (q.type === 'DATE') value = cleanDate(one ?? '') || null;
  else if (q.type === 'YESNO') value = one && YES_NO.includes(one) ? one : null;
  else if (q.type === 'SINGLE') value = !other && one && q.options.includes(one) ? one : null;
  else {
    const picked = Array.isArray(a.value) ? a.value : one ? [one] : [];
    value = q.options.filter(o => picked.includes(o));
  }
  return { value, other, note: q.type === 'TEXT' ? '' : a.note, unsure: a.unsure };
}

export function hasAnswer(a: Answer | null, files: unknown[]): boolean {
  return files.length > 0 || (!!a && (a.unsure || !!a.other?.trim() || (Array.isArray(a.value) ? a.value.length > 0 : !!a.value?.trim())));
}

/** התשובה כטקסט לדף הסיכום, באותו נוסח שהשרת שומר */
export function answerText(q: AnswerShape, answer: Answer | null, files: unknown[]): string {
  const a = fitAnswer(q, answer ?? EMPTY_ANSWER);
  const parts = Array.isArray(a.value) ? [...a.value] : a.value ? [q.type === 'DATE' ? a.value.split('-').reverse().join('.') : a.value.trim()] : [];
  if (a.other) parts.push('אחר: ' + a.other.trim());
  const main = parts.join(', ') || (files.length ? 'צורף קובץ' : a.unsure ? 'אין לי תשובה כרגע' : '');
  return main && a.note.trim() ? `${main}. הערה: ${a.note.trim()}` : main;
}
