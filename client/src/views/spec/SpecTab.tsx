import { FormEvent, useRef, useState } from 'react';
import { api, ApiError } from '../../api';
import { useSpecPage } from './context';
import { ConflictError, isLocal, useDraft, useDraftsVersion } from './drafts';
import SaveState from './SaveState';
import type { Section, SpecState } from './types';
import Versions from './Versions';

type Text = { title: string; body: string };
const sectionKey = (id: string) => `s:${id}`;
const lines = (s: string) => Math.min(24, Math.max(3, s.split('\n').length + Math.floor(s.length / 110)));

function SectionCard({ section: s }: { section: Section }) {
  const { base, drafts, call, reload, act, isBusy, notify } = useSpecPage();
  const key = sectionKey(s.id);
  const token = String(s.revision);
  const draft = useDraft<Text>(drafts, key);
  const local = draft && isLocal(draft, token) ? draft : undefined;
  const text: Text = local ? local.value : s;

  const save = async (v: Text, revision: string) => {
    if (!v.title.trim()) throw new Error('צריך לכתוב שם לסעיף.');
    try {
      const spec = await call(`/sections/${s.id}`, { method: 'PATCH', body: { title: v.title.trim(), body: v.body, revision: Number(revision) } });
      return String(spec.sections.find(x => x.id === s.id)?.revision ?? revision);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 409) throw e;
      // 409 הוא גם "האפיון אושר". התנגשות היא רק כשהסעיף עצמו השתנה
      const now = await api<SpecState>(base);
      const changed = now.spec?.sections.find(x => x.id === s.id);
      if (now.spec?.stage !== 'APPROVED' && changed && String(changed.revision) !== revision) { await reload(); throw new ConflictError(e.message); }
      throw e;
    }
  };
  const set = (p: Partial<Text>) => drafts.edit(key, { title: text.title, body: text.body, ...p }, token, save);
  const remove = () => act(key, async () => {
    await drafts.flush(key);
    await call(`/sections/${s.id}`, { method: 'DELETE' });
    drafts.drop(key);
    notify('הסעיף נמחק', false, { label: 'ביטול הפעולה', run: () => act(key, () => call(`/sections/${s.id}/restore`)) });
  });

  return (
    <section className="sa-card sa-section" aria-label={s.title}>
      <div className="sa-row">
        <input className="sa-title" value={text.title} maxLength={200} aria-label="שם הסעיף" onChange={e => set({ title: e.target.value })} />
        {s.updatedByAgent && <span className="sa-pill new">עודכן על ידי הסוכן</span>}
      </div>
      <textarea value={text.body} maxLength={50_000} rows={lines(text.body)} aria-label={`תוכן הסעיף ${text.title}`} onChange={e => set({ body: e.target.value })} />
      {local?.state === 'conflict' && (
        <div className="sa-note" role="alert">
          <b>הסעיף השתנה בזמן שערכת אותו.</b> מה שהקלדת נשאר כאן ועוד לא נשמר. הנוסח החדש במערכת:
          <div className="sa-other"><b>{s.title}</b>{'\n'}{s.body}</div>
          <div className="sa-row">
            <button type="button" className="btn sm" onClick={() => drafts.overwrite(key, token)}>לשמור את הנוסח שלי</button>
            <button type="button" className="btn sm gh" onClick={() => drafts.drop(key)}>לקחת את הנוסח החדש</button>
          </div>
        </div>
      )}
      <div className="sa-row">
        <SaveState draft={local} drafts={drafts} id={key} />
        <button type="button" className="sa-tbtn sa-del sa-end" onClick={remove} disabled={isBusy(key)}>מחיקת הסעיף</button>
      </div>
    </section>
  );
}

/** סעיף שמישהו מחק בזמן שערכו אותו: הטקסט נשאר עד שמחליטים */
function RemovedSection({ id }: { id: string }) {
  const { drafts, call, act, isBusy } = useSpecPage();
  const draft = useDraft<Text>(drafts, id);
  if (!draft) return null;
  return (
    <div className="sa-note" role="alert">
      <b>הסעיף "{draft.value.title}" נמחק בזמן שערכת אותו.</b> זה הטקסט שלך:
      <div className="sa-other">{draft.value.body}</div>
      <div className="sa-row">
        <button type="button" className="btn sm" disabled={isBusy(id)}
          onClick={() => act(id, async () => { await call('/sections', { body: { title: draft.value.title.trim() || 'סעיף ללא שם', body: draft.value.body } }); drafts.drop(id); })}>הוספה כסעיף חדש</button>
        <button type="button" className="btn sm gh" onClick={() => drafts.drop(id)}>לוותר על הטקסט</button>
      </div>
    </div>
  );
}

export default function SpecTab() {
  const { spec, drafts, locked, call, act, isBusy, notify } = useSpecPage();
  useDraftsVersion(drafts);
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const removed = drafts.keys('s:').filter(k => drafts.get(k)!.state !== 'saved' && !spec.sections.some(s => sectionKey(s.id) === k));

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const t = title.trim();
    if (!t) return setError('צריך לכתוב שם לסעיף.');
    setError('');
    const ok = await act('add-section', () => call('/sections', { body: { title: t } }), setError);
    if (!ok) return;
    setTitle('');
    notify('הסעיף נוסף');
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('.sa-section:last-child textarea')?.focus());
  };

  return (
    <>
      {spec.conclusions.length > 0 && (
        <section className="sa-card"><h2>מסקנות הסוכן</h2><ul className="sa-list">{spec.conclusions.map((c, i) => <li key={i}>{c}</li>)}</ul></section>
      )}
      {!locked && <p className="muted sa-gap">אפשר לערוך כל סעיף ישירות, והשינויים נשמרים לבד. הסוכן מעדכן את האפיון אחרי כל סבב תשובות.</p>}
      <div ref={list}>
        {spec.sections.map(s => locked
          ? <section key={s.id} className="sa-card"><h2>{s.title}</h2><p className="sa-body">{s.body}</p></section>
          : <SectionCard key={s.id} section={s} />)}
      </div>
      {removed.map(k => <RemovedSection key={k} id={k} />)}
      {!locked && (
        <form className="sa-row sa-add" onSubmit={add}>
          <label className="sa-grow">סעיף חדש<input value={title} maxLength={200} placeholder="שם הסעיף" onChange={e => { setTitle(e.target.value); setError(''); }} /></label>
          <button className="btn sm gh" disabled={isBusy('add-section')}>הוספה</button>
          {error && <p className="err-msg sa-full" role="alert">{error}</p>}
        </form>
      )}
      <Versions />
    </>
  );
}
