'use strict';
/*
 * Tests voor de twee eigen weergaven: de SVG-kwartierstaat (waaier) en de
 * tijdlijn per persoon. Draait met: node --test test/*.test.js
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const WERKMAP = fs.mkdtempSync(path.join(os.tmpdir(), 'stamboom-weergaven-'));
process.env.DB_PATH = path.join(WERKMAP, 'test.db');
process.env.DATA_DIR = path.join(WERKMAP, 'data');
process.env.ADMIN_PASSWORD = 'testwachtwoord123';
process.env.POORT = '0';

const { server } = require('../server.js');

let basis = '';
let koekje = '';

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

before(async () => {
  await new Promise((los) => server.listen(0, '127.0.0.1', los));
  basis = `http://127.0.0.1:${server.address().port}`;
  const login = await verzoek('/api/login', { method: 'POST', geenKoekje: true, body: JSON.stringify({ wachtwoord: 'testwachtwoord123' }) });
  koekje = login.headers.get('set-cookie').split(';')[0];
});

after(async () => {
  await new Promise((los) => server.close(los));
  fs.rmSync(WERKMAP, { recursive: true, force: true });
});

/* ------------------------------------------------------- kwartierstaat (waaier) */

test('de kwartierstaat heeft 3, 4 of 5 ringen met de juiste Kekulé-nummers', async () => {
  // Een rechtstreekse vaderschakel van vijf generaties.
  const wortelId = await maakPersoon({ voornamen: 'Kwartier', achternaam: 'Wortel', geslacht: 'm' });
  let kind = wortelId;
  for (let g = 1; g <= 4; g++) {
    const ouder = await maakPersoon({ voornamen: `Vader${g}`, achternaam: 'Wortel', geslacht: 'm' });
    await maakOuder(kind, ouder, 'vader');
    kind = ouder;
  }
  for (const [generaties, verwachtTotaal] of [[3, 7], [4, 15], [5, 31]]) {
    const r = await verzoek(`/api/kwartierstaat?persoon=${wortelId}&generaties=${generaties}`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.data.generaties, generaties);
    assert.strictEqual(r.data.ringen.length, generaties);
    assert.strictEqual(r.data.totaal, verwachtTotaal);
    // Laag 0 is de proband; laag g heeft 2^g vakken.
    assert.strictEqual(r.data.ringen[0].vakken[0].persoon.id, wortelId);
    assert.strictEqual(r.data.ringen[0].vakken[0].nummer, 1);
    r.data.ringen.forEach((ring, g) => {
      assert.strictEqual(ring.vakken.length, 2 ** g);
      assert.strictEqual(ring.vakken[0].nummer, 2 ** g);
    });
  }
  const vijf = await verzoek(`/api/kwartierstaat?persoon=${wortelId}&generaties=5`);
  assert.strictEqual(vijf.data.bekend, 5, 'wortel + vier voorouders');
});

test('een ontbrekende ouder blijft een lege sleuf en telt niet mee', async () => {
  const kind = await maakPersoon({ voornamen: 'Half', achternaam: 'Wees' });
  const moeder = await maakPersoon({ voornamen: 'Marijke', achternaam: 'Wees', geslacht: 'v' });
  await maakOuder(kind, moeder, 'moeder');
  const r = await verzoek(`/api/kwartierstaat?persoon=${kind}&generaties=3`);
  const ring1 = r.data.ringen[1].vakken;
  // sleuf 0 = vader (onbekend), sleuf 1 = moeder (bekend).
  assert.strictEqual(ring1[0].persoon, null);
  assert.strictEqual(ring1[0].nummer, 2);
  assert.strictEqual(ring1[1].persoon.id, moeder);
  assert.strictEqual(ring1[1].nummer, 3);
  assert.strictEqual(r.data.bekend, 2, 'kind + moeder');
});

test('de waaier klemt tussen 3 en 5 generaties en levert hoeken over een halve cirkel', async () => {
  const id = await maakPersoon({ voornamen: 'Klem', achternaam: 'Test' });
  const laag = await verzoek(`/api/kwartierstaat?persoon=${id}&generaties=1`);
  assert.strictEqual(laag.data.generaties, 3);
  const hoog = await verzoek(`/api/kwartierstaat?persoon=${id}&generaties=99`);
  assert.strictEqual(hoog.data.generaties, 5);
  // Probandvak: hele halve cirkel, van 180° terug naar 0°.
  const wortel = hoog.data.ringen[0].vakken[0];
  assert.strictEqual(wortel.start, 180);
  assert.strictEqual(wortel.eind, 0);
  const onbekend = await verzoek('/api/kwartierstaat?persoon=999999');
  assert.strictEqual(onbekend.status, 404);
});

/* --------------------------------------------------------------- tijdlijn */

