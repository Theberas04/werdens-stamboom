'use strict';
/*
 * Tests voor de eigen verwantschapsberekening, de GEDCOM-controle (rondgang)
 * en de privé-regel voor levende personen. Draait met:
 *   node --test test/*.test.js
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const WERKMAP = fs.mkdtempSync(path.join(os.tmpdir(), 'stamboom-verwantschap-'));
process.env.DB_PATH = path.join(WERKMAP, 'test.db');
process.env.DATA_DIR = path.join(WERKMAP, 'data');
process.env.ADMIN_PASSWORD = 'testwachtwoord123';
process.env.POORT = '0';

const { server, app, db } = require('../server.js');

let basis = '';
let koekje = '';
let kijkerKoekje = '';

async function verzoek(pad, opties = {}) {
  const headers = { ...(opties.body ? { 'content-type': 'application/json' } : {}), ...(opties.headers || {}) };
  if (opties.geenKoekje !== true && koekje) headers.cookie = koekje;
  const antwoord = await fetch(basis + pad, { ...opties, headers, redirect: 'manual' });
  const tekst = await antwoord.text();
  let data = null;
  try { data = JSON.parse(tekst); } catch { data = tekst; }
  return { status: antwoord.status, data, headers: antwoord.headers };
}

async function maakPersoon(velden) {
  const r = await verzoek('/api/personen', { method: 'POST', body: JSON.stringify(velden) });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  return r.data.persoon.id;
}
async function maakOuder(kindId, ouderId, rol) {
  const r = await verzoek('/api/relaties', { method: 'POST', body: JSON.stringify({ soort: 'ouder', persoon_a: kindId, persoon_b: ouderId, rol }) });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
}
async function trouw(a, b) {
  await verzoek('/api/relaties', { method: 'POST', body: JSON.stringify({ soort: 'partner', persoon_a: a, persoon_b: b, status: 'huwelijk' }) });
}
async function verwantschap(van, naar) {
  const r = await verzoek(`/api/verwantschap?van=${van}&naar=${naar}`);
  return r;
}

/* Personen van de teststamboom. */
let opaSenior, omaSenior, gerard, neeltje, anna, hendrik, truitje, willem, dina, jan, sien, kees, piet, otto, los;

before(async () => {
  await new Promise((los) => server.listen(0, '127.0.0.1', los));
  basis = `http://127.0.0.1:${server.address().port}`;
  const login = await verzoek('/api/login', { method: 'POST', geenKoekje: true, body: JSON.stringify({ wachtwoord: 'testwachtwoord123' }) });
  koekje = login.headers.get('set-cookie').split(';')[0];

  // Bouw de stamboom op.
  opaSenior = await maakPersoon({ voornamen: 'Opa', achternaam: 'Senior', geslacht: 'm' });
  omaSenior = await maakPersoon({ voornamen: 'Oma', achternaam: 'Senior', geslacht: 'v' });
  await trouw(opaSenior, omaSenior);
  gerard = await maakPersoon({ voornamen: 'Gerard', achternaam: 'Senior', geslacht: 'm' });
  neeltje = await maakPersoon({ voornamen: 'Neeltje', achternaam: 'Senior', geslacht: 'v' });
  await maakOuder(gerard, opaSenior, 'vader'); await maakOuder(gerard, omaSenior, 'moeder');
  await maakOuder(neeltje, opaSenior, 'vader'); await maakOuder(neeltje, omaSenior, 'moeder');

  anna = await maakPersoon({ voornamen: 'Anna', achternaam: 'Bakker', geslacht: 'v' });
  await trouw(gerard, anna);
  hendrik = await maakPersoon({ voornamen: 'Hendrik', achternaam: 'Senior', geslacht: 'm' });
  truitje = await maakPersoon({ voornamen: 'Truitje', achternaam: 'Senior', geslacht: 'v' });
  await maakOuder(hendrik, gerard, 'vader'); await maakOuder(hendrik, anna, 'moeder');
  await maakOuder(truitje, gerard, 'vader'); await maakOuder(truitje, anna, 'moeder');

  willem = await maakPersoon({ voornamen: 'Willem', achternaam: 'Vos', geslacht: 'm' });
  await trouw(truitje, willem);
  kees = await maakPersoon({ voornamen: 'Kees', achternaam: 'Vos', geslacht: 'm' });
  await maakOuder(kees, truitje, 'moeder'); await maakOuder(kees, willem, 'vader');

  dina = await maakPersoon({ voornamen: 'Dina', achternaam: 'Hof', geslacht: 'v' });
  await trouw(hendrik, dina);
  jan = await maakPersoon({ voornamen: 'Jan', achternaam: 'Senior', geslacht: 'm' });
  sien = await maakPersoon({ voornamen: 'Sien', achternaam: 'Senior', geslacht: 'v' });
  await maakOuder(jan, hendrik, 'vader'); await maakOuder(jan, dina, 'moeder');
  await maakOuder(sien, hendrik, 'vader'); await maakOuder(sien, dina, 'moeder');

  piet = await maakPersoon({ voornamen: 'Piet', achternaam: 'Senior', geslacht: 'm' });
  await maakOuder(piet, sien, 'moeder');
  otto = await maakPersoon({ voornamen: 'Otto', achternaam: 'Senior', geslacht: 'm' });
  await maakOuder(otto, piet, 'vader');

  los = await maakPersoon({ voornamen: 'Los', achternaam: 'Staander', geslacht: 'm' });
});

