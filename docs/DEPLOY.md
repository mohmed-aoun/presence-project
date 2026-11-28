# Deployment guide (for the IT team)

The app is one small program (Node.js) plus one database file (SQLite). There is no separate database server.

## What you need
- One server or VM: 1 CPU, 1 GB RAM, 5 GB disk is plenty for a few hundred students. Linux is easiest; Windows works too.
- **A web address with HTTPS** (for example `presence.univ-tlemcen.dz`). This is mandatory: phone browsers refuse to open the camera on plain `http://`.
- Students' phones need internet access to the site. The scanner library is currently loaded from `unpkg.com`, so phones also need to reach that.
- **Run exactly one copy of the app.** SQLite does not support several servers sharing the file.

## Option A: Docker (recommended)
Needs Docker and Docker Compose. Caddy, included, obtains and renews the HTTPS certificate by itself; ports 80 and 443 must be reachable from the internet and the domain must point to the server.

```bash
git clone https://github.com/mohmed-aoun/presence-project
cd presence-project
cp .env.example .env
nano .env                 # set DOMAIN and JWT_SECRET (openssl rand -hex 32)
docker compose up -d --build
docker compose exec app node src/create-admin.js admin "Full Name of the Admin"
```
The last command prints the admin's password once. Then open `https://<DOMAIN>` and log in.

If the university already has its own reverse proxy and certificates, remove the `caddy` service from `docker-compose.yml`, publish the app instead (`ports: ["127.0.0.1:3000:3000"]`) and point the proxy at it (see nginx below).

## Option B: plain Node.js
Needs Node.js **22.13 or newer**.
```bash
git clone https://github.com/mohmed-aoun/presence-project
cd presence-project/server
npm ci --omit=dev
cp .env.example .env      # set JWT_SECRET, COOKIE_SECURE=true, TRUST_PROXY=1, and DB_FILE to a permanent folder
npm run create-admin -- admin "Full Name of the Admin"
npm start                 # listens on port 3000
```
Keep it running with a service manager (systemd or pm2 on Linux, NSSM on Windows) so it restarts after a reboot. Put an HTTPS reverse proxy in front of port 3000, for example nginx:
```nginx
server {
    listen 443 ssl;
    server_name presence.univ-tlemcen.dz;
    # ssl_certificate / ssl_certificate_key: the university's certificate
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

## Backups (do this before the pilot starts)
The whole database is one file. This command makes a consistent copy while the app is running and keeps the newest 14:
```bash
docker compose exec app node src/backup.js /data/backups     # Docker  (copy out: docker compose cp app:/data/backups ./backups)
npm run backup                                                # plain Node (writes next to the database file)
```
Schedule it daily (cron or Windows Task Scheduler) **and copy the backups to a different machine**. A backup on the same disk does not protect against a disk failure.

**Restore:** stop the app, replace the database file (`/data/presence.db` in Docker, or your `DB_FILE`) with the backup copy, delete any `presence.db-wal` and `presence.db-shm` files next to it, start the app.

## Updating
1. Take a backup.
2. `git pull`, then `docker compose up -d --build` (or `npm ci --omit=dev` and restart for plain Node).
Database upgrades run automatically at start-up and keep all data.

## Monitoring
`https://<DOMAIN>/api/health` returns `{"ok":true}` when the app and database are fine. Point an uptime monitor at it. Logs: `docker compose logs -f app`.

## Security notes
- Keep `.env` private. Changing `JWT_SECRET` logs everyone out; it does not delete data.
- Do not expose port 3000 to the internet directly; only the HTTPS proxy should be reachable.
- The data is personal data (names, matricule numbers, attendance). Keep the server and its backups access-restricted.
