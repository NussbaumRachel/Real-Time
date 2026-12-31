import initSqlJs, { Database } from 'sql.js';
import fs from 'fs';
import path from 'path';
import { migrateMedia } from './media/schema';
import { SPEC_SCHEMA } from './spec/schema';

export type Row = Record<string, any>;

export class DB {
  private saveTimer: NodeJS.Timeout | null = null;
  constructor(private raw: Database, private file: string | null) {}

  static async open(file: string | null): Promise<DB> {
    const SQL = await initSqlJs();
    const buf = file && fs.existsSync(file) ? fs.readFileSync(file) : undefined;
    const db = new DB(new SQL.Database(buf), file);
    db.raw.run('PRAGMA foreign_keys = ON');
    db.raw.run(SCHEMA);
    migrate(db);
    return db;
  }

  /** מריץ פקודה ומחזיר את מספר השורות שהשתנו */
  run(sql: string, params: any[] = []): number {
    this.raw.run(sql, params);
    const changed = this.raw.getRowsModified();
    this.scheduleSave();
    return changed;
  }
  all(sql: string, params: any[] = []): Row[] {
    const st = this.raw.prepare(sql);
    st.bind(params);
    const out: Row[] = [];
    while (st.step()) out.push(st.getAsObject());
    st.free();
    return out;
  }
  /** הרצת כמה פקודות בבת אחת (סכמה) */
  exec(sql: string) {
    this.raw.exec(sql);
    this.scheduleSave();
  }
  get(sql: string, params: any[] = []): Row | undefined {
    return this.all(sql, params)[0];
  }
  tx<T>(fn: () => T): T {
    this.raw.run('BEGIN');
    try { const r = fn(); this.raw.run('COMMIT'); this.scheduleSave(); return r; }
    catch (e) { this.raw.run('ROLLBACK'); throw e; }
  }
  private scheduleSave() {
    if (!this.file || this.saveTimer) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.flush(); }, 500);
  }
  /**
   * שמירה אטומית: כותבים לקובץ זמני, fsync, ואז rename מעל הקובץ הקיים.
   * כך קריסה או דיסק מלא באמצע הכתיבה לא משאירים קובץ מסד חתוך — נשאר הקובץ הקודם והתקין.
   */
  flush() {
    if (!this.file) return;
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp-${process.pid}`;
    const data = Buffer.from(this.raw.export());
    const fd = fs.openSync(tmp, 'w', 0o644);
    try {
      fs.writeSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try { fs.renameSync(tmp, this.file); }
    catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
  }
}

let idCounter = 0;
export const newId = () => Date.now().toString(36) + (idCounter++).toString(36) + Math.random().toString(36).slice(2, 7);

/** assignee_id ריק = משימה פתוחה לכולם; claimed_at = מתי עובד לקח אותה לאחריותו */
const TASKS_COLUMNS = `
  id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT, status TEXT NOT NULL DEFAULT 'TODO',
  priority INTEGER NOT NULL DEFAULT 2, pinned INTEGER NOT NULL DEFAULT 0, due_date TEXT,
  assignee_id TEXT, created_by_id TEXT NOT NULL, created_at TEXT NOT NULL, claimed_at TEXT,
  project_id TEXT, parent_id TEXT, estimate_min INTEGER`;

/** שדרוג מסדים שנוצרו בגרסה קודמת. כל שלב בודק בעצמו אם הוא נדרש. */
function migrate(db: DB) {
  // משימות פתוחות: האחראי היה NOT NULL ולא היה claimed_at. SQLite לא משנה אילוץ של עמודה, לכן בונים את הטבלה מחדש.
  const cols = db.all('PRAGMA table_info(tasks)');
  if (!cols.some(c => c.name === 'claimed_at')) {
    db.tx(() => {
      db.run(`CREATE TABLE tasks_new(${TASKS_COLUMNS})`);
      db.run(`INSERT INTO tasks_new(id,title,description,status,priority,pinned,due_date,assignee_id,created_by_id,created_at)
              SELECT id,title,description,status,priority,pinned,due_date,assignee_id,created_by_id,created_at FROM tasks`);
      db.run('DROP TABLE tasks');
      db.run('ALTER TABLE tasks_new RENAME TO tasks');
    });
  }
  // פירוק משימות: שיוך לפרויקט ולמשימת־אב. עמודות חדשות שאפשר להוסיף בלי לבנות את הטבלה מחדש.
  const names = new Set(db.all('PRAGMA table_info(tasks)').map(c => c.name));
  if (!names.has('project_id')) db.run('ALTER TABLE tasks ADD COLUMN project_id TEXT');
  if (!names.has('parent_id')) db.run('ALTER TABLE tasks ADD COLUMN parent_id TEXT');
  // "מה בוצע": תקציר אופציונלי שהעובד כותב בסיום משימה, ומזין את סיכום המצב של הפרויקט
  if (!names.has('done_note')) db.run('ALTER TABLE tasks ADD COLUMN done_note TEXT');
  // סיכום מצב הפרויקט שה-AI מעדכן אחרי כל משימה שהושלמה
  const pnames = new Set(db.all('PRAGMA table_info(projects)').map(c => c.name));
  if (!pnames.has('status_summary')) db.run('ALTER TABLE projects ADD COLUMN status_summary TEXT');
  if (!pnames.has('status_remaining')) db.run('ALTER TABLE projects ADD COLUMN status_remaining TEXT');
  if (!pnames.has('status_updated_at')) db.run('ALTER TABLE projects ADD COLUMN status_updated_at TEXT');
  if (!pnames.has('status_error')) db.run('ALTER TABLE projects ADD COLUMN status_error TEXT');
  // הערכת זמן בדקות (מה-AI או ידנית), להשוואה מול הזמן שנמדד בשעונים
  if (!names.has('estimate_min')) db.run('ALTER TABLE tasks ADD COLUMN estimate_min INTEGER');
  // תחזית סיום: מרווח ביטחון (ספייר) באחוזים ותאריך יעד לפרויקט
  const pcols = new Set(db.all('PRAGMA table_info(projects)').map(c => c.name));
  if (!pcols.has('buffer_pct')) db.run('ALTER TABLE projects ADD COLUMN buffer_pct INTEGER NOT NULL DEFAULT 15');
  if (!pcols.has('target_date')) db.run('ALTER TABLE projects ADD COLUMN target_date TEXT');
  // צ'אט: קובץ מצורף יכול להיות שייך לשיחת צ'אט (chat_id) ולהודעה בה (chat_message_id; ריק עד שההודעה נשלחת)
  const qcols = new Set(db.all('PRAGMA table_info(spec_questions)').map(c => c.name));
  if (!qcols.has('follow_up')) db.run('ALTER TABLE spec_questions ADD COLUMN follow_up INTEGER NOT NULL DEFAULT 0');
  if (!qcols.has('skip_note')) db.run('ALTER TABLE spec_questions ADD COLUMN skip_note TEXT');

  const acols = new Set(db.all('PRAGMA table_info(attachments)').map(c => c.name));
  if (!acols.has('chat_id')) db.run('ALTER TABLE attachments ADD COLUMN chat_id TEXT');
  if (!acols.has('chat_message_id')) db.run('ALTER TABLE attachments ADD COLUMN chat_message_id TEXT');
  db.run('CREATE INDEX IF NOT EXISTS idx_att_chat_msg ON attachments(chat_message_id)');
  // מחיקת שיחה אישית "אצלי": cleared_at מסתיר הודעות עד אליו, hidden מסתיר את השיחה מהרשימה עד הודעה חדשה
  const mcols = new Set(db.all('PRAGMA table_info(chat_members)').map(c => c.name));
  if (!mcols.has('cleared_at')) db.run('ALTER TABLE chat_members ADD COLUMN cleared_at TEXT');
  if (!mcols.has('hidden')) db.run('ALTER TABLE chat_members ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0');
  // כמה קבצים נמחקו מההודעה, כדי להציג "קובץ נמחק" במקומם
  if (!db.all('PRAGMA table_info(chat_messages)').some(c => c.name === 'deleted_files'))
    db.run('ALTER TABLE chat_messages ADD COLUMN deleted_files INTEGER NOT NULL DEFAULT 0');
  // מספר מזהה רץ וייחודי לכל משימה (מוצג כ-RT-12). משימות קיימות ממוספרות לפי סדר היצירה.
  if (!db.all('PRAGMA table_info(tasks)').some(c => c.name === 'seq')) {
    db.tx(() => {
      db.run('ALTER TABLE tasks ADD COLUMN seq INTEGER');
      db.run(`UPDATE tasks SET seq = (SELECT COUNT(*) FROM tasks o WHERE o.created_at < tasks.created_at
              OR (o.created_at = tasks.created_at AND o.rowid <= tasks.rowid))`);
    });
  }
  db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_seq ON tasks(seq)');
  // מסך המשימות החדש. בלי ערכים התחלתיים: משימות קיימות נשארות בדיוק כפי שהיו.
  if (!names.has('archived_at'))
    db.tx(() => {
      db.run('ALTER TABLE tasks ADD COLUMN color TEXT');
      db.run('ALTER TABLE tasks ADD COLUMN show_from TEXT'); // לא מוצגת בלוח לפני התאריך הזה
      db.run('ALTER TABLE tasks ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0'); // הוסתרה ידנית עד שתהיה רלוונטית
      db.run('ALTER TABLE tasks ADD COLUMN done_at TEXT');
      db.run('ALTER TABLE tasks ADD COLUMN source TEXT'); // הודעת הצ'אט שממנה נפתחה
      db.run('ALTER TABLE tasks ADD COLUMN archived_at TEXT');
      // הודעות שנכתבו לפני השדרוג נחשבות כנקראו, אחרת כל המשימות יסומנו "הודעה חדשה"
      db.run('INSERT OR IGNORE INTO task_reads(task_id,employee_id,read_at) SELECT DISTINCT c.task_id, e.id, ? FROM task_comments c, employees e', [new Date().toISOString()]);
    });
  // ספריית סרטונים: טבלאות media_* חדשות ועמודת הרשאות וידאו לעובדים
  migrateMedia(db, newId);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS employees(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'EMPLOYEE', job_title TEXT, pay_type TEXT NOT NULL DEFAULT 'HOURLY',
  rate_agorot INTEGER NOT NULL DEFAULT 0, vacation_days REAL NOT NULL DEFAULT 0, sick_days REAL NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS shifts(
  id TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id), start_at TEXT NOT NULL, end_at TEXT,
  auto_closed INTEGER NOT NULL DEFAULT 0, needs_fix INTEGER NOT NULL DEFAULT 0, location TEXT);
CREATE INDEX IF NOT EXISTS idx_shifts_emp ON shifts(employee_id, start_at);
CREATE TABLE IF NOT EXISTS breaks(
  id TEXT PRIMARY KEY, shift_id TEXT NOT NULL REFERENCES shifts(id), start_at TEXT NOT NULL, end_at TEXT);
CREATE TABLE IF NOT EXISTS tasks(${TASKS_COLUMNS});
-- תלות בין משימות: task_id מוסתרת מהעובדים עד שכל המשימות שהיא תלויה בהן (depends_on_id) הושלמו
CREATE TABLE IF NOT EXISTS task_dependencies(
  task_id TEXT NOT NULL, depends_on_id TEXT NOT NULL, PRIMARY KEY(task_id, depends_on_id));
CREATE INDEX IF NOT EXISTS idx_task_deps_on ON task_dependencies(depends_on_id);
-- אחראים נוספים על משימה, מעבר לאחראי הראשון שב-tasks.assignee_id
CREATE TABLE IF NOT EXISTS task_assignees(
  task_id TEXT NOT NULL, employee_id TEXT NOT NULL REFERENCES employees(id), position INTEGER NOT NULL, PRIMARY KEY(task_id, employee_id));
CREATE INDEX IF NOT EXISTS idx_task_assignees_emp ON task_assignees(employee_id);
-- סעיפים קטנים (צ'קליסט) בתוך משימה
CREATE TABLE IF NOT EXISTS task_checks(
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL, title TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_task_checks ON task_checks(task_id);
-- הסדר הידני (גרירה) האישי של כל עובד: רשימת מזהים ב-JSON. משימה שלא ברשימה מוצגת למעלה.
CREATE TABLE IF NOT EXISTS task_orders(employee_id TEXT PRIMARY KEY REFERENCES employees(id), ids TEXT NOT NULL);
-- עד מתי כל עובד קרא את השיחה של משימה
CREATE TABLE IF NOT EXISTS task_reads(
  task_id TEXT NOT NULL, employee_id TEXT NOT NULL REFERENCES employees(id), read_at TEXT NOT NULL, PRIMARY KEY(task_id, employee_id));
CREATE TABLE IF NOT EXISTS task_time_entries(
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL, employee_id TEXT NOT NULL REFERENCES employees(id),
  start_at TEXT NOT NULL, end_at TEXT, auto_stop_at TEXT, auto_closed INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_tte_task ON task_time_entries(task_id);
CREATE INDEX IF NOT EXISTS idx_tte_open ON task_time_entries(employee_id, end_at);
CREATE TABLE IF NOT EXISTS task_comments(
  id TEXT PRIMARY KEY, task_id TEXT NOT NULL, author_id TEXT NOT NULL REFERENCES employees(id),
  to_id TEXT REFERENCES employees(id), body TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_comments_task ON task_comments(task_id, created_at);
CREATE TABLE IF NOT EXISTS projects(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, spec TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
-- רעיונות לעתיד של פרויקט (לא משימות). source: MANUAL או AI. task_id מתמלא כשהרעיון הופך למשימה.
CREATE TABLE IF NOT EXISTS project_ideas(
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), title TEXT NOT NULL, description TEXT,
  priority INTEGER NOT NULL DEFAULT 2, source TEXT NOT NULL DEFAULT 'MANUAL', created_by_id TEXT NOT NULL REFERENCES employees(id),
  created_at TEXT NOT NULL, task_id TEXT);
CREATE INDEX IF NOT EXISTS idx_ideas_project ON project_ideas(project_id);
${SPEC_SCHEMA}-- קבצים מצורפים: לפרויקט (project_id), או להודעה בשיחה על משימה (task_id + comment_id; עד ששולחים את ההודעה comment_id ריק).
-- התוכן נשמר בדיסק בשם ה-id של הרשומה, כדי שקובץ המסד לא יתנפח.
CREATE TABLE IF NOT EXISTS attachments(
  id TEXT PRIMARY KEY, project_id TEXT, task_id TEXT, comment_id TEXT, name TEXT NOT NULL, size INTEGER NOT NULL,
  uploaded_by TEXT NOT NULL REFERENCES employees(id), created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_att_project ON attachments(project_id);
CREATE INDEX IF NOT EXISTS idx_att_comment ON attachments(comment_id);
-- צ'אט: שיחה אישית (DM, עם dm_key ייחודי לזוג העובדים) או קבוצה עם שם. רק חברי השיחה רואים אותה.
CREATE TABLE IF NOT EXISTS chat_conversations(
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT, dm_key TEXT UNIQUE, created_by TEXT NOT NULL REFERENCES employees(id),
  created_at TEXT NOT NULL, last_message_at TEXT);
-- last_read_at: עד מתי העובד קרא את השיחה (לספירת הודעות שלא נקראו)
CREATE TABLE IF NOT EXISTS chat_members(
  conversation_id TEXT NOT NULL REFERENCES chat_conversations(id), employee_id TEXT NOT NULL REFERENCES employees(id),
  joined_at TEXT NOT NULL, last_read_at TEXT, PRIMARY KEY(conversation_id, employee_id));
CREATE INDEX IF NOT EXISTS idx_chat_members_emp ON chat_members(employee_id);
-- kind: TEXT הודעה רגילה, SYSTEM הודעת מערכת בקבוצה (למשל "נוסף לקבוצה")
CREATE TABLE IF NOT EXISTS chat_messages(
  id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES chat_conversations(id), author_id TEXT NOT NULL REFERENCES employees(id),
  kind TEXT NOT NULL DEFAULT 'TEXT', body TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_chat_msgs ON chat_messages(conversation_id, created_at);
CREATE TABLE IF NOT EXISTS requests(
  id TEXT PRIMARY KEY, employee_id TEXT NOT NULL, type TEXT NOT NULL, from_date TEXT NOT NULL, to_date TEXT NOT NULL,
  payload TEXT, note TEXT, status TEXT NOT NULL DEFAULT 'PENDING', decided_by_id TEXT, decided_at TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS payroll_periods(month TEXT PRIMARY KEY, locked_at TEXT, locked_by_id TEXT);
CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
-- מפתחות גישה אישיים לכלים חיצוניים (Claude). נשמר רק גיבוב SHA-256, אף פעם לא המפתח עצמו.
CREATE TABLE IF NOT EXISTS access_tokens(
  id TEXT PRIMARY KEY, employee_id TEXT NOT NULL REFERENCES employees(id), name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT);
CREATE TABLE IF NOT EXISTS audit_log(
  id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, entity TEXT NOT NULL, entity_id TEXT NOT NULL, action TEXT NOT NULL,
  before TEXT, after TEXT, created_at TEXT NOT NULL);
`;
