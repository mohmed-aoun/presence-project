# Roadmap: from prototype to a 10-day pilot

Update this file after each step so work can resume in any session. `[x]` = done and pushed.

Decisions: French only for the pilot (Arabic/English later); hosting by the administration (Docker or plain Node); support by the project author; session types Cours / TD / TP; the professor's page shows the class due now (needs a timetable).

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
