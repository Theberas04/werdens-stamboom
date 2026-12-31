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
  partners), slepen en zoomen, klik op een persoon voor het profiel. Tot **tien generaties**, of
  *Alles* (zo diep als je gegevens gaan); boven de acht schakelt hij zelf over op de **lijstweergave**:
  de kwartierstaat per generatie met Kekulé-nummers, die ook bij twintig generaties leesbaar blijft.
- **Personen** — zoeken op naam, plaats, beroep of iets uit de biografie; filters op geslacht en
  levend/overleden.
- **Persoonspagina** — portret, biografie, levensloop op een tijdlijn (geboorte, beroep, huwelijk,
  verhuizing, overlijden), gezin (ouders, partners, kinderen, broers en zussen) en foto's.
- **Bronnen** — akten, registers, kranten en fotoalbums, met citaat en bewaarplaats; een gebeurtenis
  verwijst naar de bron waar hij vandaan komt.
- **Foto's taggen** — klik een foto open en wijs aan wie erop staat; de namen komen als labels op de
  foto en als "staat op deze foto's" op de persoonspagina.
- **Drukwerk** — een kwartierstaat-poster (A3 of A4, liggend of staand) en een familieboek (A4, met
  omslag, inhoudsopgave, per generatie de verhalen, de levensloop en de bronnen) als PDF, op de
  server gemaakt zonder browser of externe bibliotheek.
- **Kwartierstaat (waaier)** — de voorouders van een gekozen persoon als halve-cirkelwaaier in SVG,
  met 3, 4 of 5 generaties, Kekulé-nummering en klikbare vakken. Eigen code, geen grafiekbibliotheek.
- **Tijdlijn** — de gebeurtenissen van één persoon horizontaal op een rij, met jaartal en bron per punt.
- **Onderzoek in archieven** — de app zoekt zelf in de indexen van Open Archieven (dertig Nederlandse
  archieven) naar akten bij een persoon, en legt de vondsten als voorstel klaar: met rol, datum, plaats,
  archief, een zekerheidsscore en een link naar de akte. Niets wordt automatisch overgenomen.
- **GEDCOM in en uit** — neemt een export van MyHeritage, Aldfaer of Ancestry in één keer over:
  voornamen, tussenvoegsels en achternaam uit `1 NAME ... /Achternaam/` (ook zonder `2 GIVN`/`2 SURN`),
  roepnaam uit `2 NICK`, doop, begrafenis en verhuizing als gebeurtenis, en gezinnen als relaties.
  Een tweede import vult aan wat ontbreekt in plaats van een dubbel te maken.
- **Accounts en rollen** — kijker (leest), bijdrager (voegt toe en wijzigt), beheerder (alles,
  inclusief accounts, instellingen en GEDCOM-import). Ieder account heeft een eigen wachtwoord.
- **Logboek** — wie logde in, wie wijzigde welke persoon, wie uploadde of verwijderde iets, en welke
  PDF er werd gedrukt. Alleen de beheerder ziet het.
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

