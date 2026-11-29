'use strict';
/* Testsuite: node --test test/*.test.js */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const WERKMAP = fs.mkdtempSync(path.join(os.tmpdir(), 'stamboom-test-'));
process.env.DB_PATH = path.join(WERKMAP, 'test.db');
process.env.DATA_DIR = path.join(WERKMAP, 'data');
process.env.ADMIN_PASSWORD = 'testwachtwoord123';
process.env.POORT = '0';

const { server, app } = require('../server.js');

let basis = '';
let koekje = '';

function url(pad) {
  return basis + pad;
}
async function verzoek(pad, opties = {}) {
  const headers = { ...(opties.body ? { 'content-type': 'application/json' } : {}), ...(opties.headers || {}) };
  if (opties.geenKoekje !== true && koekje) headers.cookie = koekje;
  const antwoord = await fetch(url(pad), { ...opties, headers, redirect: 'manual' });
  const tekst = await antwoord.text();
  let data = null;
  try { data = JSON.parse(tekst); } catch { data = tekst; }
  return { status: antwoord.status, data, headers: antwoord.headers };
}

before(async () => {
  await new Promise((los) => server.listen(0, '127.0.0.1', los));
  basis = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((los) => server.close(los));
  fs.rmSync(WERKMAP, { recursive: true, force: true });
});

/* ---------------------------------------------------------------- toegang */

test('lezen zonder sessie wordt geweigerd en de pagina stuurt naar inloggen', async () => {
  const api = await verzoek('/api/personen', { geenKoekje: true });
  assert.strictEqual(api.status, 401);
  const pagina = await verzoek('/', { geenKoekje: true });
  assert.strictEqual(pagina.status, 302);
  assert.strictEqual(pagina.headers.get('location'), '/inloggen.html');
});

test('de inlogpagina en merkbestanden zijn zonder sessie bereikbaar', async () => {
  for (const pad of ['/inloggen.html', '/favicon.svg', '/manifest.webmanifest', '/sw.js', '/assets/werdens-media-logo.png']) {
    const r = await verzoek(pad, { geenKoekje: true });
    assert.strictEqual(r.status, 200, pad);
  }
});

test('een verkeerd wachtwoord geeft 401, het juiste zet een HttpOnly-koekje', async () => {
  const fout = await verzoek('/api/login', { method: 'POST', body: JSON.stringify({ wachtwoord: 'fout' }), geenKoekje: true });
  assert.strictEqual(fout.status, 401);
  const goed = await verzoek('/api/login', { method: 'POST', body: JSON.stringify({ wachtwoord: 'testwachtwoord123' }), geenKoekje: true });
  assert.strictEqual(goed.status, 200);
  const koek = goed.headers.get('set-cookie');
  assert.match(koek, /stamboom_sessie=/);
  assert.match(koek, /HttpOnly/);
  koekje = koek.split(';')[0];
  const ik = await verzoek('/api/ik');
  assert.strictEqual(ik.data.ingelogd, true);
});

/* ---------------------------------------------------------------- personen */

let persoonA, persoonB;

test('een persoon toevoegen bewaart alle velden', async () => {
  const r = await verzoek('/api/personen', {
    method: 'POST',
    body: JSON.stringify({
      voornamen: 'Jan', tussenvoegsels: 'van', achternaam: 'Test', geslacht: 'm',
      geboortedatum: '1900-05-06', geboorteplaats: 'Zwolle', beroep: 'Smid', bio: 'Een testpersoon.',
    }),
  });
  assert.strictEqual(r.status, 201);
  persoonA = r.data.persoon;
  assert.strictEqual(persoonA.naam, 'Jan van Test');
  assert.strictEqual(persoonA.geboortejaar, 1900);
  assert.strictEqual(persoonA.levend, true);
});

test('een persoon zonder naam wordt geweigerd', async () => {
  const r = await verzoek('/api/personen', { method: 'POST', body: JSON.stringify({ voornamen: '', achternaam: ' ' }) });
  assert.strictEqual(r.status, 400);
});

test('wijzigen werkt en laat andere velden staan', async () => {
  const b = await verzoek('/api/personen', { method: 'POST', body: JSON.stringify({ voornamen: 'Marie', achternaam: 'Test', geslacht: 'v' }) });
  persoonB = b.data.persoon;
  const r = await verzoek('/api/personen/' + persoonA.id, { method: 'PATCH', body: JSON.stringify({ sterfdatum: '1970-01-02' }) });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.persoon.sterfdatum, '1970-01-02');
  assert.strictEqual(r.data.persoon.beroep, 'Smid');
  assert.strictEqual(r.data.persoon.levend, false);
});

