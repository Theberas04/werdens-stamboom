'use strict';
/*
 * Onderzoekshulp: de AI denkt mee als een archivaris.
 *
 * Twee soorten werk, en ze zijn bewust gescheiden:
 *
 *  1. Een *plan* — welke archieven en portalen je moet proberen, in welke taal je
 *     moet zoeken, welke schrijfwijzen er bestaan en waar de keten breekt. Hier
 *     verandert niets in de stamboom; het is een briefing.
 *  2. Een *akte lezen* — een pagina of citaat dat jij hebt gevonden wordt
 *     uitgepakt tot personen, ouders, getuigen, plaats en datum, met een citaat.
 *     Ook dat is een voorstel: overnemen doe je zelf, per stuk.
 *
 * De AI verzint nooit akten. Elke bewering uit een plan is een vermoeden en heet
 * hier ook zo; elke vondst uit een akte moet met een citaat uit de bron komen.
 *
 * De links bouwt deze module zelf uit een vaste portalenlijst (met geteste
 * zoek-URL's), zodat een verzonnen adres nooit in de app belandt.
 */
const ai = require('./ai');

const LEVENSDUUR = 110;

/* ------------------------------------------------------------- portalen */

const PORTALEN = [
  {
    id: 'openarchieven', naam: 'Open Archieven', gebied: 'Nederland',
    uitleg: 'Indexen van dertig Nederlandse archieven; de app doorzoekt deze bron ook zelf.',
    url: ({ q }) => `https://www.openarchieven.nl/search.php?q=${encodeURIComponent(q)}`,
  },
  {
    id: 'wiewaswie', naam: 'WieWasWie', gebied: 'Nederland',
    uitleg: 'De burgerlijke stand en DTBL van vrijwel alle Nederlandse archieven.',
    url: ({ q }) => `https://www.wiewaswie.nl/nl/zoeken/?q=${encodeURIComponent(q)}`,
  },
  {
    id: 'delpher', naam: 'Delpher', gebied: 'Nederland',
    uitleg: 'Kranten 1618–1995, familieadvertenties en rouwberichten.',
    url: ({ q }) => `https://www.delpher.nl/nl/kranten/results?query=${encodeURIComponent(q)}`,
  },
  {
    id: 'familysearch', naam: 'FamilySearch', gebied: 'Wereldwijd (gratis account)',
    uitleg: 'Grootste verzameling ter wereld: parochieregisters, volkstellingen, akten uit heel Europa en de VS.',
    url: ({ voor, achter }) => {
      const p = new URLSearchParams();
      if (achter) p.set('q.surname', achter);
      if (voor) p.set('q.givenName', voor);
      return `https://www.familysearch.org/search/record/results?${p.toString()}`;
    },
  },
  {
    id: 'matricula', naam: 'Matricula Online', gebied: 'Duitsland, Oostenrijk, Luxemburg',
    uitleg: 'Gedoopte en gescande kerkboeken per bisdom, vrij te lezen.',
    url: ({ q }) => `https://data.matricula-online.eu/en/bestande/?q=${encodeURIComponent(q)}`,
  },
  {
    id: 'digitalarkivet', naam: 'Digitalarkivet', gebied: 'Noorwegen',
    uitleg: 'Volkstellingen en kerkboeken van het Noorse Riksarkivet, gratis en volledig doorzoekbaar.',
    url: ({ q }) => `https://www.digitalarkivet.no/en/search/persons?query=${encodeURIComponent(q)}`,
  },
  {
    id: 'astia', naam: 'Astia', gebied: 'Finland',
    uitleg: 'Kerkboeken en overheidsakten van het Finse Nationaal Archief.',
    url: ({ q }) => `https://astia.narc.fi/uusiastia//?query=${encodeURIComponent(q)}`,
  },
  {
    id: 'geneanet', naam: 'Geneanet', gebied: 'Frankrijk en wereldwijd',
    uitleg: 'Groot particulier stamboomnetwerk; let op: gegevens van anderen, altijd verifiëren.',
    url: ({ voor, achter }) => {
      const p = new URLSearchParams({ go: '1' });
      if (achter) p.set('nom', achter);
      if (voor) p.set('prenom', voor);
      return `https://en.geneanet.org/fonds/individus/?${p.toString()}`;
    },
  },
  {
    id: 'archivesportaleurope', naam: 'Archives Portal Europe', gebied: 'Europa',
    uitleg: 'Overkoepelende index over de nationale archieven van tientallen Europese landen.',
    url: ({ q }) => `https://www.archivesportaleurope.net/search/-/search?query=${encodeURIComponent(q)}`,
  },
];

