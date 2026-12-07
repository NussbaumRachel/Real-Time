import { createContext, ReactNode, useCallback, useContext, useState } from 'react';

type Notify = (message: string, isError?: boolean) => void;
const Ctx = createContext<Notify>(() => {});
export const useToast = () => useContext(Ctx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [t, setT] = useState<{ m: string; err: boolean } | null>(null);
  const notify = useCallback<Notify>((m, err = false) => {
    setT({ m, err });
    setTimeout(() => setT(null), 4500);
  }, []);
  return (
    <Ctx.Provider value={notify}>
      {children}
      {t && <div className={'toast' + (t.err ? ' err' : '')} role="status" aria-live="polite">{t.m}</div>}
    </Ctx.Provider>
  );
}
