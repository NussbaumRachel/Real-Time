import crypto from 'crypto';
import { DB, newId, Row } from '../db';
import { HttpError } from '../errors';
import { AnalyzeResult, cleanQuestion, InterviewInput, InterviewResult, SpecAgent, UpdateInput, UpdateResult } from '../services/aiSpec';
import { SplitError } from '../services/aiSplit';
import { answerText } from './answers';
import { addMessage, buildProposal, chatSnapshot } from './chat';
import type { Content } from './content';
import type { SpecFiles } from './files';
import { answerOf, draftOfRow, isAnswered, MAX_QUESTIONS, now, Store } from './store';

export const NO_AI = 'שירות ה-AI עדיין לא הוגדר בשרת (חסר ANTHROPIC_API_KEY).';
const INTERRUPTED = 'הפעולה הופסקה כי השרת הופעל מחדש. אפשר לנסות שוב.';
const MAX_UPDATE_TRIES = 3;
const HISTORY = 30;
/** גבולות לשאלות המשך שעוברות ישירות ללקוח, בין הגשה להגשה: כדי שהשאלון לא יימשך בלי סוף */
export const FOLLOW_UPS = { perRun: 5, perTopic: 8, total: 20, runsPerTopic: 6 };

/** עבודה שנקטעה בכיבוי השרת. נקרא פעם אחת בהפעלה, לפני שהשרת מקבל בקשות, ולכן לא נוגע בריצה חיה. */
export function recoverSpecRuns(db: DB): number {
  return db.tx(() => {
    const n = db.run('UPDATE project_specs SET run_id=NULL, run_kind=NULL, run_error=?, updated_at=? WHERE run_id IS NOT NULL', [INTERRUPTED, now()]);
    db.run('UPDATE spec_topics SET run_id=NULL, asked_hash=NULL WHERE run_id IS NOT NULL');
    const chats = db.all('SELECT id FROM project_specs WHERE chat_run_id IS NOT NULL');
    for (const s of chats) {
      db.run(`INSERT INTO spec_messages(id,spec_id,role,text,failed,created_at) VALUES(?,?,'AGENT',?,1,?)`, [newId(), s.id, INTERRUPTED, now()]);
      db.run('UPDATE project_specs SET chat_run_id=NULL WHERE id=?', [s.id]);
    }
    return n + chats.length;
  });
}

const invalid = () => new SplitError(502, 'התשובה של הסוכן חסרה או לא תקינה. נסו שוב.');
const key = (text: string) => text.trim().replace(/\s+/g, ' ');

/**
 * העבודה של הסוכן ברקע. לכל אפיון ריצה אחת בכל רגע (ANALYZE או UPDATE), והשיחה נפרדת.
 * תוצאה או שגיאה נשמרת רק אם run_id עדיין שלה. אין קריאה לסוכן בתוך טרנזקציה.
 */
