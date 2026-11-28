// Makes a consistent copy of the database while the server is running.
//   npm run backup                 -> <database folder>/backups/presence-YYYYMMDD-HHMMSS.db (keeps the newest BACKUP_KEEP, default 14)
//   npm run backup -- /some/folder -> same, in that folder
// Schedule it daily (cron / Task Scheduler) and copy the folder to another machine.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

export function backupDb(sourceFile, destDir, keep = 14, now = new Date()) {
  fs.mkdirSync(destDir, { recursive: true });
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const dest = path.resolve(destDir, `presence-${stamp}.db`);
  const db = new DatabaseSync(sourceFile);
  try {
    db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`); // consistent snapshot, safe while others write
  } finally {
    db.close();
  }
  const old = fs.readdirSync(destDir).filter((f) => /^presence-.*\.db$/.test(f)).sort().reverse().slice(keep);
  for (const f of old) fs.rmSync(path.join(destDir, f));
  return dest;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const src = process.env.DB_FILE || 'data/presence.db';
  const dir = process.argv[2] || path.join(path.dirname(src), 'backups');
  try {
    console.log('Backup written:', backupDb(src, dir, Number(process.env.BACKUP_KEEP || 14)));
  } catch (e) {
    console.error('Backup failed:', e.message);
    process.exit(1);
  }
}
