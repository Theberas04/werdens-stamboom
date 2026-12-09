'use strict';
/*
 * Tests voor de AI-laag: de client, het zoekplan, de akte-lezer en de routes.
 * Er gaat geen netwerk in: de AI-client en de geocoder zijn gestubd.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const WERKMAP = fs.mkdtempSync(path.join(os.tmpdir(), 'stamboom-ai-'));
process.env.DB_PATH = path.join(WERKMAP, 'test.db');
process.env.DATA_DIR = path.join(WERKMAP, 'data');
process.env.ADMIN_PASSWORD = 'testwachtwoord123';
process.env.POORT = '0';
process.env.OPENROUTER_API_KEY = 'sk-or-test-sleutel-000000000000';

const ai = require('../lib/ai');
const hulp = require('../lib/onderzoekshulp');
const { server, app } = require('../server.js');

/* ------------------------------------------------------------- nep-AI */

let laatsteVraag = null;
function nepAi(antwoord) {
  return async (url, opties) => {
    const lichaam = JSON.parse(opties.body);
    laatsteVraag = lichaam;
    const inhoud = typeof antwoord === 'function' ? antwoord(lichaam) : JSON.stringify(antwoord);
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({
        choices: [{ message: { content: inhoud } }],
        usage: { prompt_tokens: 800, completion_tokens: 250, cost: 0.0034 },
        model: lichaam.model,
      }),
    };
  };
}

const PLAN_JSON = {
  samenvatting: 'We zoeken de doopakte van Jan Werdens in Sneek en daarna zijn huwelijk.',
  varianten: ['Jan Werdens', 'Joannes Werdens', 'Jan Werens'],
  taal: 'Nederlands en Fries, omdat Sneek in Friesland ligt.',
  verwachte_akte: 'doopakte rond 1832 in de Grote Kerk van Sneek',
  gaten: ['de huwelijksdatum van Jan en Trijntje ontbreekt', 'de ouders van Trijntje zijn onbekend'],
  bronnen: [
    { portaal: 'openarchieven', zoek: 'Jan Werdens Sneek', waarom: 'Friese doop- en trouwboeken zitten hier in.' },
    { portaal: 'familysearch', zoek: 'Werdens, Sneek', waarom: 'Ook scans van de Friese kerkboeken.' },
    { portaal: 'verzonnen-portaal', zoek: 'iets', waarom: 'bestaat niet' },
  ],
  vervolgstappen: ['Zoek eerst de doopakte', 'Daarna het huwelijk rond 1856'],
  kansen: 'Redelijk: de naam komt in de Friese indexen voor.',
};

const AKTE_JSON = {
  aktesoort: 'overlijdensakte',
  datum: '1890-04-12',
  plaats: 'Sneek',
  archief: 'AlleFriezen',
  aktenummer: 'B 42',
  personen: [{ naam: 'Jan Werdens', modern: 'Jan Werdens', rol: 'overledene', leeftijd: '58 jaar', beroep: 'timmerman' }],
  ouders: [
    { naam: 'Sjoerd Werdens', rol: 'vader', beroep: 'arbeider' },
    { naam: 'Antje de Vries', rol: 'moeder', beroep: '' },
  ],
  getuigen: [{ naam: 'Hendrik Bakker', rol: 'getuige', betrekking: 'buurman' }],
  bijzonderheden: 'De overledene was geboren te Sneek en laat een weduwe na.',
  citaat: 'Op heden den twaalfden april 1890 overleed Jan Werdens, timmerman, oud acht en vijftig jaar.',
  past_bij_persoon: 'ja',
  waarom: 'Naam, plaats en leeftijd kloppen met de geboorte in 1832.',
  zekerheid: 'hoog',
};

/* ------------------------------------------------------------- client */