after(async () => {
  await new Promise((los2) => server.close(los2));
  fs.rmSync(WERKMAP, { recursive: true, force: true });
});

/* ------------------------------------------------------------ verwantschap */

test('vader en zoon: de kortste verwantschap is rechtstreeks', async () => {
  const vader = await verwantschap(jan, hendrik);
  assert.strictEqual(vader.status, 200);
  assert.strictEqual(vader.data.term, 'vader');
  assert.strictEqual(vader.data.graad, 1);
  assert.strictEqual(vader.data.generaties_op, 1);
  assert.strictEqual(vader.data.generaties_neer, 0);
  assert.strictEqual(vader.data.voorouder.id, hendrik);
  assert.match(vader.data.zin, /is de vader van/);
  assert.strictEqual(vader.data.pad_tekst, `${vader.data.van.naam} → vader → ${vader.data.naar.naam}`);

  const zoon = await verwantschap(hendrik, jan);
  assert.strictEqual(zoon.data.term, 'zoon');
  assert.strictEqual(zoon.data.graad, 1);
  assert.strictEqual(zoon.data.generaties_op, 0);
  assert.strictEqual(zoon.data.generaties_neer, 1);
});

test('broer en zus hebben een gezamenlijke ouder op één generatie', async () => {
  const r = await verwantschap(jan, sien);
  assert.strictEqual(r.data.term, 'zus');
  assert.strictEqual(r.data.graad, 2);
  assert.strictEqual(r.data.generaties_op, 1);
  assert.strictEqual(r.data.generaties_neer, 1);
  assert.ok([hendrik, dina].includes(r.data.voorouder.id));
});

test('grootouder: twee generaties omhoog, geen omlaag', async () => {
  const r = await verwantschap(jan, gerard);
  assert.strictEqual(r.data.term, 'grootvader');
  assert.strictEqual(r.data.graad, 2);
  assert.strictEqual(r.data.generaties_op, 2);
  assert.strictEqual(r.data.generaties_neer, 0);
  const oma = await verwantschap(jan, anna);
  assert.strictEqual(oma.data.term, 'grootmoeder');
});

test('oudtante: broer of zus van een grootouder', async () => {
  const r = await verwantschap(jan, neeltje);
  assert.strictEqual(r.data.term, 'oudtante');
  assert.strictEqual(r.data.graad, 4);
  assert.strictEqual(r.data.generaties_op, 3);
  assert.strictEqual(r.data.generaties_neer, 1);
});

test('achterneef: nakomeling van een broer of zus, drie generaties omlaag', async () => {
  const r = await verwantschap(jan, otto);
  assert.strictEqual(r.data.term, 'achterneef');
  assert.strictEqual(r.data.graad, 4);
  assert.strictEqual(r.data.generaties_op, 1);
  assert.strictEqual(r.data.generaties_neer, 3);
});

test('neef in de derde graad en volle neef in de vierde graad', async () => {
  const neef = await verwantschap(jan, piet); // kind van Jans zus
  assert.strictEqual(neef.data.term, 'neef in de derde graad');
  assert.strictEqual(neef.data.graad, 3);
  const volle = await verwantschap(jan, kees); // kind van Jans tante
  assert.strictEqual(volle.data.term, 'neef in de vierde graad');
  assert.strictEqual(volle.data.graad, 4);
});

