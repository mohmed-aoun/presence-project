# Handoff report, 2026-11-29 (demo: 2026-11-30)

Read this first when resuming work.

## Where things are
- Branch `prototype-name-checkin` (not merged into `main`).
- Live demo: Azure VM running Docker Compose, cloned from this branch.
- Hosting, demo steps and update commands: `docs/DEMO.md`.

## Done
- Student check-in without account (`c.html`): scan with phone camera, pick name, confirm, optional password, phone remembered.
- Professor page: link QR, full screen, add missing student, reset access, remove a mark, same-phone warning, CSV export.
- Admin page redesign: Classes (with a page per class), Professeurs, Étudiants, Administrateurs; add students by name; edit, delete (also several at once), new passwords.
- Login and password throttling; only web files are served by the server.
- Azure VM set up, site confirmed reachable from outside.

## Checked
31 server tests pass; GitHub CI passed for commit 47f73cf; browser run of admin, professor and student flow with no errors; 300 simultaneous check-ins in about 9 s on the development machine (not on the VM).

## To do before the demo
1. Update the server so it has the new admin page (commands in `docs/DEMO.md`), unless already done.
2. Delete test accounts, create professors and classes, paste names on the live site only.
3. Rehearse with two real phones.
4. Run a backup after entering the real lists.

## Next
1. Logo and quick visual redesign of the professor, student check-in and admin pages. Waiting for the logo image from Samir.
   - Login page `index.html`: leave as is for now (it will change at the move to the administration's server). Samir's suggested version uses the name "HADIR | حاضر" and `logo_language.jpg`; that file is not in the repository.
   - A new image must also be added to the file list in `server/src/site.js`, otherwise the server will not serve it.
2. Open decision: should the student password be required at first check-in? It is optional now.
3. After the demo: collect feedback, merge the branch, clean up Azure if no longer needed.
4. Later: preview and existing-student picker when adding students; Arabic (RTL) and English; move to the administration's server (`docs/DEPLOY.md`); items in `docs/ROADMAP.md`.

## Known limits
The same-phone warning misses a second device, another browser or private browsing. A forwarded QR link works for a few seconds, then allows 5 minutes to confirm. Unprotected names can be used by anyone with a valid scan. French only. Homonyms need a distinguishing suffix; the same name in two classes is treated as one person.

## Rules
The repository is public: no real student names, passwords or secrets in it.
