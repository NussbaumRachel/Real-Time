/**
 * זיהוי סודות שהודבקו בטעות בפרומפטים ובהוראות הפקה (מפתחות API, טוקנים, סיסמאות, מפתחות פרטיים).
 * הטקסט לא נשמר אם נמצא סוד — המשתמש בוחר לתקן בעצמו או להחליף אוטומטית ב-[REDACTED].
 */
const PATTERNS: { name: string; re: RegExp }[] = [
  { name: 'מפתח Anthropic', re: /sk-ant-[A-Za-z0-9_-]{16,}/g },
  { name: 'מפתח OpenAI', re: /\bsk-(?!ant-)(?:proj-)?[A-Za-z0-9_-]{20,}/g },
  { name: 'מפתח AWS', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'טוקן GitHub', re: /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/g },
  { name: 'מפתח Google', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: 'טוקן Slack', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { name: 'מפתח ElevenLabs', re: /\b(?:sk_)[a-f0-9]{40,}\b/g },
  { name: 'מפתח פרטי', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { name: 'Bearer token', re: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g },
  { name: 'JWT', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { name: 'סיסמה / מפתח בהגדרות', re: /\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)\s*[:=]\s*["']?[^\s"'`]{6,}/gi },
  { name: 'מחרוזת חיבור עם סיסמה', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]{3,}@[^\s]+/gi },
];

export interface SecretFinding { name: string; preview: string }

export function findSecrets(text: string): SecretFinding[] {
  const out: SecretFinding[] = [];
  for (const p of PATTERNS) {
    for (const m of text.matchAll(p.re)) {
      const s = m[0];
      out.push({ name: p.name, preview: s.length > 10 ? `${s.slice(0, 6)}…` : '…' });
    }
  }
  return out;
}

export function redactSecrets(text: string): { text: string; count: number } {
  let count = 0;
  let t = text;
  for (const p of PATTERNS) t = t.replace(p.re, () => { count++; return '[REDACTED]'; });
  return { text: t, count };
}