test('een persoon zonder gebeurtenissen heeft een lege tijdlijn', async () => {
  const id = await maakPersoon({ voornamen: 'Zonder', achternaam: 'Data' });
  const r = await verzoek(`/api/tijdlijn/${id}`);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.aantal, 0);
  assert.deepStrictEqual(r.data.punten, []);
  assert.strictEqual(r.data.persoon.id, id);
});

test('de tijdlijn sorteert chronologisch en zet ongedateerde punten achteraan', async () => {
  const id = await maakPersoon({ voornamen: 'Chrono', achternaam: 'Test', geslacht: 'm', geboortedatum: '1900-05-06', geboorteplaats: 'Zwolle' });
  const partner = await maakPersoon({ voornamen: 'Chronella', achternaam: 'Test', geslacht: 'v' });
  await verzoek('/api/relaties', { method: 'POST', body: JSON.stringify({ soort: 'partner', persoon_a: id, persoon_b: partner, datum: '1925-06-01', plaats: 'Zwolle', status: 'huwelijk' }) });
  await verzoek('/api/gebeurtenissen', { method: 'POST', body: JSON.stringify({ persoon_id: id, soort: 'beroep', datum: '1930-01-15', plaats: 'Deventer', omschrijving: 'Wordt smid.' }) });
  await verzoek('/api/gebeurtenissen', { method: 'POST', body: JSON.stringify({ persoon_id: id, soort: 'anders', datum: '', omschrijving: 'Geen datum bekend.' }) });
  const r = await verzoek(`/api/tijdlijn/${id}`);
  const soorten = r.data.punten.map((p) => p.soort);
  assert.strictEqual(soorten[0], 'geboorte');
  assert.strictEqual(soorten[1], 'huwelijk');
  assert.strictEqual(soorten[2], 'beroep');
  const datums = r.data.punten.map((p) => p.datum);
  const metDatum = datums.filter(Boolean);
  assert.deepStrictEqual(metDatum, [...metDatum].sort(), 'datums lopen op');
  assert.strictEqual(datums[datums.length - 1], '', 'ongedateerd punt staat achteraan');
  assert.strictEqual(r.data.van, '1900');
  assert.strictEqual(r.data.tot, '1930');
});

test('de tijdlijn noemt bij een punt de bronvermelding', async () => {
  const id = await maakPersoon({ voornamen: 'Bron', achternaam: 'Test' });
  const bron = await verzoek('/api/bronnen', { method: 'POST', body: JSON.stringify({ titel: 'Doopboek Zwolle 1700', soort: 'kerkboek' }) });
  await verzoek('/api/gebeurtenissen', { method: 'POST', body: JSON.stringify({ persoon_id: id, soort: 'doop', datum: '1701-03-04', plaats: 'Zwolle', omschrijving: 'Gedoopt in de Grote Kerk.', bron_id: bron.data.id }) });
  const r = await verzoek(`/api/tijdlijn/${id}`);
  const doop = r.data.punten.find((p) => p.soort === 'doop');
  assert.ok(doop, 'doopgebeurtenis aanwezig');
  assert.strictEqual(doop.bron, 'Doopboek Zwolle 1700');
  assert.strictEqual(doop.titel, 'Gedoopt');

  const onbekend = await verzoek('/api/tijdlijn/999999');
  assert.strictEqual(onbekend.status, 404);
});

/* ------------------------------------------- geen externe bibliotheek of CDN */

test('de nieuwe code laadt geen externe bibliotheek of CDN', () => {
  const leesDeel = (bestand, start, eind) => {
    const tekst = fs.readFileSync(path.join(__dirname, '..', bestand), 'utf8');
    const i = tekst.indexOf(start);
    const j = tekst.indexOf(eind);
    assert.ok(i >= 0 && j > i, `markers gevonden in ${bestand}`);
    return tekst.slice(i, j);
  };
  const serverDeel = leesDeel('server.js', '/* ===== EIGEN WEERGAVEN', '/* ===== EINDE EIGEN WEERGAVEN');
  const clientDeel = leesDeel(path.join('public', 'index.html'), '/* ===== EIGEN WEERGAVEN', '/* ===== EINDE EIGEN WEERGAVEN');
  const verboden = [
    /<script[^>]+src=/i,
    /@import/i,
    /cdn\./i,
    /unpkg|jsdelivr|cdnjs|googleapis|bootstrapcdn/i,
    /\bd3(\.js|\.min)?\b/i,
    /chart\.js|plotly|vis\.js|cytoscape/i,
    /\brequire\s*\(/,
  ];
  for (const deel of [serverDeel, clientDeel]) {
    for (const patroon of verboden) {
      assert.ok(!patroon.test(deel), `verboden patroon ${patroon} in de nieuwe code`);
    }
    // Geen http(s)-buiten de SVG-namespace (die geen netwerkverzoek doet).
    const urls = [...deel.matchAll(/https?:\/\/[^\s"')]+/g)].map((m) => m[0]).filter((u) => !u.startsWith('http://www.w3.org/'));
    assert.deepStrictEqual(urls, [], 'geen externe URL in de nieuwe code');
  }
});
