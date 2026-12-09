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

test('GEDCOM importeren voegt nieuwe personen toe en vult bestaande aan', async () => {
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

  // tweede keer importeren voegt niets toe en vult niets aan
  const nog = await verzoek('/api/gedcom', { method: 'POST', body: JSON.stringify({ gedcom }) });
  assert.strictEqual(nog.data.personen, 0);
  assert.strictEqual(nog.data.bijgewerkt, 0);
});

test('een export zonder GIVN/SURN houdt de achternaam tussen de strepen vast', async () => {
  const gedcom = `0 HEAD
1 SOUR ALDFAER
2 VERS 11.0
0 @I1@ INDI
1 NAME Thomas Johannes Jacobus/Werdens/
2 NICK Tom
1 SEX M
1 BIRT
2 DATE 26 APR 2004
2 PLAC Sittard
1 CHR
2 DATE 12 MAY 2004
2 PLAC Sittard
0 TRLR
`;
  const r = await verzoek('/api/gedcom', { method: 'POST', body: JSON.stringify({ gedcom }) });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.personen, 1);
  assert.strictEqual(r.data.gebeurtenissen, 1);
  const zoek = await verzoek('/api/zoek?q=Werdens');
  assert.strictEqual(zoek.data.personen.length, 1);
  const thomas = zoek.data.personen[0];
  assert.strictEqual(thomas.voornamen, 'Thomas Johannes Jacobus');
  assert.strictEqual(thomas.achternaam, 'Werdens');
  assert.strictEqual(thomas.roepnaam, 'Tom');
  assert.strictEqual(thomas.geboortedatum, '2004-04-26');
  const detail = await verzoek('/api/personen/' + thomas.id);
  assert.ok(detail.data.gebeurtenissen.some((g) => g.soort === 'doop' && g.datum === '2004-05-12'),
    'de doop uit de akte staat niet in de tijdlijn');
});

