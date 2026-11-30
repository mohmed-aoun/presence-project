// Database setup. SQLite is a database that lives in ONE file (data/presence.db),
// so there is no separate database program to install or run.
//
// Schema changes: NEVER edit an old migration. Add a new function at the END of MIGRATIONS.
// The database remembers how many migrations it has run (PRAGMA user_version), so an
// existing database is upgraded in place and keeps all its data.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { nameKey } from './names.js';

const MIGRATIONS = [
  // 1: initial schema
  (db) => db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      role          TEXT NOT NULL CHECK (role IN ('admin','teacher','student')),
      full_name     TEXT NOT NULL,
      login_id      TEXT NOT NULL UNIQUE,   -- student matricule, teacher username, admin username
      password_hash TEXT NOT NULL,
      language      TEXT NOT NULL DEFAULT 'fr' CHECK (language IN ('ar','fr','en'))
    );

    CREATE TABLE IF NOT EXISTS classes (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL,
      teacher_id INTEGER REFERENCES users(id)
    );

    -- Who belongs to which class. A student cannot be added twice to the same class.
    CREATE TABLE IF NOT EXISTS enrollments (
      class_id   INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES users(id)   ON DELETE CASCADE,
      PRIMARY KEY (class_id, student_id)
    );

    -- One attendance session = one class meeting. "secret" signs that session's QR tokens.
    CREATE TABLE IF NOT EXISTS sessions (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      class_id   INTEGER NOT NULL REFERENCES classes(id),
      created_by INTEGER NOT NULL REFERENCES users(id),
      starts_at  INTEGER NOT NULL,          -- unix seconds
      ends_at    INTEGER NOT NULL,          -- unix seconds
      status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
      secret     TEXT NOT NULL
    );

    -- UNIQUE (session_id, student_id) is what makes double attendance impossible.
    CREATE TABLE IF NOT EXISTS attendance (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES users(id),
      scanned_at INTEGER NOT NULL,
      method     TEXT NOT NULL CHECK (method IN ('qr','manual')),
      UNIQUE (session_id, student_id)
    );
  `),
  // 2: students can exist with only a name (no password yet) and set a password later;
  //    attendance remembers which phone checked in.
  (db) => {
    db.exec(`
      ALTER TABLE users ADD COLUMN pw_set INTEGER NOT NULL DEFAULT 1;   -- 0 = no password chosen yet
      ALTER TABLE users ADD COLUMN name_key TEXT;                        -- normalised name, to recognise the same person
      ALTER TABLE users ADD COLUMN matricule TEXT;                       -- optional, filled when the administration provides it
      ALTER TABLE attendance ADD COLUMN device_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_users_name_key ON users(name_key);
    `);
    const set = db.prepare('UPDATE users SET name_key = ? WHERE id = ?');
    for (const u of db.prepare('SELECT id, full_name FROM users').all()) set.run(nameKey(u.full_name), u.id);
  },
  // Add the next change here, e.g.:
  // (db) => db.exec(`ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'cours'`),
];

export const SCHEMA_VERSION = MIGRATIONS.length;

function migrate(db) {
  const { user_version: current } = db.prepare('PRAGMA user_version').get();
  if (current > MIGRATIONS.length) {
    throw new Error(`Database is from a newer version of the app (schema ${current}, this app knows ${MIGRATIONS.length}).`);
  }
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      MIGRATIONS[v](db);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw new Error(`Migration ${v + 1} failed: ${e.message}`);
    }
  }
}

export function openDb(file = process.env.DB_FILE || 'data/presence.db') {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');            // wait up to 5 s instead of failing when the file is busy
  if (file !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL');           // many students can scan while the teacher's page reads
    db.exec('PRAGMA synchronous = NORMAL');         // safe with WAL, much faster writes
  }
  migrate(db);
  return db;
}
