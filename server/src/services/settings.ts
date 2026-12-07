import { DB } from '../db';

export interface Settings {
  workdayStart: string;       // "09:00"
  lateThresholdMin: number;
  weeklyTargetHours: number;
  maxOpenShiftHours: number;
  regularDailyHours: number;
  overtime1Factor: number;    // 125%
  overtime1Hours: number;     // שעתיים ראשונות
  overtime2Factor: number;    // 150%
  hebrewCalendar: boolean;
  breaksCountAsWork: boolean;
}
export const DEFAULT_SETTINGS: Settings = {
  workdayStart: '09:00', lateThresholdMin: 10, weeklyTargetHours: 42, maxOpenShiftHours: 14,
  regularDailyHours: 8, overtime1Factor: 1.25, overtime1Hours: 2, overtime2Factor: 1.5,
  hebrewCalendar: true, breaksCountAsWork: false,
};

export function getSettings(db: DB): Settings {
  const r = db.get('SELECT data FROM settings WHERE id=1');
  return { ...DEFAULT_SETTINGS, ...(r ? JSON.parse(r.data) : {}) };
}
export function saveSettings(db: DB, s: Settings) {
  db.run('INSERT INTO settings(id,data) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data', [JSON.stringify(s)]);
}