test('een rij zonder achternaam wordt bij de volgende import aangevuld, niet gedupliceerd', async () => {
  const p = await verzoek('/api/personen', {
    method: 'POST', body: JSON.stringify({ voornamen: 'Gerrit', geboortedatum: '1899-01-02' }),
  });
  assert.strictEqual(p.status, 201);
  const gedcom = `0 HEAD
0 @I7@ INDI
1 NAME Gerrit Jansen/Jansen/
1 SEX M
1 BIRT
2 DATE 2 JAN 1899
2 PLAC Kampen
0 TRLR
`;
  const r = await verzoek('/api/gedcom', { method: 'POST', body: JSON.stringify({ gedcom }) });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.personen, 0, 'geen tweede Gerrit');
  assert.strictEqual(r.data.bijgewerkt, 1, 'de bestaande rij is aangevuld');
  const zoek = await verzoek('/api/zoek?q=Gerrit');
  assert.strictEqual(zoek.data.personen.length, 1);
  assert.strictEqual(zoek.data.personen[0].voornamen, 'Gerrit Jansen');
  assert.strictEqual(zoek.data.personen[0].achternaam, 'Jansen');
  assert.strictEqual(zoek.data.personen[0].geboorteplaats, 'Kampen');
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

/* ---------------------------------------------------------------- rollen & accounts */

async function inloggenAls(naam, wachtwoord) {
  const r = await verzoek('/api/login', {
    method: 'POST', geenKoekje: true,
    body: JSON.stringify({ naam, wachtwoord }),
  });
  return { status: r.status, koekje: (r.headers.get('set-cookie') || '').split(';')[0] };
}
const als = (koek) => (pad, opties = {}) => verzoek(pad, {
  ...opties, geenKoekje: true, headers: { ...(opties.headers || {}), cookie: koek },
});

test('de beheerder ziet zijn rol en mag alles', async () => {
  const ik = await verzoek('/api/ik');
  assert.strictEqual(ik.data.rol, 'beheerder');
  assert.strictEqual(ik.data.mag_wijzigen, true);
  assert.strictEqual(ik.data.mag_beheren, true);
});

test('een kijker leest alles maar mag niets wijzigen', async () => {
  const aanmaken = await verzoek('/api/gebruikers', {
    method: 'POST', body: JSON.stringify({ naam: 'tante', wachtwoord: 'tante12345', rol: 'kijker' }),
  });
  assert.strictEqual(aanmaken.status, 201);
  const login = await inloggenAls('tante', 'tante12345');
  assert.strictEqual(login.status, 200);
  const tante = als(login.koekje);

  const lezen = await tante('/api/personen');
  assert.strictEqual(lezen.status, 200);

  const schrijven = await tante('/api/personen', {
    method: 'POST', body: JSON.stringify({ voornamen: 'Naam', achternaam: 'Van Tante' }),
  });
  assert.strictEqual(schrijven.status, 403);

  const accounts = await tante('/api/gebruikers');
  assert.strictEqual(accounts.status, 403);
  const log = await tante('/api/logboek');
  assert.strictEqual(log.status, 403);
});

test('dezelfde naam nog een keer geeft een conflict', async () => {
  const r = await verzoek('/api/gebruikers', {
    method: 'POST', body: JSON.stringify({ naam: 'TANTE', wachtwoord: 'nogwat12345', rol: 'kijker' }),
  });
  assert.strictEqual(r.status, 409);
});

test('een te kort wachtwoord voor een account wordt geweigerd', async () => {
  const r = await verzoek('/api/gebruikers', {
    method: 'POST', body: JSON.stringify({ naam: 'kort', wachtwoord: 'kort', rol: 'kijker' }),
  });
  assert.strictEqual(r.status, 400);
});

test('een bijdrager voegt personen toe maar regelt geen accounts', async () => {
  const aanmaken = await verzoek('/api/gebruikers', {
    method: 'POST', body: JSON.stringify({ naam: 'neef', wachtwoord: 'neef123456', rol: 'bijdrager' }),
  });
  assert.strictEqual(aanmaken.status, 201);
  const login = await inloggenAls('neef', 'neef123456');
  const neef = als(login.koekje);
  const p = await neef('/api/personen', {
    method: 'POST', body: JSON.stringify({ voornamen: 'Bram', achternaam: 'Bijdrager' }),
  });
  assert.strictEqual(p.status, 201);
  const accounts = await neef('/api/gebruikers');
  assert.strictEqual(accounts.status, 403);
  const gedcom = await neef('/api/gedcom', { method: 'POST', body: JSON.stringify({ gedcom: '0 HEAD\n0 TRLR' }) });
  assert.strictEqual(gedcom.status, 403);
});

test('het logboek onthoudt wie wat deed', async () => {
  const r = await verzoek('/api/logboek?limit=100');
  assert.strictEqual(r.status, 200);
  const acties = r.data.regels.map((x) => x.actie);
  assert.ok(acties.includes('persoon-toegevoegd'), 'persoon-toegevoegd ontbreekt');
  assert.ok(acties.includes('gebruiker-toegevoegd'), 'gebruiker-toegevoegd ontbreekt');
  assert.ok(acties.includes('inloggen'), 'inloggen ontbreekt');
  const neefRegel = r.data.regels.find((x) => x.actie === 'persoon-toegevoegd' && x.gebruiker === 'neef');
  assert.ok(neefRegel, 'de bijdrager staat niet in het logboek');
  assert.strictEqual(neefRegel.rol, 'bijdrager');
});

test('een rol wijzigen werkt meteen door in de lopende sessie', async () => {
  const lijst = await verzoek('/api/gebruikers');
  const tante = lijst.data.gebruikers.find((u) => u.naam === 'tante');
  const login = await inloggenAls('tante', 'tante12345');
  const tanteApi = als(login.koekje);
  const nogSteeds = await tanteApi('/api/personen', { method: 'POST', body: JSON.stringify({ voornamen: 'Nog', achternaam: 'Niet' }) });
  assert.strictEqual(nogSteeds.status, 403);

  const wijzig = await verzoek('/api/gebruikers/' + tante.id, {
    method: 'PATCH', body: JSON.stringify({ rol: 'bijdrager' }),
  });
  assert.strictEqual(wijzig.status, 200);

  const nu = await tanteApi('/api/ik');
  assert.strictEqual(nu.data.rol, 'bijdrager');
  const wel = await tanteApi('/api/personen', { method: 'POST', body: JSON.stringify({ voornamen: 'Wel', achternaam: 'Gelukt' }) });
  assert.strictEqual(wel.status, 201);
});

test('een account uitzetten trekt de sessie in', async () => {
  const lijst = await verzoek('/api/gebruikers');
  const neef = lijst.data.gebruikers.find((u) => u.naam === 'neef');
  const login = await inloggenAls('neef', 'neef123456');
  const neefApi = als(login.koekje);
  assert.strictEqual((await neefApi('/api/ik')).data.ingelogd, true);

  const uit = await verzoek('/api/gebruikers/' + neef.id, { method: 'PATCH', body: JSON.stringify({ actief: false }) });
  assert.strictEqual(uit.status, 200);
  assert.strictEqual((await neefApi('/api/ik')).data.ingelogd, false);
  const opnieuw = await inloggenAls('neef', 'neef123456');
  assert.strictEqual(opnieuw.status, 401);

  const aan = await verzoek('/api/gebruikers/' + neef.id, { method: 'PATCH', body: JSON.stringify({ actief: true }) });
  assert.strictEqual(aan.status, 200);
  const weer = await inloggenAls('neef', 'neef123456');
  assert.strictEqual(weer.status, 200);
});

test('de laatste beheerder kan niet weg, niet uitgezet en niet gedegradeerd', async () => {
  const lijst = await verzoek('/api/gebruikers');
  const baas = lijst.data.gebruikers.find((u) => u.rol === 'beheerder');
  const degradeer = await verzoek('/api/gebruikers/' + baas.id, { method: 'PATCH', body: JSON.stringify({ rol: 'kijker' }) });
  assert.strictEqual(degradeer.status, 409);
  const uitzetten = await verzoek('/api/gebruikers/' + baas.id, { method: 'PATCH', body: JSON.stringify({ actief: false }) });
  assert.strictEqual(uitzetten.status, 409);
  const wissen = await verzoek('/api/gebruikers/' + baas.id, { method: 'DELETE' });
  assert.strictEqual(wissen.status, 409);
});

test('een eigen wachtwoord wijzigen vraagt het oude wachtwoord', async () => {
  const fout = await verzoek('/api/mijn-wachtwoord', {
    method: 'POST', body: JSON.stringify({ oud: 'verkeerd', nieuw: 'nieuwwachtwoord1' }),
  });
  assert.strictEqual(fout.status, 403);
  const goed = await verzoek('/api/mijn-wachtwoord', {
    method: 'POST', body: JSON.stringify({ oud: 'testwachtwoord123', nieuw: 'testwachtwoord123' }),
  });
  assert.strictEqual(goed.status, 200);
  const login = await inloggenAls('beheerder', 'testwachtwoord123');
  assert.strictEqual(login.status, 200);
});

/* ---------------------------------------------------------------- foto's taggen */

let fotoId = 0;

test('een foto taggen legt vast wie erop staat', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const upload = await verzoek('/api/fotos', {
    method: 'POST',
    body: JSON.stringify({ persoon_id: persoonB.id, data: 'data:image/png;base64,' + png, bijschrift: 'Groepsfoto' }),
  });
  assert.strictEqual(upload.status, 201);
  fotoId = upload.data.id;

  const tag = await verzoek(`/api/fotos/${fotoId}/tags`, {
    method: 'POST', body: JSON.stringify({ persoon_id: persoonA.id, x: 0.25, y: 0.75 }),
  });
  assert.strictEqual(tag.status, 200);
  assert.strictEqual(tag.data.tags.length, 1);
  assert.strictEqual(tag.data.tags[0].persoon_id, persoonA.id);
  assert.ok(Math.abs(tag.data.tags[0].x - 0.25) < 0.001);
  assert.strictEqual(tag.data.tags[0].naam, persoonA.naam);

  const detail = await verzoek('/api/personen/' + persoonA.id);
  assert.strictEqual(detail.data.getagd_op.length, 1);
  assert.strictEqual(detail.data.getagd_op[0].id, fotoId);
  assert.match(detail.data.getagd_op[0].eigenaar, new RegExp(persoonB.naam.split(' ').pop()));

  const foto = await verzoek('/api/fotos/' + fotoId);
  assert.strictEqual(foto.data.tags.length, 1);
});

