import { HebrewCalendar, flags, HDate } from '@hebcal/core';
import { addDays, dayOfWeek } from './time';

/** יום מיוחד: השם לתצוגה, והאם הוא יום טוב (שאסור בו בעבודה) */
interface Special { name: string; yomTov: boolean }
const cache = new Map<number, Map<string, Special>>();

/** חגים וימים מיוחדים לשנה לועזית: תאריך -> שם (יום טוב / תענית / חול המועד) */
function holidaysOfYear(year: number): Map<string, Special> {
  const hit = cache.get(year);
  if (hit) return hit;
  const map = new Map<string, Special>();
  const events = HebrewCalendar.calendar({
    year, isHebrewYear: false, il: true, noMinorFast: false, noModern: true, noSpecialShabbat: true,
  });
  for (const ev of events) {
    const f = ev.getFlags();
    if (f & (flags.CHAG | flags.CHOL_HAMOED | flags.MAJOR_FAST | flags.MINOR_FAST)) {
      const d = ev.getDate().greg();
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      // יום טוב לפי הדגל של hebcal ולא לפי השם: השמות מנוקדים, ובדיקת טקסט כמו /צום/ לא תופסת "צוֹם"
      const prev = map.get(key);
      map.set(key, { name: prev?.name ?? ev.render('he'), yomTov: (prev?.yomTov ?? false) || !!(f & flags.CHAG) });
    }
  }
  cache.set(year, map);
  return map;
}

export interface DayInfo { blocked: boolean; shabbat: boolean; holiday?: string; short: boolean; hebrewDate: string }

export function dayInfo(day: string, useHebrew = true): DayInfo {
  const dow = dayOfWeek(day);
  const shabbat = dow === 6;
  const hd = new HDate(new Date(day + 'T12:00:00')).renderGematriya().replace(/[֑-ׇ]/g, '');
  if (!useHebrew) return { blocked: false, shabbat: false, short: false, hebrewDate: hd };
  const hol = holidaysOfYear(Number(day.slice(0, 4)));
  const today = hol.get(day);
  // חסימה מלאה: שבת ויום טוב. תעניות וחול המועד אינם חסומים אך מסומנים.
  const yomTov = !!today?.yomTov;
  const erev = !!hol.get(addDays(day, 1))?.yomTov;
  return { blocked: shabbat || yomTov, shabbat, holiday: today?.name, short: dow === 5 || erev, hebrewDate: hd };
}