const portaal = (id) => PORTALEN.find((p) => p.id === id) || null;

function deelNaam(p) {
  const voor = String(p.voornamen || p.roepnaam || '').trim().split(/\s+/)[0] || '';
  const achter = String(p.achternaam || '').trim();
  return { voor, achter };
}

function volleNaam(p) {
  return [p.voornamen || p.roepnaam, p.tussenvoegsels, p.achternaam]
    .map((x) => String(x || '').trim()).filter(Boolean).join(' ');
}

function jaarVan(datum) {
  const m = String(datum || '').match(/(\d{4})/);
  return m ? Number(m[1]) : null;
}

function lijktLevend(p, nuJaar = new Date().getFullYear()) {
  if (p.sterfdatum) return false;
  const g = jaarVan(p.geboortedatum);
  if (!g) return true;
  return nuJaar - g < LEVENSDUUR;
}

/** Alleen wat de AI mag weten; geen adressen, geen foto's, geen levende details. */
function profiel(p, plaatsen = {}) {
  return {
    naam: volleNaam(p),
    voornamen: p.voornamen || p.roepnaam || '',
    tussenvoegsels: p.tussenvoegsels || '',
    achternaam: p.achternaam || '',
    geslacht: p.geslacht === 'm' ? 'man' : p.geslacht === 'v' ? 'vrouw' : 'onbekend',
    geboortedatum: p.geboortedatum || '',
    geboorteplaats: p.geboorteplaats || '',
    sterfdatum: p.sterfdatum || '',
    sterfplaats: p.sterfplaats || '',
    beroep: p.beroep || '',
    plaatsen,
  };
}

/* ------------------------------------------------------------ geocoding */

const GEOCACHE = new Map();
let laatsteGeo = 0;
let netwerk = null; // tests zetten hier een nep-fetch neer

/** Alleen voor tests: vervang de netwerklaag (Nominatim en pagina's ophalen). */
function stelNetwerk(fn) { netwerk = fn; }

/**
 * Waar ligt die plaats? Nominatim (OpenStreetMap) is open en zegt ons het land,
 * de gemeente en de streek — dat bepaalt welke archieven er bij horen.
 */
