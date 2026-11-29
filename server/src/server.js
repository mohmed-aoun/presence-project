import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { createApp } from './app.js';
import { siteRouter } from './site.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const siteDir = path.resolve(here, '../..'); // the repo root, where the HTML pages are

const db = openDb();
const api = createApp(db);

const app = express();
app.use(api);
app.use(siteRouter(siteDir));

const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`Presence server on http://localhost:${port}`));
