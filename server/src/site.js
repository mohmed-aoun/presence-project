// Serves ONLY the files the browser needs. Everything else in the repository (server code,
// the database, settings files) is never reachable, whatever the address looks like.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';

export function siteRouter(siteDir) {
  const router = express.Router();
  const files = fs.readdirSync(siteDir).filter((f) => f.endsWith('.html')).concat('shared.js', 'qr-render.js', 'logo.png', 'logo-white.png');
  router.get('/', (req, res) => res.sendFile(path.join(siteDir, 'index.html')));
  for (const f of files) router.get(`/${f}`, (req, res) => res.sendFile(path.join(siteDir, f)));
  router.use('/vendor', express.static(path.join(siteDir, 'vendor'), { dotfiles: 'deny', index: false }));
  return router;
}