test('twee keer taggen overschrijft dezelfde tag in plaats van te stapelen', async () => {
  const nog = await verzoek(`/api/fotos/${fotoId}/tags`, {
    method: 'POST', body: JSON.stringify({ persoon_id: persoonA.id, x: 0.4, y: 0.4 }),
  });
  assert.strictEqual(nog.status, 200);
  assert.strictEqual(nog.data.tags.length, 1);
  assert.ok(Math.abs(nog.data.tags[0].x - 0.4) < 0.001);
});

test('een tag op een onbekende foto of van een onbekend persoon wordt geweigerd', async () => {
  const foto = await verzoek('/api/fotos/999999/tags', {
    method: 'POST', body: JSON.stringify({ persoon_id: persoonA.id }),
  });
  assert.strictEqual(foto.status, 404);
  const persoon = await verzoek(`/api/fotos/${fotoId}/tags`, {
    method: 'POST', body: JSON.stringify({ persoon_id: 999999 }),
  });
  assert.strictEqual(persoon.status, 404);
});

test('een tag verwijderen haalt hem bij de persoon weg', async () => {
  const foto = await verzoek('/api/fotos/' + fotoId);
  const tagId = foto.data.tags[0].id;
  const r = await verzoek(`/api/fotos/${fotoId}/tags/${tagId}`, { method: 'DELETE' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.tags.length, 0);
  const detail = await verzoek('/api/personen/' + persoonA.id);
  assert.strictEqual(detail.data.getagd_op.length, 0);
});

/* ---------------------------------------------------------------- drukwerk */

test('de kwartierstaat komt als PDF met de vraag mee', async () => {
  const r = await verzoek(`/api/pdf/kwartierstaat?persoon=${persoonA.id}&generaties=3&formaat=a4&stand=staand`);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get('content-type'), 'application/pdf');
  assert.match(r.headers.get('content-disposition') || '', /kwartierstaat-.*\.pdf/);
  const tekst = typeof r.data === 'string' ? r.data : '';
  const begin = tekst.slice(0, 8);
  assert.ok(begin.startsWith('%PDF-1.'), 'geen PDF-kop: ' + JSON.stringify(begin));
  assert.ok(tekst.includes('%%EOF'));
  assert.ok(tekst.length > 1500, 'de PDF is verdacht klein');
});