test('leesJson pakt JSON uit een omhulsel met ``` en tekst', () => {
  assert.deepEqual(ai.leesJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(ai.leesJson('Hier is het: {"b":[1,2]} hoop ik'), { b: [1, 2] });
  assert.throws(() => ai.leesJson('geen json'), /geen JSON/);
});

test('vraag: leest het antwoord, de tokens en de kosten uit', async () => {
  ai.stelClient(nepAi({ antwoord: 'ja' }));
  const u = await ai.vraag({ systeem: 's', gebruiker: 'u', json: true, model: 'test/model' });
  assert.deepEqual(u.data, { antwoord: 'ja' });
  assert.equal(u.gebruik.in, 800);
  assert.equal(u.gebruik.uit, 250);
  assert.equal(u.gebruik.kosten, 0.0034);
  assert.equal(laatsteVraag.response_format.type, 'json_object');
  assert.equal(laatsteVraag.usage.include, true);
  assert.equal(laatsteVraag.model, 'test/model');
});

test('vraag: een fout antwoord wordt een Nederlandse melding', async () => {
  for (const [code, woord] of [[401, /sleutel/i], [402, /tegoed/i], [429, /vol/i], [500, /fout/i]]) {
    ai.stelClient(async () => ({ ok: false, status: code, text: async () => 'x' }));
    await assert.rejects(() => ai.vraag({ gebruiker: 'u' }), woord);
  }
  ai.stelClient(async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '' } }] }) }));
  await assert.rejects(() => ai.vraag({ gebruiker: 'u' }), /leeg/i);
});

/* --------------------------------------------------------------- plan */

const dodePersoon = {
  id: 1, voornamen: 'Jan', tussenvoegsels: '', achternaam: 'Werdens', geslacht: 'm',
  geboortedatum: '1832-05-04', geboorteplaats: 'Sneek', sterfdatum: '1890-04-12', sterfplaats: 'Sneek',
  beroep: 'timmerman',
};

test('plan: alleen bekende portalen, met een zelfgebouwde zoek-URL', async () => {
  hulp.GEOCACHE.clear();
  hulp.PLANCACHE.clear();
  hulp.stelNetwerk(async () => ({
    ok: true, status: 200,
    json: async () => ([{ name: 'Sneek', display_name: 'Sneek, Fryslân, Nederland',
      address: { town: 'Sneek', municipality: 'Súdwest-Fryslân', state: 'Fryslân', country: 'Nederland', country_code: 'nl' } }]),
  }));
  ai.stelClient(nepAi(PLAN_JSON));
  const u = await hulp.plan(dodePersoon);
  assert.equal(u.mag, true);
  const ids = u.bronnen.map((b) => b.id);
  assert.deepEqual(ids, ['openarchieven', 'familysearch'], 'een verzonnen portaal valt weg');
  assert.match(u.bronnen[0].url, /^https:\/\/www\.openarchieven\.nl\/search\.php\?q=/);
  assert.match(u.bronnen[1].url, /familysearch\.org\/search\/record\/results\?q\.surname=Werdens/);
  assert.equal(u.plaatsen.geboorte.land, 'Nederland');
  assert.equal(u.plan.gaten.length, 2);
  assert.equal(u.plan.varianten.length, 3);
});

test('plan: een levende persoon wordt niet opgezocht', async () => {
  const u = await hulp.plan({ id: 2, voornamen: 'Piet', achternaam: 'Werdens', geboortedatum: '1990-01-01' });
  assert.equal(u.mag, false);
  assert.match(u.reden, /nog leven|levende/i);
});

test('plan: zonder sleutel zegt de AI dat hij uit staat', async () => {
  const bewaard = ai.sleutel();
  ai.stelSleutel(() => '');
  ai.stelClient(null);
  hulp.PLANCACHE.clear();
  try {
    const u = await hulp.plan(dodePersoon);
    assert.equal(u.mag, false);
    assert.match(u.reden, /sleutel|ingesteld/i);
  } finally {
    ai.stelSleutel(() => bewaard);
  }
});

test('bouwBronnen: de zoekterm valt terug op de naam en URLs zijn gecodeerd', () => {
  const uit = hulp.bouwBronnen([{ portaal: 'delpher', waarom: 'kranten' }],
    { voornamen: 'Jan', achternaam: 'van der Werff' });
  assert.equal(uit.length, 1);
  assert.equal(uit[0].zoek, 'Jan van der Werff');
  assert.match(uit[0].url, /delpher\.nl\/nl\/kranten\/results\?query=Jan%20van%20der%20Werff/);
});

/* --------------------------------------------------------------- akte */

test('tekstVanHtml haalt scripts, stijlen en tags weg', () => {
  const t = hulp.tekstVanHtml('<style>x{}</style><p>Hallo <b>Jan</b></p><script>var a=1</script>&amp; meer');
  assert.equal(t.includes('var a'), false);
  assert.equal(t.includes('<'), false);
  assert.match(t, /Hallo Jan/);
  assert.match(t, /& meer/);
});

