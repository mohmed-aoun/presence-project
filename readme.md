# UniPrésence — QR-code attendance for university classes

A web platform for taking class attendance with QR codes. Administrators set up classes, teachers and students; a teacher opens an attendance session and shows a QR code in the classroom; students scan it with their phone to be marked present.

Built for the Faculté des Langues (Université Abou Bekr Belkaid, Tlemcen). The interface is in French, with the data model ready for Arabic / French / English.

> **Status: working prototype.** The backend (API, database, QR security, tests) and all four pages are connected and work end to end: admin setup, teacher session with a rotating QR code, student scan, live attendance list, manual marking, history and CSV export. What's left before real-world use is HTTPS, rate limiting and translations (see [Roadmap](#roadmap)).

---

## How it works

There are three roles, each with its own space:

| Role | What they do |
|------|--------------|
| **Admin** | Creates teacher and student accounts, creates classes, assigns a teacher to each class, and enrolls students by pasting a class list (e.g. copied from Excel). Generated passwords are shown once, with copy and CSV download. |
| **Teacher** | Sees their own classes, starts an attendance session, displays the rotating QR code, watches students check in live, adds anyone manually (e.g. dead phone), closes the session, and exports attendance to CSV/Excel. |
| **Student** | Scans the teacher's QR code with the phone's normal camera app (it opens the site), types a few letters of their name, picks it from the class list and is marked present. No account is needed to check in; a password is optional and lets the phone recognise them next time. |

### The attendance flow

```
Admin                 Teacher                          Student
  │                      │                                │
  │ create class,        │                                │
  │ assign teacher,      │                                │
  │ enroll students      │                                │
  │ ───────────────────► │                                │
  │                      │ start session (e.g. 15 min)    │
  │                      │ QR code shown, refreshes       │
  │                      │ every ~25 s                    │
  │                      │ ─────── student scans QR ────► │
  │                      │                                │ server checks the token,
  │                      │ ◄── live attendance list ───── │ enrollment, and session
  │                      │ close session / export CSV     │ → marked present
```

### Student check-in (no matricule needed)
The QR code is a link to `c.html`. Lists can be **names only**: students find themselves by typing part of their name (order, accents and small typos do not matter; only names of the scanned class are ever suggested, and only after 3 letters). Right after checking in, the student can choose a password: with one, their phone is remembered for 14 days and the next check-in is a single tap, and nobody else can check in under that name without the password. Without one, they simply pick their name again each time. A professor can reset a student's access, add someone missing from the list, and sees a ⚠ when one phone checked in several students.

### Anti-cheating design

The QR code does not contain a fixed link. It contains a **signed, short-lived token**:

- Each session has its own random secret, known only to the server.
- The token holds the session id and a time slot, signed with HMAC-SHA256 using that secret. It can't be forged without the secret.
- The slot changes every `QR_WINDOW_SECONDS` (default 25 s), so a screenshot forwarded on WhatsApp stops working within seconds. One previous slot is also accepted, so a scan right at the switch still works.
- On every scan the server also checks that the session is still open and within its time range, and that the student is **enrolled in that class**.
- Opening the link turns a fresh QR token into a 15-minute ticket, so typing a name never has to beat the rotation; a link forwarded later is already stale.
- A database `UNIQUE (session_id, student_id)` constraint makes double attendance impossible; scanning twice just answers `already_recorded`.
- Teachers can only access sessions of classes assigned to them.

Other security choices: passwords hashed with bcrypt; login in an `httpOnly`, `sameSite=lax` JWT cookie (12 h); identical error for wrong ID and wrong password (no account probing); CSV export neutralizes cells that could run as Excel formulas and includes a UTF-8 BOM so Arabic and accents display correctly; the server refuses to serve its own source files.

---

## Tech stack

- **Backend:** Node.js ≥ 22.13, Express 4, built-in `node:sqlite` (SQLite, single-file database — nothing else to install), `jsonwebtoken`, `bcryptjs`, `cookie-parser`
- **Frontend:** plain HTML/CSS/JavaScript pages (no build step), a bundled MIT QR encoder (`vendor/qrcode-generator.js`) drawn as SVG for the teacher's QR code, and `html5-qrcode` (student camera scanner) loaded from a CDN
- **Tests:** Node's built-in test runner (`node --test`)

## Project structure