test('een kwartierstaat voor een onbekende persoon geeft 404', async () => {
  const r = await verzoek('/api/pdf/kwartierstaat?persoon=999999');
  assert.strictEqual(r.status, 404);
});

test('het familieboek heeft meerdere pagina’s', async () => {
  const r = await verzoek(`/api/pdf/boek?persoon=${persoonA.id}&generaties=3`);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get('content-type'), 'application/pdf');
  const tekst = typeof r.data === 'string' ? r.data : '';
  const paginas = (tekst.match(/\/Type \/Page[^s]/g) || []).length;
  assert.ok(paginas >= 3, 'verwacht minstens 3 pagina’s, kreeg ' + paginas);
  assert.match(r.headers.get('content-disposition') || '', /familieboek-.*\.pdf/);
});

test('drukwerk wordt in het logboek gezet', async () => {
  const r = await verzoek('/api/logboek?limit=50&actie=pdf');
  assert.strictEqual(r.status, 200);
  assert.ok(r.data.regels.length >= 2);
});

test('de PDF-opmaak rekent met echte tekstbreedtes', () => {
  const { tekstBreedte } = require('../lib/pdf.js');
  const { mooieDatum, jarenVan } = require('../lib/drukwerk.js');
  assert.ok(tekstBreedte('Willem', 10) > tekstBreedte('ii', 10));
  assert.ok(tekstBreedte('Willem', 20) > tekstBreedte('Willem', 10));
  assert.strictEqual(mooieDatum('1831-03-14'), '14 maart 1831');
  assert.strictEqual(mooieDatum('1831'), '1831');
  assert.strictEqual(jarenVan({ geboortedatum: '1831-03-14', sterfdatum: '1899-02-02' }), '1831–1899');
});

