import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { addCheckinRoutes, tokenFrom, deviceId } from './checkin.js';
import { addSignupRoutes } from './signup.js';
import { createThrottle } from './throttle.js';
import { nameKey } from './names.js';
import { cleanName, publicLoginId, inClassByName, enrollByName, setStudentPassword, clearStudentPassword } from './students.js';
import { makeToken, readTokenSessionId, verifyToken, WINDOW_SECONDS, ROTATE } from './qr.js';

const now = () => Math.floor(Date.now() / 1000);

export function createApp(db, {
  jwtSecret = process.env.JWT_SECRET,
  studentSignup = process.env.STUDENT_SIGNUP === 'true',
} = {}) {
  if (!jwtSecret) throw new Error('JWT_SECRET is not set (see .env.example)');
  const app = express();
  // How many reverse proxies (Caddy, nginx...) sit in front: needed to see the real visitor address.
  const proxies = Number(process.env.TRUST_PROXY || 0);
  if (proxies > 0) app.set('trust proxy', proxies);
  app.use(express.json());
  app.use(cookieParser());

  const throttle = createThrottle();

  // ---------- helpers ----------
  // All the changes happen, or none of them.
  const transaction = (work) => {
    db.exec('BEGIN');
    try { work(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  // Login check: reads the login cookie and puts the user on req.user.
  function auth(req, res, next) {
    try {
      const { uid } = jwt.verify(req.cookies.token, jwtSecret);
      const user = db.prepare('SELECT id, role, full_name, login_id, language FROM users WHERE id = ?').get(uid);
      if (!user) throw new Error('no user');
      req.user = user;
      next();
    } catch {
      res.status(401).json({ error: 'not_logged_in' });
    }
  }
  // Role check: only lets through the given role.
  const only = (role) => (req, res, next) =>
    req.user.role === role ? next() : res.status(403).json({ error: 'forbidden' });

  const guard = (role) => [auth, only(role)];

  // A teacher may only touch sessions of classes assigned to them.
  function ownedSession(req, res) {
    const s = db.prepare(
      `SELECT s.* FROM sessions s JOIN classes c ON c.id = s.class_id
       WHERE s.id = ? AND c.teacher_id = ?`
    ).get(Number(req.params.id), req.user.id);
    if (!s) res.status(404).json({ error: 'session_not_found' });
    return s;
  }
  const isOpen = (s) => s.status === 'open' && now() >= s.starts_at && now() <= s.ends_at;

  function startLogin(res, uid) {
    const token = jwt.sign({ uid }, jwtSecret, { expiresIn: '12h' });
    res.cookie('token', token, {
      httpOnly: true, // JavaScript on the page cannot read it
      sameSite: 'lax',
      secure: process.env.COOKIE_SECURE === 'true', // set true when served over HTTPS
      maxAge: 12 * 3600 * 1000,
    });
  }

  // ---------- health (for uptime monitors and Docker) ----------
  app.get('/api/health', (req, res) => {
    try {
      db.prepare('SELECT 1').get();
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  // ---------- login ----------
  app.post('/api/login', wrap((req, res) => {
    const { login_id, password } = req.body || {};
    // Wrong tries are counted per address AND login, with a wider limit per address
    // (a whole amphi can share one address).
    const who = `login:${req.ip}:${String(login_id || '').slice(0, 80)}`;
    const where = `login-ip:${req.ip}`;
    if (throttle.blocked(who, 8) || throttle.blocked(where, 100)) {
      return res.status(429).json({ error: 'too_many_attempts' });
    }
    // App-made matricules ("hd.name") are lower case; phones like to add capitals.
    const typed = String(login_id || '').trim();
    const u = db.prepare('SELECT * FROM users WHERE login_id = ?')
      .get(/^hd\./i.test(typed) ? typed.toLowerCase() : typed);
    // Same answer whether the ID or the password is wrong, so nobody can probe which IDs exist.
    if (!u || !bcrypt.compareSync(String(password || ''), u.password_hash)) {
      throttle.fail(who, 10 * 60);
      throttle.fail(where, 10 * 60);
      return res.status(401).json({ error: 'bad_credentials' });
    }
    throttle.clear(who);
    startLogin(res, u.id);
    res.json({ role: u.role, full_name: u.full_name, language: u.language });
  }));
  app.post('/api/logout', (req, res) => { res.clearCookie('token'); res.json({ ok: true }); });
  app.get('/api/me', auth, (req, res) => res.json(req.user));

  // ---------- admin ----------
  const admin = guard('admin');
  const randomPassword = () => crypto.randomBytes(5).toString('hex'); // e.g. "a3f09c12bb"

  app.post('/api/admin/users', admin, wrap((req, res) => {
    const { role, full_name, login_id, password, language = 'fr' } = req.body || {};
    if (!['teacher', 'student', 'admin'].includes(role) || !full_name || !login_id) {
      return res.status(400).json({ error: 'missing_fields' });
    }
    const pw = password || randomPassword();
    try {
      const r = db.prepare(
        'INSERT INTO users (role, full_name, login_id, password_hash, language) VALUES (?,?,?,?,?)'
      ).run(role, full_name, String(login_id), bcrypt.hashSync(pw, 10), language);
      res.status(201).json({ id: Number(r.lastInsertRowid), login_id, password: pw });
    } catch {
      res.status(409).json({ error: 'login_id_taken' });
    }
  }));

  // Edit a name (anyone) or a login (accounts that have one).
  app.patch('/api/admin/users/:id', admin, wrap((req, res) => {
    const u = db.prepare('SELECT id, role, full_name, login_id FROM users WHERE id = ?').get(Number(req.params.id) || 0);
    if (!u) return res.status(404).json({ error: 'user_not_found' });
    const name = cleanName(req.body?.full_name ?? u.full_name);
    // Name-only students keep their internal "N-..." placeholder.
    const login = u.login_id.startsWith('N-') ? u.login_id : String(req.body?.login_id ?? u.login_id).trim();
    if (!nameKey(name) || !login || (login !== u.login_id && login.startsWith('N-'))) {
      return res.status(400).json({ error: 'missing_fields' });
    }
    if (u.role === 'student') {
      const classes = db.prepare('SELECT class_id FROM enrollments WHERE student_id = ?').all(u.id);
      const clash = classes.some(({ class_id }) => {
        const other = inClassByName(db, class_id, name);
        return other && other.id !== u.id;
      });
      if (clash) return res.status(409).json({ error: 'name_exists' });
    }
    try {
      db.prepare('UPDATE users SET full_name = ?, login_id = ? WHERE id = ?').run(name, login, u.id);
    } catch {
      return res.status(409).json({ error: 'login_id_taken' });
    }
    res.json({ ok: true });
  }));

  // New random password for an account that logs in. Shown once.
  app.post('/api/admin/users/:id/password', admin, wrap((req, res) => {
    const u = db.prepare('SELECT id, full_name, login_id FROM users WHERE id = ?').get(Number(req.params.id) || 0);
    if (!u || u.login_id.startsWith('N-')) return res.status(404).json({ error: 'user_not_found' });
    const password = randomPassword();
    const hash = bcrypt.hashSync(password, 10);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, u.id);
    if (u.login_id.startsWith('hd.')) setStudentPassword(db, u.id, hash); // same password at check-in
    throttle.clearPrefix(`login:${req.ip}:${u.login_id}`);
    res.json({ full_name: u.full_name, login_id: u.login_id, password });
  }));

  // Remove a student's check-in password and make phones forget them.
  app.post('/api/admin/users/:id/reset-access', admin, wrap((req, res) => {
    const id = Number(req.params.id) || 0;
    if (!clearStudentPassword(db, id)) return res.status(404).json({ error: 'user_not_found' });
    throttle.clearPrefix(`pin:${id}:`);
    res.json({ ok: true });
  }));

  // Delete one or many accounts for good. A student's attendance goes with them. A teacher's
  // classes become unassigned and their past sessions are kept (handed to this admin).
  app.post('/api/admin/users/delete', admin, wrap((req, res) => {
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number))].filter(Number.isInteger);
    if (!ids.length) return res.status(400).json({ error: 'missing_fields' });
    if (ids.includes(req.user.id)) return res.status(400).json({ error: 'cannot_delete_self' });
    const steps = [
      'DELETE FROM attendance WHERE student_id = ?',
      'UPDATE classes SET teacher_id = NULL WHERE teacher_id = ?',
    ].map((q) => db.prepare(q));
    const handOver = db.prepare("UPDATE sessions SET created_by = ?, status = 'closed' WHERE created_by = ?");
    const remove = db.prepare('DELETE FROM users WHERE id = ?'); // enrollments follow automatically
    let deleted = 0;
    transaction(() => {
      for (const id of ids) {
        for (const step of steps) step.run(id);
        handOver.run(req.user.id, id);
        deleted += Number(remove.run(id).changes);
      }
    });
    res.json({ deleted });
  }));

  // Rename a class or change its teacher (null = none).
  app.patch('/api/admin/classes/:id', admin, wrap((req, res) => {
    const c = db.prepare('SELECT * FROM classes WHERE id = ?').get(Number(req.params.id) || 0);
    if (!c) return res.status(404).json({ error: 'class_not_found' });
    const name = req.body?.name === undefined ? c.name : cleanName(req.body.name);
    const teacherId = req.body?.teacher_id === undefined ? c.teacher_id : req.body.teacher_id;
    if (!name) return res.status(400).json({ error: 'missing_name' });
    if (teacherId !== null && !db.prepare("SELECT 1 FROM users WHERE id = ? AND role = 'teacher'").get(Number(teacherId) || 0)) {
      return res.status(400).json({ error: 'not_a_teacher' });
    }
    db.prepare('UPDATE classes SET name = ?, teacher_id = ? WHERE id = ?').run(name, teacherId, c.id);
    res.json({ ok: true });
  }));

  // Delete a class with its sessions and attendance. Student accounts stay.
  app.delete('/api/admin/classes/:id', admin, wrap((req, res) => {
    const id = Number(req.params.id) || 0;
    let found = 0;
    transaction(() => {
      db.prepare('DELETE FROM sessions WHERE class_id = ?').run(id); // attendance follows
      found = Number(db.prepare('DELETE FROM classes WHERE id = ?').run(id).changes);
    });
    found ? res.json({ ok: true }) : res.status(404).json({ error: 'class_not_found' });
  }));

  app.get('/api/admin/users', admin, (req, res) => {
    const rows = db.prepare(
      `SELECT id, role, full_name, login_id, language, checkin_hash IS NOT NULL AS protected
       FROM users ORDER BY role, full_name`
    ).all().filter((u) => !req.query.role || u.role === req.query.role);
    const classes = new Map();
    for (const e of db.prepare('SELECT class_id, student_id FROM enrollments').all()) {
      if (!classes.has(e.student_id)) classes.set(e.student_id, []);
      classes.get(e.student_id).push(e.class_id);
    }
    res.json(rows.map((u) => ({ ...u, protected: !!u.protected, class_ids: classes.get(u.id) || [] })));
  });

  app.post('/api/admin/classes', admin, wrap((req, res) => {
    const { name, teacher_id = null } = req.body || {};
    if (!name) return res.status(400).json({ error: 'missing_name' });
    if (teacher_id !== null && !db.prepare("SELECT 1 FROM users WHERE id = ? AND role = 'teacher'").get(Number(teacher_id) || 0)) {
      return res.status(400).json({ error: 'not_a_teacher' });
    }
    const r = db.prepare('INSERT INTO classes (name, teacher_id) VALUES (?, ?)').run(name, teacher_id);
    res.status(201).json({ id: Number(r.lastInsertRowid), name, teacher_id });
  }));

  app.get('/api/admin/classes', admin, (req, res) => {
    res.json(db.prepare(
      `SELECT c.id, c.name, c.teacher_id, t.full_name AS teacher_name,
              (SELECT COUNT(*) FROM enrollments e WHERE e.class_id = c.id) AS student_count
       FROM classes c LEFT JOIN users t ON t.id = c.teacher_id ORDER BY c.name`
    ).all());
  });

  app.put('/api/admin/classes/:id/teacher', admin, wrap((req, res) => {
    const t = db.prepare("SELECT id FROM users WHERE id = ? AND role = 'teacher'").get(Number(req.body?.teacher_id) || 0);
    if (!t) return res.status(400).json({ error: 'not_a_teacher' });
    const r = db.prepare('UPDATE classes SET teacher_id = ? WHERE id = ?').run(t.id, Number(req.params.id));
    r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'class_not_found' });
  }));

  // Paste a class list: [{ login_id, full_name }]. Unknown students get an account with a
  // random password (returned once, so the admin can hand it out). Known ones are just enrolled.
  app.post('/api/admin/classes/:id/students', admin, wrap((req, res) => {
    const classId = Number(req.params.id);
    if (!db.prepare('SELECT id FROM classes WHERE id = ?').get(classId)) {
      return res.status(404).json({ error: 'class_not_found' });
    }
    const list = Array.isArray(req.body?.students) ? req.body.students : [];
    const created = [];
    const enrolled = [];
    db.exec('BEGIN');
    try {
      for (const s of list) {
        const login_id = String(s.login_id || '').trim();
        if (!login_id) continue;
        let u = db.prepare("SELECT id FROM users WHERE login_id = ? AND role = 'student'").get(login_id);
        if (!u) {
          if (!s.full_name) throw new Error(`full_name needed for new student ${login_id}`);
          const pw = randomPassword();
          const r = db.prepare(
            "INSERT INTO users (role, full_name, login_id, password_hash) VALUES ('student', ?, ?, ?)"
          ).run(s.full_name, login_id, bcrypt.hashSync(pw, 10));
          u = { id: Number(r.lastInsertRowid) };
          created.push({ login_id, full_name: s.full_name, password: pw });
        }
        db.prepare('INSERT OR IGNORE INTO enrollments (class_id, student_id) VALUES (?, ?)').run(classId, u.id);
        enrolled.push(login_id);
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      return res.status(400).json({ error: 'bad_list', detail: e.message });
    }
    res.status(201).json({ enrolled: enrolled.length, created });
  }));

  app.get('/api/admin/classes/:id/students', admin, (req, res) => {
    res.json(db.prepare(
      `SELECT u.id, u.full_name, u.login_id FROM enrollments e JOIN users u ON u.id = e.student_id
       WHERE e.class_id = ? ORDER BY u.full_name`
    ).all(Number(req.params.id)));
  });

  // Paste plain names, one per line.
  app.post('/api/admin/classes/:id/names', admin, wrap((req, res) => {
    const classId = Number(req.params.id);
    if (!db.prepare('SELECT id FROM classes WHERE id = ?').get(classId)) {
      return res.status(404).json({ error: 'class_not_found' });
    }
    const lines = (Array.isArray(req.body?.names) ? req.body.names : []).map(cleanName).filter(Boolean);
    if (!lines.length || lines.length > 1000) return res.status(400).json({ error: 'bad_list' });
    const seen = new Set();
    const skipped = [];
    let added = 0;
    db.exec('BEGIN');
    try {
      for (const name of lines) {
        const key = nameKey(name);
        if (!key || seen.has(key) || inClassByName(db, classId, name)) { skipped.push(name); continue; }
        seen.add(key);
        enrollByName(db, classId, name);
        added++;
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    res.status(201).json({ added, skipped });
  }));

  // Remove a student from a class (to fix a typo or a wrong line). Past marks are kept.
  app.delete('/api/admin/classes/:id/students/:studentId', admin, wrap((req, res) => {
    const r = db.prepare('DELETE FROM enrollments WHERE class_id = ? AND student_id = ?')
      .run(Number(req.params.id) || 0, Number(req.params.studentId) || 0);
    r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'not_enrolled' });
  }));

  // ---------- teacher ----------
  const teacher = guard('teacher');

  app.get('/api/teacher/classes', teacher, (req, res) => {
    res.json(db.prepare(
      `SELECT c.id, c.name, (SELECT COUNT(*) FROM enrollments e WHERE e.class_id = c.id) AS student_count
       FROM classes c WHERE c.teacher_id = ? ORDER BY c.name`
    ).all(req.user.id));
  });

  app.post('/api/teacher/sessions', teacher, wrap((req, res) => {
    const classId = Number(req.body?.class_id);
    // No timer: the professor ends the session. This is only a safety net for a forgotten one.
    const limit = Math.max(60, Number(process.env.SESSION_MAX_SECONDS) || 3600);
    const c = db.prepare('SELECT id FROM classes WHERE id = ? AND teacher_id = ?').get(classId, req.user.id);
    if (!c) return res.status(404).json({ error: 'class_not_found' });
    const t = now();
    const r = db.prepare(
      'INSERT INTO sessions (class_id, created_by, starts_at, ends_at, secret) VALUES (?,?,?,?,?)'
    ).run(classId, req.user.id, t, t + limit, crypto.randomBytes(32).toString('hex'));
    res.status(201).json({ id: Number(r.lastInsertRowid), starts_at: t, ends_at: t + limit });
  }));

  // The page calls this every few seconds; the token inside it changes every WINDOW seconds.
  app.get('/api/teacher/sessions/:id/qr', teacher, (req, res) => {
    const s = ownedSession(req, res); if (!s) return;
    if (!isOpen(s)) return res.status(409).json({ error: 'session_closed' });
    res.json({ token: makeToken(s), refresh_in: ROTATE ? WINDOW_SECONDS - (now() % WINDOW_SECONDS) : 60, ends_at: s.ends_at });
  });

  app.get('/api/teacher/sessions/:id/attendance', teacher, (req, res) => {
    const s = ownedSession(req, res); if (!s) return;
    const rows = db.prepare(
      `SELECT u.id AS student_id, u.full_name, u.login_id, a.scanned_at, a.method,
              u.checkin_hash IS NOT NULL AS protected,
              (SELECT COUNT(*) FROM attendance x WHERE x.session_id = a.session_id AND x.device_id = a.device_id) AS same_phone
       FROM enrollments e JOIN users u ON u.id = e.student_id
       LEFT JOIN attendance a ON a.student_id = u.id AND a.session_id = ?
       WHERE e.class_id = ? ORDER BY u.full_name`
    ).all(s.id, s.class_id);
    res.json({
      open: isOpen(s),
      present: rows.filter((r) => r.scanned_at).length,
      total: rows.length,
      flagged: rows.filter((r) => r.same_phone > 1).length,
      students: rows.map((r) => ({
        ...r,
        login_id: publicLoginId(r.login_id),
        present: !!r.scanned_at,
        protected: !!r.protected,
        same_phone: r.same_phone > 1 ? r.same_phone : 0, // how many students used this phone
      })),
    });
  });

  // Manual override for students whose phone is dead.
  app.post('/api/teacher/sessions/:id/manual', teacher, wrap((req, res) => {
    const s = ownedSession(req, res); if (!s) return;
    const sid = Number(req.body?.student_id) || 0;
    if (!db.prepare('SELECT 1 FROM enrollments WHERE class_id = ? AND student_id = ?').get(s.class_id, sid)) {
      return res.status(400).json({ error: 'not_enrolled' });
    }
    db.prepare("INSERT OR IGNORE INTO attendance (session_id, student_id, scanned_at, method) VALUES (?,?,?,'manual')")
      .run(s.id, sid, now());
    res.json({ ok: true });
  }));

  // Undo a wrong mark (for example after a "same phone" warning).
  app.post('/api/teacher/sessions/:id/unmark', teacher, wrap((req, res) => {
    const s = ownedSession(req, res); if (!s) return;
    db.prepare('DELETE FROM attendance WHERE session_id = ? AND student_id = ?')
      .run(s.id, Number(req.body?.student_id) || 0);
    res.json({ ok: true });
  }));

  // A student who is not on the list: add them to the class and mark them present.
  app.post('/api/teacher/sessions/:id/students', teacher, wrap((req, res) => {
    const s = ownedSession(req, res); if (!s) return;
    const name = cleanName(req.body?.full_name);
    if (!nameKey(name)) return res.status(400).json({ error: 'missing_name' });
    if (inClassByName(db, s.class_id, name)) return res.status(409).json({ error: 'name_exists' });
    const { id } = enrollByName(db, s.class_id, name);
    db.prepare("INSERT OR IGNORE INTO attendance (session_id, student_id, scanned_at, method) VALUES (?,?,?,'manual')")
      .run(s.id, id, now());
    res.status(201).json({ student_id: id, full_name: name });
  }));

  // Forgotten password, or someone else took the name: remove the password and forget their phones.
  app.post('/api/teacher/sessions/:id/reset-access', teacher, wrap((req, res) => {
    const s = ownedSession(req, res); if (!s) return;
    const sid = Number(req.body?.student_id) || 0;
    if (!db.prepare('SELECT 1 FROM enrollments WHERE class_id = ? AND student_id = ?').get(s.class_id, sid)) {
      return res.status(400).json({ error: 'not_enrolled' });
    }
    clearStudentPassword(db, sid);
    throttle.clearPrefix(`pin:${sid}:`);
    res.json({ ok: true });
  }));

  app.post('/api/teacher/sessions/:id/close', teacher, (req, res) => {
    const s = ownedSession(req, res); if (!s) return;
    db.prepare("UPDATE sessions SET status = 'closed' WHERE id = ?").run(s.id);
    res.json({ ok: true });
  });

  // CSV opens in Excel. One row per student, one column per session.
  app.get('/api/teacher/classes/:id/export.csv', teacher, (req, res) => {
    const classId = Number(req.params.id);
    const c = db.prepare('SELECT id, name FROM classes WHERE id = ? AND teacher_id = ?').get(classId, req.user.id);
    if (!c) return res.status(404).json({ error: 'class_not_found' });
    const sessions = db.prepare('SELECT id, starts_at FROM sessions WHERE class_id = ? ORDER BY starts_at').all(classId);
    const students = db.prepare(
      `SELECT u.id, u.full_name, u.login_id FROM enrollments e JOIN users u ON u.id = e.student_id
       WHERE e.class_id = ? ORDER BY u.full_name`
    ).all(classId);
    const att = new Set(
      db.prepare(
        `SELECT a.session_id || '-' || a.student_id AS k FROM attendance a JOIN sessions s ON s.id = a.session_id
         WHERE s.class_id = ?`
      ).all(classId).map((r) => r.k)
    );
    // Cells starting with = + - @ can run as formulas in Excel; a leading quote makes them plain text.
    const cell = (v) => {
      let t = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
      return `"${t.replace(/"/g, '""')}"`;
    };
    // One column per session, titled with its date (YYYY-MM-DD). Two sessions on the same day: "(2)", "(3)"...
    const seen = new Map();
    const dates = sessions.map((s) => {
      const d = new Date(s.starts_at * 1000).toLocaleDateString('sv-SE', { timeZone: 'Africa/Algiers' });
      const n = (seen.get(d) || 0) + 1;
      seen.set(d, n);
      return n === 1 ? d : `${d} (${n})`;
    });
    const header = ['Matricule', 'Nom', ...dates, 'Total'];
    const lines = [header.map(cell).join(',')];
    for (const st of students) {
      const marks = sessions.map((s) => (att.has(`${s.id}-${st.id}`) ? 'Présent' : 'Absent'));
      lines.push([publicLoginId(st.login_id), st.full_name, ...marks, marks.filter((m) => m === 'Présent').length].map(cell).join(','));
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="attendance-class-${classId}.csv"`);
    res.send('﻿' + lines.join('\r\n')); // BOM so Excel shows Arabic and accents correctly
  });

  // ---------- student ----------
  const student = guard('student');

  // The scan check, in order. Each failed step answers with its own code.
  app.post('/api/student/scan', student, wrap((req, res) => {
    const token = tokenFrom(req.body?.token);
    const sid = readTokenSessionId(token);
    const s = sid && db.prepare('SELECT * FROM sessions WHERE id = ?').get(sid);
    if (!s) return res.status(400).json({ error: 'invalid_token' });
    if (!isOpen(s)) return res.status(409).json({ error: 'session_closed' });
    if (!verifyToken(token, s)) return res.status(400).json({ error: 'invalid_or_expired_token' });
    if (!db.prepare('SELECT 1 FROM enrollments WHERE class_id = ? AND student_id = ?').get(s.class_id, req.user.id)) {
      return res.status(403).json({ error: 'not_enrolled' });
    }
    const r = db.prepare("INSERT OR IGNORE INTO attendance (session_id, student_id, scanned_at, method, device_id) VALUES (?,?,?,'qr',?)")
      .run(s.id, req.user.id, now(), deviceId(req, res)); // so the "same phone" warning works here too
    const cls = db.prepare('SELECT name FROM classes WHERE id = ?').get(s.class_id);
    // Scanning twice is not an error for the student: they are recorded either way.
    res.json({ status: r.changes ? 'recorded' : 'already_recorded', class_name: cls.name });
  }));

  app.get('/api/student/history', student, (req, res) => {
    res.json(db.prepare(
      `SELECT s.id AS session_id, c.name AS class_name, s.starts_at,
              a.scanned_at IS NOT NULL AS present, a.method
       FROM sessions s JOIN classes c ON c.id = s.class_id
       JOIN enrollments e ON e.class_id = c.id AND e.student_id = ?
       LEFT JOIN attendance a ON a.session_id = s.id AND a.student_id = e.student_id
       ORDER BY s.starts_at DESC`
    ).all(req.user.id).map((r) => ({ ...r, present: !!r.present })));
  });

  // ---------- check-in without an account ----------
  addCheckinRoutes(app, { db, jwtSecret, throttle, wrap, now, isOpen });

  addSignupRoutes(app, { db, enabled: studentSignup, throttle, wrap, startLogin });

  // ---------- errors ----------
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    console.error(err);
    res.status(500).json({ error: 'server_error' });
  });

  return app;
}
