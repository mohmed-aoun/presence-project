import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb, SCHEMA_VERSION } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createAdmin } from '../src/create-admin.js';
import { backupDb } from '../src/backup.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'presence-'));

test('opening the same database twice keeps its data and schema version', () => {
  const file = path.join(tmp(), 'db.sqlite');
  const a = openDb(file);
  assert.equal(a.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  createAdmin(a, { login_id: 'boss', full_name: 'Boss', password: 'longenough1' });
  a.close();
  const b = openDb(file);
  assert.equal(b.prepare('SELECT COUNT(*) n FROM users').get().n, 1);
  assert.equal(b.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  b.close();
});

test('a database created by the old pre-migration code is adopted, not broken', () => {
  const file = path.join(tmp(), 'old.sqlite');
  const old = new DatabaseSync(file); // user_version 0, tables already exist
  old.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, role TEXT NOT NULL, full_name TEXT NOT NULL,
            login_id TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, language TEXT NOT NULL DEFAULT 'fr')`);
  old.exec("INSERT INTO users (role, full_name, login_id, password_hash) VALUES ('admin','Old','old','x')");
  old.close();
  const db = openDb(file);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n, 1);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  db.close();
});

test('createAdmin: generates a password, refuses duplicates and weak passwords', () => {
  const db = openDb(':memory:');
  const r = createAdmin(db, { login_id: 'a1', full_name: 'Admin One' });
  assert.ok(r.password.length >= 8);
  assert.throws(() => createAdmin(db, { login_id: 'a1', full_name: 'Again' }), /already exists/);
  assert.throws(() => createAdmin(db, { login_id: 'a2', full_name: 'Weak', password: 'short' }), /at least 8/);
  assert.throws(() => createAdmin(db, { login_id: '', full_name: 'X' }), /required/);
});

test('backup makes a readable copy and keeps only the newest N', () => {
  const dir = tmp();
  const file = path.join(dir, 'live.sqlite');
  const db = openDb(file);
  createAdmin(db, { login_id: 'boss', full_name: 'Boss', password: 'longenough1' });
  const dest = path.join(dir, 'backups');
  const made = [];
  for (let i = 0; i < 4; i++) made.push(backupDb(file, dest, 2, new Date(Date.UTC(2026, 0, 1, 0, 0, i))));
  assert.equal(fs.readdirSync(dest).length, 2);
  const copy = new DatabaseSync(made[3], { readOnly: true });
  assert.equal(copy.prepare('SELECT login_id FROM users').get().login_id, 'boss');
  copy.close();
  db.close();
});

test('health endpoint answers without a login', async () => {
  const app = createApp(openDb(':memory:'), { jwtSecret: 'x' });
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const res = await fetch(`http://localhost:${server.address().port}/api/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  server.close();
});