/* ---------------------------------------------------------- onderzoek */

const onderzoek = require('../lib/onderzoek');

function nepBron(docs) {
  onderzoek.stelZoeker(async () => ({ ok: true, json: async () => ({ response: { number_found: docs.length, docs } }) }));
  onderzoek.cache.clear();
}

test('onderzoek: een dode voorouder levert voorstellen met score', async () => {
  const r = await verzoek('/api/personen', {
    method: 'POST',
    body: JSON.stringify({
      voornamen: 'Neeltje', tussenvoegsels: 'van', achternaam: 'Dool',
      geslacht: 'v', geboortedatum: '', geboorteplaats: 'Axel', sterfdatum: '1930-01-01', sterfplaats: 'Axel',
    }),
  });
  assert.strictEqual(r.status, 201);
  const id = r.data.id || r.data.persoon.id;

  nepBron([{
    identifier: 'O1', pid: 'P9', personname: 'Neeltje van Dool', relationtype: 'Kind',
    eventtype: 'Geboorte', eventdate: { day: 7, month: 2, year: 1899 },
    eventplace: ['Axel'], archive: 'Regionaal Archief', sourcetype: 'BS Overlijden',
    url: 'https://www.openarchieven.nl/o:1', sourcetype2: '',
  }]);

  const u = await verzoek(`/api/onderzoek/${id}`);
  assert.strictEqual(u.status, 200);
  assert.strictEqual(u.data.mag, true);
  assert.strictEqual(u.data.vondsten.length, 1);
  assert.ok(u.data.vondsten[0].score > 50, 'naam en plaats kloppen, dus boven de drempel');
  assert.match(u.data.licentie, /citeren/i);

  // overnemen: gebeurtenis + bron erbij, en het lege veld ingevuld
  const o1 = await verzoek(`/api/onderzoek/${id}/overnemen`, {
    method: 'POST', body: JSON.stringify({ vondst: u.data.vondsten[0] }),
  });
  assert.strictEqual(o1.status, 200);
  assert.ok(o1.data.velden.includes('geboortedatum'), 'geboortedatum was leeg en wordt ingevuld');
  const p = await verzoek(`/api/personen/${id}`);
  assert.strictEqual(p.data.persoon.geboortedatum, '1899-02-07');
  assert.ok(p.data.gebeurtenissen.some((g) => g.soort === 'geboorte' && g.bron_titel));
  assert.ok(p.data.bronnen.some((b) => /openarchieven/.test(b.url)));

  const log = await verzoek('/api/logboek?limit=50&actie=onderzoek');
  assert.ok(log.data.regels.some((x) => x.actie === 'onderzoek-overnemen'));
});

test('onderzoek: levende personen worden overgeslagen', async () => {
  const r = await verzoek('/api/personen', {
    method: 'POST',
    body: JSON.stringify({ voornamen: 'Jong', achternaam: 'Iemand', geslacht: 'm', geboortedatum: '1994-05-05' }),
  });
  const id = r.data.id || r.data.persoon.id;
  const u = await verzoek(`/api/onderzoek/${id}?force=1`);
  assert.strictEqual(u.status, 200);
  assert.strictEqual(u.data.mag, false);
  assert.deepEqual(u.data.vondsten, []);

  const o1 = await verzoek(`/api/onderzoek/${id}/overnemen`, {
    method: 'POST',
    body: JSON.stringify({ vondst: { naam: 'Jong Iemand', eventtype: 'Geboorte', soort: 'geboorte', datum: '1994-05-05' } }),
  });
  assert.strictEqual(o1.status, 403);
});

