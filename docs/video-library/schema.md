# סכמת מסד הנתונים

המיגרציה נמצאת ב-`server/src/media/schema.ts` ונקראת מ-`migrate()` בכל עליית שרת. היא idempotent ומוסיפה בלבד: אין `DROP` ואין שינוי עמודות קיימות. אם צריך לחזור לגרסה קודמת של הקוד, הטבלאות החדשות פשוט נשארות בלי שימוש.

| טבלה | תפקיד |
|---|---|
| `media_categories` | 8 קטגוריות ברירת מחדל, וניתנות לעריכה |
| `media_videos` | סרטון: כותרת, לקוח, `project_id`, `task_id`, קטגוריה, סטטוס, שפה, `visibility` (TEAM/RESTRICTED), אחראי, גרסה נוכחית, מחיקה רכה |
| `media_tags`, `media_video_tags` | תגיות |
| `media_versions` | גרסה: קובץ, גודל, sha256, משך, רזולוציה, קודקים, fps, `playable`, מצב עיבוד, אישור, `is_final`, `derived_from_id` |
| `media_comments` | הערות ותשובות (`parent_id`), נקודת זמן, אזכורים, `kind`, טופל, משימה מקושרת |
| `media_approvals` | היסטוריית החלטות |
| `media_assets` | כתוביות, אודיו, מסמכים, ארכיוני מקור ותמונות |
| `media_prompts`, `media_prompt_versions` | מסמכי הפקה עם היסטוריית גרסאות מלאה |
| `media_share_links`, `media_share_feedback`, `media_access_logs` | שיתוף חיצוני |
| `media_processing_jobs` | תור עיבוד |
| `media_uploads` | העלאות פתוחות או שהסתיימו |
| `employees.video_perms` | עמודה חדשה. ערך `NULL` פירושו ברירת המחדל לפי התפקיד |

## מצבים

- **סטטוס סרטון:** `DRAFT` (טיוטה), `IN_DEVELOPMENT` (בפיתוח), `IN_REVIEW` (ממתין לבדיקה), `CHANGES_REQUIRED` (נדרשים תיקונים), `AWAITING_APPROVAL` (ממתין לאישור), `APPROVED` (מאושר), `FINAL` (גרסה סופית), `SENT_TO_CLIENT` (נשלח ללקוח), `ARCHIVED` (בארכיון).
- **אישור גרסה:** `PENDING`, `APPROVED`, `REJECTED`, `CHANGES_REQUESTED`, `FINAL`.
- **עיבוד:** `PENDING`, `READY`, `FAILED`.

## שמירה אטומית

`DB.flush()` כותב ל-`attendance.sqlite.tmp-<pid>`, מבצע fsync ואז rename. הקובץ הזמני נכלל ב-`.gitignore`.
