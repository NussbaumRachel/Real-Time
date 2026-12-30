import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { useLoad } from '../../util';
import { Modal } from '../TaskTimers';
import { useSpecPage } from './context';
import { fmtTime, Version, VersionContent } from './types';

export default function Versions() {
  const { base, spec } = useSpecPage();
  // גרסה נשמרת רק באישור או בעבודה של הסוכן, ולא בכל הקלדה
  const { data, error } = useLoad<Version[]>(() => api(`${base}/versions`), [base, spec.stage, spec.run?.kind, spec.analyzedAt, spec.approvedAt]);
  const [open, setOpen] = useState<VersionContent | null>(null);
  const [failed, setFailed] = useState('');
  const wanted = useRef('');
  useEffect(() => () => { wanted.current = ''; }, []);

  const show = async (id: string) => {
    wanted.current = id;
    setFailed('');
    try { const v = await api<VersionContent>(`${base}/versions/${id}`); if (wanted.current === id) setOpen(v); }
    catch (e: any) { if (wanted.current === id) setFailed(e.message); }
  };

  return (
    <section className="sa-card">
      <h2>גרסאות קודמות</h2>
      {(error || failed) && <p className="err-msg" role="alert">{error || failed}</p>}
      {data?.length === 0 && <p className="muted">עוד אין גרסאות. גרסה נשמרת לפני כל שינוי של הסוכן ובכל אישור.</p>}
      <ul className="sa-rows">
        {data?.map(v => (
          <li key={v.id} className="sa-row">
            <span><b>גרסה {v.number}</b> · {v.reason}<small className="muted d-block">{fmtTime(v.createdAt)}{v.createdByName && ` · ${v.createdByName}`}</small></span>
            {v.approved && <span className="sa-pill cl">מאושרת</span>}
            <button type="button" className="sa-tbtn sa-end" onClick={() => show(v.id)}>צפייה</button>
          </li>
        ))}
      </ul>
      {open && (
        <Modal title={`גרסה ${open.number}`} onClose={() => setOpen(null)} wide>
          <p className="muted">{open.reason} · {fmtTime(open.createdAt)}</p>
          {open.content.conclusions.length > 0 && <><h4 className="sa-gap">מסקנות</h4><ul className="sa-list">{open.content.conclusions.map((c, i) => <li key={i}>{c}</li>)}</ul></>}
          {open.content.sections.map((s, i) => <div key={i} className="sa-gap"><h4>{s.title}</h4><p className="sa-body">{s.body}</p></div>)}
          <div className="btns"><button type="button" className="btn sm gh" onClick={() => setOpen(null)} autoFocus>סגירה</button></div>
        </Modal>
      )}
    </section>
  );
}
