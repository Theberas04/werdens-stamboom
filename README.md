![Werdens Stamboom](docs/img/hero.png)

# Werdens Stamboom

Zelf-gehoste genealogie-app in de huisstijl van Werdens Media: personen, relaties, bronnen, foto's en
een interactieve stamboom — met GEDCOM-import en -export, zodat je nergens vastzit.

[![Node 22](https://img.shields.io/badge/Node-22.5%2B-339933?logo=node.js&logoColor=white)](#)
[![SQLite](https://img.shields.io/badge/SQLite-node%3Asqlite-003B57?logo=sqlite&logoColor=white)](#)
[![Geen npm-afhankelijkheden](https://img.shields.io/badge/npm--afhankelijkheden-0-2ea3f2)](#)
[![Nederlands](https://img.shields.io/badge/taal-Nederlands-1e73be)](#)
[![Proxmox LXC](https://img.shields.io/badge/Proxmox-LXC-E57000?logo=proxmox&logoColor=white)](#installeren-op-proxmox)

## Wat het doet

- **Stamboom** — voorouders (klassieke kwartierstaat met generatielabels) en nakomelingen (boom met
  partners), slepen en zoomen, klik op een persoon voor het profiel.
- **Personen** — zoeken op naam, plaats, beroep of iets uit de biografie; filters op geslacht en
  levend/overleden.
- **Persoonspagina** — portret, biografie, levensloop op een tijdlijn (geboorte, beroep, huwelijk,
  verhuizing, overlijden), gezin (ouders, partners, kinderen, broers en zussen) en foto's.
- **Bronnen** — akten, registers, kranten en fotoalbums, met citaat en bewaarplaats; een gebeurtenis
  verwijst naar de bron waar hij vandaan komt.
- **Beheer** — personen toevoegen en wijzigen, relaties en gebeurtenissen vastleggen, foto's uploaden,
  bronnen beheren, GEDCOM in- en exporteren, app-naam en wachtwoord instellen.
- **Eén bestand per laag, geen build** — één Node-proces met `node:sqlite`, de hele UI in
  `public/index.html`, geen npm-afhankelijkheden, geen Docker.

| Overzicht | Stamboom |
|---|---|
| ![Overzicht](docs/img/overzicht-desktop.png) | ![Stamboom](docs/img/stamboom-desktop.png) |

| Persoonspagina | Personen |
|---|---|
| ![Persoonspagina](docs/img/persoon-tijdlijn-desktop.png) | ![Personen](docs/img/personen-desktop.png) |

| Nakomelingen | Beheer |
|---|---|
| ![Nakomelingen](docs/img/nakomelingen-desktop.png) | ![Beheer](docs/img/beheer-desktop.png) |

| Mobiel: overzicht | Mobiel: persoon |
|---|---|
| ![Overzicht mobiel](docs/img/overzicht-mobiel.png) | ![Persoon mobiel](docs/img/persoon-mobiel.png) |

Een rondleiding van 30 seconden: [`docs/video/werdens-stamboom-demo.mp4`](docs/video/werdens-stamboom-demo.mp4).

## Installeren op Proxmox

Eén commando op de Proxmox-host (als root). Het maakt een unprivileged Debian-LXC, installeert Node 22,
zet de app als systemd-dienst neer en print het adres en het wachtwoord:

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/Theberas04/werdens-stamboom/refs/heads/main/deploy/proxmox/install.sh)
```

Eerst alleen ophalen en controleren wat er komt, zonder iets aan te maken:

```bash
FETCH_ONLY=1 bash <(curl -fsSL https://raw.githubusercontent.com/Theberas04/werdens-stamboom/refs/heads/main/deploy/proxmox/install.sh)
```

Eigen keuzes (id, vast IP, resources, lege start):

```bash
CTID=140 STATIC_IP=192.168.1.140/24 GATEWAY=192.168.1.1 CORES=2 MEMORY=1024 DEMO=0 \
  bash <(curl -fsSL https://raw.githubusercontent.com/Theberas04/werdens-stamboom/refs/heads/main/deploy/proxmox/install.sh)
```

Bijwerken doet de container zelf:

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/Theberas04/werdens-stamboom/refs/heads/main/deploy/proxmox/update-from-github.sh) 140
```

Details, back-ups en het wachtwoord herstellen: [`deploy/proxmox/README.md`](deploy/proxmox/README.md).

Wachtwoord kwijt? Eén commando in de container:

```bash
pct exec 140 -- bash /opt/werdens-stamboom/deploy/reset-wachtwoord.sh
```

## Lokaal draaien

```bash
git clone https://github.com/Theberas04/werdens-stamboom.git
cd werdens-stamboom
ADMIN_PASSWORD=kies-iets-langer node scripts/seed-demo.js --leeg   # fictieve demofamilie
ADMIN_PASSWORD=kies-iets-langer POORT=8137 node server.js
```

Open <http://127.0.0.1:8137>, log in met het wachtwoord en ga naar **Beheer** om je eigen familie te
beginnen (of importeer een GEDCOM-bestand).

## Opbouw

```
server.js              HTTP + API + SQLite + statische bestanden (node:sqlite, geen npm)
public/index.html      de hele UI: CSS, markup en één script met de router per tab
public/inloggen.html   inlogscherm (staat als enige pagina open)
scripts/seed-demo.js   fictieve demofamilie Van Dalen, zeven generaties
scripts/cdp.js         kleine CDP-client voor schermafbeeldingen en de demo-opname
scripts/shoot.js       maakt docs/img (desktop + mobiel), faalt op horizontale overflow
scripts/neem-demo-op.mjs  neemt de demo-video op (frame-loop + ffmpeg)
scripts/maak-iconen.js maakt de PWA-iconen en de social card uit het merklogo
deploy/installeer.sh   inrichting op een Debian-machine of in een bestaande LXC
deploy/reset-wachtwoord.sh  beheerderswachtwoord opnieuw zetten (scrypt-afdruk in de database)
deploy/proxmox/        one-liner, container-maker, provisioning en bijwerken
test/app.test.js       23 tests: toegang, CRUD, relaties, stamboom, GEDCOM, upload, XSS-escape
```

### API (kort)

| Route | Wat |
|---|---|
| `GET /api/overzicht` | tellers, oudste voorouder, vertrekpunt voor de boom |
| `GET /api/personen?q=&geslacht=&levend=&sorteer=` | zoeken en filteren |
| `GET /api/personen/:id` | persoon met ouders, partners, kinderen, gebeurtenissen, foto's, bronnen |
| `GET /api/stamboom?persoon=&richting=voorouders\|nakomelingen&generaties=` | graaf voor de SVG |
| `POST/PATCH/DELETE /api/personen`, `/api/relaties`, `/api/gebeurtenissen`, `/api/bronnen`, `/api/fotos` | beheer (sessie vereist) |
| `GET/POST /api/gedcom` | exporteren en importeren (GEDCOM 5.5.1) |
| `GET /media/:bestand` | foto's, alleen met sessie |

### Omgevingsvariabelen

| Variabele | Standaard | Betekenis |
|---|---|---|
| `POORT` | `8099` | poort (de installer zet 80) |
| `BIND` | `0.0.0.0` | luisteradres |
| `DB_PATH` | `data/stamboom.db` | SQLite-bestand |
| `DATA_DIR` | `data` | map met de database en `media/` |
| `ADMIN_PASSWORD` | gegenereerd | wachtwoord voor de eerste start |
| `OPENBAAR` | `0` | `1` = lezen zonder login (alleen op een besloten netwerk) |
| `KOEKJE_BEVEILIGD` | `0` | `1` achter https |

## Privacy en gegevens

- Standaard staat **alles achter de login**, inclusief de foto's: een stamboom bevat gegevens van
  levende mensen. `OPENBAAR=1` maakt lezen openbaar (bedoeld voor een besloten netwerk).
- Foto's en de database staan in `data/`; de repository bevat alleen fictieve demo-data.
- De demo-familie Van Dalen is verzonnen; de portretten zijn getekende cameeën, geen echte mensen.
- Geen externe diensten, geen telemetrie, geen API-sleutels nodig.

## Licentie

© Werdens Media — alle rechten voorbehouden. Dit is geen open-sourceproject: de code staat online
omdat de installatie-one-liner van `raw.githubusercontent.com` leest, niet om hem te hergebruiken.
GEDCOM 5.5.1 is een open uitwisselformaat van FamilySearch; de app bouwt dat formaat zelf op en neemt
geen code van derden over.