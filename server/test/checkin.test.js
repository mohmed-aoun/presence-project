import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { makeToken } from '../src/qr.js';
import { suggest, nameKey, similarPairs } from '../src/names.js';

// ---------- name matching (no server needed) ----------
const people = ['Amine Benali', 'Sara Mansouri', 'Yacine Merabet', 'Hélène Benyoucef', 'Mohamed Amine Belarbi']
  .map((full_name, id) => ({ id, full_name }));
const names = (q) => suggest(q, people).map((p) => p.full_name);

test('names: order, accents, capitals and small typos do not matter', () => {
  assert.deepEqual(names('benali amine'), ['Amine Benali']);
  assert.deepEqual(names('AMINE   BENALI'), ['Amine Benali']);
  assert.deepEqual(names('helene benyoucef'), ['Hélène Benyoucef']);
  assert.deepEqual(names('amine benaly'), ['Amine Benali']);          // one typo
  assert.deepEqual(names('mans'), ['Sara Mansouri']);                  // prefix
});
test('names: needs 3 letters and every typed word must match (cannot dump the list)', () => {
  assert.deepEqual(names('a'), []);
  assert.deepEqual(names('am'), []);
  assert.deepEqual(names('amine zzz'), []);
  assert.equal(names('amine').length, 2);                              // two Amines, user chooses
  assert.equal(nameKey('Amine Benali'), nameKey('BENALI  amine'));
  assert.deepEqual(similarPairs(['Amine Benali', 'Amine Benaly', 'Sara Mansouri']), [['Amine Benali', 'Amine Benaly']]);
});

// ---------- the check-in flow ----------
let db, server, base, classId, sessionId, teacherClient;

function client() {
  const jar = new Map();
  return async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    let json = null;
    try { json = await res.json(); } catch { /* not json */ }
    return { status: res.status, body: json, jar };
  };
}
const login = async (id, pw = 'pw') => { const c = client(); const r = await c('POST', '/api/login', { login_id: id, password: pw }); assert.equal(r.status, 200); return c; };
const currentToken = () => makeToken(db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId));
// A phone arrives from the QR: returns the ticket.
async function arrive(phone) {
  const r = await phone('POST', '/api/checkin/open', { token: currentToken() });
  assert.equal(r.status, 200);
  return r.body;
}
const find = async (phone, ticket, q) => (await phone('POST', '/api/checkin/suggest', { ticket, q })).body;

before(async () => {
  db = openDb(':memory:');
  const app = createApp(db, { jwtSecret: 'test-secret' });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://localhost:${server.address().port}`;
  const add = (role, name, login) => Number(db.prepare('INSERT INTO users (role, full_name, login_id, password_hash) VALUES (?,?,?,?)').run(role, name, login, bcrypt.hashSync('pw', 4)).lastInsertRowid);
  add('admin', 'Admin', 'admin');
  const prof = add('teacher', 'Prof', 'prof');
  add('teacher', 'Autre', 'prof2');
  const admin = await login('admin');
  classId = (await admin('POST', '/api/admin/classes', { name: 'TD G1', teacher_id: prof })).body.id;
  teacherClient = await login('prof');
  sessionId = (await teacherClient('POST', '/api/teacher/sessions', { class_id: classId })).body.id;
  // names only, as the administration's list would be
  const r = await admin('POST', `/api/admin/classes/${classId}/students`, {
    students: [{ full_name: 'Amine Benali' }, { full_name: 'Sara Mansouri' }, { full_name: 'Yacine Merabet' },
      { full_name: 'benali AMINE' }, { full_name: 'Amine Benaly' }],
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.created_names.length, 4);
  assert.deepEqual(r.body.duplicates, ['benali AMINE']);              // same person written twice is ignored
  assert.equal(r.body.similar.length, 1);                              // "Benali" vs "Benaly" flagged for review
});
after(() => server.close());

test('a stale or forged QR is refused, a fresh one gives a ticket and the class name', async () => {
  const phone = client();
  const old = makeToken(db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId), Math.floor(Date.now() / 1000) - 200);
  assert.equal((await phone('POST', '/api/checkin/open', { token: old })).body.error, 'invalid_or_expired_token');
  assert.equal((await phone('POST', '/api/checkin/open', { token: 'junk' })).status, 400);
  const t = await arrive(phone);
  assert.equal(t.class_name, 'TD G1');
  assert.equal(t.me, null);
});

