import { Settings } from './settings';

/** כל הסכומים באגורות (מספרים שלמים) כדי להימנע משגיאות float. */
export interface DayHours { day: string; netSeconds: number }
export interface PayInput {
  payType: 'HOURLY' | 'MONTHLY';
  rateAgorot: number;
  days: DayHours[];
  workdaysInMonth: number;
  approvedLeaveDays: number;
}
export interface PayResult {
  workedDays: number; totalHours: number; regularHours: number; ot125Hours: number; ot150Hours: number;
  baseAgorot: number; overtimeAgorot: number; grossAgorot: number;
}

const round = (n: number) => Math.round(n);

export function splitDay(netSeconds: number, s: Settings) {
  const h = netSeconds / 3600;
  const regular = Math.min(h, s.regularDailyHours);
  const over = Math.max(0, h - s.regularDailyHours);
  const ot1 = Math.min(over, s.overtime1Hours);
  const ot2 = Math.max(0, over - s.overtime1Hours);
  return { regular, ot1, ot2 };
}

export function computePay(inp: PayInput, s: Settings): PayResult {
  let regular = 0, ot1 = 0, ot2 = 0;
  const worked = inp.days.filter(d => d.netSeconds > 0);
  for (const d of worked) {
    const x = splitDay(d.netSeconds, s);
    regular += x.regular; ot1 += x.ot1; ot2 += x.ot2;
  }
  const out: PayResult = {
    workedDays: worked.length, totalHours: regular + ot1 + ot2, regularHours: regular, ot125Hours: ot1, ot150Hours: ot2,
    baseAgorot: 0, overtimeAgorot: 0, grossAgorot: 0,
  };
  if (inp.payType === 'HOURLY') {
    out.baseAgorot = round(regular * inp.rateAgorot);
    out.overtimeAgorot = round(ot1 * inp.rateAgorot * s.overtime1Factor) + round(ot2 * inp.rateAgorot * s.overtime2Factor);
  } else {
    const paidDays = Math.min(inp.workdaysInMonth, worked.length + inp.approvedLeaveDays);
    out.baseAgorot = inp.workdaysInMonth > 0 ? round((inp.rateAgorot * paidDays) / inp.workdaysInMonth) : 0;
    out.overtimeAgorot = 0; // שכר גלובלי: שעות נוספות לא מחושבות אוטומטית
  }
  out.grossAgorot = out.baseAgorot + out.overtimeAgorot;
  return out;
}
