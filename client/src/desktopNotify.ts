/** התראות שולחן עבודה (Web Notifications): מופיעות גם כשהחלון ברקע, ובלחיצה פותחות את המערכת במקום הנכון */

export const desktopSupported = () => typeof window !== 'undefined' && 'Notification' in window;
export const desktopPermission = (): NotificationPermission | 'unsupported' => (desktopSupported() ? Notification.permission : 'unsupported');

/** חייב להיקרא מתוך לחיצה של המשתמש, אחרת הדפדפן עלול לחסום את הבקשה */
export async function requestDesktopPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (!desktopSupported()) return 'unsupported';
  return Notification.requestPermission();
}

/** מציג התראה. tag מונע כפילויות: התראה חדשה עם אותו tag מחליפה את הקודמת */
export function showDesktopNotification(title: string, opts: { body?: string; tag?: string; onClick?: () => void } = {}) {
  if (desktopPermission() !== 'granted') return;
  try {
    const n = new Notification(title, { body: opts.body, tag: opts.tag, lang: 'he', dir: 'rtl', icon: '/favicon.ico' });
    n.onclick = () => {
      window.focus();
      opts.onClick?.();
      n.close();
    };
  } catch { /* בחלק מהדפדפנים (נייד) יוצרים התראות רק דרך service worker; מתעלמים */ }
}
