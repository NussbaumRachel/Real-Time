import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { SplitError } from './aiSplit';
import { Calibration } from './taskHistory';

/** מה שה-AI יודע על כל עובד כדי להציע מי מתאים למשימה */
export interface Candidate {
  id: string;
  name: string;
  jobTitle: string | null;
  /** משימות פתוחות שבאחריותו כרגע */
  openTasks: number;
  /** סך הערכות הזמן של המשימות הפתוחות שלו, בדקות */
  openEstimateMin: number;
  /** שעות שנמדדו על משימות ב-30 הימים האחרונים */
  trackedHours30d: number;
  /** משימות שסיים לאחרונה: כותרת, פרויקט, וכמה זמן לקחו בפועל מול ההערכה */
  recentDone: string[];
  /** הקצב שלו: פי כמה מההערכה לוקחות לו משימות, בחציון (null = אין מספיק נתונים) */
  pace: Calibration | null;
  /** בחופשה או מחלה היום */
  away: boolean;
}
export interface AssignInput {
  task: { title: string; description: string | null; projectName: string | null; estimateMin: number | null };
  candidates: Candidate[];
}
export interface AssignSuggestion {
  best: { employeeId: string; reason: string };
  alternatives: { employeeId: string; reason: string }[];
}
export type AssigneeSuggester = (input: AssignInput) => Promise<AssignSuggestion>;

const Schema = z.object({
  best: z.object({ ref: z.string().describe('מזהה העובד מהרשימה, למשל E1'), reason: z.string().describe('נימוק קצר בעברית, משפט או שניים') }),
  alternatives: z
    .array(z.object({ ref: z.string(), reason: z.string() }))
    .describe('עד שתי חלופות סבירות, אם יש'),
});

const INSTRUCTIONS = `אתה עוזר למנהל צוות פיתוח תוכנה להחליט למי להעביר משימה.
תקבל את המשימה ורשימת עובדים: תפקיד, עומס נוכחי, ומשימות שסיימו לאחרונה.

איך לבחור:
- העדף עובד שכבר עשה משימות דומות (אותו פרויקט, אותו סוג עבודה) ושהתפקיד שלו מתאים.
- התחשב בעומס: מי שיש לו הרבה משימות פתוחות או הרבה שעות מוערכות פתוחות מתאים פחות.
- התחשב בזמנים בפועל: מי שסיים משימות דומות מהר (ביחס להערכה או ביחס לאחרים) מתאים יותר, בעיקר כשהמשימה דחופה או גדולה. ציין בנימוק אם זו הסיבה.
- אל תבחר עובד שבחופשה או במחלה היום, אלא אם אין שום ברירה אחרת.
- הנימוק צריך להיות קצר וענייני, ולהזכיר את הסיבה העיקרית (ניסיון דומה, תפקיד, עומס נמוך).
- השתמש רק במזהים שמופיעים ברשימה. כתוב בעברית.`;

/** הצעת עובד מתאים למשימה בעזרת Claude. העובדים נשלחים עם מזהה קצר (E1, E2...), כדי שה-AI לא ימציא מזהים. */
export function createClaudeAssigneeSuggester(client: Anthropic = new Anthropic()): AssigneeSuggester {
  return async ({ task, candidates }) => {
    const refs = new Map(candidates.map((c, i) => [`E${i + 1}`, c.id]));
    const people = candidates
      .map((c, i) =>
        [
          `E${i + 1}: ${c.name}${c.jobTitle ? ` (${c.jobTitle})` : ''}${c.away ? ' [בחופשה/מחלה היום]' : ''}`,
          `  משימות פתוחות: ${c.openTasks}${c.openEstimateMin ? `, מוערכות ב-${Math.round(c.openEstimateMin / 6) / 10} שעות` : ''}`,
          `  שעות על משימות ב-30 הימים האחרונים: ${c.trackedHours30d}`,
          `  קצב: ${c.pace ? `משימות לוקחות לו בדרך כלל פי ${c.pace.medianRatio} מההערכה (לפי ${c.pace.samples} משימות)` : 'אין עדיין מספיק נתונים'}`,
          `  סיים לאחרונה: ${c.recentDone.length ? c.recentDone.join(' | ') : '(אין)'}`,
        ].join('\n'),
      )
      .join('\n\n');
    const prompt = `<task>
כותרת: ${task.title}
תיאור: ${task.description?.trim() || '(אין)'}
פרויקט: ${task.projectName ?? '(ללא)'}
הערכת זמן: ${task.estimateMin ? `${task.estimateMin} דקות` : '(אין)'}
</task>

<employees>
${people}
</employees>

מי הכי מתאים לקחת את המשימה?`;
    try {
      const response = await client.messages.parse({
        model: 'claude-opus-5-5',
        max_tokens: 4000,
        system: INSTRUCTIONS,
        messages: [{ role: 'user', content: prompt }],
        output_config: { format: zodOutputFormat(Schema) },
      });
      if (response.stop_reason === 'refusal') throw new SplitError(422, 'ה-AI סירב להציע עובד למשימה הזו.');
      const parsed = response.parsed_output;
      if (!parsed) throw new SplitError(502, 'לא הצלחנו לקרוא את התשובה של ה-AI. נסו שוב.');
      const best = refs.get(parsed.best.ref.trim());
      if (!best) throw new SplitError(502, 'ה-AI הציע עובד שלא ברשימה. נסו שוב.');
      const seen = new Set([best]);
      const alternatives = parsed.alternatives
        .map(a => ({ employeeId: refs.get(a.ref.trim()), reason: a.reason.trim() }))
        .filter((a): a is { employeeId: string; reason: string } => !!a.employeeId && !seen.has(a.employeeId) && !!seen.add(a.employeeId))
        .slice(0, 2);
      return { best: { employeeId: best, reason: parsed.best.reason.trim() }, alternatives };
    } catch (e) {
      if (e instanceof SplitError) throw e;
      if (e instanceof Anthropic.AuthenticationError) throw new SplitError(503, 'מפתח ה-API של Claude לא תקין. יש לבדוק את ANTHROPIC_API_KEY.');
      if (e instanceof Anthropic.RateLimitError) throw new SplitError(503, 'יותר מדי בקשות ל-AI כרגע. נסו שוב בעוד דקה.');
      if (e instanceof Anthropic.APIError) throw new SplitError(502, 'שירות ה-AI לא זמין כרגע. נסו שוב מאוחר יותר.');
      throw e;
    }
  };
}
