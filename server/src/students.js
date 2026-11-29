// Students known only by their name (no matricule). They get a placeholder identifier
// starting with "N-" and a password_hash that no password can ever match.
import crypto from 'node:crypto';
import { nameKey } from './names.js';

export const cleanName = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
// Matricules made by the app start with "hd." (see signup.js).
export const publicLoginId = (id) => (String(id).startsWith('N-') ? '' : id);

export function inClassByName(db, classId, fullName) {
  const key = nameKey(fullName);
  return db.prepare(
    'SELECT u.id, u.full_name FROM enrollments e JOIN users u ON u.id = e.student_id WHERE e.class_id = ?'
  ).all(classId).find((s) => nameKey(s.full_name) === key);
}

const madeByApp = "(login_id LIKE 'N-%' OR login_id LIKE 'hd.%')";

// One password per student: the check-in password is also the portal password.
export function setStudentPassword(db, id, hash) {
  db.prepare('UPDATE users SET checkin_hash = ? WHERE id = ?').run(hash, id);
  db.prepare(`UPDATE users SET password_hash = ? WHERE id = ? AND ${madeByApp}`).run(hash, id);
}

// Removes the password and makes phones forget the student. Returns false if not a student.
export function clearStudentPassword(db, id) {
  const r = db.prepare(
    "UPDATE users SET checkin_hash = NULL, checkin_version = checkin_version + 1 WHERE id = ? AND role = 'student'"
  ).run(id);
  db.prepare(`UPDATE users SET password_hash = '!' WHERE id = ? AND role = 'student' AND ${madeByApp}`).run(id);
  return r.changes > 0;
}

// Enrolls a name in a class. A name-only student with the same name in another class is reused,
// so one person keeps one password across classes.
export function enrollByName(db, classId, fullName) {
  const key = nameKey(fullName);
  const known = db.prepare("SELECT id, full_name FROM users WHERE role = 'student' AND (login_id LIKE 'N-%' OR login_id LIKE 'hd.%')")
    .all().find((s) => nameKey(s.full_name) === key);
  const id = known ? known.id : Number(db.prepare(
    "INSERT INTO users (role, full_name, login_id, password_hash) VALUES ('student', ?, ?, '!')"
  ).run(fullName, `N-${crypto.randomBytes(8).toString('hex')}`).lastInsertRowid);
  db.prepare('INSERT OR IGNORE INTO enrollments (class_id, student_id) VALUES (?, ?)').run(classId, id);
  return { id, reused: !!known };
}