test('zonder gemeenschappelijke voorouder: geen bloedverwantschap', async () => {
  const r = await verwantschap(jan, los);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.bloedverwant, false);
  assert.strictEqual(r.data.term, 'geen bloedverwantschap');
  assert.strictEqual(r.data.voorouder, null);
  assert.match(r.data.zin, /geen bloedverwant/);
});

test('een onbekend id geeft 404 en een ontbrekende parameter 400', async () => {
  const onbekend = await verwantschap(jan, 999999);
  assert.strictEqual(onbekend.status, 404);
  const leeg = await verzoek('/api/verwantschap?van=&naar=');
  assert.strictEqual(leeg.status, 400);
});

test('een kring in de gegevens levert geen oneindige lus maar een antwoord', async () => {
  const a = await maakPersoon({ voornamen: 'Kring', achternaam: 'A', geslacht: 'm' });
  const b = await maakPersoon({ voornamen: 'Kring', achternaam: 'B', geslacht: 'v' });
  // Elkaars ouder, een onmogelijke kring die de app niet mag laten hangen.
  db.prepare("INSERT INTO relaties (soort, persoon_a, persoon_b, rol) VALUES ('ouder', ?, ?, 'vader')").run(a, b);
  db.prepare("INSERT INTO relaties (soort, persoon_a, persoon_b, rol) VALUES ('ouder', ?, ?, 'moeder')").run(b, a);
  const r = await verwantschap(a, b);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.bloedverwant, true);
  assert.ok(typeof r.data.term === 'string' && r.data.term.length > 0);
});

/* --------------------------------------------------- GEDCOM controle (ronde) */

const SCHOON_GEDCOM = `0 HEAD
1 SOUR Werdens Stamboom
1 GEDC
2 VERS 5.5.1
2 FORM LINEAGE-LINKED
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Pieter /Buitenhuis/
2 GIVN Pieter
2 SURN Buitenhuis
1 SEX M
1 BIRT
2 DATE 12 MAY 1888
2 PLAC Kampen
0 @I2@ INDI
1 NAME Grietje /Buitenhuis/
1 SEX F
0 @I3@ INDI
1 NAME Dina /Buitenhuis/
1 SEX F
1 FAMC @F1@
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 CHIL @I3@
1 MARR
2 DATE 1 JAN 1910
2 PLAC Kampen
0 TRLR
`;

