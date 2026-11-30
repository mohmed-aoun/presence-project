# Demo day checklist

Real professors, real students. Keep this open while preparing.

## 0. Rules
- **Never put real student names in the repository** (it is public). Names go in only through the admin screen of the running site.
- **Do not use the Render demo for real data.** It wipes its database on every restart. Use the Azure VM (`docs/AZURE.md`) or the laptop fallback below.
- Tell the professors and students what is collected (name, attendance) and that it is a student-run test.

## 1. Tonight
1. Get the site running with HTTPS (Azure VM, or laptop + tunnel, see below). Open `https://<your-address>/api/health`: it must answer `{"ok":true}`.
2. Create the admin: `node src/create-admin.js admin "Your Name"` (inside the container for Docker: `docker compose exec app node src/create-admin.js ...`).
3. Log in as admin. **Utilisateurs → Ajouter**: create each professor (role *Enseignant*, a login such as `prof.nom`, and a password you choose). Write the passwords down to hand over.
4. **Classes → Nouvelle classe**: one class per group the professor will teach (for example "Algo 1 - TD - G3"), with the professor assigned.
5. **Classes → Étudiants** on each class: paste the list, **one name per line** (copy from Excel or Word). Read the summary: duplicates are ignored; "noms très proches" means two lines may be the same person written twice: remove one with ✕.
6. **Dry run with your own phone:** make a class named `TEST` with two fake names, log in as the professor on a laptop, start a session, scan the QR with the phone's normal camera app, pick a name, finish. Check the professor's list updates.

## 2. Tomorrow morning (30 minutes before)
- Open `/api/health`. Log in as each professor once so they know their password works.
- Show each professor: start a session, the **full-screen** button (for the amphi), the live list.
- Check that student phones can reach the site on **mobile data and on university Wi-Fi** (some Wi-Fi blocks unknown sites; if so, students use mobile data).

## 3. During the session (what the professor does)
1. Log in, pick the class, choose a duration (15 minutes is enough), **Démarrer la séance**.
2. Press **Afficher en plein écran** and show it to the room. The code changes every ~25 seconds.
3. Students scan with the **camera app** of their phone (iPhone: Camera; Android: Camera or Google Lens), type a few letters of their name, tap their name, tap "Je suis présent".
4. Students are offered an optional password. With one, their phone recognises them next time; without one they just pick their name again.
5. A student not on the list: type their name in the box under the table → "Ajouter et marquer présent".
6. **Terminer la séance**, then download the CSV as a safety copy.

## 4. If something goes wrong
| Problem | Fix |
|---|---|
| "QR expired" on the phone | Rescan the screen; the code rotates. |
| Camera does not open the link | Open the phone's browser and scan again with the camera app (not inside Instagram/WhatsApp). |
| Name not found | Try the surname only; otherwise professor adds them ("Ajouter et marquer présent"). |
| Two students with the same name | Professor marks the right one manually ("Marquer présent"). |
| Student forgot their password | Professor clicks **Réinit. accès** on their row; they check in by name again. |
| ⚠ "même téléphone" on a row | One phone checked in several students. Ask the professor to verify those students. |
| Site down | Paper sheet for this session; enter attendance later with "Marquer présent". |

## 5. After
- Download the CSV for each class.
- Back up the database (`docs/DEPLOY.md`, Backups) and copy it somewhere else.
- At the end of the test: export what you need, then delete the data (stop the server and delete the database file).

## Laptop fallback (one day, no cloud)
```bash
cd server && npm ci && cp .env.example .env     # set JWT_SECRET to any long random text
npm run create-admin -- admin "Your Name"
npm start                                       # http://localhost:3000
cloudflared tunnel --url http://localhost:3000  # prints an https://... address for phones (free)
```
Keep the laptop plugged in, awake and online. If you restart the tunnel the address changes; that is fine, because the professor's QR always uses the current address. Data lives in `server/data/presence.db`: copy it after the session.
