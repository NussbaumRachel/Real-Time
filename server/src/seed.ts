import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { DB, newId } from './db';

/** יוצר מנהל ראשון אם המסד ריק. הסיסמה נלקחת מהסביבה או נוצרת אקראית ומוצגת פעם אחת בלבד. */
export function seedIfEmpty(db: DB, opts: { demo?: boolean } = {}) {
  if (db.get('SELECT 1 x FROM employees LIMIT 1')) return null;
  const password = process.env.ADMIN_PASSWORD ?? crypto.randomBytes(9).toString('base64url');
  const email = (process.env.ADMIN_EMAIL ?? 'admin@example.com').toLowerCase();
  const add = (name: string, em: string, pw: string, role: string, job: string, payType: string, rate: number) =>
    db.run('INSERT INTO employees(id,name,email,password_hash,role,job_title,pay_type,rate_agorot,vacation_days,sick_days,active,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,1,?)',
      [newId(), name, em, bcrypt.hashSync(pw, 10), role, job, payType, rate * 100, 12, 18, new Date().toISOString()]);
  add('מנהל המערכת', email, password, 'MANAGER', 'מנהל', 'MONTHLY', 0);
  if (opts.demo) {
    add('יוסף לוי', 'yosef@example.com', 'demo12345', 'EMPLOYEE', 'מפתח', 'HOURLY', 60);
    add('מרים כהן', 'miriam@example.com', 'demo12345', 'EMPLOYEE', 'מעצבת', 'HOURLY', 55);
    add('אברהם שפירא', 'avraham@example.com', 'demo12345', 'EMPLOYEE', 'מנהל חשבונות', 'MONTHLY', 9000);
  }
  return { email, password };
}
