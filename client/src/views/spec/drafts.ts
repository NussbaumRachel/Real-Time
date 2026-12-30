import { useSyncExternalStore } from 'react';

/**
 * כל טקסט שהוקלד ועוד לא אושר על ידי השרת. נשמר מחוץ למסכים, ולכן עדכון חי, מעבר לשונית
 * או יציאה מהפרויקט לא מוחקים אותו. שדה עם פונקציית שמירה נשמר לבד זמן קצר אחרי ההקלדה.
 */
export interface Draft<T = any> {
  value: T;
  /** זיהוי הנוסח בשרת שממנו התחילה העריכה */
  base: string;
  /** נוסחים שכבר נראו בעריכה הזו: אם בשרת מופיע אחר, מישהו שינה אותו */
  seen: string[];
  state: 'dirty' | 'saving' | 'saved' | 'error' | 'conflict';
  error: string;
}
/** שומר ומחזיר את זיהוי הנוסח החדש בשרת */
export type Save<T> = (value: T, base: string) => Promise<string>;
/** הנוסח בשרת השתנה: לא מנסים שוב לבד, המפתח בוחר */
export class ConflictError extends Error {}

const DELAY_MS = 800;

export class Drafts {
  private map = new Map<string, Draft>();
  private savers = new Map<string, Save<any>>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private running = new Map<string, Promise<boolean>>();
  private listeners = new Set<() => void>();
  private version = 0;

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  getVersion = () => this.version;
  get = (key: string) => this.map.get(key);
  keys = (prefix: string) => [...this.map.keys()].filter(k => k.startsWith(prefix));

  private changed() { this.version++; this.listeners.forEach(fn => fn()); }
  private put(key: string, d: Draft) { this.map.set(key, d); this.changed(); }

  /** טופס פתוח או טקסט שנשמר רק בלחיצה */
  hold<T>(key: string, value: T, saved: T) {
    const base = this.map.get(key)?.base ?? JSON.stringify(saved);
    this.put(key, { value, base, seen: [base], state: 'dirty', error: '' });
  }
  /** טקסט שנשמר לבד. token הוא זיהוי הנוסח שמוצג עכשיו מהשרת */
  edit<T>(key: string, value: T, token: string, save: Save<T>) {
    const d = this.map.get(key);
    const fresh = !d || !isLocal(d, token);
    this.savers.set(key, save);
    this.put(key, fresh
      ? { value, base: token, seen: [token], state: 'dirty', error: '' }
      : { ...d, value, state: d.state === 'conflict' ? 'conflict' : 'dirty', error: d.state === 'conflict' ? d.error : '' });
    clearTimeout(this.timers.get(key));
    if (this.map.get(key)!.state !== 'conflict') this.timers.set(key, setTimeout(() => this.flush(key), DELAY_MS));
  }
  /** אחרי התנגשות: לשמור את הנוסח שהוקלד מעל הנוסח שבשרת */
  overwrite(key: string, token: string) {
    const d = this.map.get(key);
    if (!d) return;
    this.put(key, { ...d, base: token, seen: [token], state: 'dirty', error: '' });
    this.flush(key);
  }
  drop(key: string) {
    clearTimeout(this.timers.get(key));
    this.timers.delete(key);
    this.savers.delete(key);
    if (this.map.delete(key)) this.changed();
  }

  /** שמירה מיידית. false אם נשאר טקסט שלא נשמר */
  flush(key: string): Promise<boolean> {
    clearTimeout(this.timers.get(key));
    const active = this.running.get(key);
    if (active) return active;
    const d = this.map.get(key);
    if (!d || d.state === 'saved' || !this.savers.has(key)) return Promise.resolve(true);
    if (d.state === 'conflict') return Promise.resolve(false);
    const run = this.save(key).finally(() => this.running.delete(key));
    this.running.set(key, run);
    return run;
  }
  async flushAll() { return (await Promise.all([...this.savers.keys()].map(k => this.flush(k)))).every(Boolean); }

  private async save(key: string): Promise<boolean> {
    for (;;) {
      const d = this.map.get(key);
      const saver = this.savers.get(key);
      if (!d || !saver) return true;
      this.put(key, { ...d, state: 'saving', error: '' });
      try {
        const token = await saver(d.value, d.base);
        const now = this.map.get(key);
        if (!now) return true;
        const done = now.value === d.value;
        this.put(key, { ...now, base: token, seen: [...now.seen.slice(-5), token], state: done ? 'saved' : 'dirty', error: '' });
        if (done) return true; // אחרת המשיכו להקליד בזמן השמירה, ושומרים שוב
      } catch (e: any) {
        const now = this.map.get(key);
        if (!now) return true;
        const conflict = e instanceof ConflictError;
        if (!conflict && now.value !== d.value) continue;
        this.put(key, { ...now, state: conflict ? 'conflict' : 'error', error: e.message });
        return false;
      }
    }
  }

  /** טפסים פתוחים שהשתנו ומחכים ללחיצה על שמירה */
  hasOpenForms = () => [...this.map].some(([k, d]) => !this.savers.has(k) && JSON.stringify(d.value) !== d.base);
  hasUnsaved = () => this.hasOpenForms() || [...this.map].some(([k, d]) => this.savers.has(k) && d.state !== 'saved');
}

/** האם להציג את מה שהוקלד, או נוסח חדש יותר שהגיע מהשרת אחרי שהכול נשמר */
export const isLocal = (d: Draft, token: string) => d.state !== 'saved' || d.seen.includes(token);

const stores = new Map<string, Drafts>();
export function draftsOf(userId: string, projectId: string) {
  const key = `${userId}:${projectId}`;
  if (!stores.has(key)) stores.set(key, new Drafts());
  return stores.get(key)!;
}
window.addEventListener('beforeunload', e => { if ([...stores.values()].some(s => s.hasUnsaved())) e.preventDefault(); });

export function useDraft<T>(drafts: Drafts, key: string) {
  return useSyncExternalStore(drafts.subscribe, () => drafts.get(key)) as Draft<T> | undefined;
}
/** מתעדכן בכל שינוי, למי שצריך את רשימת הטיוטות ולא טיוטה אחת */
export const useDraftsVersion = (drafts: Drafts) => useSyncExternalStore(drafts.subscribe, drafts.getVersion);
