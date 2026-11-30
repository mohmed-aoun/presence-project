# Demo hosting: step by step

Never put real student names in the repository. Paste them in the admin screen of the running site.

## Option 1: Azure virtual machine (about 20-30 minutes)
1. Azure portal → **Virtual machines → Create**. Image **Ubuntu Server 24.04 LTS**, size B1s or B1ms, sign in with an SSH key or password. Allow inbound ports **22, 80, 443**.
2. Open the VM → click **DNS name: Configure** → type a label (e.g. `presence-demo`) → Save. Your address is like `presence-demo.francecentral.cloudapp.azure.com`.
3. Connect (`ssh yourname@that-address`, or Azure's "Connect" button) and run:
```bash
sudo apt update && sudo apt install -y docker.io docker-compose-v2 git
git clone -b prototype-name-checkin https://github.com/mohmed-aoun/presence-project
cd presence-project
cp .env.example .env
sed -i "s/^JWT_SECRET=.*/JWT_SECRET=$(openssl rand -hex 32)/" .env
nano .env        # set DOMAIN= to your address (no https://), save with Ctrl+O, exit Ctrl+X
sudo docker compose up -d --build
sudo docker compose exec app node src/create-admin.js admin "Samir"
```
4. The last command prints the admin password **once**. Write it down.
5. Open `https://your-address`. The certificate can take a minute the first time. If it fails: check ports 80/443 and `sudo docker compose logs caddy`.

## Option 2: your laptop (fallback)
Needs [Node.js](https://nodejs.org) 22.13 or newer and Git. In a terminal (Windows: PowerShell):
```bash
git clone -b prototype-name-checkin https://github.com/mohmed-aoun/presence-project
cd presence-project/server
npm ci
```
Create a file named `.env` in the `server` folder containing:
```
JWT_SECRET=type-a-long-random-sentence-here-0123456789
```
Then:
```bash
npm run create-admin -- admin "Samir"
npm start
```
Phones must be able to reach the laptop. Choose one:

- **Tunnel (easiest, laptop and phones need internet).** Install `cloudflared` (Cloudflare Tunnel), run `cloudflared tunnel --url http://localhost:3000` in a second terminal, and open the `https://….trycloudflare.com` address it prints. Add `TRUST_PROXY=1` and `COOKIE_SECURE=true` to `.env`, then restart `npm start`. The address changes each time you restart the tunnel.
- **Same network (no internet needed).** Connect laptop and phones to one phone hotspot (hotspots often limit how many devices can join) or Wi-Fi. Find the laptop's address (`ipconfig` on Windows, `ip a` on Linux) and open `http://192.168.x.x:3000` **using that address, not localhost**. Allow Node.js through the firewall when asked. Keep `COOKIE_SECURE` unset. Some campus Wi-Fi networks block devices from reaching each other.

Keep the laptop plugged in and stop it from sleeping.

## Set up the demo (admin)
1. **Professeurs → Ajouter un professeur**: create the two professors. Note their passwords.
2. **Classes → Nouvelle classe**: one per group, choose its professor.
3. Inside the class, click **Ajouter des étudiants** and paste the names, one per line.
4. To clean up test accounts: **Étudiants**, tick them, **Supprimer la sélection** (their attendance is erased).

## Updating the server after a code change
```bash
cd ~/presence-project
sudo docker compose exec app node src/backup.js /data/backups
git pull
sudo docker compose up -d --build
```

## Student portal "Première connexion" (optional)
Lets a student on a class list pick their name on the login page, receive a matricule (`hd.nom.prenom`) and open the student space. While on, **anyone with the web address can search student names**, so switch it off after the tests.
```bash
cd ~/presence-project
sed -i '/^STUDENT_SIGNUP=/d' .env && echo 'STUDENT_SIGNUP=true' >> .env    # use false to switch off
sudo docker compose up -d
```

## Fixed QR code (test period)
By default the QR code changes every 25 seconds. To keep one code for the whole session:
```bash
cd ~/presence-project
sed -i '/^QR_ROTATE=/d' .env && echo 'QR_ROTATE=false' >> .env    # use true to switch back
sudo docker compose up -d
```
A photo of a fixed code works until the professor ends the session, so keep the room supervised.

## In the room (professor)
1. Log in, choose the class, **Démarrer la séance**, then **plein écran**. The session stays open until you press **Terminer** (or 1 hour at most).
2. Students open their normal camera, point at the code, tap the link, pick their name, confirm.
3. Compare the number present with the room. Yellow rows mean one phone checked in several students: verify, then **Retirer** if needed.
4. Missing name: use **Ajouter et marquer présent**. Forgotten password or stolen name: **Réinitialiser l'accès** (then **Retirer** the wrong mark if there is one).
5. **Terminer la séance**, then download the CSV.

## Rehearse tonight
Run one full session with two real phones (one Android and one iPhone if possible), on the network you will use tomorrow.

## Known limits
- The same-phone warning does not catch a second device, another browser or private browsing.
- A QR link forwarded quickly to an absent student still works for a few seconds, then gives them 5 minutes to confirm.
