import type { Draft, Drafts } from './drafts';

/** מצב השמירה של שדה שנשמר לבד */
export default function SaveState({ draft, drafts, id }: { draft: Draft | undefined; drafts: Drafts; id: string }) {
  if (!draft) return null;
  if (draft.state === 'error') return (
    <div className="err-msg sa-row" role="alert">
      <span><b>לא נשמר.</b> {draft.error}</span>
      <button type="button" className="btn sm gh sa-end" onClick={() => drafts.flush(id)}>לנסות שוב</button>
    </div>
  );
  if (draft.state === 'conflict') return null; // מוצג על ידי הסעיף, עם הנוסח החדש
  return <small className="sa-saved muted">{draft.state === 'saved' ? '✓ נשמר' : 'שומר…'}</small>;
}
