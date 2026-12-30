import { z } from 'zod';
import { HttpError } from '../errors';
import type { QuestionType } from '../services/aiSpec';

export interface Answer { value: string | string[] | null; other: string | null; note: string; unsure: boolean }
export interface AnswerShape { type: QuestionType; options: string[]; allowOther: boolean }

const answerBody = z.object({
  value: z.union([z.string(), z.array(z.string())], 'התשובה לא תקינה').nullable(), // בלי ברירת מחדל: בקשה שבורה לא מוחקת טיוטה
  other: z.string().max(1000, 'התשובה "אחר" ארוכה מדי (עד 1,000 תווים)').nullable().default(null),
  note: z.string().max(2000, 'ההערה ארוכה מדי (עד 2,000 תווים)').default(''),
  unsure: z.boolean().default(false),
});
const bad = (message: string): never => { throw new HttpError(400, message); };

function isRealDate(v: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function cleanValue(q: AnswerShape, value: Answer['value']): Answer['value'] {
  if (q.type === 'MULTI') {
    if (value === null) return [];
    if (!Array.isArray(value)) return bad('בשאלה הזו אפשר לבחור כמה אפשרויות מהרשימה.');
    if (new Set(value).size !== value.length || value.some(v => !q.options.includes(v))) return bad('אחת האפשרויות שנבחרו לא נמצאת ברשימה. רעננו ונסו שוב.');
    return q.options.filter(o => value.includes(o));
  }
  if (Array.isArray(value)) return bad('בשאלה הזו אפשר לתת תשובה אחת בלבד.');
  if (value === null || !value.trim()) return null;
  switch (q.type) {
    // הטקסט נשמר כמו שהוקלד: שמירה אוטומטית באמצע מילה לא אמורה למחוק רווח
    case 'TEXT': return value.length > 10_000 ? bad('התשובה ארוכה מדי (עד 10,000 תווים)') : value;
    case 'SINGLE': return q.options.includes(value) ? value : bad('האפשרות שנבחרה לא נמצאת ברשימה. רעננו ונסו שוב.');
    case 'YESNO': return value === 'כן' || value === 'לא' ? value : bad('אפשר לענות כן או לא.');
    case 'NUMBER': { const n = value.trim(); return n.length <= 20 && /^-?\d+(\.\d+)?$/.test(n) ? n : bad('יש לכתוב מספר, למשל 12 או 3.5'); }
    case 'DATE': return isRealDate(value) ? value : bad('התאריך לא תקין.');
  }
}

export const hasContent = (a: Answer) => a.unsure || !!a.other || (Array.isArray(a.value) ? a.value.length > 0 : a.value !== null);

/** בודק תשובה מול סוג השאלה. תשובה ריקה לגמרי היא null, כלומר ניקוי הטיוטה. */
export function parseAnswer(q: AnswerShape, raw: unknown): Answer | null {
  const b = answerBody.parse(raw ?? {});
  const a: Answer = { value: cleanValue(q, b.value), other: b.other?.trim() ? b.other : null, note: b.note.trim() ? b.note : '', unsure: b.unsure };
  if (a.other && !q.allowOther) bad('בשאלה הזו אי אפשר לכתוב תשובה אחרת.');
  if (a.other && q.type === 'SINGLE' && a.value !== null) bad('אפשר לבחור אפשרות אחת, או לכתוב תשובה אחרת.');
  if (a.note && q.type === 'TEXT') bad('בשאלה הזו כותבים הכול בתשובה עצמה.');
  return hasContent(a) || a.note ? a : null;
}

export function answerFits(q: AnswerShape, a: Answer): boolean {
  try { return !!parseAnswer(q, a); } catch { return false; }
}

/** התשובה כטקסט קריא. null כשאין שום תשובה. */
export function answerText(q: AnswerShape, a: Answer | null, hasFile: boolean): string | null {
  const parts: string[] = [];
  if (Array.isArray(a?.value)) parts.push(...a.value);
  else if (a?.value) parts.push(q.type === 'DATE' ? a.value.split('-').reverse().join('.') : a.value.trim());
  if (a?.other) parts.push(`אחר: ${a.other.trim()}`);
  const main = parts.join(', ') || (hasFile ? 'צורף קובץ' : a?.unsure ? 'אין לי תשובה כרגע' : '');
  const note = a?.note.trim() ? `הערה: ${a.note.trim()}` : '';
  return [main, note].filter(Boolean).join('. ') || null;
}
