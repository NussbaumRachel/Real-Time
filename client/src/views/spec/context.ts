import { createContext, RefObject, useContext } from 'react';
import type { Notify } from '../../toast';
import type { Drafts } from './drafts';
import type { Question, Spec, Tab } from './types';

export interface Confirmation { title: string; text: string; ok: string; run: () => void }
export type Call = (path: string, opts?: { method?: string; body?: unknown }) => Promise<Spec>;
/** מריץ פעולה פעם אחת גם בלחיצה כפולה. true אם הצליחה. שגיאה מוצגת בסרגל התחתון, או ב-onError */
export type Act = (key: string, fn: () => Promise<unknown>, onError?: (message: string) => void) => Promise<boolean>;

/** מה שכל חלקי הדף צריכים */
export interface SpecPageContext {
  spec: Spec;
  /** הנוסח האחרון מהשרת, לקריאה אחרי await */
  latest: RefObject<Spec | null>;
  aiEnabled: boolean;
  mailEnabled: boolean;
  /** הכתובת בשרת, בלי /api */
  base: string;
  stamp: number;
  drafts: Drafts;
  /** האפיון מאושר ונעול לעריכה */
  locked: boolean;
  call: Call;
  reload: () => Promise<void>;
  act: Act;
  isBusy: (key: string) => boolean;
  confirm: (c: Confirmation) => void;
  notify: Notify;
  goTab: (t: Tab) => void;
  setPreview: (on: boolean) => void;
  askAgent: (q: Question) => void;
  /** אין למי לשלוח: מעבר ללשונית הלקוח עם הסבר */
  needClient: boolean;
  leadToClient: () => void;
}

export const SpecContext = createContext<SpecPageContext | null>(null);
export function useSpecPage() {
  const c = useContext(SpecContext);
  if (!c) throw new Error('useSpecPage outside the spec page');
  return c;
}