test('een ouderrelatie legt vader/moeder vast en is niet dubbel aan te maken', async () => {
  const kind = await verzoek('/api/personen', { method: 'POST', body: JSON.stringify({ voornamen: 'Klein', achternaam: 'Test' }) });
  const kindId = kind.data.persoon.id;
  const r1 = await verzoek('/api/relaties', { method: 'POST', body: JSON.stringify({ soort: 'ouder', persoon_a: kindId, persoon_b: persoonA.id }) });
  assert.strictEqual(r1.status, 201);
  assert.strictEqual(r1.data.rol, 'vader');
  const r2 = await verzoek('/api/relaties', { method: 'POST', body: JSON.stringify({ soort: 'ouder', persoon_a: kindId, persoon_b: persoonA.id }) });
  assert.strictEqual(r2.status, 409);
  const detail = await verzoek('/api/personen/' + kindId);
  assert.strictEqual(detail.data.ouders.length, 1);
  const vader = await verzoek('/api/personen/' + persoonA.id);
  assert.strictEqual(vader.data.kinderen.length, 1);
});

test('een partnerrelatie verschijnt bij beide personen', async () => {
  const r = await verzoek('/api/relaties', {
    method: 'POST',
    body: JSON.stringify({ soort: 'partner', persoon_a: persoonA.id, persoon_b: persoonB.id, datum: '1925-06-01', plaats: 'Zwolle', status: 'huwelijk' }),
  });
  assert.strictEqual(r.status, 201);
  const a = await verzoek('/api/personen/' + persoonA.id);
  const b = await verzoek('/api/personen/' + persoonB.id);
  assert.strictEqual(a.data.partners[0].persoon.id, persoonB.id);
  assert.strictEqual(b.data.partners[0].persoon.id, persoonA.id);
});

test('iemand kan niet zijn eigen ouder zijn', async () => {
  const r = await verzoek('/api/relaties', { method: 'POST', body: JSON.stringify({ soort: 'ouder', persoon_a: persoonA.id, persoon_b: persoonA.id }) });
  assert.strictEqual(r.status, 400);
});

test('zoeken vindt op naam, plaats en beroep', async () => {
  for (const term of ['Jan', 'Zwolle', 'Smid']) {
    const r = await verzoek('/api/zoek?q=' + encodeURIComponent(term));
    assert.ok(r.data.personen.some((p) => p.id === persoonA.id), `zoekterm ${term}`);
  }
  const leeg = await verzoek('/api/zoek?q=zzzbestaatniet');
  assert.strictEqual(leeg.data.personen.length, 0);
});

/* ---------------------------------------------------------------- stamboom */

test('voorouders komen als generaties met vaste sleuven terug', async () => {
  const kind = (await verzoek('/api/zoek?q=Klein')).data.personen[0];
  const r = await verzoek(`/api/stamboom?persoon=${kind.id}&richting=voorouders&generaties=3`);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.lagen[0][0].id, kind.id);
  assert.strictEqual(r.data.lagen[1].length, 2);
  assert.strictEqual(r.data.lagen[1][0].id, persoonA.id);
  assert.strictEqual(r.data.lagen[1][1], null);
});

test('nakomelingen komen als boom met kinderen', async () => {
  const r = await verzoek(`/api/stamboom?persoon=${persoonA.id}&richting=nakomelingen&generaties=3`);
  assert.strictEqual(r.status, 200);
  assert.ok(r.data.boom.kinderen.length >= 1);
  assert.strictEqual(r.data.boom.partners[0].id, persoonB.id);
});

test('een onbekende persoon geeft 404', async () => {
  const r = await verzoek('/api/stamboom?persoon=999999');
  assert.strictEqual(r.status, 404);
});

/* ---------------------------------------------------------------- bronnen & foto's */

test('een gebeurtenis met bron verschijnt op de tijdlijn', async () => {
  const bron = await verzoek('/api/bronnen', { method: 'POST', body: JSON.stringify({ titel: 'Testregister', jaar: '1900', auteur: 'Archief' }) });
  assert.strictEqual(bron.status, 201);
  const r = await verzoek('/api/gebeurtenissen', {
    method: 'POST',
    body: JSON.stringify({ persoon_id: persoonA.id, soort: 'beroep', datum: '1920', plaats: 'Zwolle', omschrijving: 'Wordt smid.', bron_id: bron.data.id }),
  });
  assert.strictEqual(r.status, 201);
  const detail = await verzoek('/api/personen/' + persoonA.id);
  const g = detail.data.gebeurtenissen.find((x) => x.omschrijving === 'Wordt smid.');
  assert.ok(g);
  assert.strictEqual(g.bron_titel, 'Testregister');
});