| Foto's taggen | Gebruikers en rollen |
|---|---|
| ![Foto's taggen](docs/img/fotos-taggen-desktop.png) | ![Gebruikers](docs/img/gebruikers-desktop.png) |

| Logboek | Kwartierstaat-poster (A3) |
|---|---|
| ![Logboek](docs/img/logboek-desktop.png) | ![Bijwerken](docs/img/bijwerken-desktop.png) |
| ![Kwartierstaat](docs/img/kwartierstaat-a3.png) | |

| Familieboek (PDF) | |
|---|---|
| ![Familieboek](docs/img/familieboek-pagina.png) | ![Onderzoek in archieven](docs/img/onderzoek-desktop.png) |
| ![Gevarenzone](docs/img/gevarenzone-desktop.png) | ![Kwartierstaat als lijst](docs/img/kwartierstaat-lijst.png) |

| Mobiel: overzicht | Mobiel: persoon |
|---|---|
| ![Overzicht mobiel](docs/img/overzicht-mobiel.png) | ![Persoon mobiel](docs/img/persoon-mobiel.png) |

Een rondleiding van een halve minuut: [`docs/video/werdens-stamboom-demo.mp4`](docs/video/werdens-stamboom-demo.mp4).

Wat er nog bij kan: [100 functies](docs/100-functies.md) en
[50 manieren om automatisch onderzoek te doen](docs/onderzoeksfuncties.md) — beide ook als PDF
([`docs/100-functies.pdf`](docs/100-functies.pdf),
[`docs/onderzoeksfuncties.pdf`](docs/onderzoeksfuncties.pdf)), gemaakt met dezelfde PDF-schrijver als het
drukwerk via `node scripts/maak-functies-pdf.js <bron.md> <uit.pdf>` (titel en slottekst via `TITEL`,
`ONDER`, `AFSLUITING`, `SLOTKOP`, `SLOTVOET`).

## Accounts en rollen

De eerste start maakt één account: `beheerder`, met het wachtwoord uit `ADMIN_PASSWORD` (of het
wachtwoord in `data/admin-wachtwoord.txt`). Daarna maak je in **Beheer → Gebruikers** accounts voor de
rest van de familie.

| Rol | Mag |
|---|---|
| **Kijker** | alles lezen, foto's bekijken, drukwerk maken |
| **Bijdrager** | dat, plus personen, relaties, gebeurtenissen, bronnen en foto's toevoegen en wijzigen |
| **Beheerder** | dat, plus accounts, instellingen, GEDCOM-import en het logboek |

Een rol wijzigen werkt meteen door in een lopende sessie; een account uitzetten trekt de sessie in.
De laatste actieve beheerder kan niet worden uitgezet, gedegradeerd of verwijderd.

## Drukwerk

In **Beheer → Drukwerk** kies je een vertrekpunt en het aantal generaties:

- **Kwartierstaat-poster** — Kekulé-genummerd, proband links en de voorouders naar rechts, op A3 of A4.
  Lege sleuven blijven leeg, zodat je meteen ziet waar je onderzoek nog iets kan opleveren.
- **Familieboek** — A4 staand: omslag, inhoudsopgave, per generatie een hoofdstuk met per persoon
  het verhaal, de levensloop, het gezin en de bronnen, en een verantwoording achterin.

De PDF's worden door `lib/pdf.js` geschreven (lettertypen, kaders, lijnen, JPEG/PNG-foto's) — geen
hoofdloze browser, geen LaTeX, geen npm-pakket nodig. Wat de PDF niet kan (WebP, SVG) wordt overgeslagen
en de camee met initialen komt daarvoor in de plaats.

## Kwartierstaat

De tab **Kwartierstaat** tekent de voorouders van één persoon als een halve-cirkelwaaier (fan chart)
in SVG. Je kiest de proband en het aantal generaties (**3, 4 of 5**); elke generatie is een ring, elk
vak draagt zijn **Kekulé-nummer** (vader is het dubbele, moeder het dubbele plus één) en de
initiaal/naam van de persoon. Klik op een vak om naar het profiel te gaan. Vaders en moeders krijgen
elk hun eigen sleuf, ook als er maar één ouder bekend is.

De waaier is volledig zelfgeschreven: de meetkunde (annulus-segmenten, hoeken over 180°) staat in
`kwartierstaat()` in `server.js` en wordt in `public/index.html` met de hand naar SVG-paden omgezet —
**geen grafiekbibliotheek, geen CDN**. Lege sleuven blijven zichtbaar als lege vakken, zodat je meteen
ziet waar je onderzoek nog iets kan opleveren.

## Tijdlijn

De tab **Tijdlijn** zet de levensloop van één persoon horizontaal op een rij: geboorte, huwelijk(en),
de geboorten van de kinderen, alle gebeurtenissen uit het GEDCOM en het overlijden — chronologisch op
datum, met **jaartal en bronvermelding per punt**. Punten zonder datum staan achteraan. De gegevens
komen uit `GET /api/tijdlijn/:id`, opgebouwd door `tijdlijn()` in `server.js`.

