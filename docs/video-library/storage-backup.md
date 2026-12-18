# אחסון, גיבוי ושחזור

## מבנה

```
MEDIA_ROOT/            (מומלץ בייצור: /home/conan/real-time-media)
  videos/      <versionId>.<ext>
  thumbnails/  <versionId>.jpg, custom-<videoId>-*.jpg
  sources/     נכסים: מסמכים, ארכיוני מקור, תמונות
  subtitles/   vtt/srt
  audio/
  temp/        <uploadId>.part (העלאות פתוחות; ניקוי אוטומטי אחרי 48 שעות)
  trash/       שמור לשימוש עתידי
```
ברירת המחדל, אם `MEDIA_ROOT` לא מוגדר, היא `DATA_DIR/media`. התיקיות נוצרות עם הרשאות 0750.

## משתני סביבה

| משתנה | ברירת מחדל | הערה |
|---|---|---|
| `MEDIA_ROOT` | `DATA_DIR/media` | |
| `MEDIA_MAX_FILE_MB` | 4096 | גודל מקסימלי לסרטון |
| `MEDIA_MAX_ASSET_MB` | 512 | |
| `MEDIA_QUOTA_GB` | 8 | מכסה כוללת לספרייה |
| `MEDIA_MIN_FREE_GB` | 6 | מקום שתמיד נשאר פנוי לשרת (FreePBX, לוגים) |
| `MEDIA_CHUNK_MB` | 8 | בין 1 ל-32 |
| `MEDIA_SHARING_ENABLED` | כבוי | `1` מפעיל. להפעיל רק אחרי שיש פרסום HTTPS מאושר |
| `MEDIA_PUBLIC_BASE_URL` | — | הכתובת הציבורית לקישורים |
| `MEDIA_TRANSCODE_ENABLED` | כבוי | `1` מפעיל המרה ל-MP4 |
| `MEDIA_TRASH_RETENTION_DAYS` | 30 | |
| `FFMPEG_PATH` / `FFPROBE_PATH` | `ffmpeg` / `ffprobe` | |
| `MEDIA_LOW_PRIORITY` | פעיל | `0` מבטל `nice` ו-`ionice` |
| `MEDIA_TOOL_TIMEOUT_SEC` | 120 | |

## הערכת הדיסק בשרת הייצור (נבדק ב-18.12.2026, קריאה בלבד)

- `/dev/sda2`: ‏38G, מתוכם 17G פנויים (54%). אין מחיצה נפרדת ל-`/home`. FreePBX, Asterisk, MariaDB, Conan-Contacts ו-CONAN BACKUP MONITOR יושבים על אותו דיסק.
- **המסקנה:** הדיסק מתאים לספרייה קטנה בלבד, כלומר עשרות סרטונים קצרים בגבולות המכסה של 8GB, כשלפחות 6GB תמיד נשארים פנויים. **לספרייה גדולה יותר צריך נפח ייעודי**: דיסק וירטואלי נוסף, למשל 200GB, שמוצמד ל-`/home/conan/real-time-media`. אחרי ההצמדה מגדילים את `MEDIA_QUOTA_GB`. השינוי לא דורש שינוי בקוד.
- כשהמכסה או המקום הפנוי מתמלאים, ההעלאה נחסמת מראש עם הודעה ברורה, ולא באמצע הכתיבה.

## גיבוי

**מצב קיים:** CONAN BACKUP MONITOR (`conan-backup-monitor-web.service`, פורט 8090) מנטר תוצאות גיבוי של Acronis Cyber Protect Cloud אצל לקוחות. **הוא לא מגבה את Real-Time**, ולא שינינו אותו. הגיבוי היחיד של `real-time-data` הוא עותק ה-SQLite ש-`update-real-time.sh` יוצר בכל עדכון.

**המלצה. דורשת אישור ואינה מיושמת:**
1. **מסד:** עותק יומי של `attendance.sqlite` (קטן, פחות מ-1MB), למשל ב-cron של המשתמש conan בשעה 02:30: `cp` לקובץ עם חותמת זמן ב-`~/real-time-backups/`, ושמירה של 30 יום. השמירה האטומית מבטיחה שהעותק תמיד עקבי.
2. **מדיה:** ‏`rsync -a --delete-after` של `MEDIA_ROOT` ליעד מחוץ לשרת (NAS או שיתוף Windows), בלילה ובעדיפות נמוכה. שמות הקבצים לא משתנים, ולכן הסנכרון אינקרמנטלי.
3. **ניטור:** אם על השרת יש סוכן Acronis, להוסיף את `/home/conan/real-time-data` ואת `MEDIA_ROOT` לתוכנית הגיבוי, וכך הם יופיעו גם ב-CONAN BACKUP MONITOR.

## שחזור

1. עוצרים את השירות: `pkill -u conan -f "tsx [s]rc/index.ts"`. ה-cron יפעיל אותו מחדש תוך דקה, לכן מבצעים את השחזור מיד.
2. מחזירים את `attendance.sqlite` מהגיבוי.
3. מחזירים את `MEDIA_ROOT` (rsync בכיוון ההפוך).
4. אחרי שהשרת עולה, נכנסים ל"ספריית סרטונים ← ניהול ← מצב האחסון". המסך מציג קבצים חסרים (רשומה בלי קובץ) וקבצים יתומים (קובץ בלי רשומה).