test('suggestions need a ticket and only show this class', async () => {
  const phone = client();
  assert.equal((await phone('POST', '/api/checkin/suggest', { q: 'amine' })).status, 401);
  assert.equal((await phone('POST', '/api/checkin/suggest', { ticket: 'fake', q: 'amine' })).status, 401);
  const { ticket } = await arrive(phone);
  assert.equal((await find(phone, ticket, 'sara'))[0].name, 'Sara Mansouri');
  assert.deepEqual(await find(phone, ticket, 'sa'), []);               // too short
  assert.deepEqual(await find(phone, ticket, 'zzzzz'), []);
});

test('first check-in without a password: recorded, twice is already_recorded', async () => {
  const phone = client();
  const { ticket } = await arrive(phone);
  const sara = (await find(phone, ticket, 'mansouri sara'))[0];
  assert.equal(sara.protected, false);
  const a = await phone('POST', '/api/checkin/confirm', { ticket, student_id: sara.id });
  assert.equal(a.body.status, 'recorded');
  assert.equal(a.body.pw_set, false);
  assert.equal((await phone('POST', '/api/checkin/confirm', { ticket, student_id: sara.id })).body.status, 'already_recorded');
  assert.equal((await arrive(phone)).me, null);                          // no password = the phone does not remember her
  // someone else can still pick her name: no password means no protection (by design)
  const other = client();
  const t2 = await arrive(other);
  assert.equal((await other('POST', '/api/checkin/confirm', { ticket: t2.ticket, student_id: sara.id })).status, 200);
});

test('student chooses a password: the name becomes protected and the phone is recognised', async () => {
  const phone = client();
  const { ticket } = await arrive(phone);
  const amine = (await find(phone, ticket, 'amine benali'))[0];
  assert.equal((await phone('POST', '/api/checkin/confirm', { ticket, student_id: amine.id })).body.status, 'recorded');
  assert.equal((await phone('POST', '/api/student/password', { password: 'abc' })).status, 400);       // too short
  assert.equal((await phone('POST', '/api/student/password', { password: 'secret1' })).status, 200);

  // another phone cannot use that name without the password
  const thief = client();
  const t2 = await arrive(thief);
  assert.equal((await find(thief, t2.ticket, 'amine benali'))[0].protected, true);
  assert.equal((await thief('POST', '/api/checkin/confirm', { ticket: t2.ticket, student_id: amine.id })).body.error, 'password_required');
  assert.equal((await thief('POST', '/api/checkin/confirm', { ticket: t2.ticket, student_id: amine.id, password: 'wrong' })).body.error, 'bad_password');
  assert.equal((await thief('POST', '/api/checkin/confirm', { ticket: t2.ticket, student_id: amine.id, password: 'secret1' })).body.status, 'already_recorded');

  // the original phone is recognised: one tap, no password
  const again = await arrive(phone);
  assert.equal(again.me.name, 'Amine Benali');
  assert.equal((await phone('POST', '/api/checkin/confirm', { ticket: again.ticket, student_id: amine.id })).status, 200);
});

test('five wrong passwords lock that name for a while', async () => {
  const phone = client();
  const { ticket } = await arrive(phone);
  const amine = (await find(phone, ticket, 'amine benali'))[0];
  let last;
  for (let i = 0; i < 6; i++) last = await phone('POST', '/api/checkin/confirm', { ticket, student_id: amine.id, password: 'nope' + i });
  assert.equal(last.status, 429);
});

