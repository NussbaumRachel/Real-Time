import crypto from 'crypto';
import { DB, newId, Row } from '../db';
import { HttpError } from '../errors';
import { now } from './store';

export type Mailer = (m: { to: string; subject: string; text: string }) => Promise<void>;
export const SESSION_MS = 14 * 24 * 3600_000;
const CODE_MS = 10 * 60_000;
const MAX_CODE_ATTEMPTS = 5;
const CODE_GAP_MS = 30_000;
const CODES_PER_HOUR = 6;
const MAIL_TIMEOUT_MS = 20_000;

const sha = (v: string) => crypto.createHash('sha256').update(v).digest('hex');
const sameText = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
/** המשתתפים שיש להם גישה כרגע: פעילים, ובפרויקט פעיל */
const CLIENT_SELECT = `SELECT c.*, s.project_id, p.name project_name FROM spec_clients c
  JOIN project_specs s ON s.id=c.spec_id JOIN projects p ON p.id=s.project_id`;

/** קישור אישי, קוד חד פעמי, חיבור ומיילים של הלקוח. אין לזה שום קשר לחשבונות העובדים. */
export function createAccess(db: DB, opts: { jwtSecret: string; baseUrl: string | null; mailer: () => Mailer | null | undefined }) {
  // מפתח נפרד לכל שימוש: חתימה מכאן לא תקפה בשום מקום אחר
  const mac = (purpose: string, text: string) => {
    const k = crypto.createHmac('sha256', opts.jwtSecret).update(`spec-client:${purpose}`).digest();
    return crypto.createHmac('sha256', k).update(text).digest('base64url');
  };
  const signature = (c: Row) => mac('invite', `${c.id}.${c.invite_version}`);
  /** בלי כתובת אין קישור שעובד, ולכן עוצרים לפני ששולחים משהו */
  const requireBase = () => {
    if (!opts.baseUrl) throw new HttpError(409, 'עוד לא הוגדרה בשרת הכתובת של אזור הלקוח (CLIENT_BASE_URL), ולכן אי אפשר לשלוח קישור.');
    return opts.baseUrl;
  };
  const link = (c: Row) => `${requireBase().replace(/\/+$/, '')}/client#${c.id}.${signature(c)}`;
  const byInvite = (invite: string): Row | null => {
    const [id, sig, ...rest] = invite.split('.');
    const c = id && sig && !rest.length ? db.get(`${CLIENT_SELECT} WHERE c.id=? AND c.active=1 AND p.active=1`, [id]) : undefined;
    return c && sameText(sig, signature(c)) ? c : null;
  };

  /** כל מייל נרשם. secret מוסתר ברישום כשיש שירות מייל. מחזיר false אם השליחה נכשלה. */
  const mail = async (specId: string, to: string, subject: string, text: string, secret?: string) => {
    const mailer = opts.mailer(), id = newId(), title = subject.replace(/\s+/g, ' ');
    db.run('INSERT INTO spec_outbox(id,spec_id,to_email,subject,body,status,created_at) VALUES(?,?,?,?,?,?,?)',
      [id, specId, to, title, mailer && secret ? text.replaceAll(secret, '••••••') : text, 'SAVED', now()]);
    if (!mailer) return true;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        mailer({ to, subject: title, text }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), MAIL_TIMEOUT_MS); }),
      ]);
      db.run(`UPDATE spec_outbox SET status='SENT' WHERE id=?`, [id]);
      return true;
    } catch (e) {
      console.error('שליחת מייל ללקוח נכשלה:', e instanceof Error ? e.name : typeof e);
      db.run(`UPDATE spec_outbox SET status='FAILED', error=? WHERE id=?`, ['שליחת המייל נכשלה. אפשר לנסות לשלוח שוב.', id]);
      return false;
    } finally { clearTimeout(timer); }
  };
  const inviteText = (c: Row, project: string, line: string) =>
    `שלום ${c.name},\n\n${line}\n\nכניסה לאזור האישי שלכם בפרויקט "${project}":\n${link(c)}\n\nבכניסה יישלח לכתובת הזו קוד חד פעמי. הקישור אישי, ולכן כדאי לא להעביר אותו.`;
  const sendInvite = (c: Row, project: string) =>
    mail(c.spec_id, c.email, `הזמנה לפרויקט ${project}`, inviteText(c, project, 'הוזמנתם לאזור האישי של הפרויקט. אפשר לענות בו על שאלות ולשלוח בקשות.'));
  const sendQuestions = (c: Row, project: string) =>
    mail(c.spec_id, c.email, `שאלות לגבי הפרויקט ${project}`, inviteText(c, project, 'יש שאלות שמחכות לתשובה שלכם. אפשר לענות בכמה פעמים, והתשובות נשמרות לבד.'));

  const requestCode = async (invite: string) => {
    const c = byInvite(invite);
    if (!c) throw new HttpError(404, 'הקישור לא תקין או שבוטל. אפשר לבקש קישור חדש.');
    const at = Date.now(), hourAgo = new Date(at - 3600_000).toISOString();
    if (c.code_sent_at && at - Date.parse(c.code_sent_at) < CODE_GAP_MS) throw new HttpError(429, 'קוד כבר נשלח. אפשר לבקש קוד חדש בעוד חצי דקה.');
    if (db.get('SELECT COUNT(*) n FROM spec_client_code_log WHERE client_id=? AND created_at>?', [c.id, hourAgo])!.n >= CODES_PER_HOUR)
      throw new HttpError(429, 'נשלחו יותר מדי קודים. נסו שוב בעוד שעה.');
    const code = String(crypto.randomInt(1_000_000)).padStart(6, '0');
    db.tx(() => {
      db.run('DELETE FROM spec_client_code_log WHERE created_at<=?', [hourAgo]);
      db.run('INSERT INTO spec_client_code_log(client_id,created_at) VALUES(?,?)', [c.id, new Date(at).toISOString()]);
      db.run('UPDATE spec_clients SET code_hash=?, code_expires_at=?, code_attempts=0, code_sent_at=? WHERE id=?',
        [mac('code', `${c.id}.${code}`), new Date(at + CODE_MS).toISOString(), new Date(at).toISOString(), c.id]);
    });
    const sent = await mail(c.spec_id, c.email, 'קוד כניסה', `שלום ${c.name},\n\nקוד הכניסה שלכם: ${code}\nהקוד תקף ל-10 דקות. אם לא ביקשתם אותו, אפשר להתעלם מההודעה.`, code);
    // הקוד לא הגיע, ולכן מותר לבקש אחד חדש מיד. המגבלה לשעה עדיין סופרת אותו.
    if (!sent) db.run('UPDATE spec_clients SET code_sent_at=NULL WHERE id=?', [c.id]);
    if (!sent) throw new HttpError(502, 'לא הצלחנו לשלוח את הקוד. נסו שוב בעוד רגע.');
    const [user, domain] = (c.email as string).split('@');
    return { client: c, emailHint: `${user[0]}***@${domain}` };
  };

  /** בודק קוד ופותח חיבור. כל כישלון נראה אותו דבר מבחוץ. */
  const verify = (invite: string, code: string): { client: Row; token: string } => {
    const failed = new HttpError(401, 'הקוד שגוי או שפג תוקפו. אפשר לנסות שוב או לבקש קוד חדש.');
    const c = byInvite(invite);
    if (!c?.code_hash || c.code_expires_at <= now() || c.code_attempts >= MAX_CODE_ATTEMPTS) throw failed;
    if (!sameText(c.code_hash, mac('code', `${c.id}.${code.trim()}`))) {
      db.run('UPDATE spec_clients SET code_attempts=code_attempts+1 WHERE id=?', [c.id]);
      throw failed;
    }
    const token = crypto.randomBytes(32).toString('base64url');
    db.tx(() => {
      db.run('DELETE FROM spec_client_sessions WHERE expires_at<=?', [now()]);
      db.run('UPDATE spec_clients SET code_hash=NULL, code_expires_at=NULL, code_attempts=0, last_login_at=? WHERE id=?', [now(), c.id]);
      db.run('INSERT INTO spec_client_sessions(token_hash,client_id,expires_at,created_at) VALUES(?,?,?,?)',
        [sha(token), c.id, new Date(Date.now() + SESSION_MS).toISOString(), now()]);
    });
    return { client: c, token };
  };
  /** הלקוח המחובר, או undefined. כולל בדיקה שהגישה והפרויקט עדיין פעילים. */
  const bySession = (token: unknown): Row | undefined => (typeof token === 'string' && token
    ? db.get(`${CLIENT_SELECT} JOIN spec_client_sessions x ON x.client_id=c.id WHERE x.token_hash=? AND x.expires_at>? AND c.active=1 AND p.active=1`, [sha(token), now()])
    : undefined);
  const logout = (token: unknown) => { if (typeof token === 'string') db.run('DELETE FROM spec_client_sessions WHERE token_hash=?', [sha(token)]); };
  const revoke = (clientId: string) => {
    db.run('DELETE FROM spec_client_sessions WHERE client_id=?', [clientId]);
    db.run('UPDATE spec_clients SET active=0, invite_version=invite_version+1, code_hash=NULL, code_expires_at=NULL, code_attempts=0 WHERE id=?', [clientId]);
  };
  return { requireBase, sendInvite, sendQuestions, requestCode, verify, bySession, logout, revoke };
}
export type Access = ReturnType<typeof createAccess>;
