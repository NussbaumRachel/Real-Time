import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';

export interface SplitInput {
  projectName: string;
  spec: string;
  title: string;
  description: string | null;
}
export interface SubtaskSuggestion {
  title: string;
  description: string;
  priority: 1 | 2 | 3;
}
/** פונקציה שמציעה תתי־משימות. בבדיקות מחליפים אותה בגרסה מזויפת שלא פונה לרשת. */
export type Splitter = (input: SplitInput) => Promise<SubtaskSuggestion[]>;

export class SplitError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const SplitSchema = z.object({
  subtasks: z
    .array(
      z.object({
        title: z.string().describe('כותרת קצרה וברורה בעברית, עד 120 תווים'),
        description: z.string().describe('מה בדיוק צריך לעשות ואיך יודעים שזה גמור, בעברית'),
        priority: z.number().int().describe('1 = נמוכה, 2 = רגילה, 3 = גבוהה'),
      }),
    )
    .describe('תתי־המשימות לפי סדר הביצוע המומלץ'),
});

const INSTRUCTIONS = `אתה מנהל פרויקטים טכני בצוות פיתוח תוכנה. תפקידך לפרק משימה גדולה לתתי־משימות קטנות וברורות.

כללים:
- התבסס על אפיון הפרויקט שמופיע בהמשך. אל תמציא דרישות שאינן באפיון או במשימה.
- כל תת־משימה צריכה להיות יחידת עבודה שעובד אחד יכול לסיים בעצמו, בדרך כלל בין שעה ליום עבודה.
- כתוב כותרות קצרות שמתחילות בפועל (למשל "לבנות", "לבדוק", "להוסיף").
- בתיאור כתוב מה צריך לעשות ומתי זה נחשב גמור.
- סדר את תתי־המשימות לפי סדר הביצוע ההגיוני, ותן עדיפות גבוהה למה שחוסם משימות אחרות.
- בדרך כלל 3 עד 8 תתי־משימות. אם המשימה כבר קטנה, החזר מעט תתי־משימות.
- כתוב הכול בעברית.`;

const clampPriority = (n: number): 1 | 2 | 3 => (n <= 1 ? 1 : n >= 3 ? 3 : 2);

/** יוצר פונקציית פירוק שקוראת ל-Claude. האפיון נשמר במטמון (prompt caching) כי הוא חוזר בכל פירוק של אותו פרויקט. */
export function createClaudeSplitter(client: Anthropic = new Anthropic()): Splitter {
  return async ({ projectName, spec, title, description }) => {
    try {
      const response = await client.messages.parse({
        model: 'claude-opus-5-5',
        max_tokens: 8000,
        system: [
          { type: 'text', text: INSTRUCTIONS },
          {
            type: 'text',
            text: `<project name="${projectName.replace(/"/g, "'")}">\n${spec}\n</project>`,
            cache_control: { type: 'ephemeral' },
          },
        ],
        messages: [
          {
            role: 'user',
            content: `פרק את המשימה הבאה לתתי־משימות:\n\n<task>\nכותרת: ${title}\nתיאור: ${description?.trim() || '(אין)'}\n</task>`,
          },
        ],
        output_config: { format: zodOutputFormat(SplitSchema) },
      });
      if (response.stop_reason === 'refusal') throw new SplitError(422, 'ה-AI סירב לפרק את המשימה הזו.');
      if (response.stop_reason === 'max_tokens') throw new SplitError(502, 'התשובה של ה-AI נקטעה. נסו לפרק משימה קטנה יותר.');
      const parsed = response.parsed_output;
      if (!parsed) throw new SplitError(502, 'לא הצלחנו לקרוא את התשובה של ה-AI. נסו שוב.');
      return parsed.subtasks
        .filter(s => s.title.trim())
        .slice(0, 20)
        .map(s => ({ title: s.title.trim().slice(0, 200), description: s.description.trim().slice(0, 2000), priority: clampPriority(s.priority) }));
    } catch (e) {
      if (e instanceof SplitError) throw e;
      if (e instanceof Anthropic.AuthenticationError) throw new SplitError(503, 'מפתח ה-API של Claude לא תקין. יש לבדוק את ANTHROPIC_API_KEY.');
      if (e instanceof Anthropic.RateLimitError) throw new SplitError(503, 'יותר מדי בקשות ל-AI כרגע. נסו שוב בעוד דקה.');
      if (e instanceof Anthropic.APIError) throw new SplitError(502, 'שירות ה-AI לא זמין כרגע. נסו שוב מאוחר יותר.');
      throw e;
    }
  };
}
