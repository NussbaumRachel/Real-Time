import { createContext, ReactNode, useCallback, useContext, useRef, useState } from 'react';

/** action: כפתור בתוך ההודעה, למשל "ביטול" */
type Action = { label: string; run: () => void };
export type Notify = (message: string, isError?: boolean, action?: Action) => void;
const Ctx = createContext<Notify>(() => {});
export const useToast = () => useContext(Ctx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [t, setT] = useState<{ m: string; err: boolean; action?: Action } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const notify = useCallback<Notify>((m, err = false, action) => {
    setT({ m, err, action });
    clearTimeout(timer.current); // שהודעה קודמת לא תסגור את החדשה לפני הזמן
    timer.current = setTimeout(() => setT(null), action ? 7000 : 4500);
  }, []);
  return (
    <Ctx.Provider value={notify}>
      {children}
      {t && (
        <div className={'toast' + (t.err ? ' err' : '')} role="status" aria-live="polite">
          {t.m}
          {t.action && <button type="button" className="link toast-act" onClick={() => { setT(null); t.action!.run(); }}>{t.action.label}</button>}
        </div>
      )}
    </Ctx.Provider>
  );
}