test('a student of another class cannot be checked in', async () => {
  const phone = client();
  const { ticket } = await arrive(phone);
  const outsider = Number(db.prepare("INSERT INTO users (role, full_name, login_id, password_hash, pw_set) VALUES ('student','Dehors Un','S-OUT','!',0)").run().lastInsertRowid);
  assert.equal((await phone('POST', '/api/checkin/confirm', { ticket, student_id: outsider })).body.error, 'not_enrolled');
});

test('teacher sees who is present, which phones were shared, and who has a password', async () => {
  const list = (await teacherClient('GET', `/api/teacher/sessions/${sessionId}/attendance`)).body;
  assert.equal(list.total, 4);
  const by = Object.fromEntries(list.students.map((s) => [s.full_name, s]));
  assert.equal(by['Sara Mansouri'].present, true);
  assert.equal(by['Amine Benali'].pw_set, true);
  assert.equal(by['Yacine Merabet'].present, false);
  assert.equal(by['Sara Mansouri'].shared_phone, false);       // each came from a different phone
});

test('one phone checking in two different students is flagged for the teacher', async () => {
  const phone = client();
  const { ticket } = await arrive(phone);
  const yacine = (await find(phone, ticket, 'merabet'))[0];
  const benaly = (await find(phone, ticket, 'amine benaly'))[0];
  assert.equal((await phone('POST', '/api/checkin/confirm', { ticket, student_id: yacine.id })).body.status, 'recorded');
  assert.equal((await phone('POST', '/api/checkin/confirm', { ticket, student_id: benaly.id })).body.status, 'recorded');
  const by = Object.fromEntries((await teacherClient('GET', `/api/teacher/sessions/${sessionId}/attendance`)).body.students.map((x) => [x.full_name, x]));
  assert.equal(by['Yacine Merabet'].shared_phone, true);
  assert.equal(by['Amine Benaly'].shared_phone, true);
  assert.equal(by['Sara Mansouri'].shared_phone, false);
});

test('teacher can add a student who is not on the list, and reset a forgotten password', async () => {
  assert.equal((await teacherClient('POST', `/api/teacher/sessions/${sessionId}/guest`, { full_name: 'x' })).status, 400);
  const g = await teacherClient('POST', `/api/teacher/sessions/${sessionId}/guest`, { full_name: 'Nouvel Etudiant' });
  assert.equal(g.status, 201);
  const list = (await teacherClient('GET', `/api/teacher/sessions/${sessionId}/attendance`)).body;
  const nu = list.students.find((s) => s.full_name === 'Nouvel Etudiant');
  assert.ok(nu.present);
  assert.equal(nu.method, 'manual');

  const amine = list.students.find((s) => s.full_name === 'Amine Benali');
  const other = await login('prof2');
  assert.equal((await other('POST', `/api/teacher/classes/${classId}/students/${amine.student_id}/reset`)).status, 404); // not his class
  assert.equal((await teacherClient('POST', `/api/teacher/classes/${classId}/students/${amine.student_id}/reset`)).status, 200);
  const phone = client();
  const { ticket } = await arrive(phone);
  assert.equal((await find(phone, ticket, 'amine benali'))[0].protected, false);       // back to "no password"
  assert.equal((await other('POST', `/api/teacher/sessions/${sessionId}/guest`, { full_name: 'Intrus Total' })).status, 404);
});

test('after the session is closed, check-in stops', async () => {
  const phone = client();
  const { ticket } = await arrive(phone);
  await teacherClient('POST', `/api/teacher/sessions/${sessionId}/close`);
  assert.equal((await phone('POST', '/api/checkin/suggest', { ticket, q: 'sara' })).body.error, 'session_closed');
  assert.equal((await phone('POST', '/api/checkin/open', { token: currentToken() })).body.error, 'session_closed');
});

test('a student without a password cannot log in with the placeholder', async () => {
  const c = client();
  assert.equal((await c('POST', '/api/login', { login_id: 'S-OUT', password: '!' })).status, 401);
});