async function plaatsInfo(plaats, { fetchImpl = null } = {}) {
  const q = String(plaats || '').trim();
  if (!q) return null;
  if (GEOCACHE.has(q.toLowerCase())) return GEOCACHE.get(q.toLowerCase());
  const f = fetchImpl || netwerk || globalThis.fetch;
  const sinds = Date.now() - laatsteGeo;
  if (sinds < 1100) await new Promise((r) => setTimeout(r, 1100 - sinds));
  laatsteGeo = Date.now();
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&addressdetails=1&q=${encodeURIComponent(q)}`;
    const antwoord = await f(url, {
      headers: {
        'user-agent': 'WerdensStamboom/1.3 (persoonlijk familiearchief; +https://github.com/Theberas04/werdens-stamboom)',
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(12000),
    });
    if (!antwoord.ok) throw new Error(String(antwoord.status));
    const lijst = await antwoord.json();
    const eerste = Array.isArray(lijst) && lijst[0];
    if (!eerste) return null;
    const a = eerste.address || {};
    const info = {
      plaats: eerste.name || a.city || a.town || a.village || q,
      gemeente: a.municipality || a.city || a.town || a.village || '',
      regio: a.state || a.province || a.county || '',
      land: a.country || '',
      landcode: String(a.country_code || '').toUpperCase(),
      weergave: eerste.display_name || '',
    };
    GEOCACHE.set(q.toLowerCase(), info);
    return info;
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------- plan */

const SYSTEEM_PLAN = `Je bent een Nederlandse archivaris-onderzoeker die mensen helpt hun familiegeschiedenis
te reconstrueren. Je kent de archieven van Nederland, België, Duitsland, Frankrijk, Scandinavië, het VK en de VS,
en je weet dat na 1811 de Nederlandse burgerlijke stand de eerste bron is en vóór 1811 de kerkboeken (DTBL),
belastingkohieren en notariële akten.

Harde regels:
- Je verzint NOOIT akten, personen, data of archiefnummers. Je mag wel zeggen "waarschijnlijk", "vermogen".
- Je geeft alleen zoekopdrachten, geen conclusies die je niet kunt onderbouwen.
- Een vermoeden is een vermoeden; je zegt dat met zoveel woorden.
- Je schrijft in het Nederlands, in gewone taal, zonder jargon waar het niet nodig is.
- Je antwoordt met geldige JSON en niets anders.`;

function planVraag(p, info, varianten) {
  const plaatsen = {
    geboorte: info.geboorte,
    sterfte: info.sterfte,
  };
  return `Persoon in de stamboom:
${JSON.stringify(profiel(p, plaatsen), null, 2)}

Beschikbare portalen (kies hieruit, gebruik exact deze ids):
${PORTALEN.map((x) => `- ${x.id}: ${x.naam} (${x.gebied})`).join('\n')}

Geef een zoekplan als JSON met deze vorm:
{
  "samenvatting": "twee of drie zinnen: wie zoeken we, wat is de beste eerste stap",
  "varianten": ["schrijfwijzen van de naam die je in indexen kunt tegenkomen, max 6"],
  "taal": "in welke taal je in dit land zoekt en waarom",
  "verwachte_akte": "welk type akte je als eerste verwacht, met een globale periode",
  "gaten": ["wat ontbreekt er in de keten om verder te komen, max 4, concreet"],
  "bronnen": [
    {"portaal": "een id uit de lijst", "zoek": "de zoekopdracht die je daar zou intypen", "waarom": "één zin waarom juist daar"}
  ],
  "vervolgstappen": ["max 4 concrete stappen in gewone taal"],
  "kansen": "hoe groot de kans is dat dit iets oplevert, in één zin, eerlijk"
}

Regels voor "bronnen": kies 3 tot 6 portalen die echt passen bij dit land en deze periode. Zet de
Nederlandse portalen er alleen bij als de persoon aan Nederland raakt (${varianten.join(', ')}).
"zoek" is een korte, intypbare zoekterm — geen URL's, geen verzonnen aktenummers.`;
}

function bouwBronnen(lijst, p) {
  const { voor, achter } = deelNaam(p);
  const uit = [];
  const gezien = new Set();
  for (const b of Array.isArray(lijst) ? lijst : []) {
    const def = portaal(String(b && b.portaal || ''));
    if (!def || gezien.has(def.id)) continue;
    const zoek = String(b.zoek || '').trim().slice(0, 160)
      || [voor, achter].filter(Boolean).join(' ');
    gezien.add(def.id);
    uit.push({
      id: def.id, naam: def.naam, gebied: def.gebied, uitleg: def.uitleg,
      zoek, waarom: String(b.waarom || '').trim().slice(0, 300),
      url: def.url({ q: zoek, voor, achter }),
    });
  }
  // Minstens de bron die de app zelf al doorzoekt, anders is het plan loos.
  if (!uit.length) {
    const def = portaal('openarchieven');
    const zoek = [voor, achter].filter(Boolean).join(' ');
    uit.push({ id: def.id, naam: def.naam, gebied: def.gebied, uitleg: def.uitleg,
      zoek, waarom: 'De app doorzoekt deze index zelf.', url: def.url({ q: zoek, voor, achter }) });
  }
  return uit;
}

const PLANCACHE = new Map();
const PLAN_MS = 30 * 60 * 1000;

