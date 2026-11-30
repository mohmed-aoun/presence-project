# Roadmap: from prototype to a 10-day pilot

Update this file after each step so work can resume in any session. `[x]` = done and pushed.

Latest decisions (pilot of 2 weeks, real professors and students, run independently of the administration, hosted on Azure for Students):
names-only student lists, check-in by scanning the QR with the phone camera, optional student password, class lists pasted by the admin. See `docs/DEMO-DAY.md` and `docs/AZURE.md`.
- [x] QR is a link; `c.html` check-in page (find my name, optional password, one-tap return)
- [x] Fuzzy name matching, protected names, per-account lockout, same-phone warning
- [x] Teacher: full-screen QR, add a missing student, reset a student's access
- [x] Admin: paste names only, duplicate and similar-name report, remove a student from a class
- [ ] Still to do for the pilot: edit/deactivate users, delete/rename classes, attendance corrections view, audit log, backup download button, French guides

Older decisions: French only for the pilot (Arabic/English later); hosting by the administration (Docker or plain Node); support by the project author; session types Cours / TD / TP; the professor's page shows the class due now (needs a timetable).

## A. Hostable by someone else
- [x] Schema migrations, WAL mode, health endpoint
- [x] `create-admin` and `backup` scripts, no auto-created accounts in production
- [x] Dockerfile, docker-compose with automatic HTTPS (Caddy), `docs/DEPLOY.md`
- [x] Docker image build + run is checked automatically by GitHub Actions on every push (`.github/workflows/ci.yml`)

## B. Security
- [ ] Login rate limiting, security headers, cross-site request check
- [ ] Forced password change on first login; change password; admin resets a password

## C. Session types and timetable
- [ ] Session type (Cours / TD / TP), date and optional title
- [ ] Weekly timetable slots managed by the admin (class, day, time, type, room)
- [ ] Professor page opens on the class due now / next today; manual start for makeup sessions

## D. Admin completeness
- [ ] Edit / deactivate users; rename / delete classes; remove a student from a class
- [ ] CSV import of student lists with preview; per-class attendance overview
- [ ] Audit log of manual overrides and admin changes

## E. Teacher and student
- [ ] Session history; resume a session from another device; absence totals per student
- [ ] `.xlsx` export; timezone fix (Africa/Algiers) in exports
- [ ] Student: change password, camera troubleshooting tips

## F. Professional look (French)
- [ ] One consistent design, mobile-first, loading / empty / error states
- [ ] Bundle the scanner library (no CDN)

## G. Proof
- [ ] Load test: about 300 simultaneous scans and logins
- [ ] Extended automated tests and a browser run of the whole flow

## H. Pilot kit
- [ ] French guides for admin, professor, student; "report a problem" page
- [ ] Privacy notice, data deletion procedure, paper fallback plan, end-of-pilot export

## After the pilot
Arabic and English interface, install as a home-screen app, and anything learned from feedback.