test('leesAkte: uitgelezen akte met citaat en een voorstel dat niets aanraakt', async () => {
  ai.stelClient(nepAi(AKTE_JSON));
  const u = await hulp.leesAkte({ tekst: 'Op heden den twaalfden april 1890 overleed Jan Werdens, timmerman, oud 58 jaar, geboren te Sneek. Aangevers: Hendrik Bakker, buurman.' }, dodePersoon);
  assert.equal(u.mag, true);
  assert.equal(u.akte.aktesoort, 'overlijdensakte');
  assert.equal(u.akte.past_bij_persoon, 'ja');
  assert.equal(u.akte.ouders.length, 2);
  assert.match(u.voorstel.bron.citaat, /twaalfden april 1890/);
  assert.deepEqual(u.voorstel.velden, {}, 'de sterfdatum stond al in de stamboom');
  assert.equal(u.voorstel.personen[0].rol, 'vader');
  assert.equal(u.voorstel.personen[1].rol, 'moeder');
});

test('leesAkte: te weinig tekst is geen akte', async () => {
  ai.stelClient(nepAi(AKTE_JSON));
  await assert.rejects(() => hulp.leesAkte({ tekst: 'kort' }, dodePersoon), /Te weinig tekst/);
});

test('leesAkte: een levende persoon wordt geweigerd', async () => {
  const u = await hulp.leesAkte({ tekst: 'x'.repeat(200) },
    { id: 9, voornamen: 'Piet', achternaam: 'Werdens', geboortedatum: '1990-01-01' });
  assert.equal(u.mag, false);
});

test('beoordeelVondsten: elk nummer krijgt een oordeel, onbekende nummers vallen weg', async () => {
  ai.stelClient(nepAi({
    oordelen: [
      { nr: 0, verdict: 'past', uitleg: 'zelfde plaats en jaar' },
      { nr: 9, verdict: 'past niet', uitleg: 'bestaat niet' },
    ],
  }));
  const u = await hulp.beoordeelVondsten(dodePersoon, [{ naam: 'Jan Werdens', datum: '1890', plaats: 'Sneek' }]);
  assert.equal(u.oordelen.length, 1);
  assert.equal(u.oordelen[0].verdict, 'past');
});

/* -------------------------------------------------------------- routes */

let basis = '';
let koekje = '';
let persoonId = null;
let levendId = null;

async function verzoek(pad, opties = {}) {
  const headers = { ...(opties.body ? { 'content-type': 'application/json' } : {}), ...(opties.headers || {}) };
  if (opties.geenKoekje !== true && koekje) headers.cookie = koekje;
  const antwoord = await fetch(basis + pad, { ...opties, headers, redirect: 'manual' });
  const tekst = await antwoord.text();
  let data = null;
  try { data = JSON.parse(tekst); } catch { data = tekst; }
  return { status: antwoord.status, data, headers: antwoord.headers };
}

before(async () => {
  await new Promise((los) => server.listen(0, '127.0.0.1', los));
  basis = `http://127.0.0.1:${server.address().port}`;
  const login = await verzoek('/api/login', {
    method: 'POST', geenKoekje: true,
    body: JSON.stringify({ wachtwoord: 'testwachtwoord123' }),
  });
  koekje = login.headers.get('set-cookie').split(';')[0];
  const a = await verzoek('/api/personen', {
    method: 'POST',
    body: JSON.stringify({ voornamen: 'Jan', achternaam: 'Werdens', geslacht: 'm',
      geboortedatum: '1832-05-04', geboorteplaats: 'Sneek', sterfdatum: '1890-04-12', sterfplaats: 'Sneek' }),
  });
  persoonId = a.data.persoon.id;
  const b = await verzoek('/api/personen', {
    method: 'POST', body: JSON.stringify({ voornamen: 'Piet', achternaam: 'Werdens', geboortedatum: '1990-01-01' }),
  });
  levendId = b.data.persoon.id;
  hulp.GEOCACHE.clear();
  hulp.PLANCACHE.clear();
  hulp.stelNetwerk(async () => ({
    ok: true, status: 200,
    json: async () => ([{ name: 'Sneek', address: { town: 'Sneek', country: 'Nederland', country_code: 'nl' } }]),
  }));
});

after(async () => {
  await new Promise((los) => server.close(los));
  fs.rmSync(WERKMAP, { recursive: true, force: true });
});

test('GET /api/ai toont de status zonder de sleutel zelf', async () => {
  const r = await verzoek('/api/ai');
  assert.equal(r.status, 200);
  assert.equal(r.data.aan, true);
  assert.equal(r.data.sleutel_uit_omgeving, true);
  assert.equal(JSON.stringify(r.data).includes('sk-or-test'), false, 'de sleutel lekt niet naar de client');
  assert.equal(r.data.model, 'google/gemini-3.8-flash');
});

