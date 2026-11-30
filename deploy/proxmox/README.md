# Werdens Stamboom — LXC op Proxmox

Eén commando op de Proxmox-host (als root):

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/Theberas04/werdens-stamboom/refs/heads/main/deploy/proxmox/install.sh)
```

Eerst kijken wat er opgehaald wordt, zonder iets aan te maken:

```bash
FETCH_ONLY=1 bash <(curl -fsSL https://raw.githubusercontent.com/Theberas04/werdens-stamboom/refs/heads/main/deploy/proxmox/install.sh)
```

Het script maakt een unprivileged Debian-container (1 core, 512 MB, 4 GB schijf), installeert
Node 22, zet de app in `/opt/werdens-stamboom` als systemd-dienst `werdens-stamboom` en print het adres
en het wachtwoord. Je begint met een **lege stamboom**; wil je de voorbeeld-familie Van Dalen om mee te
oefenen, installeer dan met `DEMO=1`.

## Eigen keuzes meegeven

```bash
CTID=140 STATIC_IP=192.168.1.140/24 GATEWAY=192.168.1.1 CORES=2 MEMORY=1024 \
  bash <(curl -fsSL https://raw.githubusercontent.com/Theberas04/werdens-stamboom/refs/heads/main/deploy/proxmox/install.sh)
```

| Variabele | Standaard | Betekenis |
|---|---|---|
| `CTID` | eerste vrije vanaf 100 | container-id |
| `STATIC_IP` + `GATEWAY` | DHCP | vast adres in je LAN |
| `BRIDGE` | `vmbr0` | netwerkbrug (het script noemt de beschikbare) |
| `CORES` / `MEMORY` / `DISK` | 1 / 512 / 4 | resources |
| `DEBIAN_MAJOR` | past bij je Proxmox | 12 of 13 |
| `OPSLAG` / `SJABLOON_OPSLAG` | automatisch | opslagnaam voor schijf en sjabloon |
| `DEMO` | `0` | `1` = de voorbeeld-familie Van Dalen meestarten |

## Beheer

```bash
pct exec 140 -- systemctl status werdens-stamboom
pct exec 140 -- journalctl -u werdens-stamboom -n 50
pct exec 140 -- cat /etc/werdens-stamboom.env
```

Bijwerken (de container haalt zelf de nieuwste versie van GitHub):

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/Theberas04/werdens-stamboom/refs/heads/main/deploy/proxmox/update-from-github.sh) 140
```

Accounts en rollen beheer je in de app onder **Beheer → Gebruikers** (kijker, bijdrager, beheerder);
het logboek staat er direct onder. De eerste keer inloggen gaat met het account `beheerder`.

De database staat in `/opt/werdens-stamboom/data/stamboom.db`, foto's in `data/media/`. Maak daar
een back-up van vóór een grote wijziging:

```bash
pct exec 140 -- tar -czf /root/stamboom-backup.tar.gz -C /opt/werdens-stamboom data
pct pull 140 /root/stamboom-backup.tar.gz ./stamboom-backup.tar.gz
```

## Wachtwoord kwijt

```bash
pct exec 140 -- bash /opt/werdens-stamboom/deploy/reset-wachtwoord.sh
```

Het script zet een nieuwe scrypt-afdruk voor het beheerdersaccount direct in de database, trekt
alle sessies in en print het nieuwe wachtwoord. Andere accounts blijven werken; die zet je in de app
terug via **Beheer → Gebruikers** (knop *Wachtwoord*). Zelf kiezen kan met `NIEUW=…`:

```bash
pct exec 140 -- bash -c 'NIEUW=mijn-lange-wachtwoord bash /opt/werdens-stamboom/deploy/reset-wachtwoord.sh'
```

## Poort 80 en TLS

De app luistert zelf op poort 80 (geen nginx). Achter https zet je een reverse proxy ervoor en
zet je in `/etc/werdens-stamboom.env` `KOEKJE_BEVEILIGD=1`.