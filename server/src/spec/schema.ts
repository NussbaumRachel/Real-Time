/** טבלאות סוכן האפיון. נוצרות עם שאר הסכמה ב-db.ts. */
export const SPEC_SCHEMA = `
-- סוכן האפיון: אפיון אחד לפרויקט. stage: IDEA, REVIEW, CLIENT, APPROVED. run_id = הריצה הנוכחית (run_kind: ANALYZE או UPDATE); תוצאה של ריצה אחרת נזרקת.
-- idea_changed = הרעיון שונה אחרי הניתוח, ולכן אי אפשר לאשר עד ניתוח חדש. revision עולה בכל שינוי תוכן.
CREATE TABLE IF NOT EXISTS project_specs(
  id TEXT PRIMARY KEY, project_id TEXT NOT NULL UNIQUE REFERENCES projects(id), idea TEXT NOT NULL, idea_changed INTEGER NOT NULL DEFAULT 0,
  guidance TEXT NOT NULL DEFAULT '', stage TEXT NOT NULL DEFAULT 'IDEA', conclusions TEXT NOT NULL DEFAULT '[]', revision INTEGER NOT NULL DEFAULT 1,
  share_status INTEGER NOT NULL DEFAULT 0, run_id TEXT, run_kind TEXT, run_error TEXT, chat_run_id TEXT,
  analyzed_at TEXT, approved_at TEXT, approved_by_id TEXT REFERENCES employees(id),
  created_by_id TEXT NOT NULL REFERENCES employees(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
-- follow_up: שאלת המשך שהסוכן שלח ישירות ללקוח. skip_note: הסוכן דילג על השאלה לפי תשובה אחרת, והלקוח לא רואה אותה.
-- answered_by: מזהה עובד, או client:<id>. asked_text ו-answer_text קפואים מרגע ההגשה.
CREATE TABLE IF NOT EXISTS spec_questions(
  id TEXT PRIMARY KEY, spec_id TEXT NOT NULL REFERENCES project_specs(id), position INTEGER NOT NULL, topic TEXT NOT NULL, text TEXT NOT NULL,
  hint TEXT NOT NULL DEFAULT '', audience TEXT NOT NULL, required INTEGER NOT NULL DEFAULT 0, type TEXT NOT NULL DEFAULT 'TEXT',
  options TEXT NOT NULL DEFAULT '[]', allow_other INTEGER NOT NULL DEFAULT 0, edited INTEGER NOT NULL DEFAULT 0, is_new INTEGER NOT NULL DEFAULT 0,
  request_id TEXT REFERENCES spec_requests(id), sent_at TEXT, answer TEXT, answered_by TEXT, submitted_at TEXT, asked_text TEXT, answer_text TEXT,
  integrated_at TEXT, deleted_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  follow_up INTEGER NOT NULL DEFAULT 0, skip_note TEXT);
CREATE INDEX IF NOT EXISTS idx_spec_questions ON spec_questions(spec_id, position);
CREATE INDEX IF NOT EXISTS idx_spec_questions_request ON spec_questions(request_id);
-- נושא (פרק) של שאלות. בלי שורה: ברירת המחדל. direct = שאלות ההמשך של הנושא עוברות ישירות ללקוח, בלי אישור של המפתח.
-- run_id = הסוכן מכין עכשיו שאלות המשך. runs = כמה פעמים רץ מאז ההגשה האחרונה. asked_hash = התשובות שכבר נקראו.
CREATE TABLE IF NOT EXISTS spec_topics(
  spec_id TEXT NOT NULL REFERENCES project_specs(id), topic TEXT NOT NULL, direct INTEGER NOT NULL DEFAULT 1,
  run_id TEXT, runs INTEGER NOT NULL DEFAULT 0, asked_hash TEXT, PRIMARY KEY(spec_id, topic));
CREATE TABLE IF NOT EXISTS spec_sections(
  id TEXT PRIMARY KEY, spec_id TEXT NOT NULL REFERENCES project_specs(id), position INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1, updated_by_agent INTEGER NOT NULL DEFAULT 0, deleted_at TEXT, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_spec_sections ON spec_sections(spec_id, position);
CREATE TABLE IF NOT EXISTS spec_versions(
  id TEXT PRIMARY KEY, spec_id TEXT NOT NULL REFERENCES project_specs(id), number INTEGER NOT NULL, reason TEXT NOT NULL,
  approved INTEGER NOT NULL DEFAULT 0, content TEXT NOT NULL, created_by_id TEXT REFERENCES employees(id), created_at TEXT NOT NULL, UNIQUE(spec_id, number));
-- status: WAITING, ACCEPTED, REJECTED, NEEDS_INFO, INTEGRATED. text = הנוסח של הלקוח ולא משתנה; final_text = הנוסח שהמפתח אישר.
CREATE TABLE IF NOT EXISTS spec_requests(
  id TEXT PRIMARY KEY, spec_id TEXT NOT NULL REFERENCES project_specs(id), client_id TEXT NOT NULL REFERENCES spec_clients(id), text TEXT NOT NULL,
  final_text TEXT, status TEXT NOT NULL DEFAULT 'WAITING', note TEXT, decided_by_id TEXT REFERENCES employees(id), decided_at TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_spec_requests ON spec_requests(spec_id);
CREATE TABLE IF NOT EXISTS spec_messages(
  id TEXT PRIMARY KEY, spec_id TEXT NOT NULL REFERENCES project_specs(id), role TEXT NOT NULL, author_id TEXT REFERENCES employees(id), text TEXT NOT NULL,
  failed INTEGER NOT NULL DEFAULT 0, proposal TEXT, proposal_status TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_spec_messages ON spec_messages(spec_id);
-- קבצים וקישורים. עם employee_id: משהו שהמפתח שיתף עם הלקוח. עם question_id: צורף לתשובה. התוכן בדיסק בשם ה-id.
CREATE TABLE IF NOT EXISTS spec_files(
  id TEXT PRIMARY KEY, spec_id TEXT NOT NULL REFERENCES project_specs(id), question_id TEXT REFERENCES spec_questions(id), kind TEXT NOT NULL, name TEXT NOT NULL,
  size INTEGER, url TEXT, client_id TEXT REFERENCES spec_clients(id), employee_id TEXT REFERENCES employees(id),
  agent_unread INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_spec_files ON spec_files(spec_id);
CREATE INDEX IF NOT EXISTS idx_spec_files_question ON spec_files(question_id);
-- אנשי הקשר אצל הלקוח. אינם עובדים, ואין להם חשבון במערכת. invite_version עולה בביטול גישה, וכך קישור ישן מפסיק לעבוד.
CREATE TABLE IF NOT EXISTS spec_clients(
  id TEXT PRIMARY KEY, spec_id TEXT NOT NULL REFERENCES project_specs(id), name TEXT NOT NULL, email TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
  invite_version INTEGER NOT NULL DEFAULT 1, invited_at TEXT, last_login_at TEXT, code_hash TEXT, code_expires_at TEXT,
  code_attempts INTEGER NOT NULL DEFAULT 0, code_sent_at TEXT, created_at TEXT NOT NULL, UNIQUE(spec_id, email));
CREATE TABLE IF NOT EXISTS spec_client_sessions(
  token_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL REFERENCES spec_clients(id), expires_at TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_spec_sessions ON spec_client_sessions(client_id);
CREATE TABLE IF NOT EXISTS spec_client_code_log(client_id TEXT NOT NULL REFERENCES spec_clients(id), created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_spec_code_log ON spec_client_code_log(client_id, created_at);
CREATE TABLE IF NOT EXISTS spec_outbox(
  id TEXT PRIMARY KEY, spec_id TEXT NOT NULL REFERENCES project_specs(id), to_email TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
  status TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_spec_outbox ON spec_outbox(spec_id);
`;
