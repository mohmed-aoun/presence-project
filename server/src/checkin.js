// Check-in without an account: the student scans the QR with the phone's camera, which opens
// c.html, picks their name and confirms.
//
//   1. /start    the QR token is checked; the phone gets a short "pass" (5 minutes), so typing
//                a name is not a race against the rotating code.
//   2. /search   names from THIS class only, and only with a valid pass.
//   3. /confirm  marks the student present (asks for the password if the name has one).
//   4. /password optional: protect the name, and let this phone recognise the student next time.
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { readTokenSessionId, verifyToken } from './qr.js';
import { searchNames } from './names.js';

const PASS_SECONDS = 5 * 60;
const YEAR = 365 * 24 * 3600;
export const MIN_PASSWORD = 4;

// The QR contains a link ".../c.html#t=TOKEN". Accept the whole link or the bare token.
export const tokenFrom = (v) => String(v ?? '').split('#t=').pop();

export function addCheckinRoutes(app, { db, jwtSecret, throttle, wrap, now, isOpen }) {
  const cookie = (res, name, value) => res.cookie(name, value, {
    httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE === 'true', maxAge: YEAR * 1000,
  });

  // A random label for this phone's browser. Used to flag one phone checking in several students.
  function deviceId(req, res) {
    let id = req.cookies.device;
    if (!/^[a-f0-9]{32}$/.test(id || '')) {
      id = crypto.randomBytes(16).toString('hex');
      cookie(res, 'device', id);
    }
    return id;
  }

  const student = (classId, studentId) => db.prepare(
    `SELECT u.id, u.full_name, u.checkin_hash, u.checkin_version FROM enrollments e
     JOIN users u ON u.id = e.student_id WHERE e.class_id = ? AND u.id = ? AND u.role = 'student'`
  ).get(classId, Number(studentId) || 0);

  // Is this phone remembered as this student? (Only after a password; a reset cancels it.)
  function remembered(req) {
    try {
      const m = jwt.verify(req.cookies.me, jwtSecret);
      if (m.typ !== 'me') return null;
      const u = db.prepare('SELECT id, checkin_hash, checkin_version FROM users WHERE id = ?').get(m.stu);
      return u && u.checkin_hash && u.checkin_version === m.v ? u.id : null;
    } catch {
      return null;
    }
  }
  const remember = (res, id, version) =>
    cookie(res, 'me', jwt.sign({ typ: 'me', stu: id, v: version }, jwtSecret, { expiresIn: YEAR }));

  // Every step after /start needs a valid pass, made for this phone, for a session still open.
  function withPass(handler) {
    return wrap((req, res) => {
      let pass;
      try {
        pass = jwt.verify(String(req.body?.pass || ''), jwtSecret);
        if (pass.typ !== 'pass' || pass.did !== req.cookies.device) throw new Error('bad pass');
      } catch {
        return res.status(401).json({ error: 'scan_again' });
      }
      const s = db.prepare('SELECT * FROM sessions WHERE id = ?').get(pass.sid);
      if (!s || !isOpen(s)) return res.status(409).json({ error: 'session_closed' });
      return handler(req, res, s, pass.did);
    });
  }

  app.post('/api/checkin/start', wrap((req, res) => {
    const token = tokenFrom(req.body?.token);
    const sid = readTokenSessionId(token);
    const s = sid && db.prepare('SELECT * FROM sessions WHERE id = ?').get(sid);
    if (!s) return res.status(400).json({ error: 'invalid_token' });
    if (!isOpen(s)) return res.status(409).json({ error: 'session_closed' });
    if (!verifyToken(token, s)) return res.status(400).json({ error: 'invalid_or_expired_token' });
    const did = deviceId(req, res);
    const known = remembered(req);
    const me = known && student(s.class_id, known);
    res.json({
      pass: jwt.sign({ typ: 'pass', sid: s.id, did }, jwtSecret, { expiresIn: PASS_SECONDS }),
      class_name: db.prepare('SELECT name FROM classes WHERE id = ?').get(s.class_id).name,
      me: me ? { id: me.id, full_name: me.full_name } : null,
    });
  }));

  app.post('/api/checkin/search', withPass((req, res, s) => {
    const people = db.prepare(
      `SELECT u.id, u.full_name, u.checkin_hash IS NOT NULL AS protected FROM enrollments e
       JOIN users u ON u.id = e.student_id WHERE e.class_id = ?`
    ).all(s.class_id);
    res.json(searchNames(String(req.body?.q || '').slice(0, 80), people)
      .map((p) => ({ id: p.id, full_name: p.full_name, protected: !!p.protected })));
  }));

  app.post('/api/checkin/confirm', withPass((req, res, s, did) => {
    const u = student(s.class_id, req.body?.student_id);
    if (!u) return res.status(400).json({ error: 'not_enrolled' });
    if (u.checkin_hash && remembered(req) !== u.id) {
      const password = String(req.body?.password || '');
      if (!password) return res.status(401).json({ error: 'password_required' });
      const here = `pin:${u.id}:${did}`;
      const anywhere = `pin:${u.id}:*`;
      if (throttle.blocked(here, 5) || throttle.blocked(anywhere, 30)) {
        return res.status(429).json({ error: 'too_many_attempts' });
      }
      if (!bcrypt.compareSync(password, u.checkin_hash)) {
        throttle.fail(here, 5 * 60);
        throttle.fail(anywhere, 15 * 60);
        return res.status(401).json({ error: 'wrong_password' });
      }
      throttle.clear(here);
      remember(res, u.id, u.checkin_version);
    }
    const r = db.prepare(
      "INSERT OR IGNORE INTO attendance (session_id, student_id, scanned_at, method, device_id) VALUES (?,?,?,'qr',?)"
    ).run(s.id, u.id, now(), did);
    const row = db.prepare('SELECT device_id FROM attendance WHERE session_id = ? AND student_id = ?').get(s.id, u.id);
    res.json({
      status: r.changes ? 'recorded' : 'already_recorded',
      full_name: u.full_name,
      // Only the phone that recorded this attendance may choose the first password.
      can_set_password: !u.checkin_hash && row.device_id === did,
    });
  }));

  app.post('/api/checkin/password', withPass((req, res, s, did) => {
    const u = student(s.class_id, req.body?.student_id);
    const own = u && db.prepare('SELECT 1 FROM attendance WHERE session_id = ? AND student_id = ? AND device_id = ?')
      .get(s.id, u.id, did);
    if (!own || u.checkin_hash) return res.status(403).json({ error: 'forbidden' });
    const password = String(req.body?.password || '');
    if (password.length < MIN_PASSWORD || password.length > 72) {
      return res.status(400).json({ error: 'weak_password' });
    }
    db.prepare('UPDATE users SET checkin_hash = ? WHERE id = ?').run(bcrypt.hashSync(password, 8), u.id);
    remember(res, u.id, u.checkin_version);
    res.json({ ok: true });
  }));
}
