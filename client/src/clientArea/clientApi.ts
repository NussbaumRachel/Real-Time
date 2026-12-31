import type { Answer, ClientProject, ClientQuestion } from './types';

/** status 0: השרת לא ענה (אין חיבור, או שהבקשה ארכה יותר מדי) */
export class ClientApiError extends Error {
  constructor(public status: number, message: string, public data: any = {}) { super(message); }
}

const BASE = '/api/client';
const NO_CONNECTION = 'אין חיבור כרגע. בדקו את האינטרנט ונסו שוב.';

async function call<T>(path: string, init: RequestInit = {}, timeoutMs = 30_000): Promise<T> {
  // בלי AbortSignal.any, שחסר בטלפונים ישנים יותר
  const ctrl = new AbortController();
  const abort = () => ctrl.abort();
  const timer = setTimeout(abort, timeoutMs);
  init.signal?.addEventListener('abort', abort);
  let res: Response;
  let data: any;
  try {
    res = await fetch(BASE + path, { ...init, credentials: 'same-origin', cache: 'no-store', signal: ctrl.signal });
    data = await res.json().catch(e => { if (res.ok) throw e; return {}; });
  } catch {
    throw new ClientApiError(0, NO_CONNECTION);
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener('abort', abort);
  }
  if (!res.ok) throw new ClientApiError(res.status, typeof data?.error === 'string' ? data.error : 'משהו השתבש אצלנו. נסו שוב בעוד רגע.', data);
  return data as T;
}
const json = (method: string, body: unknown = {}): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export const requestCode = (invite: string) => call<{ emailHint: string; name: string }>('/auth/request-code', json('POST', { invite }));
export const verifyCode = (invite: string, code: string) => call<{ ok: true }>('/auth/verify', json('POST', { invite, code }));
export const logout = () => call<{ ok: true }>('/auth/logout', json('POST'));
export const getProject = () => call<ClientProject>('/project');
export const saveAnswer = (id: string, a: Answer, signal: AbortSignal, keepalive: boolean) =>
  call<ClientQuestion>(`/answers/${encodeURIComponent(id)}`, { ...json('PUT', a), signal, keepalive });
export const submitAnswers = (questions: { id: string; stamp: string }[]) => call<ClientProject>('/submit', json('POST', { questions }));
export const continueTopic = (topic: string) => call<ClientProject>('/topics/continue', json('POST', { topic }), 10_000);
export const sendRequest = (text: string) => call<ClientProject>('/requests', json('POST', { text }));
export const removeFile = (id: string) => call<ClientQuestion>(`/files/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const uploadAnswerFile = (questionId: string, file: File) => call<ClientQuestion>(`/answers/${encodeURIComponent(questionId)}/files`, {
  method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
}, 10 * 60_000);
export const fileUrl = (id: string) => `${BASE}/files/${encodeURIComponent(id)}`;

/** אחסון דפדפן שלא נופל כשהוא חסום: אז הערכים נשמרים עד לרענון */
function storage(get: () => Storage) {
  const memory = new Map<string, string>();
  return {
    get(key: string): string | null { try { return get().getItem(key) ?? memory.get(key) ?? null; } catch { return memory.get(key) ?? null; } },
    set(key: string, value: string) { try { get().setItem(key, value); memory.delete(key); } catch { memory.set(key, value); } },
    remove(key: string) { memory.delete(key); try { get().removeItem(key); } catch { /* חסום */ } },
  };
}
export const tabStore = storage(() => window.sessionStorage);
export const browserStore = storage(() => window.localStorage);

/** טקסטים שעוד לא הגיעו לשרת, בלשונית הזו בלבד */
export const DRAFTS_KEY = 'ca-drafts';
export const REQUEST_KEY = 'ca-request';
