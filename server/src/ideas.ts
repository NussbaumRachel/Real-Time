import { RequestHandler, Response, Router } from 'express';
import { z } from 'zod';
import type { Server as IOServer } from 'socket.io';
import { DB, newId, Row } from './db';
import { HttpError } from './errors';
import type { IdeaSuggester } from './services/aiIdeas';

type User = { id: string; role: 'EMPLOYEE' | 'MANAGER'; name: string };
interface IdeasDeps {
  db: DB;
  io: () => IOServer | undefined;
  me: (res: Response) => User;
  visibleProject: (id: string, res: Response) => Row;
  audit: (actor: string, entity: string, entityId: string, action: string, before?: unknown, after?: unknown) => void;
  /** יצירת משימה רגילה, באותם כללים והתראות כמו POST /tasks */
  createTask: (body: { title: string; description: string | null; priority: number; projectId: string; open?: boolean; assigneeId?: string }, res: Response) => { id: string };
  /** כותרות המשימות בפרויקט שמותר למשתמש לדעת עליהן */
  taskTitles: (projectId: string, u: User) => { title: string; done: boolean }[];
  suggester: () => IdeaSuggester | null | undefined;
  aiLimiter: RequestHandler;
}

const title = z.string().trim().min(1, 'חסרה כותרת').max(200);
const description = z.string().trim().max(2000, 'הפירוט ארוך מדי (עד 2000 תווים)');
const ideaBody = z.object({
  title,
  description: description.nullable().optional(),
  priority: z.number().int().min(1).max(3).optional(),
});

const IDEA_SELECT = `SELECT i.*, c.name creator_name, t.seq task_seq FROM project_ideas i
  LEFT JOIN employees c ON c.id=i.created_by_id LEFT JOIN tasks t ON t.id=i.task_id`;

/**
 * רעיונות לעתיד של פרויקט. נשמרים בטבלה נפרדת ולא כמשימות עם סימון, כדי שלא יופיעו
 * בלוח המשימות ולא ישפיעו על אחוזי ההתקדמות ועל תחזית הסיום.
 */