```
presence-project/
├── index.html              Login page (matricule / username + password, redirects by role)
├── admin.html              Admin space: classes, users, teacher assignment, class lists
├── espace_prof.html        Teacher space: start a session, rotating QR, live list, manual marking, CSV export
├── c.html                  Check-in page opened by the QR code (find my name, optional password)
├── espace_etudiant.html    Student space: attendance history (and an in-page scanner)
├── shared.js               Shared helpers: API calls, role guard, French error messages
├── qr-render.js            renderQr(): draws the QR code as SVG (no canvas)
├── vendor/                 Bundled third-party code (qrcode-generator, MIT)
├── render.yaml             Demo deployment on Render (free plan, data is wiped on restart; loads fictional demo data)
├── Dockerfile, docker-compose.yml, Caddyfile   Production package (app + automatic HTTPS)
├── docs/                   DEPLOY.md (for the IT team) and ROADMAP.md (progress checklist)
└── server/
    ├── .env.example        Configuration template
    ├── README.md           Server-specific notes
    ├── src/
    │   ├── server.js       Starts Express, serves the API and the HTML pages
    │   ├── app.js          All API routes, auth, and role checks
    │   ├── db.js           SQLite schema (created automatically)
    │   ├── qr.js           QR token creation and verification
    │   └── seed.js         Test data
    └── test/
        └── attendance.test.js
```

## Getting started

Requires **Node.js 22.13 or newer**.

```bash
cd server
npm install
cp .env.example .env     # then set JWT_SECRET to a long random string
npm run seed             # create test data
npm start                # http://localhost:3000
```

The server also serves the HTML pages from the repo root, so open `http://localhost:3000` in your browser.

### Test accounts (seed data — for testing only)

| Role | Login | Password |
|------|-------|----------|
| Admin | `admin` | `admin123` |
| Teacher | `prof1` (owns the demo class), `prof2` | `prof123` |
| Student | `ETU001` … `ETU010` | `etu123` |

The seed creates one class ("Anglais L2 - Groupe 1") with the ten students enrolled. **Change or delete these accounts before any real use.**

### Configuration (`server/.env`)

| Variable | Default | Meaning |
|----------|---------|---------|
| `JWT_SECRET` | — (required) | Secret used to sign login cookies. Use a long random string. |
| `PORT` | `3000` | Port the server listens on. |
| `COOKIE_SECURE` | `false` | Set to `true` once the site is served over HTTPS. |
| `QR_WINDOW_SECONDS` | `25` | How often the QR code changes. |
| `DB_FILE` | `data/presence.db` | Path of the SQLite database file. |
| `SEED_PASSWORD` | — | Optional. If set, `npm run seed` / `npm run start:demo` give every test account this password instead of the defaults. |