test('PATCH /api/ai weigert een sleutel die geen OpenRouter-sleutel is', async () => {
  const r = await verzoek('/api/ai', { method: 'PATCH', body: JSON.stringify({ sleutel: 'geheim123' }) });
  assert.equal(r.status, 400);
});

test('het zoekplan komt met bronnen en wordt als verbruik geboekt', async () => {
  ai.stelClient(nepAi(PLAN_JSON));
  const voor = await verzoek('/api/ai');
  const r = await verzoek(`/api/ai/plan/${persoonId}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.mag, true);
  assert.deepEqual(r.data.bronnen.map((b) => b.id), ['openarchieven', 'familysearch']);
  const na = await verzoek('/api/ai');
  assert.equal(na.data.vandaag.oproepen, voor.data.vandaag.oproepen + 1);
  assert.ok(na.data.vandaag.kosten > 0, 'de kosten worden geboekt');
});

test('een levende persoon krijgt geen plan', async () => {
  const r = await verzoek(`/api/ai/plan/${levendId}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.mag, false);
});

test('zonder citaat neemt de app geen akte over', async () => {
  const r = await verzoek(`/api/ai/akte/${persoonId}/overnemen`, {
    method: 'POST', body: JSON.stringify({ akte: { aktesoort: 'overlijdensakte' } }),
  });
  assert.equal(r.status, 400);
});

test('een akte overnemen zet gebeurtenis, bron en ouders in de stamboom', async () => {
  const r = await verzoek(`/api/ai/akte/${persoonId}/overnemen`, {
    method: 'POST',
    body: JSON.stringify({ akte: AKTE_JSON, url: 'https://allefriezen.nl/akte/42', ouders: true }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.ouders.length, 2);
  const d = await verzoek(`/api/personen/${persoonId}`);
  const ouders = d.data.ouders.map((o) => o.persoon.naam);
  assert.deepEqual(ouders.sort(), ['Antje de Vries', 'Sjoerd Werdens'].sort());
  const bron = d.data.bronnen.find((b) => b.url === 'https://allefriezen.nl/akte/42');
  assert.ok(bron, 'de bron met de link is bewaard');
  assert.match(bron.citaat, /twaalfden april 1890/);
  assert.ok(d.data.gebeurtenissen.some((g) => g.soort === 'overlijden'));
});

test('de daglimiet stopt de AI en meldt het', async () => {
  ai.stelClient(nepAi(PLAN_JSON));
  const gezet = await verzoek('/api/ai', { method: 'PATCH', body: JSON.stringify({ daglimiet: 1 }) });
  assert.equal(gezet.status, 200);
  hulp.PLANCACHE.clear();
  const r = await verzoek(`/api/ai/plan/${persoonId}`);
  assert.equal(r.status, 429);
  assert.match(r.data.fout, /daglimiet/i);
  await verzoek('/api/ai', { method: 'PATCH', body: JSON.stringify({ daglimiet: 200 }) });
});

test('een kijker mag de AI-instellingen niet wijzigen', async () => {
  const gemaakt = await verzoek('/api/gebruikers', {
    method: 'POST',
    body: JSON.stringify({ naam: 'lezer', wachtwoord: 'lezerwachtwoord1', rol: 'kijker' }),
  });
  assert.ok([200, 201].includes(gemaakt.status), JSON.stringify(gemaakt.data));
  const login = await verzoek('/api/login', {
    method: 'POST', geenKoekje: true,
    body: JSON.stringify({ naam: 'lezer', wachtwoord: 'lezerwachtwoord1' }),
  });
  const eigen = login.headers.get('set-cookie').split(';')[0];
  const r = await verzoek('/api/ai', {
    method: 'PATCH', geenKoekje: true, headers: { cookie: eigen }, body: JSON.stringify({ daglimiet: 5 }),
  });
  assert.equal(r.status, 403);
  const plan = await verzoek(`/api/ai/plan/${persoonId}`, { geenKoekje: true, headers: { cookie: eigen } });
  assert.equal(plan.status, 200, 'lezen mag wel');
});

test('het logboek kent de AI-acties bij naam', async () => {
  const log = await verzoek('/api/logboek');
  const acties = log.data.regels.map((r) => r.actie);
  for (const a of ['ai-plan', 'ai-akte-overnemen', 'ai-ingesteld']) {
    assert.ok(acties.includes(a), `mist ${a}`);
  }
});