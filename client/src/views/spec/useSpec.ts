import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { useSocketEvent } from '../../util';
import type { Spec, SpecState } from './types';

const POLL_MS = 5_000;

/** האפיון של פרויקט אחד: טעינה, עדכון חי ופעולות. תשובה שהגיעה אחרי שעזבו את הפרויקט לא נוגעת במסך. */
export function useSpec(projectId: string) {
  const base = `/projects/${projectId}/spec-agent`;
  const [data, setData] = useState<SpecState | null>(null);
  const [error, setError] = useState('');
  const [stamp, setStamp] = useState(0); // עולה בכל עדכון, לרענון רשימות שנטענות בנפרד
  const latest = useRef<Spec | null>(null);
  const alive = useRef(true);
  const seq = useRef(0);
  const applied = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const reload = useCallback(async () => {
    const n = ++seq.current;
    try {
      const d = await api<SpecState>(base);
      if (!alive.current || n < applied.current) return;
      applied.current = n;
      latest.current = d.spec;
      setData(d);
      setError('');
      setStamp(s => s + 1);
    } catch (e: any) { if (alive.current && n >= applied.current) setError(e.message); }
  }, [base]);

  useEffect(() => {
    alive.current = true;
    reload();
    return () => { alive.current = false; clearTimeout(timer.current); };
  }, [reload]);

  const onEvent = useCallback((p: { projectId: string }) => {
    if (p.projectId !== projectId) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(reload, 150); // כמה שינויים ברצף נטענים פעם אחת
  }, [projectId, reload]);
  useSocketEvent('project:spec', onEvent);
  // אירועים שנשלחו בזמן ניתוק לא מגיעים שוב
  useSocketEvent('connect', reload);

  // הודעת הסיום יכולה ללכת לאיבוד, לכן בזמן עבודה של הסוכן בודקים גם מדי כמה שניות
  const running = !!data?.spec?.run;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(reload, POLL_MS);
    return () => clearInterval(t);
  }, [running, reload]);

  /** פעולה שמחזירה את האפיון המעודכן */
  const call = useCallback(async (path: string, opts: { method?: string; body?: unknown } = {}): Promise<Spec> => {
    const n = ++seq.current;
    const spec = await api<Spec>(base + path, { method: opts.method ?? 'POST', body: opts.body ?? {} });
    if (alive.current) {
      if (n < applied.current) reload(); // כבר מוצגת תשובה של בקשה מאוחרת יותר, אולי בלי השינוי הזה
      else {
        applied.current = n;
        latest.current = spec;
        setData(d => ({ aiEnabled: d?.aiEnabled ?? true, mailEnabled: d?.mailEnabled ?? true, spec }));
        setStamp(s => s + 1);
      }
    }
    return spec;
  }, [base, reload]);

  return { base, data, error, stamp, latest, alive, reload, call };
}
