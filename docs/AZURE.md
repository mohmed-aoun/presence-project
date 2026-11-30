# Hosting on Azure for Students (free credit, no card)

You get a small always-on Linux server with a permanent disk, paid from the $100 student credit. Allow 30 to 45 minutes the first time. Portal screens change a little over time; the idea stays the same.

## 1. Create the virtual machine
In the [Azure portal](https://portal.azure.com): **Create a resource → Virtual machine**.
- **Image:** Ubuntu Server 24.04 LTS (or 22.04 LTS).
- **Size:** the smallest burstable one is enough for a few hundred students (for example `B1s` or `B1ms`). If the region has none available, try another region. The portal shows the monthly price: the credit covers it for many months.
- **Region:** pick a European one close to Algeria (for example France Central).
- **Authentication:** SSH public key (let Azure generate it and **download the .pem file**; you cannot download it again).
- **Inbound ports:** allow **SSH (22), HTTP (80) and HTTPS (443)**.
- **Disk:** the default is fine.
- Create it, then open the VM → **Networking/Overview**: note the **public IP**.

## 2. Give it a free web address
VM → **Overview → Public IP address → Configuration**. Set a **DNS name label**, for example `presence-fst`. Your address becomes `presence-fst.<region>.cloudapp.azure.com` (HTTPS certificates are issued automatically for it). Also set the IP **assignment to Static** so it never changes.

## 3. Install Docker and the app
```bash
ssh -i presence.pem azureuser@<public-ip>
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER && exit        # log in again so the group applies
```
```bash
ssh -i presence.pem azureuser@<public-ip>
git clone https://github.com/mohmed-aoun/presence-project
cd presence-project
cp .env.example .env
nano .env        # DOMAIN=presence-fst.<region>.cloudapp.azure.com    JWT_SECRET=<output of: openssl rand -hex 32>
docker compose up -d --build
docker compose exec app node src/create-admin.js admin "Your Name"
```
Open `https://<your-address>/api/health`. It should answer `{"ok":true}` (the certificate can take a minute).

## 4. Backups (do it today)
```bash
crontab -e      # add this line: a backup every night at 03:00
0 3 * * * cd ~/presence-project && docker compose exec -T app node src/backup.js /data/backups
```
Copy backups to your own computer from time to time:
```bash
scp -i presence.pem -r azureuser@<public-ip>:/var/lib/docker/volumes/presence-project_presence-data/_data/backups ./backups
```
(You may need `sudo` on the server to read that folder; alternatively `docker compose cp app:/data/backups ./backups`, then `scp` it.)

## 5. Updates
```bash
cd ~/presence-project && git pull && docker compose up -d --build
```
Database upgrades run by themselves and keep the data. Take a backup first.

## 6. Looking after the credit
- A running VM costs credit day and night. When the test is over, **Stop (deallocate)** the VM in the portal, or delete the resource group if you are done for good.
- Set a **budget alert** in Cost Management so you are warned early.
- Student credit is for learning and projects. Keep this a small, honest test, not a commercial service.
