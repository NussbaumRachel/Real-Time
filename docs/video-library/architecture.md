# ארכיטקטורה

```
client/src/views/media/          server/src/media/
  Library.tsx   דשבורד+רשת/טבלה    routes.ts    /api/media/*   (אחרי auth)
  UploadCenter  העלאה במקטעים  ──►  share.ts     /api/share/*   (ציבורי, כבוי כברירת מחדל)
  Player.tsx    נגן מותאם          jobs.ts      תור עיבוד (PROBE/THUMBNAIL/TRANSCODE)
  VideoPage     הערות/גרסאות/…      tools.ts     ffprobe/ffmpeg דרך spawn ללא shell
  Workspace     פרומפטים ונכסים     files.ts     MediaStore, זיהוי תוכן, safeJoin
  SharePanel    יצירת קישורים       perms.ts     videos:* והרשאת צפייה בסרטון
  SharePage     דף הלקוח /share/…   secrets.ts   זיהוי והסתרת מפתחות
  MediaAdmin    ניהול               schema.ts    מיגרציות
  ProjectVideos בתוך פרויקטים       config.ts    משתני סביבה
                                    runtime.ts   חיבור הכול + socket
```

## העלאה

1. `POST /api/media/uploads` עם שם, גודל ומטרה (סרטון חדש, גרסה או נכס). השרת בודק הרשאה, סיומת, גודל מקסימלי, מכסה ומקום פנוי. המקום הפנוי מחושב כמקום בדיסק פחות `MEDIA_MIN_FREE_GB` ופחות העלאות פתוחות.
2. `PUT /api/media/uploads/:id?offset=N` מקבל גוף octet-stream של עד `MEDIA_CHUNK_MB` (ברירת מחדל 8MB) ומזרים אותו לקובץ `temp/<id>.part`. אם ה-offset לא תואם, השרת מחזיר 409 עם `received`, והלקוח ממשיך מאותה נקודה. כך עובדת ההמשכה אחרי ניתוק.
3. `POST /uploads/:id/complete`:
   - קורא את ה-magic bytes ובודק שזה באמת וידאו (או כתוביות, תמונה וכו').
   - מחשב SHA-256. אם אותו קובץ כבר קיים בספרייה, השרת מחזיר 409 עם פרטי הכפילות, והמשתמש יכול לבחור "להעלות בכל זאת".
   - מעביר את הקובץ (rename) ל-`videos/<versionId>.<ext>`.
   - יוצר שורות במסד ומכניס עבודות PROBE ו-THUMBNAIL לתור.

## תור עיבוד

`media_processing_jobs` נשמר במסד, כך שהתור שורד הפעלה מחדש: `jobs.recover()` מחזיר עבודות RUNNING למצב QUEUED. רצה עבודה אחת בכל פעם. כל קריאה ל-ffprobe או ל-ffmpeg רצה דרך `spawn` עם מערך ארגומנטים, בלי shell, עם `nice -n 15 ionice -c 3` ועם timeout (`MEDIA_TOOL_TIMEOUT_SEC`). כשעבודה מסתיימת, נשלח `video:updated` ב-Socket.IO והמסך מתעדכן.

## ניגון

`GET /versions/:id/stream` משתמש ב-`res.sendFile`, שתומך ב-HTTP Range (206). לפני הזרמה השרת בודק הרשאת צפייה בסרטון. נתיב הקובץ לא נחשף ללקוח. אם הקובץ לא ניתן לניגון בדפדפן (למשל ProRes או MKV עם HEVC), מוצגת הודעה ברורה ואפשרות להמיר ל-MP4 (H.264/AAC). ההמרה זמינה רק אם הופעלה בשרת. אחרת מוצגת פקודת ffmpeg להמרה ידנית.

## גרסאות

גרסה לעולם לא נדרסת. כל העלאה יוצרת `media_versions` חדשה עם מספר רץ. "שחזור" הופך גרסה ישנה לנוכחית ולא מוחק דבר. גם המרה יוצרת גרסה חדשה (`derived_from_id`).

## בקרה ואישורים

הערות יכולות לכלול נקודת זמן, אזכורים (`video:mention` לעובד שהוזכר) וסוג (הערה או בקשת תיקון). אפשר לסמן הערה כטופלה או ליצור ממנה משימה במודול המשימות הקיים, בטבלה `tasks`. החלטות על גרסה (אושר, נדחה, נדרשים תיקונים, סופי) נשמרות ב-`media_approvals` ומעדכנות את סטטוס הסרטון.

## שיתוף חיצוני

הקישור מכיל טוקן של 32 בתים אקראיים (base64url). במסד נשמר רק ה-sha256 שלו, והטוקן המלא מוצג למשתמש פעם אחת בלבד. אפשר להגדיר סיסמה (bcrypt), תאריך תפוגה, מספר צפיות מקסימלי, הורדה ומשוב. אחרי פתיחת הקישור נוצרת cookie חתומה (JWT, 4 שעות, path `/api/share`). ביומן נשמר רק hash יומי של ה-IP, ב-HMAC. מוגדרות הגבלות קצב, והכותרות כוללות `noindex` ו-`no-referrer`. כל עוד `MEDIA_SHARING_ENABLED` לא מוגדר, כל `/api/share/*` מחזיר 404.
