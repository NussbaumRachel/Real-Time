/** התראות שולחן עבודה (Web Notifications): מופיעות גם כשהחלון ברקע, ובלחיצה פותחות את המערכת במקום הנכון */

export const desktopSupported = () => typeof window !== 'undefined' && 'Notification' in window;
export const desktopPermission = (): NotificationPermission | 'unsupported' => (desktopSupported() ? Notification.permission : 'unsupported');

// דפדפן לא מאפשר לאפליקציה לבטל הרשאה שניתנה, ולכן "השבתה" היא העדפה של המשתמש, ששמורה בדפדפן לכל משתמש בנפרד
let userId = '';
export const setDesktopUser = (id: string) => { userId = id; };
const prefKey = () => `rt:desktop-notify-off:${userId}`;
export function desktopWanted(): boolean {
  try { return localStorage.getItem(prefKey()) !== '1'; } catch { return true; }
}
export function setDesktopWanted(on: boolean) {
  try { if (on) localStorage.removeItem(prefKey()); else localStorage.setItem(prefKey(), '1'); } catch { /* אחסון חסום: ההעדפה תחול עד לרענון בלבד */ }
}

/** חייב להיקרא מתוך לחיצה של המשתמש, אחרת הדפדפן עלול לחסום את הבקשה */
export async function requestDesktopPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (!desktopSupported()) return 'unsupported';
  return Notification.requestPermission();
}

/** מציג התראה. tag מונע כפילויות: התראה חדשה עם אותו tag מחליפה את הקודמת */
export function showDesktopNotification(title: string, opts: { body?: string; tag?: string; renotify?: boolean; onClick?: () => void } = {}) {
  if (desktopPermission() !== 'granted' || !desktopWanted()) return;
  try {
    // renotify: התראה חדשה עם אותו tag (למשל הודעה נוספת באותה שיחה) מקפיצה שוב במקום להחליף בשקט
    const n = new Notification(title, { body: opts.body, tag: opts.tag, lang: 'he', dir: 'rtl', icon: '/favicon.ico', ...(opts.renotify && opts.tag ? { renotify: true } : {}) } as NotificationOptions);
    n.onclick = () => {
      window.focus();
      opts.onClick?.();
      n.close();
    };
  } catch { /* בחלק מהדפדפנים (נייד) יוצרים התראות רק דרך service worker; מתעלמים */ }
}
