/** פס התקדמות של משימת־אב: כמה מתתי־המשימות הושלמו */
export default function SubtaskProgress({ done, total }: { done: number; total: number }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <div className={'prog' + (done === total ? ' full' : '')} title={`${done} מתוך ${total} תתי־משימות הושלמו`}>
      <div className="prog-bar" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label="התקדמות תתי־המשימות">
        <i style={{ width: `${pct}%` }} />
      </div>
      <span>{done}/{total} תתי־משימות</span>
    </div>
  );
}
