# ספריית סרטונים: מרכז סרטוני הדמיה ותדמית

מודול בתוך אפליקציית Real-Time Developments הקיימת. זו לא אפליקציה נפרדת: אותו שרת Express, אותו מסד SQLite (sql.js), אותה התחברות (JWT ב-cookie), אותם עובדים, פרויקטים ומשימות.

| מסמך | תוכן |
|---|---|
| [architecture.md](architecture.md) | ארכיטקטורה, זרימות, תור עיבוד |
| [schema.md](schema.md) | טבלאות ומיגרציות |
| [api.md](api.md) | כל נקודות הקצה |
| [permissions-security.md](permissions-security.md) | הרשאות `videos:*` ובקרות אבטחה |
| [storage-backup.md](storage-backup.md) | אחסון, מכסות, גיבוי ושחזור |
| [deployment.md](deployment.md) | תוכנית פריסה לייצור ו-rollback |
| [dev-setup.md](dev-setup.md) | הרצה מקומית ובדיקות |
| [user-guide.he.md](user-guide.he.md) | מדריך למשתמש |
| [admin-guide.he.md](admin-guide.he.md) | מדריך למנהל |
| [limitations-roadmap.md](limitations-roadmap.md) | מגבלות ידועות ותוכנית המשך |
| [screenshots/](screenshots/) | צילומי מסך מבדיקת E2E מקומית, עם נתוני דמו בלבד |

## עקרונות

- **אפס תלויות חדשות.** אין שינוי ב-`package.json`, לא בשרת ולא בלקוח. ffmpeg ו-ffprobe הם כלי מערכת שכבר מותקנים בשרת (`/usr/bin`).
- **המסד לא הוחלף.** הוספנו טבלאות `media_*` ועמודה אחת `employees.video_perms`. כל השינויים הם תוספות, בתבנית `CREATE TABLE IF NOT EXISTS` ו-`ALTER TABLE ADD COLUMN`.
- **שמירת המסד אטומית.** כתיבה לקובץ זמני, fsync ואז rename, כך שקריסה באמצע הכתיבה לא משחיתה את `attendance.sqlite`.
- **קבצי הווידאו לא נכנסים למסד.** הם נשמרים בדיסק תחת `MEDIA_ROOT` בשם שהשרת מייצר. במסד נשמרים רק מטא־נתונים.
- **שיתוף חיצוני כבוי כברירת מחדל** (`MEDIA_SHARING_ENABLED` לא מוגדר). לא נפתחו פורטים, ולא שונו FortiGate, Cloudflare או חומת האש.
- **המרת וידאו כבויה כברירת מחדל.** חילוץ מטא־נתונים ותמונות ממוזערות רץ בעדיפות נמוכה (`nice` + `ionice`), עבודה אחת בכל פעם.
