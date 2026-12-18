# סביבת פיתוח

דרישות: Node 22 ומעלה, ו-ffmpeg/ffprobe ב-PATH. ב-Windows: `winget install Gyan.FFmpeg`.

```bash
cd client && npm install && npm run build      # או npm run dev (Vite, proxy ל-3000)
cd ../server && npm install
# מסד דמו נקי בתיקייה זמנית. לעולם לא להשתמש בעותק של מסד הייצור
DATA_DIR=/tmp/rt-dev SEED_DEMO=1 ADMIN_PASSWORD=<סיסמת בדיקה> PORT=3150 \
  MEDIA_SHARING_ENABLED=1 MEDIA_PUBLIC_BASE_URL=http://localhost:3150 MEDIA_MIN_FREE_GB=1 \
  npx tsx src/index.ts
```

ב-`SEED_DEMO=1` נוצרים גם שלושה עובדי דמו (`seed.ts`). אפשר ליצור סרטון בדיקה:

```bash
ffmpeg -f lavfi -i testsrc2=size=1280x720:rate=25:duration=12 -f lavfi -i sine=frequency=440:duration=12 \
  -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest demo.mp4
```

## בדיקות

```bash
cd server && npm test          # vitest. ‏126 בדיקות, מתוכן 39 של הספרייה (media.test.ts)
npx tsc --noEmit               # בדיקת טיפוסים, כולל קבצי הבדיקות
cd ../client && npm run build  # tsc ואחריו vite build
```

- `server/test/media.test.ts` משתמש בכלי ffmpeg מזויפים ובקובצי MP4 מזויפים, כך שהבדיקות לא תלויות במערכת. בדיקה אחת מריצה את ffmpeg האמיתי, ומדלגת על עצמה (`skipIf`) כשהכלי לא מותקן.
- מה הבדיקות מכסות: הרשאות ו-IDOR, CSRF (Origin), העלאה במקטעים והמשכה, זיהוי תוכן, כפילויות, מכסה, Range, גרסאות, החלטות, הערות ומשימות, פרומפטים וזיהוי סודות, שיתוף (כבוי, סיסמה, תפוגה, ביטול, מגבלת צפיות), מחיקה רכה, שחזור, purge ותחזוקה.
- E2E בדפדפן (בוצע ידנית ב-18.12.2026 בשרת מקומי עם מסד דמו): העלאה, תמונה ממוזערת, ניגון עם Range, הערה עם נקודת זמן, אישור, גרסה 2, שיתוף ודף לקוח עם משוב, סביבת פרומפטים וחסימת סוד, ניהול, סרטוני פרויקט, ואכיפת הרשאות לעובד. צילומים ב-`screenshots/`.