export function createRuns(store: Store, content: Content, files: SpecFiles, agent: () => SpecAgent | null | undefined) {
  const { db, audit } = store;
  const work = new Set<Promise<void>>();
  /** אפיונים שהגיעה להם עבודה חדשה בזמן ריצה */
  const queued = new Set<string>();

  const track = (fn: () => Promise<void>) => {
    const p: Promise<void> = fn()
      .catch(e => console.error('עבודת סוכן האפיון נכשלה:', describe(e)))
      .finally(() => { work.delete(p); });
    work.add(p);
  };
  /** לשגיאה לא צפויה: סוג ומיקום בלבד, בלי ההודעה, שעלולה לכלול טקסט של לקוח */
  const describe = (e: unknown) => (e instanceof Error ? `${e.name} ${e.stack?.split('\n').find(l => /^\s+at /.test(l))?.trim() ?? ''}` : typeof e);
  const userMessage = (e: unknown, fallback: string) => {
    if (e instanceof SplitError || e instanceof HttpError) return e.message;
    console.error('שגיאה לא צפויה בסוכן האפיון:', describe(e));
    return fallback;
  };
  const current = (specId: string, runId: string) => { const s = store.byId(specId); return s.run_id === runId ? s : null; };
  const endRun = (specId: string) => db.run('UPDATE project_specs SET run_id=NULL, run_kind=NULL, updated_at=? WHERE id=?', [now(), specId]);

  // ---------- ניתוח ----------
  /** שאלות שניתוח חדש לא נוגע בהן. כל השאר מוחלפות. */
  const keptQuestions = (specId: string) => {
    const of = store.answerFiles(specId);
    return store.questions(specId).filter(q => q.edited || q.sent_at || q.submitted_at || q.answer || q.request_id || of(q.id).length > 0);
  };
  const saveAnalysis = (s: Row, r: AnalyzeResult, actor: string) => {
    const conclusions = r.conclusions.map(c => c.trim()).filter(Boolean);
    const sections = r.sections.map(x => ({ title: x.title.trim().slice(0, 200), body: x.body.trim() }));
    if (!conclusions.length || !sections.length || sections.some(x => !x.title || x.body.length > 50_000)) throw invalid();
    const old = store.sections(s.id);
    if (old.length) store.saveVersion(s, 'לפני ניתוח חדש', false, null);
    for (const x of old) db.run('DELETE FROM spec_sections WHERE id=?', [x.id]);
    const kept = keptQuestions(s.id), keptIds = new Set(kept.map(q => q.id));
    for (const q of store.questions(s.id)) if (!keptIds.has(q.id)) db.run('DELETE FROM spec_questions WHERE id=?', [q.id]);
    for (const x of sections) content.addSection(s.id, x.title, x.body);
    // שאלה שנערכה בזמן הניתוח נשארה בלי שהסוכן ידע עליה, ולכן בודקים כפילות גם כאן
    const seen = new Set(kept.map(q => key(q.text)));
    for (const raw of r.questions) {
      const q = cleanQuestion(raw);
      if (!q || seen.has(key(q.text))) continue;
      seen.add(key(q.text));
      content.addQuestion(s.id, q);
    }
    const at = now();
    db.run(`UPDATE project_specs SET conclusions=?, idea_changed=0, analyzed_at=?, stage=CASE stage WHEN 'IDEA' THEN 'REVIEW' ELSE stage END WHERE id=?`, [JSON.stringify(conclusions), at, s.id]);
    store.bump(s.id);
    audit(actor, 'project_spec', s.id, 'analyzed', undefined, { sections: sections.length, questions: r.questions.length });
  };
  const analyze = async (a: SpecAgent, specId: string, runId: string, actor: string) => {
    const r = await a.analyze(store.agentContext(store.byId(specId), keptQuestions(specId)));
    return db.tx(() => {
      const s = current(specId, runId);
      if (!s) return false;
      if (s.stage !== 'APPROVED') saveAnalysis(s, r, actor);
      endRun(specId);
      return true;
    });
  };

  // ---------- שילוב תשובות ובקשות ----------
  const updateInput = (specId: string): UpdateInput => {
    const p = store.pending(specId), of = store.answerFiles(specId);
    return {
      ...store.agentContext(store.byId(specId)), newAnswerIds: p.answers.map(q => q.id),
      files: files.forAgent(p.answers.flatMap(q => of(q.id))), acceptedRequests: p.requests.map(r => ({ id: r.id, text: r.final_text ?? r.text })),
    };
  };
  const checkUpdate = (i: UpdateInput, r: UpdateResult) => {
    const wanted = new Set(i.acceptedRequests.map(x => x.id)), known = new Set(i.sections.map(x => x.id));
    if (r.requests.length !== wanted.size || r.requests.some(x => !wanted.delete(x.id))) throw invalid();
    const ids = r.sections.flatMap(x => (x.id === null ? [] : [x.id]));
    if (new Set(ids).size !== ids.length || ids.some(id => !known.has(id))) throw invalid();
    if (r.sections.some(x => !x.title.trim() || x.title.trim().length > 200 || x.body.length > 50_000)) throw invalid();
  };
  const saveUpdate = (s: Row, i: UpdateInput, r: UpdateResult, actor: string) => {
    store.saveVersion(s, 'לפני עדכון לפי תשובות ובקשות', false, null);
    for (const x of r.sections) {
      if (x.id === null) content.addSection(s.id, x.title.trim(), x.body, true);
      else content.updateSection(content.section(s.id, x.id), x.title.trim(), x.body, true);
    }
    const at = now();
    for (const x of r.requests) {
      if (!x.question) {
        db.run(`UPDATE spec_requests SET status='INTEGRATED', note=? WHERE id=?`, [x.note.trim().slice(0, 2000) || 'הבקשה שולבה באפיון.', x.id]);
        continue;
      }
      const q = cleanQuestion(x.question);
      if (!q) throw invalid();
      // בלי התשובה הזו אי אפשר לשלב את הבקשה, ולכן היא תמיד חובה
      content.addQuestion(s.id, { ...q, required: true }, { isNew: true, requestId: x.id });
      db.run(`UPDATE spec_requests SET status='NEEDS_INFO', note=NULL WHERE id=?`, [x.id]);
    }
    const seen = new Set(store.questions(s.id).map(q => key(q.text)));
    for (const raw of r.questions) {
      const q = cleanQuestion(raw);
      if (!q || seen.has(key(q.text))) continue;
      seen.add(key(q.text));
      content.addQuestion(s.id, q, { isNew: true });
    }
    for (const id of r.unreadFileIds ?? []) db.run('UPDATE spec_files SET agent_unread=1 WHERE id=? AND spec_id=?', [id, s.id]);
    for (const id of i.newAnswerIds) db.run('UPDATE spec_questions SET integrated_at=? WHERE id=?', [at, id]);
    store.bump(s.id);
    audit(actor, 'project_spec', s.id, 'updated', undefined, { answers: i.newAnswerIds.length, requests: r.requests.length, sections: r.sections.length, questions: r.questions.length });
  };
  const update = async (a: SpecAgent, specId: string, runId: string, actor: string) => {
    for (let tries = 0; tries < MAX_UPDATE_TRIES; tries++) {
      const input = updateInput(specId);
      const revisions = new Map(store.sections(specId).map(x => [x.id as string, x.revision as number]));
      const r = await a.update(input);
      const outcome = db.tx(() => {
        const s = current(specId, runId);
        if (!s) return 'replaced';
        if (s.stage !== 'APPROVED') {
          checkUpdate(input, r);
          const live = new Map(store.sections(specId).map(x => [x.id as string, x.revision as number]));
          if (r.sections.some(x => x.id !== null && live.get(x.id) !== revisions.get(x.id))) return 'conflict';
          saveUpdate(s, input, r, actor);
        }
        endRun(specId);
        return 'saved';
      });
      if (outcome === 'replaced') return false;
      if (outcome === 'saved') return true;
      if (!current(specId, runId)) return false;
    }
    throw new SplitError(409, 'האפיון נערך בזמן שהסוכן עדכן אותו, ולכן העדכון לא נשמר. אפשר לנסות שוב.');
  };

  // ---------- הפעלה ----------
  const KINDS = { ANALYZE: analyze, UPDATE: update };
  /** מפעיל ריצה. הקורא בדק באותו רגע שאין ריצה פעילה. לא לקרוא מתוך טרנזקציה. */
  const start = (specId: string, kind: keyof typeof KINDS, a: SpecAgent, actor: string) => {
    const runId = newId();
    queued.delete(specId);
    db.run('UPDATE project_specs SET run_id=?, run_kind=?, run_error=NULL, updated_at=? WHERE id=?', [runId, kind, now(), specId]);
    audit(actor, 'project_spec', specId, `run_${kind.toLowerCase()}`, undefined, { runId });
    track(async () => {
      let ok = false;
      try {
        if (!(await KINDS[kind](a, specId, runId, actor))) return; // הריצה הוחלפה
        ok = true;
      } catch (e) {
        const message = userMessage(e, 'הפעולה נכשלה בגלל שגיאה לא צפויה. אפשר לנסות שוב.');
        if (!db.run('UPDATE project_specs SET run_id=NULL, run_kind=NULL, run_error=?, updated_at=? WHERE id=? AND run_id=?', [message, now(), specId, runId])) return;
        audit(actor, 'project_spec', specId, 'run_failed', undefined, { runId, kind });
      }
      // אחרי כישלון ממשיכים רק אם הגיעה עבודה חדשה תוך כדי, אחרת הכישלון היה חוזר בלי סוף
      const more = queued.delete(specId);
      if (ok || more) kick(specId, actor);
      store.changed(store.byId(specId).project_id);
    });
  };
  /** משלב עבודה ממתינה: עכשיו, או כשהריצה הנוכחית תסתיים */
  const kick = (specId: string, actor: string) => {
    const s = store.byId(specId);
    if (s.run_id) return void queued.add(specId);
    // לפני הניתוח הראשון אין אפיון לעדכן. העבודה תשולב מיד אחריו.
    if (s.stage === 'IDEA' || !store.hasPending(specId)) return;
    const a = agent();
    if (a) start(specId, 'UPDATE', a, actor);
    else db.run('UPDATE project_specs SET run_error=?, updated_at=? WHERE id=?', [`המידע נשמר, אבל ${NO_AI}`, now(), specId]);
  };

  // ---------- שאלות המשך תוך כדי המענה ----------
  /** השאלות שהלקוח רואה או ראה. שום דבר פנימי לא נכנס לכאן: מה שהסוכן כותב מגיע ללקוח בלי שהמפתח קרא. */
  const clientQuestions = (specId: string) => store.questions(specId).filter(q => q.audience === 'CLIENT' && (q.sent_at || q.submitted_at || q.skip_note !== null));
  const canSkip = (q: Row, files: Row[]) => !!store.topicOf(q.spec_id, q.topic).direct && !!q.sent_at && !q.submitted_at && !q.edited && !q.request_id && !q.answer && !files.length;
  const followUpRoom = (specId: string, topic: string) => {
    // גם שאלות שנמחקו נספרות, אחרת מחיקה הייתה פותחת מקום לעוד
    const open = db.all('SELECT topic FROM spec_questions WHERE spec_id=? AND follow_up=1 AND submitted_at IS NULL', [specId]);
    return Math.min(FOLLOW_UPS.perRun, FOLLOW_UPS.total - open.length, FOLLOW_UPS.perTopic - open.filter(q => q.topic === topic).length, MAX_QUESTIONS - store.questions(specId).length);
  };
  const saveInterview = (s: Row, topic: string, r: InterviewResult, actor: string) => {
    const of = store.answerFiles(s.id), rows = new Map(clientQuestions(s.id).map(q => [q.id as string, q]));
    const at = now(), topics = new Set([...rows.values()].filter(q => !q.submitted_at).map(q => q.topic as string));
    let skipped = 0, resumed = 0, added = 0;
    for (const x of r.skip) {
      const q = rows.get(x.id);
      if (!q || !canSkip(q, of(q.id))) continue; // נענתה או נערכה בינתיים
      skipped += db.run('UPDATE spec_questions SET skip_note=?, sent_at=NULL, updated_at=? WHERE id=?', [x.reason.trim().slice(0, 300) || 'לא רלוונטית לפי התשובות', at, q.id]);
    }
    for (const id of r.resume) {
      const q = rows.get(id);
      if (!q || q.skip_note === null) continue;
      const direct = !!store.topicOf(s.id, q.topic).direct;
      resumed += db.run('UPDATE spec_questions SET skip_note=NULL, sent_at=?, is_new=?, updated_at=? WHERE id=?', [direct ? at : null, direct ? 0 : 1, at, id]);
    }
    const seen = new Set(store.questions(s.id).map(q => key(q.text)));
    for (const raw of r.questions) {
      const q = cleanQuestion({ ...raw, audience: 'CLIENT' });
      if (!q || seen.has(key(q.text))) continue;
      if (!topics.has(q.topic)) q.topic = topic;
      if (followUpRoom(s.id, q.topic) <= 0) continue;
      seen.add(key(q.text));
      // נושא שהמפתח ביקש לאשר בו שאלות: השאלה מחכה אצלו
      content.addQuestion(s.id, q, store.topicOf(s.id, q.topic).direct ? { followUp: true } : { isNew: true });
      added++;
    }
    if (!skipped && !resumed && !added) return;
    store.settleStage(s.id);
    store.bump(s.id);
    audit(actor, 'project_spec', s.id, 'follow_up', undefined, { topic, added, skipped, resumed });
  };
  /** הלקוח סיים נושא. מחזיר true אם הסוכן התחיל להכין שאלות המשך. כישלון לא מוצג ללקוח: הוא ממשיך עם השאלות שיש. */
  const interview = (specId: string, topic: string, actor: string): boolean => {
    const s = store.byId(specId), a = agent(), t = store.topicOf(specId, topic), of = store.answerFiles(specId);
    if (!a || s.stage !== 'CLIENT' || !t.direct) return false;
    const all = clientQuestions(specId), open = all.filter(q => q.topic === topic && q.sent_at && !q.submitted_at);
    const answered = open.filter(q => isAnswered(q, of(q.id)));
    if (!answered.length || open.some(q => q.required && !answered.includes(q))) return false;
    const hash = crypto.createHash('sha256').update(JSON.stringify(answered.map(q => [q.id, q.answer, of(q.id).map(f => f.id)]))).digest('base64url');
    const room = followUpRoom(specId, topic);
    if (hash === t.asked_hash || t.runs >= FOLLOW_UPS.runsPerTopic || room <= 0) return false;
    const runId = newId();
    const input: InterviewInput = {
      projectName: s.project_name, idea: s.idea, topic, maxQuestions: room,
      questions: all.map(q => {
        const { audience: _, ...d } = draftOfRow(q);
        return {
          id: q.id, ...d,
          // אחרי ההגשה המפתח יכול לשנות נוסח, הסבר ונושא, והלקוח לא ראה את השינוי
          ...(q.submitted_at && { text: q.asked_text ?? q.text, hint: '', topic: '' }),
          skipped: q.skip_note !== null, canSkip: canSkip(q, of(q.id)),
          answerText: q.submitted_at ? q.answer_text ?? null : answerText(draftOfRow(q), answerOf(q), of(q.id).length > 0),
        };
      }),
    };
    db.run(`INSERT INTO spec_topics(spec_id,topic,run_id,runs,asked_hash) VALUES(?,?,?,1,?)
            ON CONFLICT(spec_id,topic) DO UPDATE SET run_id=excluded.run_id, runs=runs+1, asked_hash=excluded.asked_hash`, [specId, topic, runId, hash]);
    /** false: הנושא הוגש או נקרא שוב בינתיים, והתוצאה הזו כבר לא רלוונטית */
    const close = (failed: boolean) =>
      db.run(`UPDATE spec_topics SET run_id=NULL${failed ? ', asked_hash=NULL' : ''} WHERE spec_id=? AND topic=? AND run_id=?`, [specId, topic, runId]) > 0;
    track(async () => {
      try {
        const r = await a.interview(input);
        db.tx(() => {
          if (!close(false)) return;
          const cur = store.byId(specId);
          if (cur.stage === 'CLIENT') saveInterview(cur, topic, r, actor);
        });
      } catch (e) {
        if (!close(true)) return;
        console.error('שאלות המשך ללקוח נכשלו:', e instanceof SplitError ? e.message : describe(e));
        audit(actor, 'project_spec', specId, 'follow_up_failed', undefined, { topic });
      }
      store.changed(s.project_id);
    });
    return true;
  };

  // ---------- שיחה ----------
  const chat = (s: Row, a: SpecAgent, authorId: string, text: string, questionId: string | null) => {
    const specId = s.id as string, runId = newId();
    const history = db.all('SELECT role, text FROM spec_messages WHERE spec_id=? AND failed=0 ORDER BY created_at DESC, rowid DESC LIMIT ?', [specId, HISTORY]).reverse()
      .map(m => ({ role: m.role as 'DEVELOPER' | 'AGENT', text: m.text as string }));
    const snap = chatSnapshot(store, specId);
    const input = { ...store.agentContext(s), history, message: text, questionId };
    db.tx(() => {
      addMessage(store, specId, { role: 'DEVELOPER', authorId, text });
      db.run('UPDATE project_specs SET chat_run_id=? WHERE id=?', [runId, specId]);
    });
    /** סוגר את השיחה עם תשובה אחת. false אם היא כבר נסגרה, למשל בהפעלה מחדש. */
    const finish = (m: Omit<Parameters<typeof addMessage>[2], 'role'>) => db.tx(() => {
      if (!db.run('UPDATE project_specs SET chat_run_id=NULL WHERE id=? AND chat_run_id=?', [specId, runId])) return false;
      addMessage(store, specId, { role: 'AGENT', ...m });
      return true;
    });
    track(async () => {
      let stored: boolean;
      try {
        const r = await a.chat(input);
        if (!r.reply.trim()) throw invalid();
        stored = finish({ text: r.reply.trim(), proposal: buildProposal(r.proposal, snap) });
      } catch (e) {
        stored = finish({ text: userMessage(e, 'הסוכן לא הצליח לענות בגלל שגיאה לא צפויה. אפשר לנסות שוב.'), failed: true });
      }
      if (stored) store.changed(s.project_id);
    });
  };

  /** מחכה לסיום כל העבודה שרצה ברקע (לבדיקות) */
  const idle = async () => { while (work.size) await Promise.all([...work]); };
  return { start, kick, interview, chat, idle };
}
export type Runs = ReturnType<typeof createRuns>;