const FOUT_GEDCOM = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1NAME Zonder spatie
3 NAME Te diep gesprongen
1 SEX M
1 BIRT
2 DATE rond 1888
0 @I2@ INDI
1 NAME Grietje /Buitenhuis/
1 SEX F
0 @F1@ FAM
1 HUSB @I1@
1 CHIL @I99@
0 TRLR
`;

test('de GEDCOM-controle telt personen, gezinnen en gebeurtenissen in een schoon bestand', async () => {
  const r = await verzoek('/api/gedcom/controle', { method: 'POST', body: JSON.stringify({ gedcom: SCHOON_GEDCOM }) });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.personen, 3);
  assert.strictEqual(r.data.gezinnen, 1);
  assert.strictEqual(r.data.gebeurtenissen, 2, 'een geboorte en een huwelijk');
  assert.strictEqual(r.data.schoon, true);
  assert.deepStrictEqual(r.data.problemen, []);
  assert.strictEqual(r.data.export_schoon, true, 'de eigen export is ook schoon');
  assert.match(r.data.export, /^0 HEAD/);
  assert.match(r.data.export, /0 @I1@ INDI/);
  assert.match(r.data.export, /0 @F1@ FAM/);
  assert.match(r.data.export, /\n0 TRLR\n$/);
});

test('de GEDCOM-controle meldt vormfouten, onbekende verwijzingen en onleesbare datums', async () => {
  const r = await verzoek('/api/gedcom/controle', { method: 'POST', body: JSON.stringify({ gedcom: FOUT_GEDCOM }) });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.schoon, false);
  const soorten = r.data.problemen.map((p) => p.soort);
  assert.ok(soorten.includes('regel'), 'een regel die niet aan 5.5.1 voldoet');
  assert.ok(soorten.includes('niveau'), 'een niveau dat overslaat');
  assert.ok(soorten.includes('datum'), 'een datum die niet te lezen is');
  assert.ok(soorten.includes('verwijzing'), 'een verwijzing naar een onbekend kenteken');
  assert.ok(r.data.problemen.some((p) => /@I99@/.test(p.melding)));
  // De app bouwt uit hetzelfde bestand wél een schone export.
  assert.strictEqual(r.data.export_schoon, true);
  const hercontrole = await verzoek('/api/gedcom/controle', { method: 'POST', body: JSON.stringify({ gedcom: r.data.export }) });
  assert.strictEqual(hercontrole.data.schoon, true, 'de eigen export doorstaat de keuring');
});

test('een bestand zonder HEAD wordt als GEDCOM geweigerd', async () => {
  const r = await verzoek('/api/gedcom/controle', { method: 'POST', body: JSON.stringify({ gedcom: 'zomaar wat tekst' }) });
  assert.strictEqual(r.status, 400);
});

/* -------------------------------------------------------- levende personen */

test('de privé-regel schermt een levend persoon af in de API en de export', async () => {
  const levend = await maakPersoon({ voornamen: 'Leven', achternaam: 'Jong', geslacht: 'm', geboortedatum: '1990-03-04', geboorteplaats: 'Priveplaats', bio: 'Geheim dagboek.' });
  const dood = await maakPersoon({ voornamen: 'Oud', achternaam: 'Overleden', geslacht: 'm', geboortedatum: '1888-05-12', geboorteplaats: 'Openbaarplaats', sterfdatum: '1970-01-01' });

  // Instelling staat standaard aan.
  const inst = await verzoek('/api/instellingen');
  assert.strictEqual(inst.data.prive_levenden, true);

  // Als beheerder zijn alle gegevens zichtbaar.
  const alsBeheerder = await verzoek('/api/personen/' + levend);
  assert.strictEqual(alsBeheerder.data.persoon.geboortedatum, '1990-03-04');

  // Een kijker krijgt de levende persoon afgeschermd.
  const nieuw = await verzoek('/api/gebruikers', { method: 'POST', body: JSON.stringify({ naam: 'kijker', wachtwoord: 'kijkerswachtwoord', rol: 'kijker' }) });
  assert.strictEqual(nieuw.status, 201);
  const inlog = await fetch(basis + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ naam: 'kijker', wachtwoord: 'kijkerswachtwoord' }) });
  kijkerKoekje = inlog.headers.get('set-cookie').split(';')[0];
  const alsKijker = await fetch(basis + '/api/personen/' + levend, { headers: { cookie: kijkerKoekje } }).then((a) => a.json());
  assert.strictEqual(alsKijker.persoon.geboortedatum, '');
  assert.strictEqual(alsKijker.persoon.geboorteplaats, '');
  assert.strictEqual(alsKijker.persoon.bio, '');
  assert.strictEqual(alsKijker.persoon.prive, true);
  // De overledene blijft volledig zichtbaar.
  const doodAlsKijker = await fetch(basis + '/api/personen/' + dood, { headers: { cookie: kijkerKoekje } }).then((a) => a.json());
  assert.strictEqual(doodAlsKijker.persoon.geboortedatum, '1888-05-12');

  // De export laat geboorteplaats en notities van levenden weg.
  const export1 = app.gedcomVanAlles();
  assert.ok(!export1.includes('Priveplaats'), 'woonplaats van een levend persoon hoort niet in de export');
  assert.ok(!export1.includes('Geheim dagboek'), 'notities van een levend persoon horen niet in de export');
  assert.ok(export1.includes('Openbaarplaats'), 'een overledene blijft volledig in de export');

  // Met de schakelaar uit komt alles weer tevoorschijn.
  const uit = await verzoek('/api/instellingen', { method: 'PATCH', body: JSON.stringify({ prive_levenden: false }) });
  assert.strictEqual(uit.status, 200);
  const export2 = app.gedcomVanAlles();
  assert.ok(export2.includes('Priveplaats'), 'met de privé-regel uit staat de woonplaats er weer in');
  const kijkerOpen = await fetch(basis + '/api/personen/' + levend, { headers: { cookie: kijkerKoekje } }).then((a) => a.json());
  assert.strictEqual(kijkerOpen.persoon.geboortedatum, '1990-03-04');

  // Terug naar de standaard voor de rest van de suite.
  await verzoek('/api/instellingen', { method: 'PATCH', body: JSON.stringify({ prive_levenden: true }) });
});
