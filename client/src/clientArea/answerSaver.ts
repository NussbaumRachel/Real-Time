import { ClientApiError, DRAFTS_KEY, saveAnswer, tabStore } from './clientApi';
import type { Answer } from './types';

const DEBOUNCE = 700;

interface Entry {
  answer: Answer;
  version: number;
  saved: number;       // הגרסה האחרונה שהשרת אישר
  savedAt: number;     // performance.now() ברגע האישור
  error: string | null;
  rejected: boolean;   // השרת דחה את התוכן עצמו, ולכן אין טעם לשלוח אותו שוב לבד
  timer?: ReturnType<typeof setTimeout>;
  running: Promise<void> | null;
  ctrl?: AbortController;
  again: boolean;
}
const dirty = (e: Entry) => e.saved < e.version;

const active = new Set<AnswerSaver>();
/** שמירת כל מה שפתוח בדף, למשל לפני יציאה. false: משהו לא נשמר. */
export const flushAnswers = async () => (await Promise.all([...active].map(s => s.flush()))).every(Boolean);
/** יציאה למרות שמשהו לא נשמר: מוותרים עליו */
export const discardAnswers = () => active.forEach(s => s.keep(new Set()));

/**
 * שמירה אוטומטית. לכל שאלה יש לכל היותר בקשה אחת באוויר, והבאה יוצאת רק אחריה,
 * ולכן תשובה ישנה לא יכולה לדרוס חדשה.
 */
export class AnswerSaver {
  private entries = new Map<string, Entry>();
  /** onUpdate: משהו השתנה במצב. onStale: השרת אומר שהמסך לא מעודכן (שאלה הוסרה, פג החיבור). prepare: התשובה כפי שהיא מתאימה לשאלה עכשיו. */
  constructor(private on: { update: () => void; stale: () => void; prepare: (id: string, a: Answer) => Answer }) {}

  start() { active.add(this); }
  stop() { this.leave(); active.delete(this); }

  /** התשובה המקומית, כל עוד היא חדשה ממה שנטען מהשרת ב-loadedAt או שעדיין עומדים על השאלה */
  local(id: string, loadedAt: number, focused: boolean): Answer | null {
    const e = this.entries.get(id);
    return e && (dirty(e) || focused || e.savedAt >= loadedAt) ? e.answer : null;
  }
  touched(id: string) { return this.entries.has(id); }

  set(id: string, answer: Answer) {
    let e = this.entries.get(id);
    if (!e) this.entries.set(id, e = { answer, version: 0, saved: 0, savedAt: 0, error: null, rejected: false, running: null, again: false });
    e.answer = answer;
    e.version++;
    e.rejected = false;
    this.later(id, e);
    this.on.update();
  }

  /**
   * שאלות שירדו מהמסך. מה שהוקלד ועוד לא נשמר נשלח פעם אחרונה: אם הסוכן דילג על השאלה תוך כדי ההקלדה,
   * השרת מקבל את התשובה ומחזיר אותה. אחרת הוא דוחה, ואין מה לשמור.
   */
  release(ids: Set<string>) {
    for (const [id, e] of this.entries) {
      if (ids.has(id) || this.releasing.has(e)) continue;
      if (!dirty(e) || e.rejected) { clearTimeout(e.timer); this.entries.delete(id); continue; }
      this.releasing.add(e);
      void this.run(id).then(() => {
        this.releasing.delete(e);
        if (this.entries.get(id) === e && (!dirty(e) || e.rejected)) this.entries.delete(id);
        this.stash();
        this.on.stale();
      });
    }
    this.stash();
  }
  private releasing = new Set<Entry>();
  /** מוותרים על כל מה שלא ברשימה */
  keep(ids: Set<string>) {
    for (const [id, e] of this.entries) if (!ids.has(id)) { clearTimeout(e.timer); this.entries.delete(id); }
    this.stash();
  }

  get state(): { saving: boolean; saved: boolean; error: string | null } {
    const all = [...this.entries.values()];
    return { saving: all.some(e => dirty(e) && !e.error), saved: all.some(e => e.saved > 0), error: all.find(e => dirty(e) && e.error)?.error ?? null };
  }

  async flush(): Promise<boolean> {
    await Promise.all([...this.entries.keys()].map(id => this.run(id)));
    return ![...this.entries.values()].some(dirty);
  }

  /** ניסיון חוזר למה שנכשל. force: גם למה שהשרת דחה (לחיצה של המשתמש) */
  retry(force = false) {
    for (const [id, e] of this.entries) if (dirty(e) && e.error && (force || !e.rejected)) void this.run(id);
  }

  /** עוזבים את הדף: keepalive מאפשר לבקשה להסתיים גם אחרי שהדף נסגר */
  leave() {
    for (const [id, e] of this.entries) if (dirty(e) && !e.rejected) void this.run(id, true);
  }

  private later(id: string, e: Entry) {
    clearTimeout(e.timer);
    e.timer = setTimeout(() => void this.run(id), DEBOUNCE);
  }

  private run(id: string, leaving = false): Promise<void> {
    const e = this.entries.get(id);
    if (!e) return Promise.resolve();
    clearTimeout(e.timer);
    if (!dirty(e)) return e.running ?? Promise.resolve();
    if (e.running && !leaving) { e.again = true; return e.running; }
    e.ctrl?.abort(); // רק בעזיבה: הבקשה החדשה מחליפה את זו שבאוויר
    e.again = false;
    const ctrl = e.ctrl = new AbortController();
    const version = e.version;
    const done = (err?: ClientApiError): Promise<void> | void => {
      if (e.ctrl !== ctrl) return;
      e.running = null;
      e.ctrl = undefined;
      const current = this.entries.get(id) === e;
      if (!err) {
        Object.assign(e, { saved: version, savedAt: performance.now(), error: null });
      } else {
        e.rejected = err.status >= 400 && err.status < 500 && ![401, 408, 429].includes(err.status) && e.version === version;
        e.error = err.message;
      }
      if (current) this.stash();
      this.on.update();
      if (err && [400, 401, 403, 404, 409].includes(err.status)) this.on.stale();
      if (!err && e.again && current) return this.run(id);
    };
    e.running = saveAnswer(id, this.on.prepare(id, e.answer), ctrl.signal, leaving).then(() => done(), done);
    this.on.update();
    return e.running;
  }

  /** מה שלא הצליח להישמר נשאר בלשונית, כדי שלא יאבד בכניסה מחדש או ברענון */
  private stash() {
    const failed = [...this.entries].filter(([, e]) => dirty(e) && e.error).map(([id, e]) => [id, e.answer]);
    if (failed.length) tabStore.set(DRAFTS_KEY, JSON.stringify(failed));
    else tabStore.remove(DRAFTS_KEY);
  }
  restore(ids: Set<string>) {
    try {
      const drafts = JSON.parse(tabStore.get(DRAFTS_KEY) ?? '[]') as [string, Answer][];
      for (const [id, a] of drafts) if (ids.has(id) && !this.entries.has(id)) this.set(id, a);
    } catch { tabStore.remove(DRAFTS_KEY); }
  }
}
