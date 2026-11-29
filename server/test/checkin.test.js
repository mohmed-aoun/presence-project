import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { siteRouter } from '../src/site.js';
import { searchNames, nameKey } from '../src/names.js';
import { makeToken } from '../src/qr.js';

let db, server, base, classId, sessionId, teacher, admin;

// A tiny "browser" that keeps all its cookies.
function client() {
  const jar = new Map();
  return async (method, url, body) => {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie()) {
      const [k, ...v] = c.split(';')[0].split('=');
      jar.set(k, v.join('='));
    }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, body: json ?? text };
  };
}
const NAMES = ['Benali Amine', 'Benali Amina', 'Mansouri Sara', 'El Hadj Yacine', 'Bénaïssa Rédha', 'بن علي أحمد'];

before(async () => {
  db = openDb(':memory:');
  const app = express();
  app.use(createApp(db, { jwtSecret: 'test-secret', studentSignup: true }));
  app.use(siteRouter(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')));
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://localhost:${server.address().port}`;
  for (const [role, login] of [['admin', 'admin'], ['teacher', 'prof'], ['teacher', 'prof2']]) {
    db.prepare('INSERT INTO users (role, full_name, login_id, password_hash) VALUES (?,?,?,?)')
      .run(role, login, login, bcrypt.hashSync('password', 4));
  }
  admin = client(); teacher = client();
  await admin('POST', '/api/login', { login_id: 'admin', password: 'password' });
  await teacher('POST', '/api/login', { login_id: 'prof', password: 'password' });
  const prof = db.prepare("SELECT id FROM users WHERE login_id = 'prof'").get().id;
  classId = (await admin('POST', '/api/admin/classes', { name: 'Amphi', teacher_id: prof })).body.id;
  await admin('POST', `/api/admin/classes/${classId}/names`, { names: NAMES });
  sessionId = (await teacher('POST', '/api/teacher/sessions', { class_id: classId })).body.id;
});
after(() => server.close());

const qr = async () => (await teacher('GET', `/api/teacher/sessions/${sessionId}/qr`)).body.token;
const scan = async (phone = client()) => {
  const r = await phone('POST', '/api/checkin/start', { token: await qr() });
  assert.equal(r.status, 200);
  const call = (step, body = {}) => phone('POST', `/api/checkin/${step}`, { pass: r.body.pass, ...body });
  return { phone, call, start: r.body };
};
const find = async (call, q) => (await call('search', { q })).body[0];
const list = async () => (await teacher('GET', `/api/teacher/sessions/${sessionId}/attendance`)).body;

test('name search ignores order, accents, capitals, small typos and Arabic spelling variants', () => {
  const people = NAMES.map((full_name, id) => ({ id, full_name }));
  const names = (q) => searchNames(q, people).map((p) => p.full_name);
  assert.deepEqual(names('amine BENALI'), ['Benali Amine']);
  assert.ok(names('Benali Am').includes('Benali Amine'));
  assert.ok(names('benalli amine').includes('Benali Amine'));
  assert.deepEqual(names('mansuori'), ['Mansouri Sara']);
  assert.deepEqual(names('elhadj'), ['El Hadj Yacine']);
  assert.deepEqual(names('redha benaissa'), ['Bénaïssa Rédha']);
  assert.deepEqual(names('احمد'), ['بن علي أحمد']);
  assert.deepEqual(names('a'), []);
  assert.deepEqual(names('zzzz'), []);
  assert.equal(nameKey('AMINE  bénali'), nameKey('Benali Amine'));
});

test('pasting names skips duplicates and reuses the same person across classes', async () => {
  const again = await admin('POST', `/api/admin/classes/${classId}/names`, { names: ['amine benali', 'Haddad Lina', 'Lina Haddad', ''] });
  assert.deepEqual([again.body.added, again.body.skipped.length], [1, 2]);
  const other = (await admin('POST', '/api/admin/classes', { name: 'TD' })).body.id;
  await admin('POST', `/api/admin/classes/${other}/names`, { names: ['Sara Mansouri'] });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE full_name LIKE '%Mansouri%'").get().n, 1);
});

test('nothing is searchable or recordable without a valid scan', async () => {
  const phone = client();
  assert.equal((await phone('POST', '/api/checkin/search', { q: 'benali' })).status, 401);
  assert.equal((await phone('POST', '/api/checkin/confirm', { pass: 'junk', student_id: 1 })).status, 401);
  const s = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
  const old = makeToken(s, Math.floor(Date.now() / 1000) - 600);
  assert.equal((await phone('POST', '/api/checkin/start', { token: old })).body.error, 'invalid_or_expired_token');
});

test('a pass cannot be used from another phone', async () => {
  const a = await scan();
  const b = await scan();
  const r = await b.phone('POST', '/api/checkin/search', { pass: a.start.pass, q: 'benali' });
  assert.equal(r.status, 401);
});

test('the whole link works as a token; check in, no duplicate', async () => {
  const phone = client();
  const r = await phone('POST', '/api/checkin/start', { token: `https://x.test/c.html#t=${await qr()}` });
  assert.equal(r.status, 200);
  const call = (step, body) => phone('POST', `/api/checkin/${step}`, { pass: r.body.pass, ...body });
  const who = await find(call, 'sara');
  assert.equal((await call('confirm', { student_id: who.id })).body.status, 'recorded');
  assert.equal((await call('confirm', { student_id: who.id })).body.status, 'already_recorded');
  const row = (await list()).students.find((s) => s.student_id === who.id);
  assert.deepEqual([row.present, row.same_phone, row.login_id], [true, 0, '']);
});

test('password: phone is remembered, others are blocked, teacher can reset', async () => {
  const mine = await scan();
  const who = await find(mine.call, 'benali amine');
  assert.equal((await mine.call('confirm', { student_id: who.id })).body.can_set_password, true);

  const thief = await scan();
  assert.equal((await thief.call('confirm', { student_id: who.id })).body.can_set_password, false);
  assert.equal((await thief.call('password', { student_id: who.id, password: 'hack' })).status, 403);

  assert.equal((await mine.call('password', { student_id: who.id, password: '12' })).body.error, 'weak_password');
  assert.equal((await mine.call('password', { student_id: who.id, password: 'secret1' })).status, 200);

  const nextTime = await scan(mine.phone);
  assert.equal(nextTime.start.me.id, who.id);

  assert.equal((await find(thief.call, 'benali amine')).protected, true);
  assert.equal((await thief.call('confirm', { student_id: who.id })).body.error, 'password_required');
  for (let i = 0; i < 5; i++) {
    assert.equal((await thief.call('confirm', { student_id: who.id, password: 'no' + i })).body.error, 'wrong_password');
  }
  assert.equal((await thief.call('confirm', { student_id: who.id, password: 'secret1' })).status, 429);

  const newPhone = await scan();
  assert.equal((await newPhone.call('confirm', { student_id: who.id, password: 'secret1' })).status, 200);
  assert.equal((await scan(newPhone.phone)).start.me.id, who.id);

  await teacher('POST', `/api/teacher/sessions/${sessionId}/reset-access`, { student_id: who.id });
  assert.equal((await scan(mine.phone)).start.me, null);
  assert.equal((await thief.call('confirm', { student_id: who.id })).status, 200);
});

test('one phone checking in several students is flagged, and the teacher can remove a mark', async () => {
  const p = await scan();
  const a = await find(p.call, 'amina');
  const b = await find(p.call, 'redha');
  await p.call('confirm', { student_id: a.id });
  await p.call('confirm', { student_id: b.id });
  let l = await list();
  assert.equal(l.flagged, 2);
  assert.equal(l.students.find((s) => s.student_id === b.id).same_phone, 2);
  await teacher('POST', `/api/teacher/sessions/${sessionId}/unmark`, { student_id: b.id });
  l = await list();
  assert.equal(l.flagged, 0);
});

test('teacher adds a missing student; duplicates and other teachers are refused', async () => {
  const url = `/api/teacher/sessions/${sessionId}/students`;
  assert.equal((await teacher('POST', url, { full_name: 'Nouveau Karim' })).status, 201);
  assert.equal((await teacher('POST', url, { full_name: 'karim nouveau' })).body.error, 'name_exists');
  const other = client();
  await other('POST', '/api/login', { login_id: 'prof2', password: 'password' });
  for (const action of ['students', 'unmark', 'reset-access']) {
    assert.equal((await other('POST', `/api/teacher/sessions/${sessionId}/${action}`, { full_name: 'X Y', student_id: 4 })).status, 404);
  }
});

test('name-only students cannot log in with a password; a pass is not a login', async () => {
  const id = db.prepare("SELECT login_id FROM users WHERE login_id LIKE 'N-%'").get().login_id;
  assert.equal((await client()('POST', '/api/login', { login_id: id, password: '!' })).status, 401);
  const p = await scan();
  const r = await fetch(`${base}/api/me`, { headers: { cookie: `token=${p.start.pass}` } });
  assert.equal(r.status, 401);
});

test('a closed session refuses a pass that was valid before', async () => {
  const s = (await teacher('POST', '/api/teacher/sessions', { class_id: classId })).body.id;
  const token = (await teacher('GET', `/api/teacher/sessions/${s}/qr`)).body.token;
  const phone = client();
  const { body } = await phone('POST', '/api/checkin/start', { token });
  await teacher('POST', `/api/teacher/sessions/${s}/close`);
  assert.equal((await phone('POST', '/api/checkin/search', { pass: body.pass, q: 'sara' })).body.error, 'session_closed');
});

test('repeated wrong logins are throttled', async () => {
  const c = client();
  for (let i = 0; i < 8; i++) assert.equal((await c('POST', '/api/login', { login_id: 'prof2', password: 'no' })).status, 401);
  assert.equal((await c('POST', '/api/login', { login_id: 'prof2', password: 'password' })).status, 429);
});

test('first login: pick a name, get a matricule, one password everywhere', async () => {
  await admin('POST', `/api/admin/classes/${classId}/names`, { names: ['Portail Nadia', 'Portail Omar'] });
  const phone = client();
  assert.deepEqual((await phone('POST', '/api/signup/search', { q: 'po' })).body, []);
  const nadia = (await phone('POST', '/api/signup/search', { q: 'nadia' })).body[0];
  const r = await phone('POST', '/api/signup/claim', { student_id: nadia.id, password: 'nadia1' });
  assert.equal(r.body.matricule, 'hd.portail.nadia');
  assert.equal((await phone('GET', '/api/student/history')).status, 200);
  assert.equal((await client()('POST', '/api/login', { login_id: 'HD.Portail.Nadia', password: 'nadia1' })).status, 200);
  assert.equal((await client()('POST', '/api/signup/claim', { student_id: nadia.id })).body.error, 'password_required');
  // The same password protects the name at check-in.
  const s = await scan();
  assert.equal((await s.call('confirm', { student_id: nadia.id, password: 'nadia1' })).status, 200);
  // Pasting the name into another class reuses the account.
  const other = (await admin('POST', '/api/admin/classes', { name: 'Autre' })).body.id;
  await admin('POST', `/api/admin/classes/${other}/names`, { names: ['nadia portail'] });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE full_name LIKE '%adia%'").get().n, 1);
  // Reset removes the portal password too.
  await admin('POST', `/api/admin/users/${nadia.id}/reset-access`);
  assert.equal((await client()('POST', '/api/login', { login_id: 'hd.portail.nadia', password: 'nadia1' })).status, 401);
  // Claimed without a password, then protected at check-in: that password works on the portal.
  const omar = (await phone('POST', '/api/signup/search', { q: 'omar' })).body[0];
  const claimed = await client()('POST', '/api/signup/claim', { student_id: omar.id });
  assert.equal(claimed.body.has_password, false);
  const s2 = await scan();
  await s2.call('confirm', { student_id: omar.id });
  assert.equal((await s2.call('password', { student_id: omar.id, password: 'omar12' })).status, 200);
  assert.equal((await client()('POST', '/api/login', { login_id: claimed.body.matricule, password: 'omar12' })).status, 200);
  // Teacher accounts can never be claimed.
  const prof = db.prepare("SELECT id FROM users WHERE login_id = 'prof'").get();
  assert.equal((await client()('POST', '/api/signup/claim', { student_id: prof.id })).status, 404);
});

test('first login is off unless switched on', async () => {
  const off = express().use(createApp(db, { jwtSecret: 'x', studentSignup: false }));
  const srv = off.listen(0);
  const url = `http://localhost:${srv.address().port}/api/signup`;
  assert.deepEqual(await (await fetch(url)).json(), { enabled: false });
  assert.equal((await fetch(`${url}/claim`, { method: 'POST' })).status, 404);
  srv.close();
});

test('admin edits, resets and deletes accounts and classes', async () => {
  const users = async () => (await admin('GET', '/api/admin/users')).body;
  const find = async (name) => (await users()).find((u) => u.full_name === name);
  const prof2 = await find('prof2');
  const newPw = await admin('POST', `/api/admin/users/${prof2.id}/password`);
  assert.equal(newPw.status, 200);
  await admin('PATCH', `/api/admin/users/${prof2.id}`, { full_name: 'Prof Deux', login_id: 'deux' });
  assert.equal((await admin('PATCH', `/api/admin/users/${prof2.id}`, { login_id: 'prof' })).status, 409);

  const amine = await find('Benali Amine');
  assert.ok(amine.class_ids.includes(classId));
  assert.equal((await admin('PATCH', `/api/admin/users/${amine.id}`, { full_name: 'amina benali' })).body.error, 'name_exists');
  assert.equal((await admin('PATCH', `/api/admin/users/${amine.id}`, { full_name: 'Benali Amine B' })).status, 200);

  const me = await find('admin');
  assert.equal((await admin('POST', '/api/admin/users/delete', { ids: [amine.id, me.id] })).body.error, 'cannot_delete_self');
  assert.ok(await find('Benali Amine B'));

  // A student with attendance and the teacher who ran the sessions can both be deleted.
  const marked = db.prepare('SELECT student_id AS id FROM attendance LIMIT 1').get();
  const prof = (await users()).find((u) => u.login_id === 'prof');
  const r = await admin('POST', '/api/admin/users/delete', { ids: [amine.id, marked.id, prof.id] });
  assert.equal(r.status, 200);
  assert.ok(r.body.deleted >= 2);
  assert.equal((await teacher('GET', '/api/teacher/classes')).status, 401);
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n > 0);

  assert.equal((await admin('PATCH', `/api/admin/classes/${classId}`, { name: 'Amphi B', teacher_id: prof2.id })).status, 200);
  assert.equal((await admin('PATCH', `/api/admin/classes/${classId}`, { teacher_id: null })).status, 200);
  assert.equal((await admin('DELETE', `/api/admin/classes/${classId}`)).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
});

test('only web pages are served, never server files, however the address is written', async () => {
  const c = client();
  assert.equal((await c('GET', '/index.html')).status, 200);
  assert.equal((await c('GET', '/logo.png')).status, 200);
  assert.equal((await c('GET', '/logo-white.png')).status, 200);
  assert.equal((await c('GET', '/vendor/qrcode-generator.js')).status, 200);
  for (const url of ['/server/src/app.js', '/%73erver/src/app.js', '/SERVER/src/app.js', '/vendor/..%2fserver/src/app.js',
    '/server/data/presence.db', '/.env', '/Dockerfile']) {
    assert.notEqual((await c('GET', url)).status, 200, url);
  }
});
