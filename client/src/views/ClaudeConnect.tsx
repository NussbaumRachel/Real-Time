import { FormEvent, useState } from 'react';
import { api } from '../api';
import { useLoad } from '../util';
import { useToast } from '../toast';

interface AccessToken { id: string; name: string; createdAt: string; lastUsedAt: string | null }
const when = (iso: string) => new Date(iso).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' });

/** מפתחות גישה אישיים, כדי ש-Claude יוכל לקרוא ולכתוב משימות בשם המשתמש */
export default function ClaudeConnect() {
  const notify = useToast();
  const { data, error, reload } = useLoad(() => api<AccessToken[]>('/access-tokens'));
  const [name, setName] = useState('');
  const [fresh, setFresh] = useState<string | null>(null); // המפתח החדש. לא ניתן לשחזור אחרי שיוצאים מהמסך
  const [busy, setBusy] = useState(false);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      setFresh((await api<{ token: string }>('/access-tokens', { body: { name } })).token);
      setName('');
      reload();
    } catch (err: any) { notify(err.message, true); }
    finally { setBusy(false); }
  };
  const revoke = async (t: AccessToken) => {
    if (!confirm(`לבטל את המפתח "${t.name}"? Claude לא יוכל יותר להשתמש בו.`)) return;
    try { await api(`/access-tokens/${t.id}`, { method: 'DELETE' }); notify('המפתח בוטל'); }
    catch (err: any) { notify(err.message, true); }
    reload();
  };
  const copy = () => navigator.clipboard.writeText(fresh!).then(() => notify('המפתח הועתק'), () => notify('ההעתקה נכשלה. סמנו את המפתח והעתיקו ידנית.', true));

  return (
    <>
      <h1>חיבור ל-Claude</h1>
      <div className="card">
        <p>מפתח גישה מאפשר ל-Claude לראות משימות ופרויקטים, להוסיף ולעדכן משימות, לכתוב תגובות ולהפעיל ולעצור את שעוני המשימות שלך, בשמך ובהרשאות שלך.</p>
        <p className="muted">אין ל-Claude גישה לשעון הנוכחות, לשכר, לדוחות, לניהול עובדים ולהגדרות. הוראות ההתקנה נמצאות בקובץ mcp/README.md.</p>
        <form onSubmit={create}>
          <label className="mt-s">שם המפתח
            <input value={name} onChange={e => setName(e.target.value)} required maxLength={60} placeholder="לדוגמה: VS Code במחשב שלי" />
          </label>
          <div className="btns start"><button className="btn sm" disabled={busy || !name.trim()}>{busy ? 'יוצר…' : 'יצירת מפתח'}</button></div>
        </form>
        {fresh && (
          <div className="mt-s" role="status">
            <label>המפתח החדש. הוא מוצג פעם אחת בלבד, ואין לשתף אותו.
              <input readOnly dir="ltr" value={fresh} onFocus={e => e.target.select()} />
            </label>
            <div className="btns start">
              <button className="btn sm go" onClick={copy}>העתקה</button>
              <button className="btn sm gh" onClick={() => setFresh(null)}>שמרתי, אפשר להסתיר</button>
            </div>
          </div>
        )}
      </div>
      <div className="card tablewrap">
        <h3>המפתחות הפעילים שלי</h3>
        {error && <p className="err-msg" role="alert">{error}</p>}
        {data?.length === 0 && <p className="muted">אין עדיין מפתחות.</p>}
        {!!data?.length && (
          <table>
            <thead><tr><th>שם</th><th>נוצר</th><th>שימוש אחרון</th><th>פעולה</th></tr></thead>
            <tbody>{data.map(t => (
              <tr key={t.id}>
                <td>{t.name}</td><td>{when(t.createdAt)}</td><td>{t.lastUsedAt ? when(t.lastUsedAt) : 'עוד לא היה'}</td>
                <td><button className="btn sm gh" onClick={() => revoke(t)} aria-label={`ביטול המפתח ${t.name}`}>ביטול</button></td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </>
  );
}
