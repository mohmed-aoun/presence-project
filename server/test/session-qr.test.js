// Sessions have no timer (the professor ends them, 1 hour safety net), and the QR can be fixed.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';

process.env.QR_ROTATE = 'false'; // set before the app code loads; this file runs in its own process
const { openDb } = await import('../src/db.js');
const { createApp } = await import('../src/app.js');
const { makeToken, verifyToken, ROTATE } = await import('../src/qr.js');

const db = openDb(':memory:');
const app = createApp(db, { jwtSecret: 'test-secret' });
const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
const base = `http://localhost:${server.address().port}`;
after(() => server.close());

async function call(method, path, body, cookie) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', cookie: cookie || '' }, body: body ? JSON.stringify(body) : undefined });
  return { res, body: await res.json().catch(() => null) };
}

test('a fixed code stays valid for the whole session, a code for another session does not', () => {
  assert.equal(ROTATE, false);
  const s = { id: 7, secret: 'abc' };
  const t = makeToken(s, 1000);
  assert.equal(t, makeToken(s, 1000 + 3 * 3600));
  assert.equal(verifyToken(t, s, 1000 + 3 * 3600), true);
  assert.equal(verifyToken(t, { id: 8, secret: 'abc' }), false);
  assert.equal(verifyToken(t, { id: 7, secret: 'other' }), false);
});

test('a session ignores any duration, lasts at most 1 hour and ends when the professor says', async () => {
  db.prepare('INSERT INTO users (role, full_name, login_id, password_hash) VALUES (?,?,?,?)')
    .run('teacher', 'Prof', 'prof', bcrypt.hashSync('pw', 4));
  const tid = db.prepare("SELECT id FROM users WHERE login_id='prof'").get().id;
  const cid = Number(db.prepare('INSERT INTO classes (name, teacher_id) VALUES (?,?)').run('L1', tid).lastInsertRowid);
  const login = await call('POST', '/api/login', { login_id: 'prof', password: 'pw' });
  const cookie = login.res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

  const s = await call('POST', '/api/teacher/sessions', { class_id: cid, duration_minutes: 5 }, cookie);
  assert.equal(s.res.status, 201);
  assert.equal(s.body.ends_at - s.body.starts_at, 3600);

  const qr = await call('GET', `/api/teacher/sessions/${s.body.id}/qr`, null, cookie);
  assert.equal(qr.res.status, 200);
  assert.equal(qr.body.refresh_in, 60);

  assert.equal((await call('POST', `/api/teacher/sessions/${s.body.id}/close`, null, cookie)).res.status, 200);
  assert.equal((await call('GET', `/api/teacher/sessions/${s.body.id}/qr`, null, cookie)).res.status, 409);
});