### Production deployment
For a real installation (by the university's IT team) see **[docs/DEPLOY.md](docs/DEPLOY.md)**: Docker or plain Node, HTTPS, first admin (`npm run create-admin`), daily backups (`npm run backup`) and updates. Progress toward the pilot is tracked in [docs/ROADMAP.md](docs/ROADMAP.md).

### Demo from your own machine (phone camera over HTTPS)
Run the server locally (`npm run seed && npm start`), then in a second terminal start a free HTTPS tunnel, for example `cloudflared tunnel --url http://localhost:3000` (or `ngrok http 3000`). It prints an `https://…` address that works on your phone while your computer stays on.

### Testing on a phone (demo deployment on Render)

Phone cameras only work on HTTPS, so the easiest way to test with a real phone is to deploy the app. The repo includes a blueprint for [Render](https://render.com) (free plan, HTTPS included):

1. Sign in to Render with GitHub, choose **New → Blueprint**, and select this repository.
2. Render reads `render.yaml`, builds the app and gives you an `https://….onrender.com` address.
3. In the service's **Environment** tab, copy the value of `SEED_PASSWORD`. It is the password of all test accounts: `admin`, `prof1`, `prof2`, `ETU001` … `ETU010`.
4. Open the address on your laptop (teacher) and on your phone (student).

This is a **demo**, not for real data. On the free plan the service sleeps after ~15 minutes without visits (the first load then takes about a minute) and the database is wiped on every restart or redeploy. The test accounts are re-created each time. This is fine for testing, but not for real data. For real use, add a persistent disk or move to a hosted database.

Vercel is not a good fit: it runs short-lived serverless functions with no persistent disk, while this app is a long-running server with a SQLite file.

### Running the tests

```bash
cd server
npm test
```

The suite covers: login behaviour, role enforcement, a teacher being blocked from another teacher's class, valid and duplicate scans, non-enrolled students, expired / forged / wrong-session tokens, closed sessions, manual override, live list and history, CSV export (BOM and formula neutralization), and the admin flow including pasting a class list.

---

## Data model

| Table | Purpose |
|-------|---------|
| `users` | Everyone: `role` (`admin` / `teacher` / `student`), `full_name`, `login_id` (student matricule or username, unique), password hash, `language` (`ar` / `fr` / `en`). |
| `classes` | A class/group with an optional assigned teacher. |
| `enrollments` | Which students belong to which class (a student can't be enrolled twice in one). |
| `sessions` | One class meeting: class, start/end time, `open`/`closed` status, and the secret that signs its QR tokens. |
| `attendance` | One row per student per session, with timestamp and method (`qr` or `manual`). |

## API reference

All endpoints speak JSON and authenticate with the login cookie. Errors look like `{ "error": "code" }`.

### Auth
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/login` | Body `{ login_id, password }`. Sets the cookie; returns role, name, language. |
| POST | `/api/logout` | Clears the cookie. |
| GET | `/api/me` | Current user. |

### Admin
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/admin/users` | Create a user (`role`, `full_name`, `login_id`, optional `password`, `language`). A random password is generated and returned if none is given. |
| GET | `/api/admin/users?role=` | List users, optionally by role. |
| POST | `/api/admin/classes` | Create a class (`name`, optional `teacher_id`). |
| GET | `/api/admin/classes` | List classes with teacher name and student count. |
| PUT | `/api/admin/classes/:id/teacher` | Assign a teacher (`teacher_id`). |
| POST | `/api/admin/classes/:id/students` | Paste a class list: `{ students: [{ full_name }] }` (names only; no password, they check in by name) and/or `{ login_id, full_name }` (matricule; a random password is returned once). Known names are just enrolled; duplicates are ignored; near-identical names are reported. |
| GET | `/api/admin/classes/:id/students` | List enrolled students. |
| DELETE | `/api/admin/classes/:id/students/:sid` | Remove a student from a class. |

### Teacher
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/teacher/classes` | The teacher's own classes. |
| POST | `/api/teacher/sessions` | Start a session (`class_id`, `duration_minutes`, default 15, max 240). |
| GET | `/api/teacher/sessions/:id/qr` | Current QR token and seconds until it refreshes. Poll every few seconds. |
| GET | `/api/teacher/sessions/:id/attendance` | Live list: who is present, counts, whether the session is open. |
| POST | `/api/teacher/sessions/:id/manual` | Mark an enrolled student present manually (`student_id`). |
| POST | `/api/teacher/sessions/:id/close` | Close the session. |
| POST | `/api/teacher/sessions/:id/guest` | `{ full_name }`: add a student missing from the list to the class and mark them present. |
| POST | `/api/teacher/classes/:id/students/:sid/reset` | Forgotten password: the student checks in by name again. |
| GET | `/api/teacher/classes/:id/export.csv` | Attendance sheet: one row per student, one column per session (P/A) plus total. Opens in Excel. |

### Check-in (public, used by `c.html`)
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/checkin/open` | `{ token }` from the QR link. Returns a 15-minute `ticket`, the class name, and `me` if this phone is a remembered student. |
| POST | `/api/checkin/suggest` | `{ ticket, q }`. Up to 6 names of that class matching what was typed (min. 3 letters). |
| POST | `/api/checkin/confirm` | `{ ticket, student_id, password? }`. Marks present. A name with a password needs it unless this phone is already recognised. |

### Student
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/student/password` | `{ password }` (min. 6) to choose a password, or `{ password, current_password }` to change it. |
| POST | `/api/student/scan` | Body `{ token }` from the QR code. Returns `recorded` or `already_recorded`. Fails with `invalid_token`, `invalid_or_expired_token`, `session_closed`, or `not_enrolled`. |
| GET | `/api/student/history` | The student's attendance across all their sessions. |

---

## Roadmap

**Done**
- Backend API, database, QR token security and tests
- All four pages connected to the API (login, admin, teacher, student)
- The old mock timetable (days, rooms, modules) was removed because the backend has no schedule data; it can come back later if it's wanted

**Before real-world use**
- Serve over **HTTPS** (phone browsers only allow camera access on HTTPS or localhost) and set `COOKIE_SECURE=true`.
- Login rate limiting.
- Arabic / French / English interface (the `language` field already exists per user; the pages are French only for now).
- Replace the seed accounts and put real secrets in `.env`.
- Optional: also bundle the student scanner library (`html5-qrcode`) instead of loading it from a CDN.
- Optional: edit and delete users and classes, password reset, a timetable.

## License

No license specified yet.
