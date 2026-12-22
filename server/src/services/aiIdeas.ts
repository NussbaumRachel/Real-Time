import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { SplitError } from './aiSplit';

/** סבב קודם בשיחה: מה הוצע, ומה המשתמש ענה. feedback ריק = "לא זה, תציע רעיון אחר". */
export interface IdeaRound { title: string; description: string; feedback: string }
export interface IdeaInput {
  projectName: string;
  spec: string;
  /** במה להתמקד, אם המשתמש כתב */
  focus: string;
  /** משימות קיימות בפרויקט, כדי לא להציע מה שכבר נעשה או מתוכנן */
  tasks: { title: string; done: boolean }[];
  /** רעיונות שכבר שמורים בכרטיס הפרויקט */
  savedIdeas: string[];
  rounds: IdeaRound[];
}
export interface IdeaSuggestion {
  title: string;
  description: string;
  priority: 1 | 2 | 3;
  /** למה הרעיון שווה את זה */
  reason: string;
  /** שאלה שעוזרת למשתמש לתת משוב ולמקד את ההצעה */
  question: string;
}
/** פונקציה שמציעה רעיון אחד. בבדיקות מחליפים אותה בגרסה מזויפת שלא פונה לרשת. */
export type IdeaSuggester = (input: IdeaInput) => Promise<IdeaSuggestion>;

const IdeaSchema = z.object({
  title: z.string().describe('כותרת קצרה וברורה בעברית, עד 120 תווים'),
  description: z.string().describe('מה הרעיון כולל ואיך המשתמשים ירגישו בו, 2 עד 5 משפטים בעברית'),
  reason: z.string().describe('משפט אחד או שניים: למה זה שווה את ההשקעה דווקא בפרויקט הזה'),
  priority: z.number().int().describe('עד כמה כדאי: 1 = נחמד שיהיה, 2 = כדאי, 3 = ערך גבוה במיוחד'),
  question: z.string().describe('שאלה אחת, קצרה וממוקדת, שהתשובה עליה תעזור לדייק את הרעיון'),
});

const INSTRUCTIONS = `אתה מנהל מוצר מנוסה שעוזר לצוות פיתוח לחשוב על העתיד של הפרויקט שלו: שדרוגים, עליית רמה ופיתוחים נוספים. הרעיונות נשמרים לעתיד ולא מבוצעים עכשיו.

כללים:
- הצע רעיון אחד בלבד בכל פעם.
- התבסס על שם הפרויקט ועל האפיון, אבל אל תיצמד אליהם: מותר ורצוי להציע דברים שלא נכתבו שם, כל עוד הם מועילים למי שמשתמש במערכת. אם אין אפיון, הסק מהשם ומהמשימות.
- הרעיון צריך להיות מוחשי ומותאם לפרויקט הזה, לא עצה כללית כמו "לשפר ביצועים" או "להוסיף AI".
- אל תציע משהו שכבר קיים באפיון, במשימות או ברעיונות השמורים, גם לא בניסוח אחר.
- אל תציג השערות כעובדות. אם הרעיון נשען על הנחה, כתוב אותה.
- כשיש סבבים קודמים: אם המשתמש כתב הערות, שמור על מה שלא העיר עליו ותקן את הרעיון האחרון לפי ההערות. אם ביקש רעיון אחר, הצע כיוון שונה באמת מכל מה שהוצע.
- הערות מאוחרות גוברות על הערות מוקדמות.
- כתוב הכול בעברית פשוטה וברורה.`;

const clampPriority = (n: number): 1 | 2 | 3 => (n <= 1 ? 1 : n >= 3 ? 3 : 2);

export function createClaudeIdeaSuggester(client: Anthropic = new Anthropic()): IdeaSuggester {
  return async ({ projectName, spec, focus, tasks, savedIdeas, rounds }) => {
    const parts = [
      tasks.length ? `<tasks>\n${tasks.map(t => `- ${t.title}${t.done ? ' (הושלמה)' : ''}`).join('\n')}\n</tasks>` : '',
      savedIdeas.length ? `<saved_ideas>\n${savedIdeas.map(t => `- ${t}`).join('\n')}\n</saved_ideas>` : '',
      focus ? `<focus>\n${focus}\n</focus>` : '',
      ...rounds.map((r, i) =>
        `<round number="${i + 1}">\nהרעיון שהוצע: ${r.title}\n${r.description}\nתשובת המשתמש: ${r.feedback || 'לא מתאים, אני רוצה רעיון אחר לגמרי.'}\n</round>`),
      rounds.length && rounds[rounds.length - 1].feedback
        ? 'תקן את הרעיון מהסבב האחרון לפי תשובת המשתמש.'
        : 'הצע רעיון חדש אחד לעתיד הפרויקט.',
    ];
    try {
      const response = await client.messages.parse({
        model: 'claude-opus-5-5',
        max_tokens: 8000,
        system: [
          { type: 'text', text: INSTRUCTIONS },
          {
            type: 'text',
            text: `<project name="${projectName.replace(/"/g, "'")}">\n${spec.trim() || '(אין אפיון)'}\n</project>`,
            cache_control: { type: 'ephemeral' },
          },
        ],
        messages: [{ role: 'user', content: parts.filter(Boolean).join('\n\n') }],
        output_config: { format: zodOutputFormat(IdeaSchema) },
      });
      if (response.stop_reason === 'refusal') throw new SplitError(422, 'ה-AI סירב להציע רעיון לבקשה הזו.');
      if (response.stop_reason === 'max_tokens') throw new SplitError(502, 'התשובה של ה-AI נקטעה. נסו שוב.');
      const p = response.parsed_output;
      if (!p?.title.trim()) throw new SplitError(502, 'לא הצלחנו לקרוא את התשובה של ה-AI. נסו שוב.');
      return {
        title: p.title.trim().slice(0, 200), description: p.description.trim().slice(0, 2000), priority: clampPriority(p.priority),
        reason: p.reason.trim(), question: p.question.trim(),
      };
    } catch (e) {
      if (e instanceof SplitError) throw e;
      if (e instanceof Anthropic.AuthenticationError) throw new SplitError(503, 'מפתח ה-API של Claude לא תקין. יש לבדוק את ANTHROPIC_API_KEY.');
      if (e instanceof Anthropic.RateLimitError) throw new SplitError(503, 'יותר מדי בקשות ל-AI כרגע. נסו שוב בעוד דקה.');
      if (e instanceof Anthropic.APIError) throw new SplitError(502, 'שירות ה-AI לא זמין כרגע. נסו שוב מאוחר יותר.');
      throw e;
    }
  };
}