## Verwantschap

De tab **Verwantschap** beantwoordt de vraag "hoe is deze persoon aan die verwant?". Kies twee personen
(A en B) en de app bepaalt de **kortste bloedverwantschap** en benoemt die in het Nederlands: *vader*,
*moeder*, *zoon*, *broer*, *zus*, *grootvader*, *tante*, *oudtante*, *achterneef*, *neef in de derde
graad*, *neef in de vierde graad*, enzovoort. Je krijgt de uitkomst in één zin ("B is de oudtante van A"),
het **aantal generaties omhoog en omlaag** naar de **gedeelde voorouder**, de **graad van verwantschap**
(het totale aantal schreden; een broer is de tweede graad, een oom de derde, een volle neef de vierde) en
het **korte pad** (`A → vader → Hendrik → vader → Gerard → dochter → B`). Zonder gemeenschappelijke
voorouder luidt de uitkomst *geen bloedverwantschap*.

De berekening is eigen werk: `verwantschap()`, `voorouderAfstanden()` en `verwantschapsTerm()` in
`server.js`. De app loopt de voorouders van beide personen breedte-eerst af, bepaalt de gemeenschappelijke
voorouder die het minste schreden kost (de kortste verwantschap) en vertaalt het aantal generaties omhoog
en omlaag naar de Nederlandse benaming. Elke bezochte persoon wordt maar één keer verwerkt, dus **een
kring in de gegevens levert geen oneindige lus** maar gewoon een antwoord. Geen enkele regel komt uit
geneweb of webtrees; die projecten zijn alleen als idee vergeleken.

## GEDCOM controleren en exporteren

Onder **Beheer → GEDCOM controleren** lees je een `.ged`-bestand eerst door zónder iets te importeren. De
app telt de **personen, gezinnen en gebeurtenissen**, meldt wat er niet klopt en bouwt daarna een
**schone export** die deze app zelf samenstelt (`POST /api/gedcom/controle`). De controle kijkt naar:

- **regels** die niet aan de GEDCOM 5.5.1-vorm voldoen (`niveau XREF TAG waarde`),
- **niveaus** die overslaan (een sprong van 0 naar 2),
- **verwijzingen** naar onbekende kentekens (een `CHIL @I99@` waar `@I99@` niet bestaat),
- **datums** die niet te lezen zijn (een losse datum, maand én jaar, of een bereik; alles wat daar niet
  op past wordt gemeld).

De export wordt opgebouwd uit de ingelezen structuur: onleesbare datums en verwijzingen naar onbekende
personen of gezinnen laat de app weg, waarna de eigen export nog eens door dezelfde keuring gaat
(`export_schoon`). Zo is de **rondgang** aantoonbaar: een bestand met fouten levert een schoon bestand op
dat de keuring doorstaat. Alles is eigen code (`leesGedcomStructuur()`, `bouwGedcom()`,
`controleerGedcom()` in `server.js`) — geen enkele GEDCOM-bibliotheek. `GET /api/gedcom` exporteert de
hele eigen database op dezelfde manier.

## Levende personen

De app heeft een **privé-regel**: standaard laat hij geboortedatum, woonplaats en notities van **levende
personen** weg — in de GEDCOM-export én in de API. Iemand is levend zolang er geen sterfdatum bekend is.
De regel scherpt de gegevens af voor **gasten en kijkers**; een bijdrager of beheerder ziet alles, want
die moet de gegevens kunnen invoeren en corrigeren. In de export verdwijnen de geboortegegevens van een
levend persoon altijd (naam en geslacht blijven staan, zodat de structuur klopt). Met de schakelaar
**Levende personen afschermen** onder **Beheer → Instellingen** zet je de regel uit (`GET/PATCH
/api/instellingen`, sleutel `prive_levenden`).

## Onderzoek in archieven