export function createIdeasRouter({ db, io, me, visibleProject, audit, createTask, taskTitles, suggester, aiLimiter }: IdeasDeps) {
  const r = Router();
  const canEdit = (i: Row, u: User) => u.role === 'MANAGER' || i.created_by_id === u.id;
  const ideaOut = (i: Row, u: User) => ({
    id: i.id, projectId: i.project_id, title: i.title, description: i.description ?? null, priority: i.priority, source: i.source,
    createdByName: i.creator_name ?? null, createdAt: i.created_at, taskCode: i.task_id ? (i.task_seq ? `RT-${i.task_seq}` : '') : null,
    canEdit: canEdit(i, u) && !i.task_id,
  });
  const ideaFor = (id: string, res: Response) => ideaOut(db.get(`${IDEA_SELECT} WHERE i.id=?`, [id])!, me(res));
  const changed = (projectId: string) => io()?.to('all').emit('project:ideas', { projectId });
  /** רעיון שמותר לערוך. רעיון שכבר הפך למשימה נעול: מכאן ממשיכים במשימה עצמה. */
  const editable = (id: string, res: Response) => {
    const i = db.get('SELECT * FROM project_ideas WHERE id=?', [id]);
    if (!i) throw new HttpError(404, 'הרעיון לא נמצא.');
    visibleProject(i.project_id, res);
    if (!canEdit(i, me(res))) throw new HttpError(403, 'רק מנהל או מי שהוסיף את הרעיון יכולים לשנות אותו.');
    if (i.task_id) throw new HttpError(409, 'הרעיון כבר הפך למשימה.');
    return i;
  };

  r.get('/projects/:id/ideas', (req, res) => {
    const p = visibleProject(String(req.params.id), res);
    res.json(db.all(`${IDEA_SELECT} WHERE i.project_id=? ORDER BY i.task_id IS NOT NULL, i.priority DESC, i.created_at DESC, i.rowid DESC`, [p.id]).map(i => ideaOut(i, me(res))));
  });
  r.post('/projects/:id/ideas', (req, res) => {
    const p = visibleProject(String(req.params.id), res);
    const b = ideaBody.extend({ source: z.enum(['MANUAL', 'AI']).default('MANUAL') }).parse(req.body);
    const id = newId();
    db.run('INSERT INTO project_ideas(id,project_id,title,description,priority,source,created_by_id,created_at) VALUES(?,?,?,?,?,?,?,?)', [
      id, p.id, b.title, b.description || null, b.priority ?? 2, b.source, me(res).id, new Date().toISOString(),
    ]);
    audit(me(res).id, 'project_idea', id, 'create', undefined, { projectId: p.id, title: b.title, source: b.source });
    changed(p.id);
    res.status(201).json(ideaFor(id, res));
  });
  r.patch('/ideas/:id', (req, res) => {
    const i = editable(String(req.params.id), res);
    const b = ideaBody.partial().parse(req.body);
    const next = { title: b.title ?? i.title, description: b.description === undefined ? i.description : b.description || null, priority: b.priority ?? i.priority };
    db.run('UPDATE project_ideas SET title=?,description=?,priority=? WHERE id=?', [next.title, next.description, next.priority, i.id]);
    audit(me(res).id, 'project_idea', i.id, 'update', { title: i.title, description: i.description, priority: i.priority }, next);
    changed(i.project_id);
    res.json(ideaFor(i.id, res));
  });
  r.delete('/ideas/:id', (req, res) => {
    const i = editable(String(req.params.id), res);
    db.run('DELETE FROM project_ideas WHERE id=?', [i.id]);
    audit(me(res).id, 'project_idea', i.id, 'delete', { projectId: i.project_id, title: i.title, description: i.description, priority: i.priority });
    changed(i.project_id);
    res.json({ ok: true });
  });
  /** הגיע הזמן לבצע: הרעיון הופך למשימה רגילה בפרויקט, ונשאר ברשימה עם מספר המשימה */
  r.post('/ideas/:id/to-task', (req, res) => {
    const i = editable(String(req.params.id), res);
    const b = z.object({ open: z.boolean().optional(), assigneeId: z.string().optional() }).parse(req.body ?? {});
    const task = createTask({ title: i.title, description: i.description, priority: i.priority, projectId: i.project_id, ...b }, res);
    db.run('UPDATE project_ideas SET task_id=? WHERE id=?', [task.id, i.id]);
    audit(me(res).id, 'project_idea', i.id, 'to_task', undefined, { taskId: task.id });
    changed(i.project_id);
    res.status(201).json(ideaFor(i.id, res));
  });
  /** ה-AI מציע רעיון אחד. לא שומר כלום: השיחה (סבבי המשוב) מגיעה מהמסך, והרעיון נשמר רק כשהמשתמש מקבל אותו. */
  r.post('/projects/:id/ideas/suggest', aiLimiter, async (req, res) => {
    const p = visibleProject(String(req.params.id), res);
    const b = z.object({
      focus: z.string().trim().max(1000, 'הטקסט ארוך מדי (עד 1000 תווים)').default(''),
      rounds: z.array(z.object({ title, description, feedback: z.string().trim().max(1000, 'ההערות ארוכות מדי (עד 1000 תווים)') })).max(20).default([]),
    }).parse(req.body ?? {});
    const suggest = suggester();
    if (!suggest) throw new HttpError(503, 'הצעות AI עדיין לא הוגדרו בשרת (חסר ANTHROPIC_API_KEY).');
    res.json(await suggest({
      projectName: p.name, spec: p.spec, focus: b.focus, rounds: b.rounds, tasks: taskTitles(p.id, me(res)),
      savedIdeas: db.all('SELECT title FROM project_ideas WHERE project_id=? ORDER BY created_at DESC LIMIT 60', [p.id]).map(x => x.title as string),
    }));
  });
  return r;
}
