export const TZ = 'Asia/Jerusalem';
const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const hmFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** YYYY-MM-DD לפי שעון ירושלים */
export const localDay = (iso: string | Date) => dayFmt.format(typeof iso === 'string' ? new Date(iso) : iso);
export const localMinutes = (iso: string) => {
  const [h, m] = hmFmt.format(new Date(iso)).split(':').map(Number);
  return h * 60 + m;
};
export const monthOf = (day: string) => day.slice(0, 7);
export const secondsBetween = (a: string, b: string) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 1000));

/** מוסיף ימים לתאריך YYYY-MM-DD (חישוב ב-UTC כדי לא להיות תלוי בשעון קיץ) */
export const addDays = (day: string, n: number) => {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export const dayOfWeek = (day: string) => new Date(day + 'T00:00:00Z').getUTCDay(); // 0=ראשון
export const daysInMonth = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};
export const monthRange = (month: string) => ({ from: `${month}-01`, to: `${month}-${String(daysInMonth(month)).padStart(2, '0')}` });

const partsFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});
const tzOffsetMs = (utcMs: number) => {
  const p = Object.fromEntries(partsFmt.formatToParts(new Date(utcMs)).map(x => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
};
/** ממיר "YYYY-MM-DD" + "HH:MM" בשעון ירושלים ל-Date ב-UTC */
export const localToUtc = (day: string, hhmm: string) => {
  const [y, mo, d] = day.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const first = guess - tzOffsetMs(guess);
  return new Date(guess - tzOffsetMs(first));
};
export const weekStart = (day: string) => addDays(day, -dayOfWeek(day)); // שבוע מתחיל ביום ראשון