async function plan(p, { force = false, fetchImpl = null } = {}) {
  if (lijktLevend(p)) {
    return { mag: false, reden: 'Deze persoon kan nog leven; de app zoekt levende personen niet op internet op.' };
  }
  const sleutel = `${p.id}:${volleNaam(p)}:${p.geboortedatum}:${p.geboorteplaats}:${p.sterfplaats}`;
  const eerder = PLANCACHE.get(sleutel);
  if (!force && eerder && Date.now() - eerder.tijd < PLAN_MS) return { ...eerder.data, uit_cache: true };
  if (!ai.aan()) return { mag: false, reden: 'De AI is nog niet ingesteld. Zet een OpenRouter-sleutel in Beheer → AI.' };

  const info = { geboorte: await plaatsInfo(p.geboorteplaats, { fetchImpl }), sterfte: await plaatsInfo(p.sterfplaats, { fetchImpl }) };
  // Schrijfwijzen die we zelf al kennen, als startpunt voor het model.
  const eigen = [volleNaam(p), [deelNaam(p).voor, p.achternaam].filter(Boolean).join(' ')]
    .filter(Boolean);

  const { data, gebruik } = await ai.vraag({
    systeem: SYSTEEM_PLAN,
    gebruiker: planVraag(p, info, eigen),
    json: true,
    maxTokens: 3000,
    fetchImpl,
  });

  const antwoord = {
    mag: true,
    persoon: { id: p.id, naam: volleNaam(p) },
    plaatsen: { geboorte: info.geboorte, sterfte: info.sterfte },
    plan: {
      samenvatting: String(data.samenvatting || '').slice(0, 900),
      varianten: (Array.isArray(data.varianten) ? data.varianten : []).map((v) => String(v).slice(0, 80)).slice(0, 6),
      taal: String(data.taal || '').slice(0, 200),
      verwachte_akte: String(data.verwachte_akte || '').slice(0, 300),
      gaten: (Array.isArray(data.gaten) ? data.gaten : []).map((v) => String(v).slice(0, 300)).slice(0, 4),
      vervolgstappen: (Array.isArray(data.vervolgstappen) ? data.vervolgstappen : []).map((v) => String(v).slice(0, 300)).slice(0, 4),
      kansen: String(data.kansen || '').slice(0, 300),
    },
    bronnen: bouwBronnen(data.bronnen, p),
    gebruik,
    opmerking: 'Een plan is een vermoeden, geen bewijs. Controleer elke akte in de bron zelf.',
  };
  PLANCACHE.set(sleutel, { tijd: Date.now(), data: antwoord });
  return antwoord;
}

/* ------------------------------------------------------------ akte lezen */

const SYSTEEM_AKTE = `Je leest genealogische bronnen: burgerlijke stand, kerkboeken, bevolkingsregisters,
volkstellingen, krantenberichten en grafreesten, in het Nederlands, Duits, Frans, Engels, Deens, Noors of Zweeds.
Je taak is uitlezen, niet interpreteren: alleen wat er staat, met een citaat.

Harde regels:
- Elk gegeven dat je geeft, moet in de tekst staan. Staat het er niet, dan laat je het leeg.
- Verzin nooit namen, data, plaatsen of aktenummers. Geen gokwerk.
- Oude spelling laat je staan zoals in de bron; in "modern" zet je de gangbare spelling.
- Je antwoordt met geldige JSON en niets anders, in het Nederlands.`;

function akteVraag(tekst, p) {
  return `We zoeken naar: ${volleNaam(p)}${p.geboortedatum ? `, geboren ${p.geboortedatum}` : ''}${
    p.geboorteplaats ? ` te ${p.geboorteplaats}` : ''}.

Tekst uit de bron:
"""
${tekst.slice(0, 14000)}
"""

Lees dit uit en geef JSON:
{
  "aktesoort": "bijv. overlijdensakte, doopakte, huwelijksakte, krantenbericht, onbekend",
  "datum": "JJJJ-MM-DD of JJJJ-MM of JJJJ, leeg als het er niet staat",
  "plaats": "plaats van de gebeurtenis",
  "archief": "archief of instantie zoals genoemd in de bron",
  "aktenummer": "alleen als het er letterlijk staat",
  "personen": [{"naam": "zoals in de bron", "modern": "gangbare spelling", "rol": "overledene/bruidegom/etc", "leeftijd": "", "beroep": ""}],
  "ouders": [{"naam": "", "rol": "vader of moeder", "beroep": ""}],
  "getuigen": [{"naam": "", "rol": "", "betrekking": ""}],
  "bijzonderheden": "één of twee zinnen die er echt staan (erfenis, eerder huwelijk, woonplaats)",
  "citaat": "letterlijke zin of twee uit de tekst die het belangrijkste gegeven dragen",
  "past_bij_persoon": "ja/nee/onzeker",
  "waarom": "één zin: waarom dit bij deze persoon past of niet",
  "zekerheid": "hoog/midden/laag"
}`;
}

/** HTML → leesbare tekst, zonder scripts, stijlen en menu's. */
function tekstVanHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

