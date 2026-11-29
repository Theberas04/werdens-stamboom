'use strict';
/*
 * Onderzoeksassistent: zoekt zelf in open archieven en legt per persoon een
 * voorstel klaar. De app zoekt, de mens beslist — daarom komt er nooit iets
 * ongevraagd in de stamboom: elke vondst is een voorstel met bron, citaat en
 * link, en wordt pas van jou als je hem overneemt.
 *
 * Bron: Open Archieven (api.openarch.nl) — indexen van dertig Nederlandse
 * archieven, vrij te doorzoeken en te citeren. We bewaren het citaat en de
 * link, niet de akte zelf.
 */
const BASIS = 'https://api.openarch.nl/1.0/records/search.json';
const BRON = {
  naam: 'Open Archieven',
  huis: 'https://www.openarchieven.nl',
  licentie: 'Indexen van aangesloten archieven — citeren met bron, akte zelf niet kopiëren.',
  prioriteit: 2,
};

const LEVENSDUUR = 110;
let laatsteVerzoek = 0;
let zoeker = null; // tests zetten hier een nep-fetch neer

/** Alleen voor tests: vervang de netwerklaag. */
function stelZoeker(fn) { zoeker = fn; }

/* --------------------------------------------------------------- tekst */

function plat(tekst) {
  return String(tekst || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function volleNaam(p) {
  return [p.voornamen || p.roepnaam, p.tussenvoegsels, p.achternaam]
    .map((x) => String(x || '').trim()).filter(Boolean).join(' ');
}

/** Schrijfwijzen die je in indexen tegenkomt: met en zonder tussenvoegsel, ij/y, -sen/-s. */
function varianten(p) {
  const voornaam = String(p.voornamen || p.roepnaam || '').trim().split(/\s+/)[0] || '';
  const tussen = String(p.tussenvoegsels || '').trim();
  const achternaam = String(p.achternaam || '').trim();
  if (!achternaam) return [];
  const uit = [];
  const heel = volleNaam(p);
  if (heel) uit.push(heel);
  uit.push([voornaam, achternaam].filter(Boolean).join(' '));
  if (tussen) uit.push(`${achternaam} ${voornaam}`.trim());
  const metIJ = `${voornaam} ${achternaam}`.replace(/ij/g, 'y').replace(/IJ/g, 'Y');
  if (metIJ !== `${voornaam} ${achternaam}`) uit.push(metIJ);
  return [...new Set(uit.filter(Boolean))].slice(0, 3);
}

function jaarVan(datum) {
  const m = String(datum || '').match(/(\d{4})/);
  return m ? Number(m[1]) : null;
}

function datumVan(eventdate) {
  if (!eventdate || !eventdate.year) return '';
  const d = Number(eventdate.day) || 0;
  const m = Number(eventdate.month) || 0;
  const j = Number(eventdate.year);
  const twee = (n) => String(n).padStart(2, '0');
  if (d && m) return `${j}-${twee(m)}-${twee(d)}`;
  if (m) return `${j}-${twee(m)}`;
  return String(j);
}

/** Iemand die nog kan leven zoeken we niet op: dat is zijn of haar gegevens niet. */
function lijktLevend(p, nuJaar = new Date().getFullYear()) {
  if (p.sterfdatum) return false;
  const g = jaarVan(p.geboortedatum);
  if (!g) return true;
  return nuJaar - g < LEVENSDUUR;
}

/* -------------------------------------------------------------- scoren */

const SOORT_BIJ_EVENT = {
  Geboorte: 'geboorte',
  Overlijden: 'overlijden',
  Huwelijk: 'huwelijk',
  Doop: 'doop',
  Begraven: 'begraven',
};

function beoordeel(vondst, p) {
  const redenen = [];
  let score = 0;

  // 1. De naam: alle delen terugvinden is het sterkste signaal dat er is.
  const naam = plat(vondst.personname);
  const delen = plat(volleNaam(p)).split(' ').filter((t) => t.length > 2);
  const raak = delen.filter((d) => naam.includes(d)).length;
  if (delen.length && raak === delen.length) { score += 40; redenen.push('naam klopt helemaal'); }
  else if (raak) { score += Math.round((raak / delen.length) * 30); redenen.push(`naam klopt deels (${raak} van ${delen.length} delen)`); }
  else redenen.push('naam wijkt af');

  // 2. Het jaartal, maar alleen het jaartal dat bij déze gebeurtenis hoort.
  //    Een overlijden vergelijken met een geboortejaar levert onzin op: dan
  //    lijkt elke naamgenoot uit dezelfde eeuw te kloppen.
  const soort = SOORT_BIJ_EVENT[vondst.eventtype] || '';
  const jaar = jaarVan(datumVan(vondst.eventdate));
  const overlijden = soort === 'overlijden' || soort === 'begraven';
  const geboorte = soort === 'geboorte' || soort === 'doop';
  const verwachtJaar = overlijden ? jaarVan(p.sterfdatum) : geboorte ? jaarVan(p.geboortedatum) : null;
  if (jaar && verwachtJaar) {
    const verschil = Math.abs(verwachtJaar - jaar);
    if (verschil <= 2) { score += 30; redenen.push(`jaartal past (${jaar})`); }
    else if (verschil <= 5) { score += 15; redenen.push(`jaartal wijkt ${verschil} jaar af`); }
    else redenen.push(`jaartal wijkt ${verschil} jaar af`);
  } else if (jaar) {
    redenen.push(`jaartal ${jaar}, geen ${overlijden ? 'sterfdatum' : geboorte ? 'geboortedatum' : 'datum'} om mee te vergelijken`);
  }

  // 3. De plaats, ook weer de plaats die bij de gebeurtenis hoort.
  const eigenPlaats = overlijden ? p.sterfplaats : geboorte ? p.geboorteplaats : '';
  const anderePlaats = overlijden ? p.geboorteplaats : geboorte ? p.sterfplaats : '';
  const vondstPlaatsen = (vondst.eventplace || []).map(plat);
  const past = (plek) => Boolean(plek) && vondstPlaatsen.some((x) => x.includes(plat(plek)) || plat(plek).includes(x));
  if (past(eigenPlaats)) { score += 25; redenen.push('plaats klopt'); }
  else if (past(anderePlaats)) { score += 10; redenen.push('plaats van de andere gebeurtenis'); }
  else if (vondstPlaatsen.length) redenen.push(`plaats is ${vondstPlaatsen.join(', ')}`);

  // 4. Past de rol in het stuk bij de gebeurtenis?
  const rol = plat(vondst.relationtype);
  const rolPast = (overlijden && /overledene|overledene/.test(rol))
    || (geboorte && /kind|geborene|gedoopte/.test(rol))
    || (soort === 'huwelijk' && /bruidegom|bruid|partner/.test(rol));
  if (rolPast) { score += 5; redenen.push(`rol past (${vondst.relationtype})`); }

  score = Math.min(100, score);
  const label = score >= 75 ? 'sterk' : score >= 50 ? 'mogelijk' : 'zwak';
  return { score, label, redenen };
}

/* -------------------------------------------------------------- zoeken */

function wacht(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Niet harder dan één verzoek per 1,5 seconde, met een eerlijke User-Agent. */
async function netjes(url, fetchImpl) {
  const sinds = Date.now() - laatsteVerzoek;
  if (sinds < 1500) await wacht(1500 - sinds);
  laatsteVerzoek = Date.now();
  const antwoord = await fetchImpl(url, {
    headers: {
      'user-agent': 'WerdensStamboom/1.0 (persoonlijk familiearchief; +https://github.com/Theberas04/werdens-stamboom)',
      accept: 'application/json',
    },
    signal: AbortSignal.timeout(12000),
  });
  if (!antwoord.ok) throw new Error(`Bron antwoordde ${antwoord.status}`);
  return antwoord.json();
}

const cache = new Map();
const CACHE_MS = 10 * 60 * 1000;

async function zoek(p, { force = false, fetchImpl = null } = {}) {
  if (lijktLevend(p)) {
    return {
      mag: false,
      reden: 'Deze persoon kan nog leven; de app zoekt levende personen niet op internet op.',
      bron: BRON.naam,
      vondsten: [],
    };
  }
  const sleutel = `${p.id}:${volleNaam(p)}:${p.geboortedatum}:${p.geboorteplaats}`;
  const eerder = cache.get(sleutel);
  if (!force && eerder && Date.now() - eerder.tijd < CACHE_MS) return { ...eerder.data, uit_cache: true };

  const f = fetchImpl || zoeker || globalThis.fetch;
  const namen = varianten(p);
  const plaats = p.geboorteplaats || p.sterfplaats || '';
  const resultaten = [];
  let pogingen = 0;

  for (const naam of namen.slice(0, 2)) {
    const params = new URLSearchParams({ name: naam, number_show: '10', lang: 'nl' });
    if (plaats) params.set('place', plaats);
    try {
      pogingen += 1;
      const data = await netjes(`${BASIS}?${params}`, f);
      const docs = (data && data.response && data.response.docs) || [];
      resultaten.push(...docs);
      if (resultaten.length >= 5) break;
    } catch (e) {
      if (pogingen === 1 && plaats) {
        // Plaats kan te streng zijn; één keer zonder plaats proberen.
        try {
          pogingen += 1;
          const data = await netjes(`${BASIS}?${new URLSearchParams({ name: naam, number_show: '10', lang: 'nl' })}`, f);
          resultaten.push(...((data && data.response && data.response.docs) || []));
        } catch { /* bron onbereikbaar; hieronder gemeld */ }
      }
    }
  }

  if (!resultaten.length && !pogingen) {
    return { mag: true, bron: BRON.naam, vondsten: [], opmerking: 'De bron was niet bereikbaar.' };
  }

  const gezien = new Set();
  const vondsten = [];
  for (const doc of resultaten) {
    if (!doc || !doc.identifier) continue;
    // Dezelfde akte komt soms twee keer binnen (persoon én inschrijving):
    // dedupliceren op de inhoud, niet alleen op het nummer.
    const dedupe = [
      plat(doc.personname), doc.eventtype, datumVan(doc.eventdate), (doc.eventplace || []).join(','),
    ].join('|');
    if (gezien.has(doc.identifier) || gezien.has(dedupe)) continue;
    gezien.add(doc.identifier);
    gezien.add(dedupe);
    const oordeel = beoordeel(doc, p);
    vondsten.push({
      identifier: doc.identifier,
      pid: doc.pid,
      naam: doc.personname,
      rol: doc.relationtype,
      soort: SOORT_BIJ_EVENT[doc.eventtype] || String(doc.eventtype || '').toLowerCase(),
      eventtype: doc.eventtype,
      datum: datumVan(doc.eventdate),
      plaats: (doc.eventplace || []).join(', '),
      archief: doc.archive || doc.archive_org || '',
      brontype: doc.sourcetype || '',
      url: doc.url || '',
      ...oordeel,
    });
  }
  vondsten.sort((a, b) => b.score - a.score || String(a.datum).localeCompare(String(b.datum)));
  const bewaard = vondsten.slice(0, 8);

  const antwoord = {
    mag: true,
    bron: BRON.naam,
    licentie: BRON.licentie,
    profiel: {
      naam: volleNaam(p),
      varianten: namen,
      plaats,
      periode: [jaarVan(p.geboortedatum), jaarVan(p.sterfdatum)].filter(Boolean),
      gezocht: pogingen,
    },
    vondsten: bewaard,
    totaal_gevonden: vondsten.length,
    opmerking: bewaard.length
      ? 'Voorstellen zijn nooit automatisch overgenomen: kies zelf wat klopt.'
      : 'Niets gevonden in deze bron. Probeer het later opnieuw of zoek met de hand.',
  };
  cache.set(sleutel, { tijd: Date.now(), data: antwoord });
  return antwoord;
}

/* ------------------------------------------------------------- overnemen */

/**
 * Zet een vondst om in wat de app nodig heeft: een gebeurtenis, eventueel een
 * eigen veld (als dat leeg is), en een bron met citaat en link.
 */
function bouwVoorstel(vondst, p) {
  const soort = vondst.soort || 'anders';
  const datum = vondst.datum || '';
  const plaats = vondst.plaats || '';
  const omschrijving = [
    vondst.eventtype ? `${vondst.eventtype}` : '',
    vondst.rol && vondst.rol !== vondst.eventtype ? `als ${vondst.rol.toLowerCase()}` : '',
    vondst.archief ? `— ${vondst.archief}` : '',
  ].filter(Boolean).join(' ').trim();

  const velden = {};
  if (soort === 'geboorte') {
    if (!p.geboortedatum && datum) velden.geboortedatum = datum;
    if (!p.geboorteplaats && plaats) velden.geboorteplaats = plaats;
  }
  if (soort === 'overlijden') {
    if (!p.sterfdatum && datum) velden.sterfdatum = datum;
    if (!p.sterfplaats && plaats) velden.sterfplaats = plaats;
  }

  const citaat = [
    `${vondst.naam} (${vondst.rol || '—'})`,
    vondst.eventtype,
    datum,
    plaats,
    vondst.archief,
    vondst.brontype,
  ].filter(Boolean).join(' · ');

  return {
    gebeurtenis: { soort, datum, plaats, omschrijving },
    velden,
    bron: {
      titel: `${vondst.brontype || vondst.eventtype || 'Archiefstuk'} — ${vondst.naam || ''}`.trim(),
      soort: 'archief',
      auteur: vondst.archief || 'Open Archieven',
      jaar: jaarVan(datum) ? String(jaarVan(datum)) : '',
      url: vondst.url || '',
      bewaarplaats: vondst.archief || '',
      citaat,
    },
  };
}

module.exports = { zoek, beoordeel, bouwVoorstel, varianten, lijktLevend, datumVan, plat, BRON, stelZoeker, cache };