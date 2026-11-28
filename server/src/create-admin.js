// Creates the first administrator (or any extra one) from the command line.
//   npm run create-admin -- <login_id> "<Full Name>" [password]
// Without a password, a random one is generated and printed once.
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { pathToFileURL } from 'node:url';
import { openDb } from './db.js';

export function createAdmin(db, { login_id, full_name, password }) {
  if (!login_id || !full_name) throw new Error('login_id and full_name are required');
  const pw = password || crypto.randomBytes(6).toString('hex');
  if (pw.length < 8) throw new Error('password must be at least 8 characters');
  try {
    db.prepare("INSERT INTO users (role, full_name, login_id, password_hash) VALUES ('admin', ?, ?, ?)")
      .run(full_name, String(login_id), bcrypt.hashSync(pw, 10));
  } catch {
    throw new Error(`login "${login_id}" already exists`);
  }
  return { login_id: String(login_id), password: pw };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [login_id, full_name, password] = process.argv.slice(2);
  if (!login_id || !full_name) {
    console.error('Usage: npm run create-admin -- <login_id> "<Full Name>" [password]');
    process.exit(1);
  }
  try {
    const r = createAdmin(openDb(), { login_id, full_name, password });
    console.log(`Administrator created.\n  login:    ${r.login_id}\n  password: ${r.password}\nKeep this password safe; it is not stored in readable form.`);
  } catch (e) {
    console.error('Error:', e.message);
    process.exit(1);
  }
}
