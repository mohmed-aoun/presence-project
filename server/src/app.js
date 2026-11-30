import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { makeToken, readTokenSessionId, verifyToken, WINDOW_SECONDS } from './qr.js';
import { nameKey, suggest, similarPairs } from './names.js';

const now = () => Math.floor(Date.now() / 1000);

export function createApp(db, { jwtSecret = process.env.JWT_SECRET } = {}) {
  if (!jwtSecret) throw new Error('JWT_SECRET is not set (see .env.example)');
  const app = express();
  // How many reverse proxies (Caddy, nginx...) sit in front: needed to see the real visitor address.
  const proxies = Number(process.env.TRUST_PROXY || 0);
  if (proxies > 0) app.set('trust proxy', proxies);
  app.use(express.json());
  app.use(cookieParser());

  // ---------- helpers ----------
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  // --- login cookie ---
  const STAFF_TTL = 12 * 3600;            // seconds
  const STUDENT_TTL = 14 * 24 * 3600;     // students stay logged in so they only tap at class start
  const GUEST_TTL = 45 * 60;              // a student who has not chosen a password stays recognised only briefly
  function loginCookie(res, uid, seconds) {
    res.cookie('token', jwt.sign({ uid }, jwtSecret, { expiresIn: seconds }), {
      httpOnly: true, // JavaScript on the page cannot read it
      sameSite: 'lax',
      secure: process.env.COOKIE_SECURE === 'true', // set true when served over HTTPS
      maxAge: seconds * 1000,
    });
  }
  // Which user does the cookie belong to? (null if none; never an error)
  function cookieUser(req) {
    try {
      const { uid } = jwt.verify(req.cookies.token, jwtSecret);
      return db.prepare('SELECT id, role, full_name, pw_set FROM users WHERE id = ?').get(uid) || null;
    } catch {
      return null;
    }
  }
  // Identifies a phone (not a person) so the teacher can see when one phone checked in several students.
  function deviceId(req, res) {
    let d = req.cookies.did;
    if (!/^[a-f0-9]{16,64}$/.test(String(d || ''))) {
      d = crypto.randomBytes(12).toString('hex');
      res.cookie('did', d, { httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE === 'true', maxAge: 365 * 24 * 3600 * 1000 });
    }
    return d;
  }

  // --- limits against password guessing ---
  // Per ACCOUNT, not per IP: a whole classroom shares one Wi-Fi address.
  const failures = new Map(); // key -> { n, until }
  const isLocked = (key) => (failures.get(key)?.until || 0) > Date.now();
  function noteFailure(key) {
    const f = failures.get(key) || { n: 0, until: 0 };
    f.n += 1;
    if (f.n >= 5) { f.until = Date.now() + 5 * 60 * 1000; f.n = 0; } // 5 wrong passwords: locked for 5 minutes
    failures.set(key, f);
  }
  // A generous per-IP cap on the public check-in endpoints, only to stop abuse.
  function rateLimit(max, windowMs) {
    const hits = new Map();
    return (req, res, next) => {
      const t = Date.now();
      if (hits.size > 5000) for (const [k, h] of hits) if (h.reset < t) hits.delete(k);
      let h = hits.get(req.ip);
      if (!h || h.reset < t) { h = { n: 0, reset: t + windowMs }; hits.set(req.ip, h); }
      return ++h.n > max ? res.status(429).json({ error: 'too_many_requests' }) : next();
    };
  }

  // A student known only by name (no matricule, no password yet).
  function findOrCreateStudent(fullName) {
    const name = String(fullName).trim().replace(/\s+/g, ' ');
    const key = nameKey(name);
    const found = db.prepare("SELECT id FROM users WHERE role = 'student' AND name_key = ?").get(key);
    if (found) return { id: found.id, created: false };
    for (;;) {
      const loginId = 'S-' + crypto.randomBytes(4).toString('hex').toUpperCase();
      try {
        const r = db.prepare(
          "INSERT INTO users (role, full_name, login_id, password_hash, pw_set, name_key) VALUES ('student', ?, ?, '!', 0, ?)"
        ).run(name, loginId, key);
        return { id: Number(r.lastInsertRowid), created: true };
      } catch (e) {
        if (!/UNIQUE/i.test(String(e.message))) throw e; // login id clash: try another
      }
    }
  }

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
    const key = 'login:' + String(login_id || '');
    if (isLocked(key)) return res.status(429).json({ error: 'too_many_attempts' });
    const u = db.prepare('SELECT * FROM users WHERE login_id = ?').get(String(login_id || ''));
    // Same answer whether the ID or the password is wrong, so nobody can probe which IDs exist.
    // (A student without a password has the placeholder hash "!", which never matches.)
    if (!u || !bcrypt.compareSync(String(password || ''), u.password_hash)) {
      noteFailure(key);
      return res.status(401).json({ error: 'bad_credentials' });
    }
    failures.delete(key);
    loginCookie(res, u.id, u.role === 'student' ? STUDENT_TTL : STAFF_TTL);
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
        'INSERT INTO users (role, full_name, login_id, password_hash, language, name_key) VALUES (?,?,?,?,?,?)'
      ).run(role, full_name, String(login_id), bcrypt.hashSync(pw, 10), language, nameKey(full_name));
      res.status(201).json({ id: Number(r.lastInsertRowid), login_id, password: pw });
    } catch {
      res.status(409).json({ error: 'login_id_taken' });
    }
  }));

  app.get('/api/admin/users', admin, (req, res) => {
    const role = req.query.role;
    const rows = role
      ? db.prepare('SELECT id, role, full_name, login_id, language FROM users WHERE role = ? ORDER BY full_name').all(role)
      : db.prepare('SELECT id, role, full_name, login_id, language FROM users ORDER BY role, full_name').all();
    res.json(rows);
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

  // Paste a class list: [{ full_name }] (names only) and/or [{ login_id, full_name }] (with matricule).
  // Names only: the student is created without a password and activates by checking in.
  // With a login_id: unknown students get an account with a random password (returned once).
  // Either way, known students are just enrolled.
  app.post('/api/admin/classes/:id/students', admin, wrap((req, res) => {
    const classId = Number(req.params.id);
    if (!db.prepare('SELECT id FROM classes WHERE id = ?').get(classId)) {
      return res.status(404).json({ error: 'class_not_found' });
    }
    const list = Array.isArray(req.body?.students) ? req.body.students : [];
    const created = [];       // new students with a matricule and a generated password
    const createdNames = [];  // new students known by name only
    const existingNames = []; // names that already had an account (just enrolled)
    const duplicates = [];    // the same name twice in the pasted list
    let enrolled = 0;
    const seen = new Set();
    db.exec('BEGIN');
    try {
      for (const s of list) {
        const login_id = String(s.login_id || '').trim();
        const full_name = String(s.full_name || '').trim().replace(/\s+/g, ' ');
        if (!login_id && !full_name) continue;
        if (!login_id) {
          const key = nameKey(full_name);
          if (seen.has(key)) { duplicates.push(full_name); continue; }
          seen.add(key);
          const r = findOrCreateStudent(full_name);
          db.prepare('INSERT OR IGNORE INTO enrollments (class_id, student_id) VALUES (?, ?)').run(classId, r.id);
          (r.created ? createdNames : existingNames).push(full_name);
          enrolled += 1;
          continue;
        }
        let u = db.prepare("SELECT id FROM users WHERE login_id = ? AND role = 'student'").get(login_id);
        if (!u) {
          if (!full_name) throw new Error(`full_name needed for new student ${login_id}`);
          const pw = randomPassword();
          const r = db.prepare(
            "INSERT INTO users (role, full_name, login_id, password_hash, name_key) VALUES ('student', ?, ?, ?, ?)"
          ).run(full_name, login_id, bcrypt.hashSync(pw, 10), nameKey(full_name));
          u = { id: Number(r.lastInsertRowid) };
          created.push({ login_id, full_name, password: pw });
        }
        db.prepare('INSERT OR IGNORE INTO enrollments (class_id, student_id) VALUES (?, ?)').run(classId, u.id);
        enrolled += 1;
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      return res.status(400).json({ error: 'bad_list', detail: e.message });
    }
    const roster = db.prepare(
      'SELECT u.full_name FROM enrollments e JOIN users u ON u.id = e.student_id WHERE e.class_id = ?'
    ).all(classId).map((r) => r.full_name);
    res.status(201).json({
      enrolled, created, created_names: createdNames, existing_names: existingNames,
      duplicates, similar: similarPairs(roster), total: roster.length,
    });
  }));

  app.get('/api/admin/classes/:id/students', admin, (req, res) => {
    res.json(db.prepare(
      `SELECT u.id, u.full_name, u.login_id, u.pw_set FROM enrollments e JOIN users u ON u.id = e.student_id
       WHERE e.class_id = ? ORDER BY u.full_name`
    ).all(Number(req.params.id)).map((r) => ({ ...r, pw_set: !!r.pw_set })));
  });

  // Pasted a wrong name? Take the student out of the class (their past attendance is kept).
  app.delete('/api/admin/classes/:id/students/:sid', admin, (req, res) => {
    const r = db.prepare('DELETE FROM enrollments WHERE class_id = ? AND student_id = ?')
      .run(Number(req.params.id), Number(req.params.sid));
    r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'not_enrolled' });
  });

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
    const minutes = Math.min(Math.max(Number(req.body?.duration_minutes) || 15, 1), 240);
    const c = db.prepare('SELECT id FROM classes WHERE id = ? AND teacher_id = ?').get(classId, req.user.id);
    if (!c) return res.status(404).json({ error: 'class_not_found' });
    const t = now();
    const r = db.prepare(
      'INSERT INTO sessions (class_id, created_by, starts_at, ends_at, secret) VALUES (?,?,?,?,?)'
    ).run(classId, req.user.id, t, t + minutes * 60, crypto.randomBytes(32).toString('hex'));
    res.status(201).json({ id: Number(r.lastInsertRowid), starts_at: t, ends_at: t + minutes * 60 });
  }));

  // The page calls this every few seconds; the token inside it changes every WINDOW seconds.
  app.get('/api/teacher/sessions/:id/qr', teacher, (req, res) => {
    const s = ownedSession(req, res); if (!s) return;
    if (!isOpen(s)) return res.status(409).json({ error: 'session_closed' });
    res.json({ token: makeToken(s), refresh_in: WINDOW_SECONDS - (now() % WINDOW_SECONDS), ends_at: s.ends_at });
  });

  app.get('/api/teacher/sessions/:id/attendance', teacher, (req, res) => {
    const s = ownedSession(req, res); if (!s) return;
    const rows = db.prepare(
      `SELECT u.id AS student_id, u.full_name, u.login_id, u.pw_set, a.scanned_at, a.method, a.device_id
       FROM enrollments e JOIN users u ON u.id = e.student_id
       LEFT JOIN attendance a ON a.student_id = u.id AND a.session_id = ?
       WHERE e.class_id = ? ORDER BY u.full_name`
    ).all(s.id, s.class_id);
    // Several students checked in from the SAME phone: worth a look (a friend's phone, or one phone for many).
    const perPhone = new Map();
    for (const r of rows) if (r.device_id) perPhone.set(r.device_id, (perPhone.get(r.device_id) || 0) + 1);
    res.json({
      open: isOpen(s),
      present: rows.filter((r) => r.scanned_at).length,
      total: rows.length,
      students: rows.map(({ device_id, ...r }) => ({
        ...r, pw_set: !!r.pw_set, present: !!r.scanned_at, shared_phone: !!device_id && perPhone.get(device_id) > 1,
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

  app.post('/api/teacher/sessions/:id/close', teacher, (req, res) => {
    const s = ownedSession(req, res); if (!s) return;
    db.prepare("UPDATE sessions SET status = 'closed' WHERE id = ?").run(s.id);
    res.json({ ok: true });
  });

  // A student who is not on the list: add them to this class by name and mark them present.
  app.post('/api/teacher/sessions/:id/guest', teacher, wrap((req, res) => {
    const s = ownedSession(req, res); if (!s) return;
    const name = String(req.body?.full_name || '').trim().replace(/\s+/g, ' ');
    if (name.length < 3 || name.length > 80) return res.status(400).json({ error: 'missing_name' });
    const st = findOrCreateStudent(name);
    db.prepare('INSERT OR IGNORE INTO enrollments (class_id, student_id) VALUES (?, ?)').run(s.class_id, st.id);
    db.prepare("INSERT OR IGNORE INTO attendance (session_id, student_id, scanned_at, method) VALUES (?,?,?,'manual')")
      .run(s.id, st.id, now());
    res.status(201).json({ ok: true, student_id: st.id });
  }));

  // Forgotten password: the student goes back to "no password yet" and checks in by name again.
  app.post('/api/teacher/classes/:id/students/:sid/reset', teacher, wrap((req, res) => {
    const classId = Number(req.params.id);
    const sid = Number(req.params.sid);
    const ok = db.prepare(
      `SELECT 1 FROM classes c JOIN enrollments e ON e.class_id = c.id
       WHERE c.id = ? AND c.teacher_id = ? AND e.student_id = ?`
    ).get(classId, req.user.id, sid);
    if (!ok) return res.status(404).json({ error: 'class_not_found' });
    db.prepare("UPDATE users SET password_hash = '!', pw_set = 0 WHERE id = ? AND role = 'student'").run(sid);
    res.json({ ok: true });
  }));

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
    const header = ['Matricule', 'Nom', ...sessions.map((s) => new Date(s.starts_at * 1000).toLocaleString('sv-SE', { timeZone: 'Africa/Algiers' }).slice(0, 16)), 'Total'];
    const lines = [header.map(cell).join(',')];
    for (const st of students) {
      const marks = sessions.map((s) => (att.has(`${s.id}-${st.id}`) ? 'P' : 'A'));
      lines.push([st.login_id, st.full_name, ...marks, marks.filter((m) => m === 'P').length].map(cell).join(','));
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="attendance-class-${classId}.csv"`);
    res.send('﻿' + lines.join('\r\n')); // BOM so Excel shows Arabic and accents correctly
  });

  // ---------- student ----------
  const student = guard('student');

  // The scan check, in order. Each failed step answers with its own code.
  app.post('/api/student/scan', student, wrap((req, res) => {
    const token = req.body?.token;
    const sid = readTokenSessionId(token);
    const s = sid && db.prepare('SELECT * FROM sessions WHERE id = ?').get(sid);
    if (!s) return res.status(400).json({ error: 'invalid_token' });
    if (!isOpen(s)) return res.status(409).json({ error: 'session_closed' });
    if (!verifyToken(token, s)) return res.status(400).json({ error: 'invalid_or_expired_token' });
    if (!db.prepare('SELECT 1 FROM enrollments WHERE class_id = ? AND student_id = ?').get(s.class_id, req.user.id)) {
      return res.status(403).json({ error: 'not_enrolled' });
    }
    const r = db.prepare("INSERT OR IGNORE INTO attendance (session_id, student_id, scanned_at, method, device_id) VALUES (?,?,?,'qr',?)")
      .run(s.id, req.user.id, now(), deviceId(req, res));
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

  // ---------- check-in: scanning the QR with the phone's camera opens the website ----------
  // 1. open    : the QR token is checked while it is fresh, and the page gets a 15-minute ticket,
  //              so typing a name does not have to beat the 25-second QR rotation.
  // 2. suggest : type a few letters, get matching names of THIS class only (never the whole list).
  // 3. confirm : pick the name. A name that has a password needs it (unless this phone is already recognised).
  const checkinLimit = rateLimit(3000, 60 * 1000);

  function readTicket(req, res) {
    try {
      const t = jwt.verify(String(req.body?.ticket || ''), jwtSecret);
      const s = t.k === 'ticket' && db.prepare('SELECT * FROM sessions WHERE id = ?').get(t.sid);
      if (!s) throw new Error('bad ticket');
      if (!isOpen(s)) { res.status(409).json({ error: 'session_closed' }); return null; }
      return s;
    } catch {
      res.status(401).json({ error: 'invalid_ticket' });
      return null;
    }
  }

  app.post('/api/checkin/open', checkinLimit, wrap((req, res) => {
    const token = req.body?.token;
    const sid = readTokenSessionId(token);
    const s = sid && db.prepare('SELECT * FROM sessions WHERE id = ?').get(sid);
    if (!s) return res.status(400).json({ error: 'invalid_token' });
    if (!isOpen(s)) return res.status(409).json({ error: 'session_closed' });
    if (!verifyToken(token, s)) return res.status(400).json({ error: 'invalid_or_expired_token' });
    const cls = db.prepare('SELECT name FROM classes WHERE id = ?').get(s.class_id);
    let me = null; // only students WHO CHOSE A PASSWORD are remembered by their phone: offer one tap
    const u = cookieUser(req);
    if (u && u.role === 'student' && u.pw_set && db.prepare('SELECT 1 FROM enrollments WHERE class_id = ? AND student_id = ?').get(s.class_id, u.id)) {
      me = { id: u.id, name: u.full_name, pw_set: !!u.pw_set };
    }
    res.json({ ticket: jwt.sign({ k: 'ticket', sid: s.id }, jwtSecret, { expiresIn: '15m' }), class_name: cls.name, me });
  }));

  app.post('/api/checkin/suggest', checkinLimit, wrap((req, res) => {
    const s = readTicket(req, res); if (!s) return;
    const people = db.prepare(
      `SELECT u.id, u.full_name, u.pw_set FROM enrollments e JOIN users u ON u.id = e.student_id
       WHERE e.class_id = ? AND u.role = 'student'`
    ).all(s.class_id);
    res.json(suggest(String(req.body?.q || ''), people).map((p) => ({ id: p.id, name: p.full_name, protected: !!p.pw_set })));
  }));

  app.post('/api/checkin/confirm', checkinLimit, wrap((req, res) => {
    const s = readTicket(req, res); if (!s) return;
    const stu = db.prepare(
      `SELECT u.* FROM enrollments e JOIN users u ON u.id = e.student_id
       WHERE e.class_id = ? AND u.id = ? AND u.role = 'student'`
    ).get(s.class_id, Number(req.body?.student_id) || 0);
    if (!stu) return res.status(403).json({ error: 'not_enrolled' });
    if (stu.pw_set) {
      const known = cookieUser(req);
      if (!(known && known.id === stu.id)) { // not this phone's remembered student: ask for the password
        const key = 'stu:' + stu.id;
        if (isLocked(key)) return res.status(429).json({ error: 'too_many_attempts' });
        const pw = String(req.body?.password || '');
        if (!pw) return res.status(401).json({ error: 'password_required' });
        if (!bcrypt.compareSync(pw, stu.password_hash)) {
          noteFailure(key);
          return res.status(401).json({ error: 'bad_password' });
        }
        failures.delete(key);
      }
    }
    const r = db.prepare("INSERT OR IGNORE INTO attendance (session_id, student_id, scanned_at, method, device_id) VALUES (?,?,?,'qr',?)")
      .run(s.id, stu.id, now(), deviceId(req, res));
    const cls = db.prepare('SELECT name FROM classes WHERE id = ?').get(s.class_id);
    loginCookie(res, stu.id, stu.pw_set ? STUDENT_TTL : GUEST_TTL);
    res.json({ status: r.changes ? 'recorded' : 'already_recorded', class_name: cls.name, name: stu.full_name, pw_set: !!stu.pw_set });
  }));

  // Choose a password (first time) or change it (needs the current one).
  app.post('/api/student/password', student, wrap((req, res) => {
    const pw = String(req.body?.password || '');
    if (pw.length < 6) return res.status(400).json({ error: 'weak_password' });
    const u = db.prepare('SELECT id, password_hash, pw_set FROM users WHERE id = ?').get(req.user.id);
    if (u.pw_set && !bcrypt.compareSync(String(req.body?.current_password || ''), u.password_hash)) {
      return res.status(401).json({ error: 'bad_password' });
    }
    db.prepare('UPDATE users SET password_hash = ?, pw_set = 1 WHERE id = ?').run(bcrypt.hashSync(pw, 10), u.id);
    loginCookie(res, u.id, STUDENT_TTL);
    res.json({ ok: true });
  }));

  // ---------- errors ----------
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    console.error(err);
    res.status(500).json({ error: 'server_error' });
  });

  return app;
}
