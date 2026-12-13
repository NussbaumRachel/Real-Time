export interface Seg { from: number; to: number; kind: 'w' | 'b' }

const C = 110; // מרכז הלוח (viewBox 220x220)
const HOUR_MS = 3600_000;

const rad = (deg: number) => (deg * Math.PI) / 180;
const pt = (r: number, deg: number) => ({ x: C + r * Math.cos(rad(deg)), y: C + r * Math.sin(rad(deg)) });
/** זווית על הלוח (0 = שעה 12, עם כיוון השעון) לרגע נתון */
const clockAngle = (ms: number) => {
  const d = new Date(ms);
  return ((d.getHours() % 12) + d.getMinutes() / 60 + d.getSeconds() / 3600) * 30;
};

/** קשת או גזרה בלוח, לפי נקודת התחלה ומשך. עד סיבוב אחד פחות קצת, כדי שה-SVG לא יתנוון */
function arc(r: number, startDeg: number, sweepDeg: number, wedge: boolean) {
  const s = pt(r, startDeg - 90);
  const e = pt(r, startDeg + sweepDeg - 90);
  const large = sweepDeg > 180 ? 1 : 0;
  const a = `A ${r} ${r} 0 ${large} 1 ${e.x.toFixed(2)} ${e.y.toFixed(2)}`;
  return wedge ? `M ${C} ${C} L ${s.x.toFixed(2)} ${s.y.toFixed(2)} ${a} Z` : `M ${s.x.toFixed(2)} ${s.y.toFixed(2)} ${a}`;
}

/** שעון מחוגים: השעה הנוכחית, ועליו צבועות שעות העבודה וההפסקות של 12 השעות האחרונות */
export default function AnalogClock({ now, segs, plain }: { now: number; segs: Seg[]; plain?: boolean }) {
  const d = new Date(now);
  const h = d.getHours(), m = d.getMinutes(), s = d.getSeconds();
  const hourDeg = ((h % 12) + m / 60) * 30;
  const minDeg = (m + s / 60) * 6;
  const secDeg = s * 6;

  const parts = segs.flatMap(sg => {
    const from = Math.max(sg.from, now - 12 * HOUR_MS);
    const sweep = Math.min(359.9, ((sg.to - from) / HOUR_MS) * 30);
    if (sweep < 0.3) return [];
    return [{ kind: sg.kind, start: clockAngle(from), sweep }];
  });
  const label = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

  return (
    <div className={'analog' + (plain ? ' plain' : '')}>
      <svg viewBox="0 0 220 220" role="img" aria-label={`שעון מחוגים: ${label}. שעות העבודה צבועות בירוק וההפסקות בכתום`}>
        <circle cx={C} cy={C} r="100" className="ac-face" />
        <circle cx={C} cy={C} r="88" className="ac-ring" />
        {parts.map((p, i) => <path key={'w' + i} d={arc(82, p.start, p.sweep, true)} className={p.kind === 'w' ? 'ac-wedge-w' : 'ac-wedge-b'} />)}
        {parts.map((p, i) => <path key={'a' + i} d={arc(88, p.start, p.sweep, false)} className={p.kind === 'w' ? 'ac-arc-w' : 'ac-arc-b'} />)}
        {Array.from({ length: 12 }, (_, i) => (
          <line key={i} x1={C} y1="18" x2={C} y2={i % 3 === 0 ? 27 : 24} transform={`rotate(${i * 30} ${C} ${C})`} className={i % 3 === 0 ? 'ac-tick big' : 'ac-tick'} />
        ))}
        {([[12, 110, 40], [3, 180, 110], [6, 110, 180], [9, 40, 110]] as const).map(([n, x, y]) => (
          <text key={n} x={x} y={y} className="ac-num" textAnchor="middle" dominantBaseline="central">{n}</text>
        ))}
        <line x1={C} y1={C} x2={C} y2="64" transform={`rotate(${hourDeg} ${C} ${C})`} className="ac-hour" />
        <line x1={C} y1={C} x2={C} y2="44" transform={`rotate(${minDeg} ${C} ${C})`} className="ac-min" />
        <line x1={C} y1="120" x2={C} y2="38" transform={`rotate(${secDeg} ${C} ${C})`} className="ac-sec" />
        <circle cx={C} cy={C} r="5" className="ac-pivot" />
        <circle cx={C} cy={C} r="2" fill="#fff" />
      </svg>
      {!plain && (
        <div className="legend">
          <span><i className="lg-w" />שעות עבודה</span>
          <span><i className="lg-b" />הפסקה</span>
        </div>
      )}
    </div>
  );
}