async function haalTekst(url, { fetchImpl = null } = {}) {
  let u;
  try { u = new URL(String(url)); } catch { throw new Error('Dat is geen geldig webadres.'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('Alleen http- en https-adressen.');
  const f = fetchImpl || netwerk || globalThis.fetch;
  const antwoord = await f(u.toString(), {
    headers: {
      'user-agent': 'WerdensStamboom/1.3 (persoonlijk familiearchief; +https://github.com/Theberas04/werdens-stamboom)',
      accept: 'text/html,application/xhtml+xml,text/plain',
      'accept-language': 'nl,en;q=0.8',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(20000),
  });
  if (!antwoord.ok) throw new Error(`De pagina antwoordde ${antwoord.status}. Open hem zelf in de browser en plak de tekst.`);
  const type = String(antwoord.headers.get('content-type') || '');
  if (!/text\/|json|xml/.test(type)) throw new Error('Dit is geen leesbare pagina (geen tekst). Open hem zelf en plak de tekst.');
  const ruw = (await antwoord.text()).slice(0, 400000);
  return tekstVanHtml(ruw);
}

/**
 * Lees een akte: van een URL of van geplakte tekst. Geeft het uitgelezen record
 * terug plus een voorstel dat de gebruiker per stuk kan overnemen.
 */
async function leesAkte({ url = '', tekst = '' }, p, { fetchImpl = null } = {}) {
  if (!ai.aan()) return { mag: false, reden: 'De AI is nog niet ingesteld. Zet een OpenRouter-sleutel in Beheer → AI.' };
  if (p && lijktLevend(p)) {
    return { mag: false, reden: 'Deze persoon kan nog leven; de AI krijgt geen akten van levende personen te lezen.' };
  }
  let inhoud = String(tekst || '').trim();
  let herkomst = 'geplakt';
  if (!inhoud && url) {
    inhoud = await haalTekst(url, { fetchImpl });
    herkomst = 'opgehaald';
  }
  if (inhoud.length < 60) throw new Error('Te weinig tekst om te lezen. Plak de akte of de samenvatting zelf.');

  const { data, gebruik } = await ai.vraag({
    systeem: SYSTEEM_AKTE,
    gebruiker: akteVraag(inhoud, p),
    json: true,
    maxTokens: 3500,
    fetchImpl,
  });

  const schoon = (v, n = 200) => String(v == null ? '' : v).replace(/\u0000/g, '').trim().slice(0, n);
  const personen = (Array.isArray(data.personen) ? data.personen : []).slice(0, 12).map((x) => ({
    naam: schoon(x && x.naam), modern: schoon(x && x.modern),
    rol: schoon(x && x.rol, 60), leeftijd: schoon(x && x.leeftijd, 20), beroep: schoon(x && x.beroep, 80),
  })).filter((x) => x.naam);
  const ouders = (Array.isArray(data.ouders) ? data.ouders : []).slice(0, 4).map((x) => ({
    naam: schoon(x && x.naam), rol: schoon(x && x.rol, 20), beroep: schoon(x && x.beroep, 80),
  })).filter((x) => x.naam);
  const getuigen = (Array.isArray(data.getuigen) ? data.getuigen : []).slice(0, 8).map((x) => ({
    naam: schoon(x && x.naam), rol: schoon(x && x.rol, 40), betrekking: schoon(x && x.betrekking, 80),
  })).filter((x) => x.naam);

  const akte = {
    aktesoort: schoon(data.aktesoort, 80) || 'onbekend',
    datum: schoon(data.datum, 20),
    plaats: schoon(data.plaats, 120),
    archief: schoon(data.archief, 160),
    aktenummer: schoon(data.aktenummer, 60),
    personen, ouders, getuigen,
    bijzonderheden: schoon(data.bijzonderheden, 600),
    citaat: schoon(data.citaat, 900),
    past_bij_persoon: ['ja', 'nee', 'onzeker'].includes(String(data.past_bij_persoon || '').toLowerCase())
      ? String(data.past_bij_persoon).toLowerCase() : 'onzeker',
    waarom: schoon(data.waarom, 400),
    zekerheid: ['hoog', 'midden', 'laag'].includes(String(data.zekerheid || '').toLowerCase())
      ? String(data.zekerheid).toLowerCase() : 'laag',
  };

  return {
    mag: true,
    herkomst,
    bron: { url: schoon(url, 500), lengte: inhoud.length },
    akte,
    voorstel: bouwAkteVoorstel(akte, p),
    gebruik,
    opmerking: 'Dit is een voorstel. Vergelijk het citaat met de akte zelf voordat je iets overneemt.',
  };
}

const SOORTEN = {
  overlijdensakte: 'overlijden', sterfakte: 'overlijden', begraafakte: 'begraven',
  doopakte: 'doop', geboorteakte: 'geboorte', huwelijksakte: 'huwelijk',
};

/** Wat de app zou toevoegen als je dit overneemt — nog niets aangeraakt. */
function bouwAkteVoorstel(akte, p) {
  const soort = SOORTEN[String(akte.aktesoort || '').toLowerCase()] || 'anders';
  const velden = {};
  if (soort === 'geboorte' || soort === 'doop') {
    if (!p.geboortedatum && akte.datum) velden.geboortedatum = akte.datum;
    if (!p.geboorteplaats && akte.plaats) velden.geboorteplaats = akte.plaats;
  }
  if (soort === 'overlijden' || soort === 'begraven') {
    if (!p.sterfdatum && akte.datum) velden.sterfdatum = akte.datum;
    if (!p.sterfplaats && akte.plaats) velden.sterfplaats = akte.plaats;
  }
  if (!p.beroep && akte.personen[0] && akte.personen[0].beroep) velden.beroep = akte.personen[0].beroep;
  return {
    gebeurtenis: {
      soort, datum: akte.datum, plaats: akte.plaats,
      omschrijving: [akte.aktesoort, akte.archief, akte.aktenummer ? `akte ${akte.aktenummer}` : '']
        .filter(Boolean).join(' · '),
    },
    velden,
    bron: {
      titel: `${akte.aktesoort}${akte.archief ? ' — ' + akte.archief : ''}`.slice(0, 200),
      soort: 'archief',
      auteur: akte.archief || 'Onbekend archief',
      jaar: (akte.datum || '').slice(0, 4),
      url: '',
      bewaarplaats: akte.archief,
      citaat: akte.citaat,
    },
    personen: akte.ouders.map((o) => ({
      naam: o.naam, rol: /moeder|vrouw/i.test(o.rol) ? 'moeder' : 'vader', beroep: o.beroep,
    })),
  };
}

/* -------------------------------------------------- vondsten beoordelen */

const SYSTEEM_OORDEEL = `Je beoordeelt of een archiefvondst bij een persoon uit een stamboom hoort.
Je bent streng en eerlijk: bij twijfel zeg je dat het niet past, en je noemt altijd het sterkste
tegenargument. Je schrijft in het Nederlands en antwoordt met geldige JSON en niets anders.`;

async function beoordeelVondsten(p, vondsten, { fetchImpl = null } = {}) {
  const lijst = (Array.isArray(vondsten) ? vondsten : []).slice(0, 8);
  if (!lijst.length) return { mag: true, oordelen: [], gebruik: null };
  if (!ai.aan()) return { mag: false, reden: 'De AI is nog niet ingesteld. Zet een OpenRouter-sleutel in Beheer → AI.' };

  const kort = lijst.map((v, i) => ({
    nr: i,
    naam: v.naam, rol: v.rol, gebeurtenis: v.eventtype, datum: v.datum, plaats: v.plaats, archief: v.archief,
  }));
  const { data, gebruik } = await ai.vraag({
    systeem: SYSTEEM_OORDEEL,
    gebruiker: `Persoon: ${JSON.stringify(profiel(p))}\n\nVondsten:\n${JSON.stringify(kort, null, 2)}\n\n
Geef JSON: {"oordelen": [{"nr": 0, "verdict": "past/goed mogelijk/past niet", "uitleg": "max 25 woorden, met het sterkste argument"}]}
Voor elk nummer precies één oordeel, in dezelfde volgorde.`,
    json: true,
    maxTokens: 1200,
    fetchImpl,
  });
  const oordelen = (Array.isArray(data.oordelen) ? data.oordelen : [])
    .filter((o) => o && Number.isInteger(Number(o.nr)))
    .map((o) => ({
      nr: Number(o.nr),
      verdict: String(o.verdict || '').slice(0, 40),
      uitleg: String(o.uitleg || '').slice(0, 300),
    }))
    .filter((o) => o.nr >= 0 && o.nr < lijst.length);
  return { mag: true, oordelen, gebruik };
}

module.exports = {
  PORTALEN, portaal, plan, leesAkte, beoordeelVondsten, plaatsInfo, bouwBronnen,
  bouwAkteVoorstel, tekstVanHtml, haalTekst, lijktLevend, jaarVan, volleNaam, profiel,
  PLANCACHE, GEOCACHE, SYSTEEM_PLAN, SYSTEEM_AKTE, stelNetwerk,
};