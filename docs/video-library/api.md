# API

כל נקודות הקצה תחת `/api/media` דורשות התחברות, כלומר cookie `token`, וגם `videos:view`. בקשות שמשנות נתונים (POST, PUT, PATCH, DELETE) עם כותרת `Origin` שלא שייכת לשרת נדחות ב-403, כהגנה מפני CSRF. שגיאות חוזרות כ-`{ error }` בעברית, ולפעמים עם שדות נוספים כמו `duplicate`, `secrets` או `received`.

## מטא־נתונים והגדרות
| שיטה | נתיב | הרשאה | הערות |
|---|---|---|---|
| GET | `/config` | view | הרשאות המשתמש, סיומות מותרות, גודל מקסימלי, גודל מקטע, האם שיתוף והמרה פעילים |
| GET/POST/PATCH | `/categories[/:id]` | view / manage | |
| GET | `/tags`, `/customers` | view | השלמה אוטומטית |
| GET | `/storage` | view | נפח בשימוש, מכסה, מקום פנוי, אזהרות |
| GET/PUT | `/permissions[/:employeeId]` | manage | `{perms: VideoPerm[] \| null}`; ‏`null` מחזיר לברירת המחדל |
| GET | `/dashboard` | view | מדדים ורשימות של "הועלו לאחרונה" ו"עודכנו לאחרונה" |
| GET | `/health` | manage | כלים, תור עבודות, קבצים יתומים וחסרים |

## סרטונים
| שיטה | נתיב | הרשאה |
|---|---|---|
| GET | `/videos?q&status&categoryId&projectId(=none)&customer&tag&responsibleId&language&sort&dir&page&pageSize&deleted` | view |
| GET | `/videos/:id` | view, ובנוסף נדרשת הרשאת צפייה בסרטון עצמו |
| POST | `/videos` | upload |
| PATCH | `/videos/:id` | edit |
| DELETE | `/videos/:id` | delete. מחיקה רכה, לסל המחזור |
| POST | `/videos/:id/restore` | delete |
| DELETE | `/videos/:id/purge` | manage. מחיקה סופית של הקבצים |

## העלאות (במקטעים)
| שיטה | נתיב | הערות |
|---|---|---|
| POST | `/uploads` | `{name,size,purpose:'NEW_VIDEO'\|'VERSION'\|'ASSET', ...}`. upload נדרש לסרטון או לגרסה, manage_sources לנכס |
| GET | `/uploads/:id` | כמה התקבל עד עכשיו, לצורך המשכה |
| PUT | `/uploads/:id?offset=N` | גוף `application/octet-stream`. אם ה-offset שגוי מוחזר 409 עם `received` |
| DELETE | `/uploads/:id` | ביטול |
| POST | `/uploads/:id/complete` | `{force?}`. אם הקובץ כפול מוחזר 409 עם `duplicate` |

## גרסאות וניגון
| שיטה | נתיב | הרשאה |
|---|---|---|
| PATCH | `/versions/:id` | edit (תווית, תיאור) |
| POST | `/versions/:id/current` | edit (שחזור או הפיכה לנוכחית) |
| POST | `/versions/:id/final` | approve |
| POST | `/versions/:id/decision` | approve, עם `{decision, note}` |
| POST | `/versions/:id/transcode` | edit או upload. מחזיר 503 אם ההמרה כבויה |
| GET | `/versions/:id/stream` | view. תומך ב-Range |
| GET | `/versions/:id/download` | download |
| GET/POST | `/versions/:id/thumbnail` | view / edit, עם `{atSec}` |
| GET | `/videos/:id/thumbnail` | view |
| POST/DELETE | `/videos/:id/thumbnail-upload`, `/videos/:id/custom-thumbnail` | edit. תמונה עד 5MB, עם בדיקת תוכן |

## הערות, פרומפטים ונכסים
| שיטה | נתיב | הרשאה |
|---|---|---|
| GET/POST | `/videos/:id/comments` | view. כולל rate limit |
| PATCH/DELETE | `/comments/:id` | הכותב, או מי שיש לו approve/manage |
| POST | `/comments/:id/task` | edit. יוצר משימה ב-`tasks` |
| GET/POST | `/videos/:id/prompts` | view_sources / manage_sources |
| PUT | `/prompts/:id` | manage_sources. מחזיר 422 עם `secrets` אם נמצא מפתח, אלא אם נשלח `redact:true` |
| GET | `/prompts/:id/revisions` | view_sources |
| GET | `/videos/:id/assets`, `/assets/:id/file`, `/assets/:id/vtt` | view_sources, או view לכתוביות. הקובץ נשלח תמיד כ-attachment |
| DELETE | `/prompts/:id`, `/assets/:id` | manage_sources |

## שיתוף
| שיטה | נתיב | הרשאה |
|---|---|---|
| GET | `/videos/:id/shares` | share |
| POST | `/versions/:id/shares` | share. מחזיר 503 אם השיתוף כבוי ו-409 אם הגרסה לא אושרה. הטוקן מוחזר פעם אחת בלבד |
| POST | `/shares/:id/revoke`, GET `/shares/:id/activity` | share |

### ציבורי (`/api/share/:token`)
`GET /`, `POST /unlock` (10 ניסיונות ב-15 דקות), `GET /stream`, `GET /thumbnail`, `GET /download` (רק אם הוגדר), `POST /feedback` (10 ב-10 דקות). כשהשיתוף כבוי כל הנתיבים מחזירים 404. קישור שבוטל, שפג תוקפו או שמוצו בו הצפיות מחזיר 410.

## אירועי Socket.IO
- `video:updated`, לכולם: `{videoId}`, אחרי שעבודת עיבוד מסתיימת.
- `video:mention`, לעובד שהוזכר: `{videoId, videoTitle, authorName, body, commentId}`.