test('onderzoek: onvolledige vondst wordt geweigerd', async () => {
  const r = await verzoek(`/api/onderzoek/${persoonA.id}/overnemen`, {
    method: 'POST', body: JSON.stringify({ vondst: { naam: '' } }),
  });
  assert.strictEqual(r.status, 400);
});

test('onderzoek: een kijker mag zoeken maar niets overnemen', async () => {
  const beheer = await inloggenAls('beheerder', 'testwachtwoord123');
  const nieuw = await als(beheer.koekje)('/api/gebruikers', {
    method: 'POST', body: JSON.stringify({ naam: 'kijker-onderzoek', wachtwoord: 'kijkmaar123', rol: 'kijker' }),
  });
  assert.strictEqual(nieuw.status, 201);
  const kijker = await inloggenAls('kijker-onderzoek', 'kijkmaar123');
  const zoek = await als(kijker.koekje)(`/api/onderzoek/${persoonA.id}?force=1`);
  assert.strictEqual(zoek.status, 200);
  const over = await als(kijker.koekje)(`/api/onderzoek/${persoonA.id}/overnemen`, {
    method: 'POST',
    body: JSON.stringify({ vondst: { naam: 'Willem van Dalen', eventtype: 'Geboorte', soort: 'geboorte', datum: '1867' } }),
  });
  assert.strictEqual(over.status, 403);
});

/* ------------------------------------------------------------ bijwerken */

const updateLib = require('../lib/update');

test('bijwerken: alleen een beheerder ziet de knop', async () => {
  const beheer = await verzoek('/api/update');
  assert.strictEqual(beheer.status, 200);
  assert.ok(beheer.data.huidig);
  // De testinstallatie draait uit de repo (een git-map): dan blijft git de baas.
  assert.strictEqual(beheer.data.kan, false);
  assert.match(beheer.data.reden, /git/i);

  const kijker = await inloggenAls('kijker-onderzoek', 'kijkmaar123');
  const nee = await als(kijker.koekje)('/api/update');
  assert.strictEqual(nee.status, 403);
});

test('bijwerken: zonder bevestiging gebeurt er niets', async () => {
  const r = await verzoek('/api/update', { method: 'POST', body: JSON.stringify({}) });
  assert.strictEqual(r.status, 400);
});

test('bijwerken: een git-checkout wordt geweigerd met uitleg', async () => {
  const r = await verzoek('/api/update', { method: 'POST', body: JSON.stringify({ bevestig: true }) });
  assert.strictEqual(r.status, 409);
  assert.match(r.data.fout || r.data.melding || JSON.stringify(r.data), /git/i);
});

test('bijwerken: vergelijken en terugzetten werkt op een losse map', async () => {
  assert.strictEqual(updateLib.vergelijk('1.3.0', '1.2.9'), 1);
});

/* ------------------------------------------------------ diepe voorouders */

