import initSqlJs, { Database } from 'sql.js';
import fs from 'fs';
import path from 'path';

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
    return db;
  }

  run(sql: string, params: any[] = []) {
    this.raw.run(sql, params);
    this.scheduleSave();
  }
  all(sql: string, params: any[] = []): Row[] {
    const st = this.raw.prepare(sql);
    st.bind(params);
    const out: Row[] = [];
    while (st.step()) out.push(st.getAsObject());
    st.free();
    return out;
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
  flush() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, Buffer.from(this.raw.export()));
  }
}

let idCounter = 0;
export const newId = () => Date.now().toString(36) + (idCounter++).toString(36) + Math.random().toString(36).slice(2, 7);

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
CREATE TABLE IF NOT EXISTS tasks(
  id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT, status TEXT NOT NULL DEFAULT 'TODO',
  priority INTEGER NOT NULL DEFAULT 2, pinned INTEGER NOT NULL DEFAULT 0, due_date TEXT,
  assignee_id TEXT NOT NULL, created_by_id TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS requests(
  id TEXT PRIMARY KEY, employee_id TEXT NOT NULL, type TEXT NOT NULL, from_date TEXT NOT NULL, to_date TEXT NOT NULL,
  payload TEXT, note TEXT, status TEXT NOT NULL DEFAULT 'PENDING', decided_by_id TEXT, decided_at TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS payroll_periods(month TEXT PRIMARY KEY, locked_at TEXT, locked_by_id TEXT);
CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit_log(
  id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, entity TEXT NOT NULL, entity_id TEXT NOT NULL, action TEXT NOT NULL,
  before TEXT, after TEXT, created_at TEXT NOT NULL);
`;
