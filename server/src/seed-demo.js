// Demo data for presentations and videos: 3 classes, 24 FICTIONAL students and five past
// sessions with realistic attendance, so history, totals and the CSV export are not empty.
// Run:  npm run seed:demo   (only fills an EMPTY database; used by `npm start:demo`)
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { openDb } from './db.js';

const db = openDb();
if (db.prepare('SELECT 1 FROM users LIMIT 1').get()) {
  console.log('Database already has users: demo data not added.');
  process.exit(0);
}

const password = process.env.SEED_PASSWORD || 'demo1234';
const hash = bcrypt.hashSync(password, 10);
const user = (role, name, login) =>
  Number(db.prepare('INSERT INTO users (role, full_name, login_id, password_hash) VALUES (?,?,?,?)')
    .run(role, name, login, hash).lastInsertRowid);

user('admin', 'Administrateur', 'admin');
const prof1 = user('teacher', 'Prof. Démo 1', 'prof1');
const prof2 = user('teacher', 'Prof. Démo 2', 'prof2');

const NAMES = ['Amine Benali', 'Sara Mansouri', 'Yacine Merabet', 'Lina Haddad', 'Rayane Belarbi', 'Nour Boudia',
  'Karim Zerrouki', 'Meriem Khelil', 'Walid Cherif', 'Imane Bouzid', 'Sofiane Mebarki', 'Asma Taleb',
  'Hichem Ouali', 'Ikram Benyoucef', 'Riad Hamidi', 'Yasmine Lakhdar', 'Oussama Daoudi', 'Chaima Rahmani',
  'Anis Belkacem', 'Rania Slimani', 'Bilal Ferhat', 'Selma Amrani', 'Mehdi Saidi', 'Hiba Larbi'];
const students = NAMES.map((n, i) => user('student', n, `ETU${String(i + 1).padStart(3, '0')}`));

const cls = (name, teacher, list) => {
  const id = Number(db.prepare('INSERT INTO classes (name, teacher_id) VALUES (?,?)').run(name, teacher).lastInsertRowid);
  for (const s of list) db.prepare('INSERT INTO enrollments (class_id, student_id) VALUES (?,?)').run(id, s);
  return id;
};
const algo = cls('Algo 1 - TD - G3', prof1, students);
const analyse = cls('Analyse 1 - TD - G3', prof1, students);
cls('Structure machine - TP - G3', prof2, students.slice(0, 12));

// Past weekly sessions. Attendance is deterministic (same every run): ~80-95% present, a few manual.
const now = Math.floor(Date.now() / 1000);
const past = (classId, teacher, weeksAgo) => {
  const start = now - weeksAgo * 7 * 86400 - 3600;
  const sid = Number(db.prepare(
    "INSERT INTO sessions (class_id, created_by, starts_at, ends_at, status, secret) VALUES (?,?,?,?, 'closed', ?)"
  ).run(classId, teacher, start, start + 90 * 60, crypto.randomBytes(32).toString('hex')).lastInsertRowid);
  students.forEach((stu, i) => {
    const roll = (i * 7 + weeksAgo * 13) % 20;                 // 0..19
    if (roll < 3 + (weeksAgo % 3)) return;                     // absent
    if (i === 0 && weeksAgo === 3) return;                     // the first student (ETU001) has two absences, so the demo looks real
    const manual = roll === 19;
    db.prepare('INSERT INTO attendance (session_id, student_id, scanned_at, method) VALUES (?,?,?,?)')
      .run(sid, stu, start + 60 + ((i * 53) % 600), manual ? 'manual' : 'qr');
  });
};
[5, 4, 3, 2, 1].forEach((w) => past(algo, prof1, w));
[3, 2, 1].forEach((w) => past(analyse, prof1, w));

console.log(`Demo data ready. Logins: admin, prof1, prof2, ETU001..ETU024. Password: ${process.env.SEED_PASSWORD ? 'the value of SEED_PASSWORD' : password}`);