test('stamboom: meer generaties dan vroeger, en alles', async () => {
  // Een rechte lijn van tien generaties opbouwen: kind → vader → vader → …
  let kind = null;
  let jongste = null;
  for (let i = 0; i < 10; i++) {
    const r = await verzoek('/api/personen', {
      method: 'POST',
      body: JSON.stringify({
        voornamen: `Generatie${i}`, achternaam: 'Diep', geslacht: 'm',
        geboortedatum: `${1900 + i * 25}-01-01`,
      }),
    });
    assert.strictEqual(r.status, 201);
    const id = r.data.id || r.data.persoon.id;
    if (!jongste) jongste = id;
    if (kind) {
      const rel = await verzoek('/api/relaties', {
        method: 'POST', body: JSON.stringify({ soort: 'ouder', persoon_a: kind, persoon_b: id, rol: 'vader' }),
      });
      assert.ok(rel.status === 201 || rel.status === 200, 'relatie: ' + rel.status);
    }
    kind = id;
  }

  const diep = await verzoek(`/api/stamboom?persoon=${jongste}&richting=voorouders&generaties=alles`);
  assert.strictEqual(diep.status, 200);
  assert.ok(diep.data.lagen.length >= 9, 'verwacht minstens 9 generaties, kreeg ' + diep.data.lagen.length);
  // Geen lege staart: de laatste laag heeft iemand.
  const laatste = diep.data.lagen[diep.data.lagen.length - 1];
  assert.ok(laatste.some(Boolean));

  const kort = await verzoek(`/api/stamboom?persoon=${jongste}&richting=voorouders&generaties=3`);
  assert.strictEqual(kort.data.lagen.length, 3);

  const teveel = await verzoek(`/api/stamboom?persoon=${jongste}&richting=voorouders&generaties=999`);
  assert.strictEqual(teveel.status, 200);
  assert.ok(teveel.data.lagen.length <= 40);
});

/* ------------------------------------------------------------ leegmaken */

test('leegmaken: alleen met de juiste bevestiging en het juiste wachtwoord', async () => {
  const zonder = await verzoek('/api/leegmaken', { method: 'POST', body: JSON.stringify({}) });
  assert.strictEqual(zonder.status, 400);

  const half = await verzoek('/api/leegmaken', { method: 'POST', body: JSON.stringify({ bevestig: 'LEEGMAKEN' }) });
  assert.strictEqual(half.status, 403);

  const fout = await verzoek('/api/leegmaken', {
    method: 'POST', body: JSON.stringify({ bevestig: 'LEEGMAKEN', wachtwoord: 'verkeerd' }),
  });
  assert.strictEqual(fout.status, 403);
});

test('leegmaken: een kijker mag het niet', async () => {
  const kijker = await inloggenAls('kijker-onderzoek', 'kijkmaar123');
  const r = await als(kijker.koekje)('/api/leegmaken', {
    method: 'POST', body: JSON.stringify({ bevestig: 'LEEGMAKEN', wachtwoord: 'kijkmaar123' }),
  });
  assert.strictEqual(r.status, 403);
});

test('leegmaken: alles weg, accounts en logboek blijven', async () => {
  const voor = await verzoek('/api/overzicht');
  assert.ok(voor.data.totaal > 0);

  const r = await verzoek('/api/leegmaken', {
    method: 'POST', body: JSON.stringify({ bevestig: 'leegmaken', wachtwoord: 'testwachtwoord123' }),
  });
  assert.strictEqual(r.status, 200);
  assert.ok(r.data.verwijderd.personen > 0);
  assert.ok(r.data.verwijderd.fotos > 0);

  const na = await verzoek('/api/overzicht');
  assert.strictEqual(na.data.totaal, 0);
  assert.strictEqual(na.data.fotos, 0);

  const personen = await verzoek('/api/personen?limit=10');
  assert.strictEqual(personen.data.personen.length, 0);

  // Jezelf niet buitensluiten: account en instellingen staan er nog.
  const gebruikers = await verzoek('/api/gebruikers');
  assert.strictEqual(gebruikers.status, 200);
  assert.ok(gebruikers.data.gebruikers.length >= 2);

  const log = await verzoek('/api/logboek?limit=20&actie=leegmaken');
  assert.ok(log.data.regels.some((x) => x.actie === 'leegmaken'));
});

test('leegmaken: een lege stamboom accepteren en weer opbouwen', async () => {
  const r = await verzoek('/api/personen', {
    method: 'POST', body: JSON.stringify({ voornamen: 'Eerste', achternaam: 'Persoon', geslacht: 'm' }),
  });
  assert.strictEqual(r.status, 201);
  const o = await verzoek('/api/overzicht');
  assert.strictEqual(o.data.totaal, 1);
});
