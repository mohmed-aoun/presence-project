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
- Student portal "Première connexion" (`premiere.html`): pick a name, get a matricule `hd.nom.prenom`, optional password. Off by default; switch in `docs/DEMO.md`. Switch it off after tests.

## Checked
33 server tests pass; browser run of admin, professor and student flow with no errors; 300 simultaneous check-ins in about 9 s on the development machine (not on the VM).

## To do before the demo
1. Update the server so it has the new admin page (commands in `docs/DEMO.md`), unless already done.
2. Delete test accounts, create professors and classes, paste names on the live site only.
3. Rehearse with two real phones.
4. Run a backup after entering the real lists.

## Next
1. Logo: DONE on the professor, student and admin pages (`logo.png`, `logo-white.png`). `index.html` left as is for now (it will change at the move to the administration's server); its UniPrésence-era design still needs the new name. Samir's suggested login page uses "HADIR | حاضر" and `logo_language.jpg`; to use it, point it at `logo.png`. Update the server to show the logo.
2. Open decision: should the student password be required at first check-in? It is optional now.
3. After the demo: collect feedback, merge the branch, clean up Azure if no longer needed.
4. Later: preview and existing-student picker when adding students; Arabic (RTL) and English; move to the administration's server (`docs/DEPLOY.md`); items in `docs/ROADMAP.md`.

## Known limits
The same-phone warning misses a second device, another browser or private browsing. A forwarded QR link works for a few seconds, then allows 5 minutes to confirm. Unprotected names can be used by anyone with a valid scan. French only. Homonyms need a distinguishing suffix; the same name in two classes is treated as one person.

## Rules
The repository is public: no real student names, passwords or secrets in it.