test('een foto uploaden bewaart het bestand en zet hem als portret', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const r = await verzoek('/api/fotos', {
    method: 'POST',
    body: JSON.stringify({ persoon_id: persoonA.id, data: 'data:image/png;base64,' + png, bijschrift: 'Testfoto' }),
  });
  assert.strictEqual(r.status, 201);
  const bestand = r.data.bestand;
  assert.ok(fs.existsSync(path.join(process.env.DATA_DIR, 'media', bestand)));
  const detail = await verzoek('/api/personen/' + persoonA.id);
  assert.strictEqual(detail.data.persoon.foto, bestand);
  assert.strictEqual(detail.data.fotos.length, 1);
  const media = await verzoek('/media/' + bestand);
  assert.strictEqual(media.status, 200);
});

test('een niet-afbeelding wordt als foto geweigerd', async () => {
  const r = await verzoek('/api/fotos', {
    method: 'POST',
    body: JSON.stringify({ persoon_id: persoonA.id, data: 'data:text/plain;base64,aG9p' }),
  });
  assert.strictEqual(r.status, 400);
});

/* ---------------------------------------------------------------- GEDCOM */

test('GEDCOM exporteren levert kop, personen en gezinnen', () => {
  const tekst = app.gedcomVanAlles();
  assert.match(tekst, /^0 HEAD/);
  assert.match(tekst, /\n0 TRLR\n$/);
  assert.match(tekst, /@I1@ INDI/);
  assert.match(tekst, /1 NAME /);
  assert.match(tekst, /0 @F1@ FAM/);
});

test('GEDCOM importeren voegt nieuwe personen toe en slaat bestaande over', async () => {
  const gedcom = `0 HEAD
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
2 GIVN Grietje
2 SURN Buitenhuis
1 SEX F
0 @I3@ INDI
1 NAME Dina /Buitenhuis/
2 GIVN Dina
2 SURN Buitenhuis
1 SEX F
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 CHIL @I3@
0 TRLR
`;
  const r = await verzoek('/api/gedcom', { method: 'POST', body: JSON.stringify({ gedcom }) });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.personen, 3);
  assert.ok(r.data.relaties >= 2);
  const zoek = await verzoek('/api/zoek?q=Buitenhuis');
  assert.strictEqual(zoek.data.personen.length, 3);
  const dina = zoek.data.personen.find((p) => p.voornamen === 'Dina');
  const detail = await verzoek('/api/personen/' + dina.id);
  assert.strictEqual(detail.data.ouders.length, 2);
  assert.strictEqual(detail.data.partners.length, 0);
  const pieter = zoek.data.personen.find((p) => p.voornamen === 'Pieter');
  assert.strictEqual(pieter.geboortedatum, '1888-05-12');
  assert.strictEqual(pieter.geboorteplaats, 'Kampen');

  // tweede keer importeren voegt niets toe
  const nog = await verzoek('/api/gedcom', { method: 'POST', body: JSON.stringify({ gedcom }) });
  assert.strictEqual(nog.data.personen, 0);
  assert.strictEqual(nog.data.bijgewerkt, 3);
});

test('een leeg bestand wordt als GEDCOM geweigerd', async () => {
  const r = await verzoek('/api/gedcom', { method: 'POST', body: JSON.stringify({ gedcom: 'geen gedcom' }) });
  assert.strictEqual(r.status, 400);
});

/* ---------------------------------------------------------------- overig */

test('overzicht telt personen en levert een oudste voorouder', async () => {
  const r = await verzoek('/api/overzicht');
  assert.strictEqual(r.status, 200);
  assert.ok(r.data.totaal >= 4);
  assert.ok(r.data.oudste);
  assert.strictEqual(r.data.oudste.geboortejaar, 1888);
});

test('de inline scripts van de pagina compileren', () => {
  const vm = require('node:vm');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const blokken = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(blokken.length >= 1);
  for (const blok of blokken) new vm.Script(blok);
});

test('personen verwijderen ruimt relaties en foto’s op', async () => {
  const kind = (await verzoek('/api/zoek?q=Klein')).data.personen[0];
  const r = await verzoek('/api/personen/' + kind.id, { method: 'DELETE' });
  assert.strictEqual(r.status, 200);
  const na = await verzoek('/api/personen/' + kind.id);
  assert.strictEqual(na.status, 404);
  const vader = await verzoek('/api/personen/' + persoonA.id);
  assert.strictEqual(vader.data.kinderen.length, 0);
});

test('een gebroken pad laat de server niet omvallen', async () => {
  const r = await verzoek('//', { geenKoekje: true });
  assert.ok([200, 302, 400, 404].includes(r.status));
  const gezond = await verzoek('/healthz', { geenKoekje: true });
  assert.strictEqual(gezond.data.ok, true);
});