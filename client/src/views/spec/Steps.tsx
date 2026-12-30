import type { Stage } from './types';

const STEPS: { stage: Stage; label: string }[] = [
  { stage: 'IDEA', label: 'הרעיון' }, { stage: 'REVIEW', label: 'בדיקה ועריכה' }, { stage: 'CLIENT', label: 'אצל הלקוח' }, { stage: 'APPROVED', label: 'אפיון מאושר' },
];

/** איפה הפרויקט עומד. שלב שעבר הוא כפתור שחוזר אליו */
export default function Steps({ stage, onIdea, onReview }: { stage: Stage; onIdea?: () => void; onReview?: () => void }) {
  const now = STEPS.findIndex(s => s.stage === stage);
  return (
    <ol className="sa-steps">
      {STEPS.map((s, i) => {
        const done = i < now;
        const text = <>{done && <span aria-hidden>✓ </span>}{s.label}</>;
        const go = s.stage === 'IDEA' ? onIdea : s.stage === 'REVIEW' && i <= now ? onReview : undefined;
        return (
          <li key={s.stage} className={done ? 'ok' : i === now ? 'now' : ''} aria-current={i === now ? 'step' : undefined}>
            {go ? <button type="button" onClick={go} title={done ? 'חזרה לשלב הזה' : 'השלב הנוכחי'}>{text}</button> : <span>{text}</span>}
          </li>
        );
      })}
    </ol>
  );
}
