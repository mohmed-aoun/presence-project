// "Première connexion": a student on the class list picks their name on the login page,
// receives a matricule made from the name, and may choose a password.
//
// Unlike check-in, no QR scan is needed, so anyone who can open the site can search names.
// It is therefore OFF unless STUDENT_SIGNUP=true. Switch it on only while needed.
import bcrypt from 'bcryptjs';
import { nameTokens, searchNames } from './names.js';
import { setStudentPassword } from './students.js';
import { MIN_PASSWORD } from './checkin.js';

// Only students who are in a class and were added by name (or already went through this).
const LISTED = `SELECT u.id, u.full_name, u.login_id, u.checkin_hash FROM users u
  WHERE u.role = 'student' AND (u.login_id LIKE 'N-%' OR u.login_id LIKE 'hd.%')
    AND EXISTS (SELECT 1 FROM enrollments e WHERE e.student_id = u.id)`;

// "Bénali Amine" -> "hd.benali.amine", then "hd.benali.amine2" if taken.
function makeMatricule(db, fullName) {
  const base = `hd.${nameTokens(fullName).join('.').slice(0, 40)}`;
  const taken = db.prepare('SELECT 1 FROM users WHERE login_id = ?');
  let id = base;
  for (let n = 2; taken.get(id); n++) id = `${base}${n}`;
  return id;
}

export function addSignupRoutes(app, { db, enabled, throttle, wrap, startLogin }) {
  app.get('/api/signup', (req, res) => res.json({ enabled }));
  if (!enabled) return;

  app.post('/api/signup/search', wrap((req, res) => {
    const q = String(req.body?.q || '').slice(0, 80);
    if (nameTokens(q).join('').length < 3) return res.json([]);
    const key = `signup:${req.ip}`;     // generous: a whole room may share one address
    if (throttle.blocked(key, 600)) return res.status(429).json({ error: 'too_many_attempts' });
    throttle.fail(key, 10 * 60);
    res.json(searchNames(q, db.prepare(LISTED).all())
      .map((u) => ({ id: u.id, full_name: u.full_name, protected: !!u.checkin_hash })));
  }));

  app.post('/api/signup/claim', wrap((req, res) => {
    const u = db.prepare(`${LISTED} AND u.id = ?`).get(Number(req.body?.student_id) || 0);
    if (!u) return res.status(404).json({ error: 'user_not_found' });
    const password = String(req.body?.password || '');
    let newHash = null;
    if (u.checkin_hash) {
      // Protected name: the password is required, with the same limits as at check-in.
      if (!password) return res.status(401).json({ error: 'password_required' });
      const here = `pin:${u.id}:${req.ip}`;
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
      newHash = u.checkin_hash;
    } else if (password) {
      if (password.length < MIN_PASSWORD || password.length > 72) return res.status(400).json({ error: 'weak_password' });
      newHash = bcrypt.hashSync(password, 8);
    }
    let matricule = u.login_id;
    if (matricule.startsWith('N-')) {
      matricule = makeMatricule(db, u.full_name);
      db.prepare('UPDATE users SET login_id = ? WHERE id = ?').run(matricule, u.id);
    }
    if (newHash) setStudentPassword(db, u.id, newHash);
    startLogin(res, u.id);
    res.json({ matricule, full_name: u.full_name, has_password: !!newHash });
  }));
}
