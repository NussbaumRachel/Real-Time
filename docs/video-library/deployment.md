# תוכנית פריסה לייצור, ממתינה לאישור

> לא בוצע שום שינוי בשרת הייצור. כל מה שמופיע כאן הוא הצעה, ויבוצע רק אחרי אישור מפורש.

## מצב השרת (נבדק בקריאה בלבד ב-18.12.2026)
- 192.168.12.16 (Free-PBX-conan): ‏4 ליבות, 3.8GB RAM (2.7GB זמינים), דיסק 38G עם 17G פנויים.
- האפליקציה רצה כמשתמש `conan` עם `~/node22/bin/node` ו-`tsx src/index.ts`, על פורט 3100. cron של המשתמש מפעיל אותה מחדש אם היא נופלת.
- `~/update-real-time.sh` מבצע git pull (ff-only), בונה, עוצר את התהליך ומגבה את ה-SQLite. ה-cron מעלה אותו מחדש.
- ffmpeg 5.1, ffprobe, ‏nice ו-ionice קיימים ב-`/usr/bin`.
- הענף בייצור הוא `main` ב-`a97bd59`, והוא נקי.

## מה משתנה
- קוד בלבד: הענף `feature/digital-video-library`, שני קומיטים מעל `a97bd59`. **אין תלויות חדשות.**
- המסד מקבל טבלאות `media_*` ועמודה `employees.video_perms`. אלה תוספות בלבד.
- תיקייה חדשה: `/home/conan/real-time-media`.
- משתנה סביבה חדש אחד ב-`~/real-time.env`: ‏`MEDIA_ROOT=/home/conan/real-time-media`. השיתוף וההמרה נשארים כבויים.
- **ללא** שינוי ב-Apache, Asterisk, FreePBX, MariaDB, חומת אש, FortiGate, Cloudflare או crontab.

## שלבים

1. **גיבוי:** יוצרים `tar` של `~/real-time-data`, `~/real-time.env` והסקריפטים לתיקייה `~/real-time-backups/pre-video-<תאריך>/`. רושמים את ה-commit הנוכחי (`a97bd59`).
2. **העברת הקוד בלי לגעת ב-main ב-GitHub.** יש שתי אפשרויות:
   - א. **מומלץ:** יוצרים `git bundle` מקומי, מעתיקים אותו ב-scp, ובשרת מריצים `git fetch <bundle> feature/digital-video-library` ואחר כך `git checkout feature/digital-video-library`. כך לא דוחפים לשום remote.
   - ב. דוחפים את הענף ל-GitHub (`origin`) ופותחים PR. זו פעולה חיצונית ונדרש לה אישור נפרד.
3. **בנייה:** `cd client && npm ci --include=dev && npm run build`, ואחר כך `cd ../server && npm ci --include=dev`. קבצי ה-lock לא השתנו.
4. **הגדרה:** `mkdir -m 750 ~/real-time-media`, ואחר כך מוסיפים `MEDIA_ROOT=…` ל-`~/real-time.env`.
5. **הפעלה מחדש של Real-Time בלבד:** `pkill -u conan -f "tsx [s]rc/index.ts"`. ה-cron מעלה את השירות תוך דקה. לא מפעילים מחדש את השרת ולא שירותים אחרים.
6. **אימות:**
   - בלוג מופיעה השורה "ספריית סרטונים: ffprobe זמין, ffmpeg זמין; שיתוף חיצוני כבוי".
   - `curl -s localhost:3100/api/media/config` מחזיר 401, כלומר הנתיב קיים ומוגן.
   - התחברות, בדיקה שהלשונית מופיעה, העלאת סרטון קצר וניגון שלו.
   - בדיקה שהנוכחות, המשימות והפרויקטים עובדים כרגיל.
   - `asterisk -rx "core show uptime"` (קריאה בלבד) לא השתנה.

## Rollback
1. `git checkout main` (‏`a97bd59`), ואחר כך בונים מחדש את הלקוח.
2. מסירים את `MEDIA_ROOT` מ-`real-time.env`, או משאירים אותו: לקוד הישן הוא לא מזיק.
3. `pkill …` וה-cron מעלה מחדש.
4. המסד: הטבלאות החדשות לא מפריעות לקוד הישן. אם צריך, מחזירים את `attendance.sqlite` מהגיבוי של שלב 1.
5. התיקייה `real-time-media` נשארת כמו שהיא עד שמחליטים מה לעשות בה.

זמן השבתה צפוי: עד דקה, בזמן ההפעלה מחדש של Real-Time בלבד.