Onderaan de persoonspagina staat **Onderzoek in archieven**. Eén klik en de app vraagt bij
[Open Archieven](https://www.openarchieven.nl) naar akten van geboorte, huwelijk en overlijden, met de
naam in de schrijfwijzen die je in indexen tegenkomt (met en zonder tussenvoegsel, ij/y) en de plaats
erbij. Elke vondst wordt beoordeeld:

- **Naam** — alle delen terugvinden is het sterkste signaal.
- **Jaartal** — vergeleken met het jáártal dat bij die gebeurtenis hoort: een overlijden met de
  sterfdatum, een geboorte met de geboortedatum. Nooit een sterfakte tegen een geboortejaar, want dan
  lijkt elke naamgenoot te kloppen.
- **Plaats** — de plaats die bij de gebeurtenis hoort; de andere plaats van de persoon telt half.
- **Rol** — past de rol in het stuk (Overledene bij een overlijden, Kind bij een geboorte)?

Dat geeft *sterk* (75+), *mogelijk* (50-74) of *zwak* (<50), met de redenen erbij zodat je ziet waarom.
**Overnemen** zet de gebeurtenis in de levensloop, hangt er een bron met citaat en link aan, en vult
geboorte- of sterfdatum en -plaats in als die nog leeg waren. Bestaande gegevens blijven staan. Alles
komt in het logboek.

Wat de app bewust niet doet:

- **Levende personen worden niet opgezocht.** Zonder sterfdatum en geboren na 1900 (of helemaal geen
  datum) blijft de knop uit.
- **Alleen indexen.** De app bewaart het citaat en de link, niet de akte zelf.
- **Netjes zoeken.** Hoogstens één verzoek per anderhalve seconde, met een User-Agent die vertelt wie
  je bent, en tien minuten cache per persoon zodat herladen de bron niet opnieuw belast.
- **MyHeritage en Ancestry blijven buiten beeld.** Daar is geen open API voor; overnemen zou tegen de
  voorwaarden zijn.

In de demo is één persoon niet fictief: **Aalbert Willem van Dalen** († 27 januari 1871, Rotterdam)
komt uit een echte akte van het Stadsarchief Rotterdam. Open hem en druk op *Zoek in archieven* om te
zien hoe de app diezelfde akte terugvindt — 100%, met de bron erbij.

## AI-onderzoekshulp (OpenRouter)

Onder de archiefzoeker staat **AI-onderzoekshulp**. Die werkt op een OpenRouter-sleutel van jouw eigen
account: **Beheer → AI-onderzoekshulp**, sleutel plakken (begint met `sk-or-`), model kiezen, en klaar.
De sleutel gaat nooit naar de browser terug en elke oproep wordt met tokens en kosten in het logboek
gezet, met een daglimiet als noodrem (standaard 200 oproepen).

Drie dingen doet hij, en alle drie zijn ze een *voorstel* — nooit een automatische wijziging:

- **Zoekplan.** De app zoekt de plaatsen op via OpenStreetMap, weet daardoor in welk land je zoekt, en
  de AI zegt welke archieven en portalen je moet proberen, in welke taal (Latijn bij Brabantse
  kerkboeken, Duits bij Niederdeutsche akten), welke schrijfwijzen er bestaan, welke akte je als eerste
  moet zoeken en welke schakels in je keten ontbreken. Bij elke bron staat een kant-en-klare zoekterm en
  een knop naar die bron. De links bouwt de app zelf uit een vaste lijst portalen (Open Archieven,
  WieWasWie, Delpher, FamilySearch, Matricula, Digitalarkivet, Astia, Geneanet, Archives Portal
  Europe) — de AI kan dus geen verzonnen adres in de app zetten.
- **Akte lezen.** Plak het webadres van een akte of index, of de tekst zelf, en de AI haalt er de
  personen, ouders, getuigen, plaats, datum, het archief en het aktenummer uit, met een letterlijk
  citaat. Daarna zie je of het bij deze persoon past en waarom. **Overnemen** zet de gebeurtenis en de
  bron in de stamboom; **Overnemen + ouders erbij** maakt ook de vader en moeder aan die in de akte
  genoemd worden. Zonder citaat neemt de app niets over.
- **Vondsten wegen.** Na een gewone archiefzoek vindt de AI per vondst het sterkste argument vóór en
  tegen, in gewone taal, in plaats van alleen een percentage.

Bewust niet: de AI verzint geen akten of aktennummers (elke prompt zegt dat met zoveel woorden), en
**levende personen** gaan er niet in — geen plan, geen akte, geen oordeel. Wat hij zeker weet, zegt hij;
wat hij vermoedt, heet een vermoeden.

### Alle personen in één ronde, en automatisch

De tab **AI** laat de AI in één keer over je hele stamboom gaan: je kiest hoeveel personen, en per
persoon komt er een zoekplan in het archief. Personen die nog kunnen leven worden overgeslagen, net als
personen die de laatste veertien dagen al zijn bekeken (die termijn stel je zelf in). De ronde loopt op
de achtergrond door, ook als je de pagina sluit, en stopt netjes bij de daglimiet.

**Automatisch zoeken** (beheerder) zet dezelfde ronde op een schema: elke dag of elke maandag, na een
tijdstip naar keuze, met een maximum aantal personen per ronde. De app kijkt elke minuut of het tijd is;
de veer is je instelling, niet de klok.

### Het AI-archief

Alles wat de AI vindt wordt bewaard in **AI → Wat de AI gevonden heeft** — elk zoekplan, elke uitgelezen
akte en elke weging, ook als je hem niet overneemt. Per vondst zie je de persoon, het tijdstip, de
samenvatting en de bron-link, en je zet hem op *nieuw*, *bekeken*, *overgenomen* of *genegeerd*, of je
gooit hem weg. Neem je een akte over, dan springt die vondst vanzelf op *overgenomen*. Zo raak je nooit
kwijt wat er al bekeken is, en hoef je dezelfde persoon niet twee keer te betalen.

## Verwijderen

Als beheerder kun je alles wat je hebt aangemaakt ook weer weghalen:

- **Per stuk** — een persoon (met zijn relaties, gebeurtenissen en foto's), een relatie, een gebeurtenis,
  een bron of een foto.
- **Alles in één keer** — **Beheer → Gevarenzone**. Je typt `LEEGMAKEN` en je wachtwoord, en daarna zijn
  alle personen, relaties, gebeurtenissen, bronnen en foto's weg (de fotobestanden ook van schijf). Je
  account, de instellingen en het logboek blijven staan, zodat je er niet zelf buiten komt te staan. De
  actie zelf wordt in het logboek vastgelegd.
- **Eerst een uitweg** — in dezelfde kaart staat *Eerst exporteren (GEDCOM)*, zodat je altijd een kopie
  hebt voordat je iets weggooit. Wat je weggooit is niet terug te halen; er is geen prullenbak.

## Bijwerken vanuit de app

In **Beheer → Bijwerken** staat welke versie er draait, welke op GitHub klaarstaat, en één knop om bij te
werken. De app haalt de nieuwste versie als tarball van `codeload.github.com`, pakt hem uit in een
tijdelijke map, en controleert **eerst** alle JavaScript met `node --check`. Klopt er iets niet, dan wordt
er niets vervangen en zie je de fout in het scherm en in het logboek.

Daarna bewaart hij de huidige versie in `.vorige/`, vervangt `server.js`, `package.json`, `public/`,
`lib/`, `scripts/` en `deploy/`, en stopt het proces. systemd start de dienst opnieuw
(`Restart=always`), dus de app komt meteen terug op de nieuwe versie — zonder root, zonder `systemctl`,
zonder vastgelopen update. `data/` (database en foto's) wordt nooit aangeraakt.

- **Iets stuk?** In dezelfde kaart staat *Terug naar de vorige versie*: die zet de bewaarde kopie terug
  en herstart opnieuw.
- **Git-checkout?** Draait de map uit een git-repo (zoals op de ontwikkelmachine), dan weigert de app en
  zegt hij dat je `git pull` moet doen. Anders zou een update je werkboom overschrijven.
- **Alleen een beheerder.** Lezen en zoeken mag iedereen; bijwerken staat achter het beheerdersaccount en
  komt in het logboek.
- **Zonder internet** blijft de app gewoon werken: de controle mislukt, en er staat dan een reden in
  plaats van een knop.

Op de Proxmox-host blijft `deploy/proxmox/update-from-github.sh <ctid>` bestaan voor het geval de app
zelf niet meer start; die doet hetzelfde maar dan van buitenaf.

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

Standaard begin je met een lege stamboom. Eigen keuzes (id, vast IP, resources, of juist de
voorbeeld-familie om mee te oefenen):

```bash
CTID=140 STATIC_IP=192.168.1.140/24 GATEWAY=192.168.1.1 CORES=2 MEMORY=1024 DEMO=1 \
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
lib/pdf.js             kleine PDF-schrijver: tekst, kaders, lijnen, cirkels, JPEG/PNG (geen npm)
lib/drukwerk.js        kwartierstaat-poster en familieboek op A4/A3, met paginering
test/app.test.js       42 tests: toegang, rollen, logboek, CRUD, relaties, stamboom, tags, PDF, XSS
```

### API (kort)

| Route | Wat |
|---|---|
| `GET /api/overzicht` | tellers, oudste voorouder, vertrekpunt voor de boom |
| `GET /api/personen?q=&geslacht=&levend=&sorteer=` | zoeken en filteren |
| `GET /api/personen/:id` | persoon met ouders, partners, kinderen, gebeurtenissen, foto's, bronnen |
| `GET /api/stamboom?persoon=&richting=voorouders\|nakomelingen&generaties=` | graaf voor de SVG |
| `GET /api/kwartierstaat?persoon=&generaties=3\|4\|5` | kwartierstaat-waaier: ringen, hoeken en Kekulé-nummers |
| `GET /api/tijdlijn/:id` | chronologische tijdlijn van één persoon, met bron per punt |
| `GET /api/verwantschap?van=&naar=` | kortste verwantschap tussen twee personen, in het Nederlands, met graad en pad |
| `POST/PATCH/DELETE /api/personen`, `/api/relaties`, `/api/gebeurtenissen`, `/api/bronnen`, `/api/fotos` | beheer (sessie vereist) |
| `GET/POST /api/gedcom` | exporteren en importeren (GEDCOM 5.5.1, import alleen beheerder) |
| `POST /api/gedcom/controle` | een .ged-bestand doorlezen: tellers, gevonden fouten en een schone eigen export |
| `GET /api/fotos`, `GET /api/fotos/:id` | foto's met hun tags |
| `POST/DELETE /api/fotos/:id/tags` | personen op een foto aanwijzen (`x`/`y` als 0..1) |
| `GET /api/pdf/kwartierstaat?persoon=&generaties=&formaat=a3\|a4\|a5&stand=` | poster als PDF |
| `GET /api/pdf/boek?persoon=&generaties=` | familieboek als PDF |
| `GET /api/onderzoek/:id?force=1` | zelf zoeken in Open Archieven, met score per vondst |
| `POST /api/onderzoek/:id/overnemen`, `POST /api/onderzoek/:id/negeren` | vondst overnemen of laten liggen |
| `GET /api/ai` | AI-status: aan/uit, model, daglimiet, verbruik vandaag (nooit de sleutel) |
| `PATCH /api/ai` | sleutel, model of daglimiet zetten (beheerder) |
| `GET /api/ai/plan/:id?force=1` | zoekplan over Nederlandse en buitenlandse archieven |
| `POST /api/ai/akte/:id` | akte lezen van een URL (`url`) of geplakte tekst (`tekst`) |
| `POST /api/ai/akte/:id/overnemen` | akte overnemen, met `ouders: true` ook de ouders |
| `POST /api/ai/oordeel/:id` | vondsten laten wegen, met uitleg per vondst |
| `GET /api/ai/vondsten?persoon=&soort=&status=&limit=` | het AI-archief, met tellers per status |
| `GET/PATCH/DELETE /api/ai/vondsten/:id` | één vondst lezen, van status wisselen of weggooien |
| `POST /api/ai/scan` | ronde starten over de personen (`aantal`), loopt op de achtergrond |
| `GET /api/ai/scan` | voortgang van de ronde en de auto-instellingen |
| `GET/POST /api/gebruikers`, `PATCH/DELETE /api/gebruikers/:id` | accounts en rollen (beheerder) |
| `GET /api/update`, `POST /api/update`, `POST /api/update/terug` | zelf bijwerken (beheerder) |
| `GET /api/logboek?limit=&gebruiker=&actie=` | logboek (beheerder) |
| `POST /api/mijn-wachtwoord` | eigen wachtwoord wijzigen |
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
| `OPENROUTER_API_KEY` | leeg | AI-sleutel; mag ook via Beheer → AI (dan bewaart de app hem in de database) |

## Privacy en gegevens

- Standaard staat **alles achter de login**, inclusief de foto's: een stamboom bevat gegevens van
  levende mensen. `OPENBAAR=1` maakt lezen openbaar (bedoeld voor een besloten netwerk).
- Foto's en de database staan in `data/`; de repository bevat alleen de fictieve demo-data van `scripts/seed-demo.js`.
- De demo-familie Van Dalen is verzonnen; de portretten zijn getekende cameeën, geen echte mensen.
- Geen telemetrie, geen advertenties, geen tracking.
- **De AI is de enige uitzondering en die zet je zelf aan.** Zonder OpenRouter-sleutel verlaat er niets
  de container. Zet je hem aan, dan gaat per oproep alleen het profiel van de persoon waar je op werkt
  (naam, data, plaatsen, beroep — geen foto's, geen adressen) plus de akte-tekst die jij plakt naar
  OpenRouter, dat de vraag doorstuurt naar het gekozen model. Levende personen gaan er nooit in. Zet de
  sleutel uit (veld leegmaken) als je dat niet wilt.

## Herkomst van onderdelen

Bekeken als inspiratie voor de functielijst, de visualisatie en de gegevensuitwisseling; er is geen code, tekst of asset uit die projecten overgenomen. Die projecten zijn GPL/AGPL; deze repository bevat er geen regel van.

**De kwartierstaat-waaier, de tijdlijn, de verwantschapsberekening, de GEDCOM-controle/export en de
privé-regel voor levenden zijn eigen code.** Het idee is vergeleken met
[gramps-project/gramps](https://github.com/gramps-project/gramps) (met
[gramps-web](https://github.com/gramps-project/gramps-web) en
[gramps-web-api](https://github.com/gramps-project/gramps-web-api)),
[fisharebest/webtrees](https://github.com/fisharebest/webtrees),
[geneweb/geneweb](https://github.com/geneweb/geneweb) — met name hun verwantschapsberekening, hun
GEDCOM-import/export en hun privé-regels voor levenden. De implementatie is van eigen hand, op de
bestaande datastructuur van deze app. Er is niets uit die GPL/AGPL-projecten overgenomen — geen code,
tekst of asset — en er zit geen regel GPL/AGPL-code in deze repository.

Verder bekeken als inspiratie voor de functielijst en de gegevensuitwisseling (ook daarvan niets overgenomen):

- [PeWu/topola](https://github.com/PeWu/topola) en [PeWu/topola-viewer](https://github.com/PeWu/topola-viewer) — interactieve GEDCOM-visualisaties.
- [ErikGartner/dTree](https://github.com/ErikGartner/dTree) — JavaScript-bibliotheek voor familiestambomen, met meerdere ouders per persoon.
- [banisterious/obsidian-charted-roots](https://github.com/banisterious/obsidian-charted-roots) — genealogietools binnen Obsidian, met GEDCOM-import en -export.

## Licentie

© Werdens Media — alle rechten voorbehouden. Dit is geen open-sourceproject: de code staat online
omdat de installatie-one-liner van `raw.githubusercontent.com` leest, niet om hem te hergebruiken.
GEDCOM 5.5.1 is een open uitwisselformaat van FamilySearch; de app bouwt dat formaat zelf op en neemt
geen code van derden over.
