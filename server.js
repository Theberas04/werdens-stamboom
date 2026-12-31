'use strict';
/*
 * Werdens Stamboom — zelf-gehoste genealogie-app.
 * Eén Node-proces, `node:sqlite`, geen npm-afhankelijkheden, geen Docker.
 * Lezen kan (standaard) alleen na inloggen; alles wat toevoegt of verandert
 * zit achter het beheerdersaccount.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const drukwerk = require('./lib/drukwerk');
const onderzoek = require('./lib/onderzoek');
const onderzoekshulp = require('./lib/onderzoekshulp');
const ai = require('./lib/ai');
const update = require('./lib/update');

const MAP = __dirname;
const DATA = process.env.DATA_DIR || path.join(MAP, 'data');
const MEDIA = path.join(DATA, 'media');
const DB_PATH = process.env.DB_PATH || path.join(DATA, 'stamboom.db');
const POORT = Number(process.env.POORT || 8099);
const BIND = process.env.BIND || '0.0.0.0';
const OPENBAAR = String(process.env.OPENBAAR || '0') === '1';
const VERSIE = JSON.parse(fs.readFileSync(path.join(MAP, 'package.json'), 'utf8')).version;

fs.mkdirSync(MEDIA, { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS personen (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  voornamen TEXT NOT NULL DEFAULT '',
  roepnaam TEXT NOT NULL DEFAULT '',
  tussenvoegsels TEXT NOT NULL DEFAULT '',
  achternaam TEXT NOT NULL DEFAULT '',
  geslacht TEXT NOT NULL DEFAULT '',
  geboortedatum TEXT NOT NULL DEFAULT '',
  geboorteplaats TEXT NOT NULL DEFAULT '',
  sterfdatum TEXT NOT NULL DEFAULT '',
  sterfplaats TEXT NOT NULL DEFAULT '',
  beroep TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  foto TEXT NOT NULL DEFAULT '',
  aangemaakt TEXT NOT NULL DEFAULT '',
  gewijzigd TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS relaties (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  soort TEXT NOT NULL,                 -- 'ouder' | 'partner'
  persoon_a INTEGER NOT NULL,          -- bij 'ouder': het kind
  persoon_b INTEGER NOT NULL,          -- bij 'ouder': de ouder
  rol TEXT NOT NULL DEFAULT '',        -- 'vader' | 'moeder' | '' bij partner
  datum TEXT NOT NULL DEFAULT '',
  plaats TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',     -- huwelijk | partnerschap | gescheiden | ...
  notitie TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS gebeurtenissen (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  persoon_id INTEGER NOT NULL,
  soort TEXT NOT NULL DEFAULT 'anders',
  datum TEXT NOT NULL DEFAULT '',
  plaats TEXT NOT NULL DEFAULT '',
  omschrijving TEXT NOT NULL DEFAULT '',
  bron_id INTEGER
);
CREATE TABLE IF NOT EXISTS bronnen (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  titel TEXT NOT NULL DEFAULT '',
  soort TEXT NOT NULL DEFAULT '',
  auteur TEXT NOT NULL DEFAULT '',
  jaar TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  bewaarplaats TEXT NOT NULL DEFAULT '',
  citaat TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS fotos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  persoon_id INTEGER NOT NULL,
  bestand TEXT NOT NULL,
  bijschrift TEXT NOT NULL DEFAULT '',
  jaar TEXT NOT NULL DEFAULT '',
  volgorde INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sessies (
  token TEXT PRIMARY KEY,
  gebruiker TEXT NOT NULL DEFAULT 'beheerder',
  gebruiker_id INTEGER,
  verloopt INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS instellingen (
  sleutel TEXT PRIMARY KEY,
  waarde TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS ai_gebruik (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tijd TEXT NOT NULL DEFAULT '',
  gebruiker TEXT NOT NULL DEFAULT '',
  actie TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_uit INTEGER NOT NULL DEFAULT 0,
  kosten REAL NOT NULL DEFAULT 0,
  persoon_id INTEGER
);
CREATE TABLE IF NOT EXISTS ai_vondsten (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tijd TEXT NOT NULL DEFAULT '',
  persoon_id INTEGER,
  soort TEXT NOT NULL DEFAULT '',          -- plan | akte | oordeel
  titel TEXT NOT NULL DEFAULT '',
  samenvatting TEXT NOT NULL DEFAULT '',
  bron_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'nieuw',    -- nieuw | bekeken | overgenomen | genegeerd
  gebruiker TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ix_ai_vondsten_persoon ON ai_vondsten(persoon_id, soort, tijd);
CREATE TABLE IF NOT EXISTS gebruikers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  naam TEXT NOT NULL,
  wachtwoord_hash TEXT NOT NULL,
  rol TEXT NOT NULL DEFAULT 'kijker',        -- beheerder | bijdrager | kijker
  aangemaakt TEXT NOT NULL DEFAULT '',
  laatste_login TEXT NOT NULL DEFAULT '',
  actief INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_gebruiker_naam ON gebruikers(naam COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS logboek (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tijd TEXT NOT NULL DEFAULT '',
  gebruiker TEXT NOT NULL DEFAULT '',
  rol TEXT NOT NULL DEFAULT '',
  actie TEXT NOT NULL DEFAULT '',
  doel TEXT NOT NULL DEFAULT '',
  details TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ix_log_tijd ON logboek(tijd);
CREATE TABLE IF NOT EXISTS foto_personen (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  foto_id INTEGER NOT NULL,
  persoon_id INTEGER NOT NULL,
  x REAL NOT NULL DEFAULT 0.5,
  y REAL NOT NULL DEFAULT 0.5,
  UNIQUE(foto_id, persoon_id)
);
CREATE INDEX IF NOT EXISTS ix_rel_a ON relaties(persoon_a, soort);
CREATE INDEX IF NOT EXISTS ix_rel_b ON relaties(persoon_b, soort);
CREATE INDEX IF NOT EXISTS ix_gebeurte ON gebeurtenissen(persoon_id);
CREATE INDEX IF NOT EXISTS ix_fotos ON fotos(persoon_id);
`);

// Installaties van vóór de gebruikerslijst missen deze kolom nog.
try { db.exec('ALTER TABLE sessies ADD COLUMN gebruiker_id INTEGER'); } catch { /* kolom bestaat al */ }

/* ---------------------------------------------------------------- hulpjes */

const nu = () => new Date().toISOString();
const sleutel = (k, std = '') => {
  const r = db.prepare('SELECT waarde FROM instellingen WHERE sleutel = ?').get(k);
  return r ? r.waarde : std;
};
const zetSleutel = (k, v) =>
  db.prepare('INSERT INTO instellingen (sleutel, waarde) VALUES (?, ?) ON CONFLICT(sleutel) DO UPDATE SET waarde = excluded.waarde').run(k, String(v));

/* Privé-regel voor levenden. Standaard aan; met de schakelaar uit te zetten.
 * `priveActief` wordt per verzoek gezet: alleen gasten en kijkers krijgen de
 * afgeschermde weergave, want een bijdrager of beheerder moet de gegevens
 * kunnen zien en bewerken. Zo blijft de familie-app bruikbaar én beschermd. */
const priveLevenden = () => String(sleutel('prive_levenden', '1')) !== '0';
let priveActief = false;

/* ------------------------------------------------------------------- AI */

// De sleutel komt uit de omgeving of uit Beheer → AI. Nooit uit de browser
// terug naar buiten: de client ziet alleen óf er een sleutel staat.
ai.stelSleutel(() => process.env.OPENROUTER_API_KEY || sleutel('ai_sleutel'));

const aiModel = () => sleutel('ai_model', ai.MODELLEN.standaard);
const aiLimiet = () => Math.max(1, Math.min(2000, Number(sleutel('ai_daglimiet', '200')) || 200));
ai.stelModel(() => aiModel());

function aiVandaag() {
  const dag = new Date().toISOString().slice(0, 10);
  const r = db.prepare(`SELECT COUNT(*) AS oproepen, COALESCE(SUM(tokens_in),0) AS tokens_in,
    COALESCE(SUM(tokens_uit),0) AS tokens_uit, COALESCE(SUM(kosten),0) AS kosten
    FROM ai_gebruik WHERE substr(tijd,1,10) = ?`).get(dag);
  return { oproepen: r.oproepen, tokens_in: r.tokens_in, tokens_uit: r.tokens_uit,
    kosten: Math.round(r.kosten * 10000) / 10000 };
}

function aiTotaal() {
  const r = db.prepare(`SELECT COUNT(*) AS oproepen, COALESCE(SUM(kosten),0) AS kosten FROM ai_gebruik`).get();
  return { oproepen: r.oproepen, kosten: Math.round(r.kosten * 10000) / 10000 };
}

function noteerAi(s, actie, gebruik, persoonId = null) {
  const g = gebruik || {};
  db.prepare(`INSERT INTO ai_gebruik (tijd, gebruiker, actie, model, tokens_in, tokens_uit, kosten, persoon_id)
    VALUES (?,?,?,?,?,?,?,?)`).run(nu(), s ? s.gebruiker || '' : '', actie, String(g.model || ''),
    Number(g.in) || 0, Number(g.uit) || 0, Number(g.kosten) || 0, persoonId ? heel(persoonId) : null);
}

/** De rem: nooit meer oproepen dan de beheerder per dag toestaat. */
function aiRem() {
  const vandaag = aiVandaag();
  if (vandaag.oproepen >= aiLimiet()) {
    return `De daglimiet van ${aiLimiet()} AI-oproepen is bereikt. Pas hem aan in Beheer → AI.`;
  }
  return '';
}

function aiStatus() {
  return {
    aan: ai.aan(),
    sleutel_gezet: Boolean((process.env.OPENROUTER_API_KEY || sleutel('ai_sleutel')).trim()),
    sleutel_uit_omgeving: Boolean(process.env.OPENROUTER_API_KEY),
    model: aiModel(),
    standaard_model: ai.MODELLEN.standaard,
    modellen: ai.MODELLEN,
    daglimiet: aiLimiet(),
    vandaag: aiVandaag(),
    totaal: aiTotaal(),
  };
}

/* --------------------------------------------- AI-vondsten en rondes */

const VONDST_STATUSSEN = ['nieuw', 'bekeken', 'overgenomen', 'genegeerd'];

function bewaarVondst({ persoonId = null, soort = '', titel = '', samenvatting = '', bronUrl = '', data = null, gebruiker = '' } = {}) {
  const json = data ? JSON.stringify(data).slice(0, 40000) : '';
  const r = db.prepare(`INSERT INTO ai_vondsten (tijd, persoon_id, soort, titel, samenvatting, bron_url, status, gebruiker, data)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(nu(), persoonId ? heel(persoonId) : null, schoon(soort, 20),
    schoon(titel, 200), schoon(samenvatting, 1500), schoon(bronUrl, 500), 'nieuw', schoon(gebruiker, 80), json);
  return Number(r.lastInsertRowid);
}

function vondstenLijst({ persoon = '', soort = '', status = '', limit = 60, offset = 0 } = {}) {
  const waar = [];
  const p = [];
  if (persoon) { waar.push('v.persoon_id = ?'); p.push(heel(persoon)); }
  if (soort) { waar.push('v.soort = ?'); p.push(schoon(soort, 20)); }
  if (status) { waar.push('v.status = ?'); p.push(schoon(status, 20)); }
  const waarSql = waar.length ? 'WHERE ' + waar.join(' AND ') : '';
  const totaal = db.prepare(`SELECT COUNT(*) AS n FROM ai_vondsten v ${waarSql}`).get(...p).n;
  const rijen = db.prepare(`SELECT v.id, v.tijd, v.persoon_id, v.soort, v.titel, v.samenvatting, v.bron_url,
      v.status, v.gebruiker, p.voornamen, p.tussenvoegsels, p.achternaam
    FROM ai_vondsten v LEFT JOIN personen p ON p.id = v.persoon_id ${waarSql}
    ORDER BY v.id DESC LIMIT ? OFFSET ?`).all(...p, Math.min(200, Math.max(1, heel(limit) || 60)), Math.max(0, heel(offset) || 0));
  return {
    totaal,
    per_status: db.prepare('SELECT status, COUNT(*) AS n FROM ai_vondsten GROUP BY status').all(),
    vondsten: rijen.map((r) => ({
      id: r.id, tijd: r.tijd, persoon_id: r.persoon_id, soort: r.soort, titel: r.titel,
      samenvatting: r.samenvatting, bron_url: r.bron_url, status: r.status, gebruiker: r.gebruiker,
      persoon_naam: r.persoon_id ? naam(r) : '',
    })),
  };
}

function vondst(id) {
  const r = db.prepare('SELECT * FROM ai_vondsten WHERE id = ?').get(heel(id));
  if (!r) return null;
  let data = null;
  try { data = r.data ? JSON.parse(r.data) : null; } catch { data = null; }
  return { ...r, data };
}

const scanner = {
  loopt: false, gestart: '', gedaan: 0, totaal: 0, gelukt: 0, mislukt: 0,
  laatste_persoon: '', fouten: [], automatisch: false,
};

const SCAN_DAGEN = () => Math.max(0, Math.min(3650, Number(sleutel('ai_scan_dagen', '14')) || 14));

/** Wie komt in aanmerking: niet levend, en de laatste veertien dagen niet bekeken. */
function scanKandidaten(aantal) {
  const grens = new Date(Date.now() - SCAN_DAGEN() * 86400000).toISOString();
  const rijen = db.prepare(`
    SELECT * FROM personen p
    WHERE NOT EXISTS (SELECT 1 FROM ai_vondsten v WHERE v.persoon_id = p.id AND v.soort = 'plan' AND v.tijd >= ?)
    ORDER BY CASE WHEN p.geboortedatum = '' THEN 1 ELSE 0 END, p.geboortedatum ASC, p.id
    LIMIT ?`).all(grens, Math.max(1, Math.min(200, aantal)) * 3);
  return rijen.map(leesPersoon)
    .filter((p) => !onderzoekshulp.lijktLevend(p))
    .slice(0, Math.max(1, Math.min(200, aantal)));
}

/**
 * Een ronde over alle (of de eerste N) personen. Loopt op de achtergrond: de
 * route antwoordt meteen, de voortgang staat in `scanner` en op /api/ai/scan.
 */
async function startScan({ aantal = 10, automatisch = false, gebruiker = '', ip = '' } = {}) {
  if (scanner.loopt) return { fout: 'Er loopt al een ronde.' };
  if (!ai.aan()) return { fout: 'De AI is nog niet ingesteld. Zet een OpenRouter-sleutel in Beheer → AI.' };
  const kandidaten = scanKandidaten(aantal);
  Object.assign(scanner, {
    loopt: true, gestart: nu(), gedaan: 0, totaal: kandidaten.length, gelukt: 0, mislukt: 0,
    laatste_persoon: '', fouten: [], automatisch,
  });
  zetSleutel('ai_scan_laatst', nu());
  if (!kandidaten.length) scanner.loopt = false;
  (async () => {
    for (const p of kandidaten) {
      const rem = aiRem();
      if (rem) { scanner.fouten.push(rem); break; }
      try {
        const u = await onderzoekshulp.plan(p, { force: true });
        if (!u.mag) { scanner.mislukt += 1; scanner.fouten.push(`${p.naam}: ${u.reden || 'geen plan'}`); }
        else {
          noteerAi({ gebruiker }, 'plan-scan', u.gebruik, p.id);
          bewaarVondst({
            persoonId: p.id, soort: 'plan', gebruiker,
            titel: `Zoekplan — ${p.naam}`,
            samenvatting: [u.plan.samenvatting, u.plan.gaten.length ? `Ontbreekt: ${u.plan.gaten.join('; ')}` : '']
              .filter(Boolean).join(' '),
            data: u,
          });
          scanner.gelukt += 1;
        }
      } catch (e) {
        scanner.mislukt += 1;
        scanner.fouten.push(`${p.naam}: ${e.message}`);
      }
      scanner.gedaan += 1;
      scanner.laatste_persoon = p.naam;
    }
    scanner.loopt = false;
    logActie({ gebruiker, rol: 'systeem' }, 'ai-scan', automatisch ? 'automatisch' : 'handmatig',
      `${scanner.gelukt} plannen, ${scanner.mislukt} mislukt`, ip);
  })();
  return { ok: true, totaal: kandidaten.length };
}

/* ------------------------------------------------ automatisch zoeken */

const AUTO_STANDEN = ['uit', 'dag', 'week'];

const autoInstellingen = () => ({
  auto: AUTO_STANDEN.includes(sleutel('ai_auto', 'uit')) ? sleutel('ai_auto', 'uit') : 'uit',
  auto_tijd: /^\d{1,2}:\d{2}$/.test(sleutel('ai_auto_tijd', '03:00')) ? sleutel('ai_auto_tijd', '03:00') : '03:00',
  auto_aantal: Math.max(1, Math.min(100, Number(sleutel('ai_auto_aantal', '10')) || 10)),
  scan_dagen: SCAN_DAGEN(),
  laatst: sleutel('ai_scan_laatst', ''),
});

/**
 * Is het nu tijd voor een automatische ronde? Puur, zodat de test hem kan
 * voeden met een tijdstip in plaats van te wachten tot het drie uur is.
 * 'dag' draait elke dag na het ingestelde tijdstip, 'week' alleen op maandag.
 */
function autoMoment(nuDatum = new Date(), inst = autoInstellingen(), laatste = null) {
  if (!AUTO_STANDEN.includes(inst.auto) || inst.auto === 'uit') return false;
  const [uu, mm] = String(inst.auto_tijd || '03:00').split(':').map(Number);
  const slot = new Date(nuDatum);
  slot.setHours(uu || 0, mm || 0, 0, 0);
  if (nuDatum < slot) return false;
  if (inst.auto === 'week' && nuDatum.getDay() !== 1) return false;
  const vorige = laatste === null ? inst.laatst : laatste;
  if (vorige) {
    const d = new Date(vorige);
    if (!Number.isNaN(d.getTime()) && d >= slot) return false;
  }
  return true;
}

function autoTick(nuDatum = new Date()) {
  if (scanner.loopt || !ai.aan()) return false;
  const inst = autoInstellingen();
  if (!autoMoment(nuDatum, inst)) return false;
  startScan({ aantal: inst.auto_aantal, automatisch: true, gebruiker: 'automaat' });
  return true;
}

function json(res, code, obj) {
  const tekst = JSON.stringify(obj);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(tekst),
  });
  res.end(tekst);
}
const fout = (res, code, melding) => json(res, code, { fout: melding });

function leesBody(req, max = 8 * 1024 * 1024) {
  return new Promise((los, af) => {
    const stukken = [];
    let maat = 0;
    req.on('data', (c) => {
      maat += c.length;
      if (maat > max) {
        af(new Error('Verzoek te groot'));
        req.destroy();
        return;
      }
      stukken.push(c);
    });
    req.on('end', () => {
      const ruw = Buffer.concat(stukken).toString('utf8');
      if (!ruw) return los({});
      try {
        los(JSON.parse(ruw));
      } catch {
        af(new Error('Ongeldige JSON'));
      }
    });
    req.on('error', af);
  });
}

const schoon = (v, max = 4000) => (v == null ? '' : String(v)).replace(/\u0000/g, '').trim().slice(0, max);
const heel = (v) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : null;
};

/** Volledige naam, zonder dubbele spaties. */
function naam(p) {
  if (!p) return 'Onbekend';
  return [p.voornamen, p.tussenvoegsels, p.achternaam].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim() || 'Naamloos';
}
/** Korte naam voor de stamboom: roepnaam of eerste voornaam + achternaam. */
function korteNaam(p) {
  if (!p) return 'Onbekend';
  const eerste = p.roepnaam || String(p.voornamen || '').split(' ')[0] || '';
  return [eerste, p.tussenvoegsels, p.achternaam].filter(Boolean).join(' ') || naam(p);
}
const jaarVan = (d) => {
  const m = String(d || '').match(/(\d{4})/);
  return m ? Number(m[1]) : null;
};

/** "Jan van der Werff" → voornamen, tussenvoegsels, achternaam. */
const TUSSENVOEGSEL = /^(van|von|de|der|den|ter|te|ten|du|da|di|del|della|la|le|'t|in|op|onder|uit|aan|bij|over)$/i;
function splitsNaam(naamIn) {
  const delen = String(naamIn || '').trim().replace(/\s+/g, ' ').split(' ').filter(Boolean);
  if (!delen.length) return { voornamen: '', tussenvoegsels: '', achternaam: '' };
  if (delen.length === 1) return { voornamen: delen[0], tussenvoegsels: '', achternaam: '' };
  let achternaam = delen[delen.length - 1];
  let rest = delen.slice(0, -1);
  let tussen = '';
  while (rest.length > 1 && TUSSENVOEGSEL.test(rest[rest.length - 1])) {
    tussen = [rest[rest.length - 1], tussen].filter(Boolean).join(' ');
    rest = rest.slice(0, -1);
  }
  return { voornamen: rest.join(' '), tussenvoegsels: tussen, achternaam };
}
/** '12-04-1887' | '1887-04-12' | '1887-04' | '1887' → sorteerbare ISO-tekst. */
function datumIso(d) {
  const t = String(d || '').trim();
  if (!t) return '';
  let m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = t.match(/^(\d{4})-(\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}`;
  if (/^\d{4}$/.test(t)) return t;
  return t;
}
const levensteken = (p) => {
  const g = jaarVan(p.geboortedatum);
  const s = jaarVan(p.sterfdatum);
  if (s) return `${g || '?'} – ${s}`;
  if (g) return `${g} –`;
  return '';
};

/* ---------------------------------------------------------------- personen */

const PERSOON_VELDEN = ['voornamen', 'roepnaam', 'tussenvoegsels', 'achternaam', 'geslacht', 'geboortedatum',
  'geboorteplaats', 'sterfdatum', 'sterfplaats', 'beroep', 'bio', 'foto'];

function leesPersoon(r) {
  if (!r) return null;
  // Privé-regel: voor gasten en kijkers blijven geboortedatum, woonplaats en
  // notities van levende personen verborgen. De rest van de kaart blijft staan.
  const levend = !r.sterfdatum;
  const verborgen = priveActief && levend;
  const geboortedatum = verborgen ? '' : r.geboortedatum;
  const geboorteplaats = verborgen ? '' : r.geboorteplaats;
  return {
    id: r.id,
    voornamen: r.voornamen,
    roepnaam: r.roepnaam,
    tussenvoegsels: r.tussenvoegsels,
    achternaam: r.achternaam,
    geslacht: r.geslacht,
    geboortedatum,
    geboorteplaats,
    sterfdatum: r.sterfdatum,
    sterfplaats: r.sterfplaats,
    beroep: r.beroep,
    bio: verborgen ? '' : r.bio,
    foto: r.foto,
    naam: naam(r),
    korte_naam: korteNaam(r),
    leven: levensteken({ geboortedatum, sterfdatum: r.sterfdatum }),
    geboortejaar: jaarVan(geboortedatum),
    sterfjaar: jaarVan(r.sterfdatum),
    levend,
    prive: verborgen,
  };
}

function persoon(id) {
  const r = db.prepare('SELECT * FROM personen WHERE id = ?').get(heel(id));
  return r ? leesPersoon(r) : null;
}

function oudersVan(id) {
  return db.prepare(`
    SELECT r.id AS relatie_id, r.rol, p.* FROM relaties r
    JOIN personen p ON p.id = r.persoon_b
    WHERE r.soort = 'ouder' AND r.persoon_a = ? ORDER BY r.id`).all(heel(id)).map((r) => ({
      relatie_id: r.relatie_id,
      rol: r.rol || (r.geslacht === 'v' ? 'moeder' : 'vader'),
      persoon: leesPersoon(r),
    }));
}

function kinderenVan(id) {
  return db.prepare(`
    SELECT r.id AS relatie_id, r.rol, p.* FROM relaties r
    JOIN personen p ON p.id = r.persoon_a
    WHERE r.soort = 'ouder' AND r.persoon_b = ? ORDER BY p.geboortedatum, p.id`).all(heel(id)).map((r) => ({
      relatie_id: r.relatie_id,
      rol: r.rol,
      persoon: leesPersoon(r),
    }));
}

function partnersVan(id) {
  return db.prepare(`
    SELECT r.*, p.* FROM relaties r
    JOIN personen p ON p.id = CASE WHEN r.persoon_a = ? THEN r.persoon_b ELSE r.persoon_a END
    WHERE r.soort = 'partner' AND (r.persoon_a = ? OR r.persoon_b = ?)
    ORDER BY r.datum, r.id`).all(heel(id), heel(id), heel(id)).map((r) => ({
      relatie_id: r.id,
      datum: r.datum,
      plaats: r.plaats,
      status: r.status,
      notitie: r.notitie,
      persoon: leesPersoon(r),
    }));
}

function gebeurtenissenVan(id) {
  return db.prepare(`
    SELECT g.*, b.titel AS bron_titel FROM gebeurtenissen g
    LEFT JOIN bronnen b ON b.id = g.bron_id
    WHERE g.persoon_id = ? ORDER BY COALESCE(NULLIF(g.datum,''),'9999'), g.id`).all(heel(id));
}

function fotosVan(id) {
  return db.prepare('SELECT * FROM fotos WHERE persoon_id = ? ORDER BY volgorde, id').all(heel(id))
    .map((f) => ({ ...f, tags: tagsVanFoto(f.id) }));
}

/** Wie staat er op deze foto, en waar? x en y zijn 0..1 van de afbeelding. */
function tagsVanFoto(fotoId) {
  return db.prepare(`
    SELECT t.id, t.persoon_id, t.x, t.y, p.voornamen, p.roepnaam, p.tussenvoegsels, p.achternaam, p.geslacht
    FROM foto_personen t JOIN personen p ON p.id = t.persoon_id
    WHERE t.foto_id = ? ORDER BY t.id`).all(heel(fotoId)).map((r) => ({
      id: r.id,
      persoon_id: r.persoon_id,
      naam: naam(r),
      korte_naam: korteNaam(r),
      geslacht: r.geslacht,
      x: r.x,
      y: r.y,
    }));
}

/** Foto's waar deze persoon op is getagd (ook op foto's van iemand anders). */
function getagdOp(persoonId) {
  return db.prepare(`
    SELECT f.*, t.x, t.y, f.persoon_id AS eigenaar_id,
           trim(e.voornamen || ' ' || e.tussenvoegsels || ' ' || e.achternaam) AS eigenaar
    FROM foto_personen t
    JOIN fotos f ON f.id = t.foto_id
    JOIN personen e ON e.id = f.persoon_id
    WHERE t.persoon_id = ? ORDER BY f.jaar, f.id`).all(heel(persoonId));
}

/** Broers en zussen: dezelfde ouder(s), niet de persoon zelf. */
function broersZussen(id) {
  const rijen = db.prepare(`
    SELECT DISTINCT k.persoon_a AS kind_id
    FROM relaties k
    WHERE k.soort = 'ouder'
      AND k.persoon_b IN (SELECT persoon_b FROM relaties WHERE soort='ouder' AND persoon_a = ?)
      AND k.persoon_a != ?`).all(heel(id), heel(id));
  return rijen.map((r) => persoon(r.kind_id)).filter(Boolean);
}

/* ---------------------------------------------------------------- stamboom */

const KORT = (p) => ({
  id: p.id,
  naam: korteNaam(p),
  volledig: naam(p),
  geslacht: p.geslacht,
  leven: levensteken(p),
  geboorteplaats: p.geboorteplaats,
  foto: p.foto,
});

/** Voorouders als vaste sloten per generatie (2^g), zodat de client ze kan uitlijnen. */
function voorouders(rootId, generaties) {
  const rijen = [];
  let huidig = [{ id: heel(rootId), sleuf: 0 }];
  for (let g = 0; g < generaties; g++) {
    const laag = new Array(2 ** g).fill(null);
    for (const knoop of huidig) laag[knoop.sleuf] = knoop.p ? knoop.p : knoop.id ? persoon(knoop.id) : null;
    rijen.push(laag);
    const volgende = [];
    for (const knoop of huidig) {
      if (!knoop.id) continue;
      const os = oudersVan(knoop.id);
      const vader = os.find((o) => o.rol === 'vader' || (o.persoon.geslacht === 'm')) || os[0];
      const moeder = os.find((o) => o !== vader) || null;
      if (vader) volgende.push({ id: vader.persoon.id, sleuf: knoop.sleuf * 2, p: vader.persoon });
      if (moeder) volgende.push({ id: moeder.persoon.id, sleuf: knoop.sleuf * 2 + 1, p: moeder.persoon });
    }
    if (!volgende.length) break;
    huidig = volgende;
  }
  return rijen.map((laag) => laag.map((p) => (p ? KORT(p) : null)));
}

/** Laat lege generaties aan het eind weg: 'alles' mag geen 40 lege kolommen opleveren. */
function trimLagen(lagen) {
  const uit = lagen.slice();
  while (uit.length > 1 && uit[uit.length - 1].every((p) => !p)) uit.pop();
  return uit;
}

/** Nakomelingen als boom met partners, diep genoeg voor het gevraagde aantal generaties. */
function nakomelingen(rootId, generaties) {
  const gezien = new Set();
  function knoop(id, diepte) {
    if (!id || gezien.has(id) || diepte > generaties) return null;
    gezien.add(id);
    const p = persoon(id);
    if (!p) return null;
    const partners = partnersVan(id).map((x) => KORT(x.persoon));
    const kinderen = diepte < generaties
      ? kinderenVan(id).map((k) => knoop(k.persoon.id, diepte + 1)).filter(Boolean)
      : [];
    return { ...KORT(p), partners, kinderen, diepte };
  }
  const wortel = knoop(rootId, 0);
  // Alleen de eerste partner tonen houdt de kaart leesbaar; de rest staat op de persoonspagina.
  if (wortel) wortel.partners = wortel.partners.slice(0, 1);
  return wortel;
}

/* ===== EIGEN WEERGAVEN (kwartierstaat-waaier en tijdlijn) =====
 * Twee zelfgeschreven weergaven op de bestaande datastructuur. De waaier is
 * met de hand doorgerekend (geen grafiekbibliotheek) en de tijdlijn is een
 * eigen chronologische lijst per persoon. Idee vergeleken met Gramps,
 * webtrees en geneweb; er is niets uit die projecten overgenomen.
 */

/** Nederlandse titel per gebeurtenissoort (voor de tijdlijn). */
const SOORT_TITEL = {
  geboorte: 'Geboren', doop: 'Gedoopt', huwelijk: 'Gehuwd', partnerschap: 'Partnerschap',
  overlijden: 'Overleden', sterf: 'Overleden', begraven: 'Begraven', crematie: 'Gecremeerd',
  verhuizing: 'Verhuisd', beroep: 'Beroep', militair: 'Militaire dienst', anders: 'Gebeurtenis',
};

/**
 * Kwartierstaat als waaier (fan chart). Per generatie de vakken met Kekulé-nummer,
 * de hoek waaronder ze getekend worden (start/eind in graden over een halve cirkel)
 * en de persoon — of `null` als die sleuf onbekend is. De client tekent hiermee de
 * SVG; de meetkunde staat hier, zodat de tests hem zonder browser kunnen natrekken.
 */
function kwartierstaat(rootId, generaties = 4) {
  const grens = Math.min(5, Math.max(3, heel(generaties) || 4));
  const wortel = persoon(rootId);
  if (!wortel) return null;
  const ringen = [];
  let huidig = [{ id: heel(rootId), sleuf: 0, p: wortel }];
  for (let g = 0; g < grens; g++) {
    const perVak = 180 / (2 ** g);
    const vakken = [];
    for (let i = 0; i < 2 ** g; i++) {
      const knoop = huidig.find((k) => k.sleuf === i);
      const p = knoop ? (knoop.p || persoon(knoop.id)) : null;
      const start = 180 - i * perVak;
      vakken.push({ nummer: 2 ** g + i, generatie: g, sleuf: i, start, eind: start - perVak, persoon: p ? KORT(p) : null });
    }
    ringen.push({ generatie: g, vakken });
    const volgende = [];
    for (const knoop of huidig) {
      if (!knoop.id) continue;
      const os = oudersVan(knoop.id);
      // Vader en moeder elk in hun eigen sleuf; één ouder kiest de sleuf die
      // bij het geslacht (of de rol) past, zodat een alleenstaande moeder niet
      // in het vadervak belandt.
      let vader = os.find((o) => o.rol === 'vader' || o.persoon.geslacht === 'm') || null;
      let moeder = os.find((o) => o.rol === 'moeder' || o.persoon.geslacht === 'v') || null;
      if (!vader && !moeder) vader = os[0] || null;
      else if (vader && !moeder) moeder = os.find((o) => o !== vader) || null;
      else if (moeder && !vader) vader = os.find((o) => o !== moeder) || null;
      if (vader) volgende.push({ id: vader.persoon.id, sleuf: knoop.sleuf * 2, p: vader.persoon });
      if (moeder) volgende.push({ id: moeder.persoon.id, sleuf: knoop.sleuf * 2 + 1, p: moeder.persoon });
    }
    if (!volgende.length) break;
    huidig = volgende;
  }
  // Ontbrekende ringen aan de buitenkant leeg aanvullen: de keuze 3/4/5 moet
  // de waaier echt groter maken, ook als de gegevens eerder stoppen.
  while (ringen.length < grens) {
    const g = ringen.length;
    const perVak = 180 / (2 ** g);
    const vakken = [];
    for (let i = 0; i < 2 ** g; i++) {
      const start = 180 - i * perVak;
      vakken.push({ nummer: 2 ** g + i, generatie: g, sleuf: i, start, eind: start - perVak, persoon: null });
    }
    ringen.push({ generatie: g, vakken });
  }
  const alle = ringen.flatMap((r) => r.vakken);
  return {
    wortel: KORT(wortel),
    generaties: grens,
    ringen,
    totaal: 2 ** grens - 1,
    bekend: alle.filter((v) => v.persoon).length,
  };
}

/**
 * Tijdlijn van één persoon: geboorte, huwelijk(en), geboorten van de kinderen,
 * de gebeurtenissen uit het GEDCOM en het overlijden — chronologisch op datum,
 * met per punt de bronvermelding. Punten zonder datum komen achteraan.
 */
function tijdlijn(id) {
  const p = persoon(id);
  if (!p) return null;
  const punten = [];
  const voeg = (soort, titel, datum, plaats, bron, omschrijving) => punten.push({
    soort,
    titel,
    datum: datumIso(datum || ''),
    datum_ruw: String(datum || '').trim(),
    plaats: String(plaats || '').trim(),
    bron: String(bron || '').trim(),
    omschrijving: String(omschrijving || '').trim(),
  });
  if (p.geboortedatum || p.geboorteplaats) voeg('geboorte', 'Geboren', p.geboortedatum, p.geboorteplaats, '');
  for (const r of partnersVan(id)) {
    voeg('huwelijk', `Huwelijk met ${naam(r.persoon)}`, r.datum, r.plaats, '', r.status || '');
  }
  for (const k of kinderenVan(id)) {
    voeg('kind', `Geboorte van ${naam(k.persoon)}`, k.persoon.geboortedatum, k.persoon.geboorteplaats, '');
  }
  for (const g of gebeurtenissenVan(id)) {
    voeg(g.soort || 'anders', SOORT_TITEL[g.soort] || (g.omschrijving || 'Gebeurtenis'),
      g.datum, g.plaats, g.bron_titel || '', g.omschrijving || '');
  }
  if (p.sterfdatum || p.sterfplaats) voeg('overlijden', 'Overleden', p.sterfdatum, p.sterfplaats, '');
  const metDatum = punten.filter((x) => x.datum).sort((a, b) => a.datum.localeCompare(b.datum));
  const zonderDatum = punten.filter((x) => !x.datum);
  const geordend = [...metDatum, ...zonderDatum].map((x, i) => ({ ...x, volgnummer: i + 1 }));
  return {
    persoon: KORT(p),
    punten: geordend,
    aantal: geordend.length,
    van: metDatum.length ? metDatum[0].datum.slice(0, 4) : '',
    tot: metDatum.length ? metDatum[metDatum.length - 1].datum.slice(0, 4) : '',
  };
}

/* ---------- Verwantschap (eigen berekening, geen bibliotheek) ---------- */

/** Nederlandse rangtelwoorden voor de graad van verwantschap. */
const GRAAD_WOORDEN = ['', 'eerste', 'tweede', 'derde', 'vierde', 'vijfde', 'zesde', 'zevende', 'achtste', 'negende', 'tiende'];
const graadWoord = (n) => GRAAD_WOORDEN[n] || `${n}e`;

/** Kies het woord dat bij het geslacht past; zonder geslacht een neutrale vorm. */
function kiesGeslacht(geslacht, man, vrouw, anders) {
  if (geslacht === 'v') return vrouw;
  if (geslacht === 'm') return man;
  return anders || man;
}

/**
 * Kaart van alle voorouders van `startId` met hun afstand (aantal generaties
 * omhoog) en via welke persoon ze gevonden zijn. Een bezochte persoon wordt
 * nooit twee keer verwerkt, dus een cirkel in de gegevens levert geen
 * oneindige lus maar een eindige kaart.
 */
function voorouderAfstanden(startId, max = 60) {
  const kaart = new Map();
  const wortel = heel(startId);
  if (!wortel) return kaart;
  kaart.set(wortel, { afstand: 0, via: null });
  const rij = [wortel];
  while (rij.length) {
    const k = rij.shift();
    const info = kaart.get(k);
    if (info.afstand >= max) continue;
    for (const o of oudersVan(k)) {
      const oid = o.persoon.id;
      if (kaart.has(oid)) continue; // kring: niet opnieuw volgen
      kaart.set(oid, { afstand: info.afstand + 1, via: k });
      rij.push(oid);
    }
  }
  return kaart;
}

/** Van een voorouder terug naar de startpersoon: [voorouder, ..., start]. */
function ketenNaarStart(kaart, voorouderId) {
  const keten = [];
  let k = voorouderId;
  let veilig = 0;
  while (k != null && kaart.has(k) && veilig++ < 500) {
    keten.push(k);
    k = kaart.get(k).via;
  }
  return keten;
}

/** Wat is `persoonId` ten opzichte van diens kind? (vader/moeder/ouder) */
const stapNaarOuder = (p) => kiesGeslacht(p.geslacht, 'vader', 'moeder', 'ouder');
/** Wat is `persoonId` ten opzichte van diens ouder? (zoon/dochter/kind) */
const stapNaarKind = (p) => kiesGeslacht(p.geslacht, 'zoon', 'dochter', 'kind');

/**
 * De Nederlandse benaming van `naar` gezien vanuit `van`, gegeven het aantal
 * generaties omhoog (op) en omlaag (neer) naar hun gemeenschappelijke
 * voorouder. Neven en nichten zonder eigen woord krijgen "in de Nde graad".
 */
function verwantschapsTerm(op, neer, geslacht) {
  if (op === 0 && neer === 0) return 'dezelfde persoon';
  if (neer === 0) {
    if (op === 1) return kiesGeslacht(geslacht, 'vader', 'moeder', 'ouder');
    if (op === 2) return kiesGeslacht(geslacht, 'grootvader', 'grootmoeder', 'grootouder');
    if (op === 3) return kiesGeslacht(geslacht, 'overgrootvader', 'overgrootmoeder', 'overgrootouder');
    if (op === 4) return kiesGeslacht(geslacht, 'betovergrootvader', 'betovergrootmoeder', 'betovergrootouder');
    return kiesGeslacht(geslacht, `${'over'.repeat(op - 4)}betovergrootvader`, `${'over'.repeat(op - 4)}betovergrootmoeder`, 'voorouder');
  }
  if (op === 0) {
    if (neer === 1) return kiesGeslacht(geslacht, 'zoon', 'dochter', 'kind');
    if (neer === 2) return kiesGeslacht(geslacht, 'kleinzoon', 'kleindochter', 'kleinkind');
    return kiesGeslacht(geslacht, `${'achter'.repeat(neer - 2)}kleinzoon`, `${'achter'.repeat(neer - 2)}kleindochter`, 'nakomeling');
  }
  // Zijtak: beiden zitten onder dezelfde voorouder.
  if (op === 1 && neer === 1) return kiesGeslacht(geslacht, 'broer', 'zus', 'broer of zus');
  if (neer === 1 && op >= 2) {
    if (op === 2) return kiesGeslacht(geslacht, 'oom', 'tante', 'oom of tante');
    if (op === 3) return kiesGeslacht(geslacht, 'oudoom', 'oudtante', 'oudoom of oudtante');
    return kiesGeslacht(geslacht, `${'oud'.repeat(op - 2)}oom`, `${'oud'.repeat(op - 2)}tante`, 'oudoom of oudtante');
  }
  if (op === 1 && neer >= 2) {
    if (neer === 2) return `${kiesGeslacht(geslacht, 'neef', 'nicht', 'neef of nicht')} in de ${graadWoord(op + neer)} graad`;
    return kiesGeslacht(geslacht, `${'achter'.repeat(neer - 2)}neef`, `${'achter'.repeat(neer - 2)}nicht`, 'achterneef');
  }
  return `${kiesGeslacht(geslacht, 'neef', 'nicht', 'neef of nicht')} in de ${graadWoord(op + neer)} graad`;
}

/**
 * De kortste bloedverwantschap tussen twee personen. Bepaalt de
 * gemeenschappelijke voorouder die het minste schreden kost, benoemt de
 * verwantschap in het Nederlands en levert het pad (A → vader → B) mee.
 * Geeft `null` als een van beide personen niet bestaat.
 */
function verwantschap(vanId, naarId) {
  const van = persoon(vanId);
  const naar = persoon(naarId);
  if (!van || !naar) return null;
  const vanKort = KORT(van);
  const naarKort = KORT(naar);
  const basis = { van: vanKort, naar: naarKort };

  if (van.id === naar.id) {
    return {
      ...basis, bloedverwant: true, term: 'dezelfde persoon', graad: 0,
      generaties_op: 0, generaties_neer: 0, voorouder: vanKort,
      zin: 'Dit is dezelfde persoon.', pad: [van.naam], pad_tekst: van.naam,
    };
  }

  const kaartVan = voorouderAfstanden(van.id);
  const kaartNaar = voorouderAfstanden(naar.id);
  let beste = null;
  for (const [id, infoVan] of kaartVan) {
    if (!kaartNaar.has(id)) continue;
    const op = infoVan.afstand;
    const neer = kaartNaar.get(id).afstand;
    const totaal = op + neer;
    // Kortste gezamenlijke voorouder; bij gelijke afstand de laagste tak.
    if (beste === null || totaal < beste.totaal || (totaal === beste.totaal && op < beste.op)) {
      beste = { id, op, neer, totaal };
    }
  }

  if (!beste) {
    return {
      ...basis, bloedverwant: false, term: 'geen bloedverwantschap', graad: null,
      generaties_op: null, generaties_neer: null, voorouder: null,
      zin: `${naar.naam} is geen bloedverwant van ${van.naam}.`,
      pad: [van.naam, naar.naam], pad_tekst: `${van.naam} → ${naar.naam}`,
    };
  }

  const voorouder = persoon(beste.id);
  const term = verwantschapsTerm(beste.op, beste.neer, naar.geslacht);
  const graad = beste.op + beste.neer;

  // Pad: van `van` omhoog naar de voorouder, dan omlaag naar `naar`.
  const omhoog = ketenNaarStart(kaartVan, beste.id).reverse(); // [van ... voorouder]
  const omlaag = ketenNaarStart(kaartNaar, beste.id);          // [voorouder ... naar]
  const tokens = [van.naam];
  for (let i = 1; i < omhoog.length; i++) {
    const p = persoon(omhoog[i]);
    tokens.push(stapNaarOuder(p), p.naam);
  }
  for (let i = 1; i < omlaag.length; i++) {
    const p = persoon(omlaag[i]);
    tokens.push(stapNaarKind(p), p.naam);
  }

  return {
    ...basis, bloedverwant: true, term, graad,
    generaties_op: beste.op, generaties_neer: beste.neer,
    voorouder: KORT(voorouder),
    zin: `${naar.naam} is de ${term} van ${van.naam}.`,
    pad: tokens,
    pad_tekst: tokens.join(' → '),
  };
}

/* ---------- GEDCOM controleren en schoon exporteren (eigen code) ---------- */

/** Gebeurtenis-tags die als eigen gebeurtenis meetellen bij de controle. */
const GEDCOM_GEBEURTENIS_TAGS = new Set(['BIRT', 'DEAT', 'MARR', 'DIV', 'CHR', 'BAPM', 'BURI', 'CREM', 'RESI', 'OCCU', 'ENGA', 'EVEN']);

/** Kan deze GEDCOM-datumtekst gelezen worden? (losse datum of bereik) */
function gedcomDatumLeesbaar(waarde) {
  const t = String(waarde || '').trim().toUpperCase();
  if (!t) return false;
  const M = '(JAN|FEB|MRT|MAR|APR|MEI|MAY|JUN|JUL|AUG|SEP|OKT|OCT|NOV|DEC)';
  const kern = `(?:\\d{1,2}\\s+${M}\\s+\\d{3,4}|${M}\\s+\\d{3,4}|\\d{3,4})`;
  if (new RegExp(`^(?:(?:ABT|BEF|AFT|EST|CAL|INT)\\s+)?${kern}$`).test(t)) return true;
  const bet = t.match(/^BET\s+(.+?)\s+AND\s+(.+)$/);
  if (bet) return gedcomDatumLeesbaar(bet[1]) && gedcomDatumLeesbaar(bet[2]);
  const van = t.match(/^FROM\s+(.+?)(?:\s+TO\s+(.+))?$/);
  if (van) return gedcomDatumLeesbaar(van[1]) && (!van[2] || gedcomDatumLeesbaar(van[2]));
  const tot = t.match(/^TO\s+(.+)$/);
  if (tot) return gedcomDatumLeesbaar(tot[1]);
  return false;
}

/**
 * Leest een GEDCOM 5.5.1-bestand volledig in zonder de database aan te raken.
 * Levert de personen, gezinnen en een lijst met problemen: regels die niet aan
 * de 5.5.1-vorm voldoen, niveaus die overslaan, verwijzingen naar onbekende
 * kentekens en datums die niet te lezen zijn.
 */
function leesGedcomStructuur(tekst) {
  const regels = String(tekst == null ? '' : tekst).split(/\r?\n/);
  const indi = new Map();
  const fam = new Map();
  const problemen = [];
  let huidig = null;
  let vorigeNiveau = -1;
  let laatsteTag = null;
  let aantalLijnen = 0;
  const koppel = (soort, nummer, melding) => problemen.push({ soort, regel: nummer, melding });
  const datum = (waarde, nummer) => { if (!gedcomDatumLeesbaar(waarde)) koppel('datum', nummer, `Datum niet te lezen: “${String(waarde).slice(0, 40)}”.`); };

  for (let i = 0; i < regels.length; i++) {
    const ruw = regels[i];
    if (ruw === '') continue;
    const nummer = i + 1;
    aantalLijnen += 1;
    const m = ruw.match(/^(\d{1,3})[ ](@[^@]+@[ ])?([A-Za-z0-9_]+)(?:[ ](.*))?$/);
    if (!m) { koppel('regel', nummer, `Regel ${nummer} volgt de GEDCOM 5.5.1-vorm niet: “${ruw.slice(0, 60)}”.`); laatsteTag = null; continue; }
    const niveau = Number(m[1]);
    const kenteken = m[2] ? m[2].trim() : '';
    const tag = m[3].toUpperCase();
    const waarde = (m[4] || '').trim();
    if (vorigeNiveau >= 0 && niveau > vorigeNiveau + 1) koppel('niveau', nummer, `Regel ${nummer}: het niveau springt van ${vorigeNiveau} naar ${niveau}.`);
    vorigeNiveau = niveau;

    if (niveau === 0) {
      laatsteTag = null;
      // Kop- en slotregels (HEAD/TRLR/SUBM) hebben geen kenteken; hun kinderen
      // horen bij het document, niet bij een persoon of gezin.
      if (!kenteken) { huidig = ['HEAD', 'TRLR', 'SUBM'].includes(tag) ? { type: 'KOP' } : null; continue; }
      if (indi.has(kenteken) || fam.has(kenteken)) koppel('dubbel', nummer, `Kenteken ${kenteken} komt meer dan eens voor.`);
      if (tag === 'INDI') {
        huidig = { type: 'INDI', id: kenteken, naam: '', givn: '', surn: '', sex: '', geb: { datum: '', plaats: '' }, sterf: { datum: '', plaats: '' }, note: '', ouders: '', gezinnen: [], gebeurtenissen: [] };
        indi.set(kenteken, huidig);
      } else if (tag === 'FAM') {
        huidig = { type: 'FAM', id: kenteken, man: '', vrouw: '', kinderen: [], huw: { datum: '', plaats: '' }, huwelijk: false };
        fam.set(kenteken, huidig);
      } else { koppel('kenteken', nummer, `Onbekend recordtype “${tag}” bij ${kenteken}.`); huidig = null; }
      continue;
    }
    if (!huidig) { koppel('zwevend', nummer, `Regel ${nummer} hoort bij geen enkel record.`); continue; }
    if (huidig.type === 'KOP') continue;
    if (niveau === 1) laatsteTag = tag;
    const waar = huidig;
    if (waar.type === 'INDI') {
      const isEv = GEDCOM_GEBEURTENIS_TAGS.has(laatsteTag) && laatsteTag !== 'BIRT' && laatsteTag !== 'DEAT' && waar.gebeurtenissen.length;
      const laatsteEv = () => waar.gebeurtenissen[waar.gebeurtenissen.length - 1];
      if (tag === 'NAME') { waar.naam = waarde; laatsteTag = 'NAME'; }
      else if (tag === 'GIVN') waar.givn = waarde;
      else if (tag === 'SURN') waar.surn = waarde;
      else if (tag === 'SEX') waar.sex = waarde;
      else if (tag === 'DATE') { datum(waarde, nummer); if (laatsteTag === 'BIRT') waar.geb.datum = waarde; else if (laatsteTag === 'DEAT') waar.sterf.datum = waarde; else if (isEv) laatsteEv().datum = waarde; }
      else if (tag === 'PLAC') { if (laatsteTag === 'BIRT') waar.geb.plaats = waarde; else if (laatsteTag === 'DEAT') waar.sterf.plaats = waarde; else if (isEv) laatsteEv().plaats = waarde; }
      else if (tag === 'NOTE') waar.note = [waar.note, waarde].filter(Boolean).join(' ');
      else if (tag === 'FAMC') waar.ouders = waarde;
      else if (tag === 'FAMS') waar.gezinnen.push(waarde);
      else if (GEDCOM_GEBEURTENIS_TAGS.has(tag) && tag !== 'BIRT' && tag !== 'DEAT') waar.gebeurtenissen.push({ tag, datum: '', plaats: '' });
    } else {
      if (tag === 'HUSB') waar.man = waarde;
      else if (tag === 'WIFE') waar.vrouw = waarde;
      else if (tag === 'CHIL') waar.kinderen.push(waarde);
      else if (tag === 'MARR') { laatsteTag = 'MARR'; waar.huwelijk = true; }
      else if (tag === 'DATE' && laatsteTag === 'MARR') { waar.huw.datum = waarde; datum(waarde, nummer); }
      else if (tag === 'PLAC' && laatsteTag === 'MARR') waar.huw.plaats = waarde;
    }
  }

  // Verwijzingen naar onbekende kentekens.
  for (const [, f] of fam) {
    for (const [veld, kern] of [['HUSB', f.man], ['WIFE', f.vrouw]]) {
      if (kern && !indi.has(kern)) koppel('verwijzing', 0, `Gezin ${f.id}: ${veld} verwijst naar onbekende persoon ${kern}.`);
    }
    for (const k of f.kinderen) if (!indi.has(k)) koppel('verwijzing', 0, `Gezin ${f.id}: CHIL verwijst naar onbekende persoon ${k}.`);
  }
  for (const [, p] of indi) {
    if (p.ouders && !fam.has(p.ouders)) koppel('verwijzing', 0, `Persoon ${p.id}: FAMC verwijst naar onbekend gezin ${p.ouders}.`);
    for (const g of p.gezinnen) if (!fam.has(g)) koppel('verwijzing', 0, `Persoon ${p.id}: FAMS verwijst naar onbekend gezin ${g}.`);
  }
  return { indi, fam, problemen, aantalLijnen };
}

/** Bouwt uit de ingelezen structuur een schone GEDCOM 5.5.1-tekst. */
function bouwGedcom({ indi, fam }) {
  const regels = [];
  const kop = (niveau, tag, waarde) => regels.push(`${niveau} ${tag}${waarde ? ' ' + waarde : ''}`);
  kop(0, 'HEAD');
  kop(1, 'SOUR', 'Werdens Stamboom');
  kop(1, 'GEDC');
  kop(2, 'VERS', '5.5.1');
  kop(2, 'FORM', 'LINEAGE-LINKED');
  kop(3, 'VERS', '5.5.1');
  kop(1, 'CHAR', 'UTF-8');
  kop(1, 'DATE', gedcomDatum(new Date().toISOString().slice(0, 10)));
  for (const [, p] of indi) {
    kop(0, p.id, 'INDI');
    const naamRegel = (p.naam && p.naam.trim()) || [p.givn, p.surn].filter(Boolean).join(' ');
    if (naamRegel) kop(1, 'NAME', naamRegel);
    if (p.givn) kop(2, 'GIVN', p.givn);
    if (p.surn) kop(2, 'SURN', p.surn);
    kop(1, 'SEX', p.sex || 'U');
    if (gedcomDatumLeesbaar(p.geb.datum) || p.geb.plaats) { kop(1, 'BIRT'); if (gedcomDatumLeesbaar(p.geb.datum)) kop(2, 'DATE', p.geb.datum); if (p.geb.plaats) kop(2, 'PLAC', p.geb.plaats); }
    if (gedcomDatumLeesbaar(p.sterf.datum) || p.sterf.plaats) { kop(1, 'DEAT'); if (gedcomDatumLeesbaar(p.sterf.datum)) kop(2, 'DATE', p.sterf.datum); if (p.sterf.plaats) kop(2, 'PLAC', p.sterf.plaats); }
    for (const ev of p.gebeurtenissen) { kop(1, ev.tag); if (gedcomDatumLeesbaar(ev.datum)) kop(2, 'DATE', ev.datum); if (ev.plaats) kop(2, 'PLAC', ev.plaats); }
    if (p.note) kop(1, 'NOTE', p.note.replace(/\s+/g, ' ').trim());
    if (p.ouders && fam.has(p.ouders)) kop(1, 'FAMC', p.ouders);
    for (const g of p.gezinnen) if (fam.has(g)) kop(1, 'FAMS', g);
  }
  for (const [, f] of fam) {
    kop(0, f.id, 'FAM');
    if (f.man && indi.has(f.man)) kop(1, 'HUSB', f.man);
    if (f.vrouw && indi.has(f.vrouw)) kop(1, 'WIFE', f.vrouw);
    for (const k of f.kinderen) if (indi.has(k)) kop(1, 'CHIL', k);
    if (f.huwelijk) { kop(1, 'MARR'); if (gedcomDatumLeesbaar(f.huw.datum)) kop(2, 'DATE', f.huw.datum); if (f.huw.plaats) kop(2, 'PLAC', f.huw.plaats); }
  }
  kop(0, 'TRLR');
  return regels.join('\n') + '\n';
}

/**
 * Controleert een geüpload GEDCOM-bestand en bouwt meteen een schone export die
 * deze app zelf samenstelt. De eigen export wordt naderhand nog eens door
 * dezelfde keuring gehaald, zodat de rondgang aantoonbaar klopt.
 */
function controleerGedcom(tekst) {
  const { indi, fam, problemen, aantalLijnen } = leesGedcomStructuur(tekst);
  const exportTekst = bouwGedcom({ indi, fam });
  const na = leesGedcomStructuur(exportTekst);
  let gebeurtenissen = 0;
  for (const [, p] of indi) gebeurtenissen += (p.geb.datum || p.geb.plaats ? 1 : 0) + (p.sterf.datum || p.sterf.plaats ? 1 : 0) + p.gebeurtenissen.length;
  for (const [, f] of fam) gebeurtenissen += f.huwelijk ? 1 : 0;
  return {
    ok: true,
    personen: indi.size,
    gezinnen: fam.size,
    gebeurtenissen,
    regels: aantalLijnen,
    problemen,
    schoon: problemen.length === 0,
    export: exportTekst,
    export_schoon: na.problemen.length === 0,
    export_problemen: na.problemen,
  };
}

/* ===== EINDE EIGEN WEERGAVEN ===== */

/* ---------------------------------------------------------------- sessies */

function hashWachtwoord(wachtwoord, zout = crypto.randomBytes(16).toString('hex')) {
  const afdruk = crypto.scryptSync(String(wachtwoord), zout, 64).toString('hex');
  return `scrypt$${zout}$${afdruk}`;
}
function checkWachtwoord(wachtwoord, opgeslagen) {
  if (!opgeslagen || !opgeslagen.startsWith('scrypt$')) return false;
  const [, zout, afdruk] = opgeslagen.split('$');
  const berekend = crypto.scryptSync(String(wachtwoord), zout, 64);
  const verwacht = Buffer.from(afdruk, 'hex');
  return berekend.length === verwacht.length && crypto.timingSafeEqual(berekend, verwacht);
}

function koekjes(req) {
  const uit = {};
  for (const deel of String(req.headers.cookie || '').split(';')) {
    const i = deel.indexOf('=');
    if (i < 0) continue;
    uit[deel.slice(0, i).trim()] = decodeURIComponent(deel.slice(i + 1).trim());
  }
  return uit;
}
const ROLLEN = { kijker: 1, bijdrager: 2, beheerder: 3 };
const ROL_TEKST = {
  kijker: 'Kijker — mag lezen',
  bijdrager: 'Bijdrager — mag personen en foto\'s toevoegen en wijzigen',
  beheerder: 'Beheerder — alles, inclusief accounts en instellingen',
};
const rolVan = (r) => (ROLLEN[r] ? r : 'kijker');

/** Een sessie levert altijd de actuele rol op: deactiveren werkt direct door. */
function sessie(req) {
  const token = koekjes(req).stamboom_sessie;
  if (!token) return null;
  const r = db.prepare(`
    SELECT s.token, s.verloopt, s.gebruiker AS sessie_naam, s.gebruiker_id,
           g.naam, g.rol, g.actief
    FROM sessies s LEFT JOIN gebruikers g ON g.id = s.gebruiker_id
    WHERE s.token = ?`).get(token);
  if (!r || r.verloopt < Date.now()) return null;
  if (r.gebruiker_id && (!r.naam || !r.actief)) return null;
  return {
    token: r.token,
    gebruiker_id: r.gebruiker_id || null,
    gebruiker: r.naam || r.sessie_naam || 'beheerder',
    // Een sessie van vóór de gebruikerslijst was per definitie de beheerder.
    rol: r.gebruiker_id ? rolVan(r.rol) : 'beheerder',
    verloopt: r.verloopt,
  };
}
function nieuweSessie(res, gebruiker) {
  const token = crypto.randomBytes(32).toString('hex');
  const verloopt = Date.now() + 30 * 24 * 3600 * 1000;
  db.prepare('INSERT INTO sessies (token, gebruiker, gebruiker_id, verloopt) VALUES (?, ?, ?, ?)')
    .run(token, gebruiker ? gebruiker.naam : 'beheerder', gebruiker && gebruiker.id ? gebruiker.id : null, verloopt);
  const beveiligd = String(process.env.KOEKJE_BEVEILIGD || '0') === '1' ? '; Secure' : '';
  res.setHeader('set-cookie', `stamboom_sessie=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 3600}${beveiligd}`);
}
// Per adres én per account, zodat één iemand die blijft proberen de rest niet blokkeert.
const loginPogingen = new Map();
function magProberen(sleutelPoging) {
  const nuMs = Date.now();
  const lijst = (loginPogingen.get(sleutelPoging) || []).filter((t) => nuMs - t < 60_000);
  loginPogingen.set(sleutelPoging, lijst);
  return lijst.length < 8;
}
function noteerPoging(sleutelPoging) {
  const lijst = loginPogingen.get(sleutelPoging) || [];
  lijst.push(Date.now());
  loginPogingen.set(sleutelPoging, lijst);
}

/* ---------------------------------------------------------------- logboek */

function logActie(s, actie, doel = '', details = '', ip = '') {
  try {
    db.prepare('INSERT INTO logboek (tijd, gebruiker, rol, actie, doel, details, ip) VALUES (?,?,?,?,?,?,?)')
      .run(nu(), String((s && s.gebruiker) || 'gast'), String((s && s.rol) || ''), String(actie).slice(0, 60),
        String(doel == null ? '' : doel).slice(0, 200), String(details == null ? '' : details).slice(0, 500),
        String(ip == null ? '' : ip).slice(0, 60));
  } catch (e) {
    console.error('[stamboom] logboek mislukt:', e.message);
  }
}

/* -------------------------------------------------------------- gebruikers */

const isBeheerder = (s) => Boolean(s) && s.rol === 'beheerder';
const magWijzigen = (s) => Boolean(s) && ROLLEN[s.rol] >= 2;

function gebruikersLijst() {
  return db.prepare(`SELECT id, naam, rol, aangemaakt, laatste_login, actief FROM gebruikers ORDER BY
    CASE rol WHEN 'beheerder' THEN 0 WHEN 'bijdrager' THEN 1 ELSE 2 END, naam COLLATE NOCASE`).all();
}
function aantalBeheerders() {
  return db.prepare("SELECT COUNT(*) AS n FROM gebruikers WHERE rol = 'beheerder' AND actief = 1").get().n;
}

/**
 * Zorgt dat er altijd een beheerdersaccount is. Bij een verse installatie komt
 * het wachtwoord uit ADMIN_PASSWORD of wordt het weggeschreven naar data/.
 */
function zorgGebruikers() {
  const bestaand = db.prepare('SELECT COUNT(*) AS n FROM gebruikers').get().n;
  if (bestaand > 0) {
    // Oude installaties: het wachtwoord in `instellingen` is van de beheerder.
    const beheerder = db.prepare("SELECT * FROM gebruikers WHERE rol = 'beheerder' ORDER BY id LIMIT 1").get();
    if (beheerder && !beheerder.wachtwoord_hash && sleutel('admin_hash')) {
      db.prepare('UPDATE gebruikers SET wachtwoord_hash = ? WHERE id = ?').run(sleutel('admin_hash'), beheerder.id);
    }
    return;
  }
  let afdruk = sleutel('admin_hash');
  if (!afdruk) {
    const uitEnv = process.env.ADMIN_PASSWORD;
    const wachtwoord = uitEnv || crypto.randomBytes(9).toString('base64url');
    afdruk = hashWachtwoord(wachtwoord);
    zetSleutel('admin_hash', afdruk);
    if (!uitEnv) {
      fs.writeFileSync(path.join(DATA, 'admin-wachtwoord.txt'), `${wachtwoord}\n`, { mode: 0o600 });
      console.log(`[stamboom] Beheerderswachtwoord aangemaakt: zie ${path.join(DATA, 'admin-wachtwoord.txt')}`);
    }
  }
  db.prepare("INSERT INTO gebruikers (naam, wachtwoord_hash, rol, aangemaakt) VALUES ('beheerder', ?, 'beheerder', ?)")
    .run(afdruk, nu());
}
zorgGebruikers();

/* ---------------------------------------------------------------- GEDCOM */

function gedcomDatum(d) {
  const t = String(d || '').trim();
  if (!t) return '';
  const iso = datumIso(t);
  let m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return `${Number(m[3])} ${['JAN', 'FEB', 'MRT', 'APR', 'MEI', 'JUN', 'JUL', 'AUG', 'SEP', 'OKT', 'NOV', 'DEC'][Number(m[2]) - 1]} ${m[1]}`;
  m = iso.match(/^(\d{4})-(\d{2})$/);
  if (m) return `${['JAN', 'FEB', 'MRT', 'APR', 'MEI', 'JUN', 'JUL', 'AUG', 'SEP', 'OKT', 'NOV', 'DEC'][Number(m[2]) - 1]} ${m[1]}`;
  if (/^\d{4}$/.test(iso)) return iso;
  return t.toUpperCase();
}
function gedcomVanAlles() {
  const personen = db.prepare('SELECT * FROM personen ORDER BY id').all();
  const relaties = db.prepare('SELECT * FROM relaties ORDER BY id').all();
  let famTeller = 0;

  // Ouders per kind
  const perKind = new Map();
  for (const r of relaties.filter((x) => x.soort === 'ouder')) {
    if (!perKind.has(r.persoon_a)) perKind.set(r.persoon_a, []);
    perKind.get(r.persoon_a).push(r.persoon_b);
  }
  // Partnerrelaties leveren een gezin; kinderen worden eraan gehangen via hun ouders.
  const famPerPaar = new Map();
  const maakGezin = (a, b) => {
    const k = [a, b].sort((x, y) => x - y).join('|');
    if (!famPerPaar.has(k)) {
      famTeller += 1;
      famPerPaar.set(k, { id: `@F${famTeller}@`, a, b, kinderen: [], huwelijk: null });
    }
    return famPerPaar.get(k);
  };
  for (const r of relaties.filter((x) => x.soort === 'partner')) {
    const g = maakGezin(r.persoon_a, r.persoon_b);
    g.huwelijk = g.huwelijk || { datum: r.datum, plaats: r.plaats, status: r.status };
  }
  for (const [kind] of perKind) {
    const os = oudersVan(kind);
    const pa = os.find((o) => o.rol === 'vader' || o.persoon.geslacht === 'm') || os[0];
    const ma = os.find((o) => o !== pa) || null;
    if (pa && ma) {
      maakGezin(pa.persoon.id, ma.persoon.id).kinderen.push(kind);
    } else {
      const ouder = pa || ma;
      if (!ouder) continue;
      const k = `alleen|${ouder.persoon.id}`;
      if (!famPerPaar.has(k)) {
        famTeller += 1;
        famPerPaar.set(k, { id: `@F${famTeller}@`, a: ouder.persoon.id, b: null, kinderen: [], huwelijk: null });
      }
      famPerPaar.get(k).kinderen.push(kind);
    }
  }
  const famLijst = [...famPerPaar.values()];
  const famVan = new Map();
  famLijst.forEach((g, i) => {
    const alsKind = famLijst[i].kinderen;
    for (const k of alsKind) famVan.set(k, g.id);
  });

  const regels = [];
  const kop = (niveau, tag, waarde) => regels.push(`${niveau} ${tag}${waarde ? ' ' + waarde : ''}`);
  kop(0, 'HEAD');
  kop(1, 'SOUR', 'Werdens Stamboom');
  kop(1, 'GEDC');
  kop(2, 'VERS', '5.5.1');
  kop(2, 'FORM', 'LINEAGE-LINKED');
  kop(3, 'VERS', '5.5.1');
  kop(1, 'CHAR', 'UTF-8');
  kop(1, 'DATE', gedcomDatum(new Date().toISOString().slice(0, 10)));
  for (const p of personen) {
    kop(0, '@I' + p.id + '@', 'INDI');
    // Privé-regel: bij een levend persoon laten we (standaard) geboortedatum,
    // woonplaats en notities weg. De naam en het geslacht blijven staan.
    const verborgen = priveLevenden() && !p.sterfdatum;
    if (p.voornamen || p.achternaam) {
      kop(1, 'NAME', [p.voornamen, p.tussenvoegsels ? '/' + p.tussenvoegsels + ' ' + p.achternaam + '/' : p.achternaam ? '/' + p.achternaam + '/' : ''].filter(Boolean).join(' ').trim());
      if (p.voornamen) kop(2, 'GIVN', p.voornamen);
      if (p.achternaam) kop(2, 'SURN', [p.tussenvoegsels, p.achternaam].filter(Boolean).join(' '));
    }
    kop(1, 'SEX', p.geslacht === 'v' ? 'F' : p.geslacht === 'm' ? 'M' : 'U');
    if (!verborgen && (p.geboortedatum || p.geboorteplaats)) {
      kop(1, 'BIRT');
      if (p.geboortedatum) kop(2, 'DATE', gedcomDatum(p.geboortedatum));
      if (p.geboorteplaats) kop(2, 'PLAC', p.geboorteplaats);
    }
    if (p.sterfdatum || p.sterfplaats) {
      kop(1, 'DEAT');
      if (p.sterfdatum) kop(2, 'DATE', gedcomDatum(p.sterfdatum));
      if (p.sterfplaats) kop(2, 'PLAC', p.sterfplaats);
    }
    if (p.beroep) { kop(1, 'OCCU', p.beroep); }
    if (p.bio && !verborgen) { kop(1, 'NOTE', p.bio.replace(/\r?\n/g, ' ')); }
    if (famVan.get(p.id) || famLijst.some((g) => g.a === p.id || g.b === p.id)) {
      kop(1, 'FAMC', famVan.get(p.id) || '');
      for (const g of famLijst.filter((x) => x.a === p.id || x.b === p.id)) kop(1, 'FAMS', g.id);
    }
  }
  for (const g of famLijst) {
    kop(0, g.id, 'FAM');
    if (g.a) kop(1, 'HUSB', '@I' + g.a + '@');
    if (g.b) kop(1, 'WIFE', '@I' + g.b + '@');
    if (g.huwelijk && (g.huwelijk.datum || g.huwelijk.plaats)) {
      kop(1, 'MARR');
      if (g.huwelijk.datum) kop(2, 'DATE', gedcomDatum(g.huwelijk.datum));
      if (g.huwelijk.plaats) kop(2, 'PLAC', g.huwelijk.plaats);
    }
    for (const k of g.kinderen) kop(1, 'CHIL', '@I' + k + '@');
  }
  kop(0, 'TRLR');
  return regels.join('\n') + '\n';
}

/** Een GEDCOM-naam is `Voornamen/Achternaam/`, maar de spatie vóór de streep ontbreekt vaak
 *  (`Thomas Johannes Jacobus/Werdens/`). Haal achternaam en voornamen er dus zelf uit; een
 *  expliciete `2 GIVN`/`2 SURN` gaat vóór wat tussen de strepen staat. */
function gedcomNaam(naamIn, givn = '', surn = '') {
  const tekst = String(naamIn || '').replace(/\s+/g, ' ').trim();
  const m = tekst.match(/^([^/]*)\/([^/]*)(?:\/(.*))?$/);
  let voor = m ? m[1].trim() : tekst.replace(/\//g, ' ');
  let achter = m ? m[2].trim() : '';
  const schoner = (s) => String(s || '').replace(/\//g, ' ').replace(/\s+/g, ' ').trim();
  if (schoner(givn)) voor = schoner(givn);
  if (schoner(surn)) achter = schoner(surn);
  if (!achter && !m) {
    // Geen strepen en geen SURN: `Achternaam, Voornamen` of anders alles als voornamen (nooit weggooien).
    const komma = voor.match(/^([^,]+),\s*(.+)$/);
    if (komma) { achter = komma[1].trim(); voor = komma[2].trim(); }
  }
  return { voornamen: schoner(voor), achternaam: schoner(achter) };
}

/** GEDCOM-tags die geen persoonsveld zijn maar een eigen gebeurtenis. */
const GEDCOM_GEBEURTENIS = { CHR: 'doop', BAPM: 'doop', BURI: 'begraven', CREM: 'begraven', RESI: 'verhuizing' };

/** Leest een GEDCOM 5.5.1-bestand en voegt de personen/gezinnen toe. */
function importeerGedcom(tekst) {
  const regels = String(tekst).split(/\r?\n/);
  const indi = new Map();
  const fam = new Map();
  let huidig = null;
  let laatsteTag = null;
  for (const regel of regels) {
    const m = regel.match(/^(\d+)\s+(@[^@]+@)?\s*([A-Za-z_]+)(?:\s+(.*))?$/);
    if (!m) continue;
    const niveau = Number(m[1]);
    const kenteken = m[2];
    const tag = m[3].toUpperCase();
    const waarde = (m[4] || '').trim();
    if (niveau === 0) {
      laatsteTag = null;
      if (kenteken && tag === 'INDI') {
        huidig = { id: kenteken, type: 'INDI', naam: '', givn: '', surn: '', nick: '', sex: '', geb: '', gebpl: '', sterf: '', sterfpl: '', beroep: '', notitie: '', ouders: null, gezinnen: [], gebeurtenissen: [] };
        indi.set(kenteken, huidig);
      } else if (kenteken && tag === 'FAM') {
        huidig = { id: kenteken, type: 'FAM', man: null, vrouw: null, kinderen: [], huw: '', huwpl: '' };
        fam.set(kenteken, huidig);
      } else {
        huidig = null;
      }
      continue;
    }
    if (!huidig) continue;
    if (niveau === 1) laatsteTag = tag;
    const waar = huidig;
    const bewaar = (veld, tekstWaarde = waarde) => {
      if (waar[veld] === undefined || waar[veld] === '') waar[veld] = tekstWaarde;
    };
    if (waar.type === 'INDI') {
      const laatsteExtra = () => waar.gebeurtenissen[waar.gebeurtenissen.length - 1];
      if (tag === 'NAME') { waar.naam = waarde.replace(/\s+/g, ' ').trim(); laatsteTag = 'NAME'; }
      else if (tag === 'GIVN' && laatsteTag === 'NAME') waar.givn = waarde;
      else if (tag === 'SURN' && laatsteTag === 'NAME') waar.surn = waarde;
      else if (tag === 'NICK' && (laatsteTag === 'NAME' || niveau === 1)) waar.nick = waarde;
      else if (tag === 'SEX') waar.sex = waarde;
      else if (tag === 'DATE' && laatsteTag === 'BIRT') bewaar('geb');
      else if (tag === 'PLAC' && laatsteTag === 'BIRT') bewaar('gebpl');
      else if (tag === 'DATE' && laatsteTag === 'DEAT') bewaar('sterf');
      else if (tag === 'PLAC' && laatsteTag === 'DEAT') bewaar('sterfpl');
      else if (tag === 'OCCU') bewaar('beroep');
      else if (tag === 'NOTE') bewaar('notitie', (waar.notitie ? waar.notitie + ' ' : '') + waarde);
      else if (tag === 'FAMC') waar.ouders = waarde;
      else if (tag === 'FAMS') waar.gezinnen.push(waarde);
      else if (GEDCOM_GEBEURTENIS[tag]) {
        waar.gebeurtenissen.push({ soort: GEDCOM_GEBEURTENIS[tag], datum: '', plaats: '' });
        laatsteTag = tag;
      } else if (laatsteTag && GEDCOM_GEBEURTENIS[laatsteTag] && waar.gebeurtenissen.length) {
        if (tag === 'DATE') laatsteExtra().datum = waarde;
        else if (tag === 'PLAC') laatsteExtra().plaats = waarde;
      }
    } else {
      if (tag === 'HUSB') waar.man = waarde;
      else if (tag === 'WIFE') waar.vrouw = waarde;
      else if (tag === 'CHIL') waar.kinderen.push(waarde);
      else if (tag === 'DATE' && laatsteTag === 'MARR') bewaar('huw');
      else if (tag === 'PLAC' && laatsteTag === 'MARR') bewaar('huwpl');
      else if (niveau === 1 && ['MARR', 'DIV', 'ENGA'].includes(tag)) laatsteTag = tag;
    }
  }

  const isoVan = (gedcomTekst) => {
    const maanden = { JAN: '01', FEB: '02', MRT: '03', MAR: '03', APR: '04', MEI: '05', MAY: '05', JUN: '06', JUL: '07', AUG: '08', SEP: '09', OKT: '10', OCT: '10', NOV: '11', DEC: '12' };
    const t = String(gedcomTekst || '').toUpperCase().replace(/^(ABT|BEF|AFT|EST|CAL)\s+/, '').trim();
    let m = t.match(/^(\d{1,2})\s+([A-Z]{3})\s+(\d{4})$/);
    if (m) return `${m[3]}-${maanden[m[2]] || '01'}-${m[1].padStart(2, '0')}`;
    m = t.match(/^([A-Z]{3})\s+(\d{4})$/);
    if (m) return `${m[2]}-${maanden[m[1]] || '01'}`;
    if (/^\d{4}$/.test(t)) return t;
    return gedcomTekst || '';
  };

  let toegevoegd = 0;
  let bijgewerkt = 0;
  let gebeurtenissen = 0;
  const nieuweIds = new Map();
  const zoekBestaand = (voor, achter) => {
    if (!voor && !achter) return null;
    return db.prepare(`SELECT id FROM personen WHERE lower(voornamen)=lower(?) AND lower(tussenvoegsels||' '||achternaam)=lower(?) OR (lower(voornamen)=lower(?) AND lower(achternaam)=lower(?)) LIMIT 1`)
      .get(voor, achter, voor, achter) || null;
  };
  const splits = (surn) => {
    const delen = String(surn || '').split(/\s+/).filter(Boolean);
    if (delen.length <= 1) return ['', delen[0] || ''];
    return [delen.slice(0, -1).join(' '), delen[delen.length - 1]];
  };
  const zonderSpaties = (s) => String(s || '').toLowerCase().replace(/\s+/g, '');
  /** Een rij die een eerdere import zónder achternaam achterliet (de naam werd afgekapt). */
  const zoekBeschadigd = (voor, achter, geboorte) => {
    if (!achter) return null;
    const kandidaten = db.prepare(`SELECT id, voornamen, achternaam, geboortedatum FROM personen
      WHERE achternaam = '' AND tussenvoegsels = '' AND voornamen <> ''`).all();
    const nieuw = zonderSpaties(voor + achter);
    for (const k of kandidaten) {
      const oud = zonderSpaties(k.voornamen);
      const past = nieuw.startsWith(oud) || oud.startsWith(zonderSpaties(voor)) || zonderSpaties(voor).startsWith(oud);
      if (!past) continue;
      if (geboorte && k.geboortedatum && k.geboortedatum !== geboorte) continue;
      return k;
    }
    return null;
  };
  /** Vult alleen wat leeg is; nooit bestaande inhoud overschrijven. */
  const vulAan = (persoonId, waarden, { vervangVoornamen = null } = {}) => {
    const kolommen = [];
    const waardenLijst = [];
    for (const [k, v] of Object.entries(waarden)) {
      if (!v) continue;
      const rij = db.prepare(`SELECT ${k} AS v FROM personen WHERE id = ?`).get(persoonId);
      if (!rij || String(rij.v || '').trim() !== '') continue;
      kolommen.push(`${k} = ?`);
      waardenLijst.push(v);
    }
    if (vervangVoornamen !== null) {
      kolommen.push('voornamen = ?');
      waardenLijst.push(vervangVoornamen);
    }
    if (!kolommen.length) return 0;
    db.prepare(`UPDATE personen SET ${kolommen.join(', ')}, gewijzigd = ? WHERE id = ?`)
      .run(...waardenLijst, nu(), persoonId);
    return kolommen.length;
  };
  const bewaarGebeurtenissen = (persoonId, lijst) => {
    for (const ev of lijst || []) {
      if (!ev.datum && !ev.plaats) continue;
      const datum = isoVan(ev.datum);
      const bestaat = db.prepare('SELECT id FROM gebeurtenissen WHERE persoon_id = ? AND soort = ? AND datum = ? AND plaats = ?')
        .get(persoonId, ev.soort, datum, ev.plaats);
      if (bestaat) continue;
      db.prepare('INSERT INTO gebeurtenissen (persoon_id, soort, datum, plaats, omschrijving) VALUES (?,?,?,?,?)')
        .run(persoonId, ev.soort, datum, ev.plaats, 'Uit GEDCOM-import');
      gebeurtenissen += 1;
    }
  };
  for (const [kenteken, p] of indi) {
    const { voornamen, achternaam } = gedcomNaam(p.naam, p.givn, p.surn);
    const [tussen, achter] = splits(achternaam);
    const geboorte = isoVan(p.geb);
    const waarden = {
      roepnaam: p.nick, geslacht: p.sex === 'F' ? 'v' : p.sex === 'M' ? 'm' : '',
      tussenvoegsels: tussen, achternaam: achter,
      geboortedatum: geboorte, geboorteplaats: p.gebpl,
      sterfdatum: isoVan(p.sterf), sterfplaats: p.sterfpl, beroep: p.beroep, bio: p.notitie,
    };
    const bestaand = zoekBestaand(voornamen, [tussen, achter].filter(Boolean).join(' '));
    if (bestaand) {
      nieuweIds.set(kenteken, bestaand.id);
      if (vulAan(bestaand.id, waarden)) bijgewerkt += 1;
      bewaarGebeurtenissen(bestaand.id, p.gebeurtenissen);
      continue;
    }
    // Een eerdere import liet hier een achternaamloze, afgekapte naam achter: aanvullen, geen dubbel.
    const beschadigd = zoekBeschadigd(voornamen, achter, geboorte);
    if (beschadigd) {
      nieuweIds.set(kenteken, beschadigd.id);
      const voller = zonderSpaties(voornamen) !== zonderSpaties(beschadigd.voornamen) ? voornamen : null;
      if (vulAan(beschadigd.id, waarden, { vervangVoornamen: voller })) bijgewerkt += 1;
      bewaarGebeurtenissen(beschadigd.id, p.gebeurtenissen);
      continue;
    }
    const r = db.prepare(`INSERT INTO personen (voornamen, roepnaam, tussenvoegsels, achternaam, geslacht,
      geboortedatum, geboorteplaats, sterfdatum, sterfplaats, beroep, bio, aangemaakt, gewijzigd)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      voornamen, p.nick, tussen, achter, p.sex === 'F' ? 'v' : p.sex === 'M' ? 'm' : '',
      geboorte, p.gebpl, isoVan(p.sterf), p.sterfpl, p.beroep, p.notitie, nu(), nu());
    nieuweIds.set(kenteken, Number(r.lastInsertRowid));
    bewaarGebeurtenissen(Number(r.lastInsertRowid), p.gebeurtenissen);
    toegevoegd += 1;
  }
  let relaties = 0;
  for (const [, g] of fam) {
    const kinderen = g.kinderen.map((k) => nieuweIds.get(k)).filter(Boolean);
    const ouders = [g.man, g.vrouw].map((k) => nieuweIds.get(k)).filter(Boolean);
    for (const ouder of ouders) {
      const rol = ouder === nieuweIds.get(g.man) ? 'vader' : 'moeder';
      for (const kind of kinderen) {
        if (kind === ouder) continue;
        const bestaat = db.prepare(`SELECT id FROM relaties WHERE soort='ouder' AND persoon_a=? AND persoon_b=?`).get(kind, ouder);
        if (bestaat) continue;
        db.prepare(`INSERT INTO relaties (soort, persoon_a, persoon_b, rol) VALUES ('ouder', ?, ?, ?)`).run(kind, ouder, rol);
        relaties += 1;
      }
    }
    if (ouders.length === 2) {
      const [a, b] = ouders;
      const bestaat = db.prepare(`SELECT id FROM relaties WHERE soort='partner' AND ((persoon_a=? AND persoon_b=?) OR (persoon_a=? AND persoon_b=?))`).get(a, b, b, a);
      if (!bestaat) {
        db.prepare(`INSERT INTO relaties (soort, persoon_a, persoon_b, datum, plaats, status) VALUES ('partner',?,?,?,?,?)`)
          .run(a, b, isoVan(g.huw), g.huwpl, g.huw ? 'huwelijk' : '');
        relaties += 1;
      }
    }
  }
  return { personen: toegevoegd, bijgewerkt, relaties, gebeurtenissen };
}

/* ---------------------------------------------------------------- routes */

/** Persoon met de meeste voorouders: het natuurlijke vertrekpunt voor de stamboom. */
function middenPersoon() {
  const familieNaam = sleutel('familie_naam', '').toLowerCase();
  const kandidaten = db.prepare(`SELECT id, achternaam, geboortedatum,
      trim(tussenvoegsels || ' ' || achternaam) AS volledige_achternaam
    FROM personen ORDER BY id DESC LIMIT 200`).all();
  const scores = [];
  for (const k of kandidaten) {
    let aantal = 0;
    let diepte = 0;
    let laag = [k.id];
    const gezien = new Set([k.id]);
    for (let g = 1; g <= 5 && laag.length; g++) {
      const volgend = [];
      for (const id of laag) {
        for (const o of oudersVan(id)) {
          if (gezien.has(o.persoon.id)) continue;
          gezien.add(o.persoon.id);
          volgend.push(o.persoon.id);
          // Diepere generaties wegen zwaarder: een lange rechte tak is een betere blikvanger
          // dan veel ouders waarvan de rest onbekend is.
          aantal += 6 - g;
        }
      }
      if (volgend.length) diepte = g;
      laag = volgend;
    }
    if (familieNaam && (String(k.achternaam || '').toLowerCase() === familieNaam
      || String(k.volledige_achternaam || '').toLowerCase().endsWith(familieNaam))) aantal += 25;
    scores.push({ id: k.id, score: aantal * 10 + diepte, geb: k.geboortedatum || '9999' });
  }
  // Hoogste score wint; bij een gelijke score het oudste persoon — die zit midden in de
  // boom, terwijl een kleuter onderaan geen nakomelingen heeft om te tonen.
  scores.sort((a, b) => b.score - a.score || String(a.geb).localeCompare(String(b.geb)));
  return scores.length ? scores[0].id : null;
}

function overzicht() {
  const aantal = (sql, ...p) => db.prepare(sql).get(...p).n;
  const totaal = aantal('SELECT COUNT(*) AS n FROM personen');
  const mannen = aantal("SELECT COUNT(*) AS n FROM personen WHERE geslacht='m'");
  const vrouwen = aantal("SELECT COUNT(*) AS n FROM personen WHERE geslacht='v'");
  const levend = aantal("SELECT COUNT(*) AS n FROM personen WHERE sterfdatum=''");
  const generaties = db.prepare(`SELECT MIN(geboortejaar) AS van, MAX(geboortejaar) AS tot FROM (SELECT CAST(substr(geboortedatum,1,4) AS INTEGER) AS geboortejaar FROM personen WHERE geboortedatum GLOB '[0-9][0-9][0-9][0-9]*')`).get();
  const oudste = db.prepare(`SELECT * FROM personen WHERE geboortedatum != '' ORDER BY geboortedatum LIMIT 1`).get();
  const recent = db.prepare('SELECT * FROM personen ORDER BY id DESC LIMIT 8').all().map(leesPersoon);
  const topAchternamen = db.prepare(`SELECT achternaam, COUNT(*) AS n FROM personen WHERE achternaam != '' GROUP BY lower(achternaam) ORDER BY n DESC LIMIT 6`).all();
  const plaatsen = db.prepare(`SELECT geboorteplaats AS plaats, COUNT(*) AS n FROM personen WHERE geboorteplaats != '' GROUP BY lower(geboorteplaats) ORDER BY n DESC LIMIT 6`).all();
  const fotos = aantal('SELECT COUNT(*) AS n FROM fotos');
  const bronnen = aantal('SELECT COUNT(*) AS n FROM bronnen');
  const gebeurtenissen = aantal('SELECT COUNT(*) AS n FROM gebeurtenissen');
  const wortels = db.prepare(`SELECT p.* FROM personen p WHERE NOT EXISTS (SELECT 1 FROM relaties r WHERE r.soort='ouder' AND r.persoon_a = p.id) AND EXISTS (SELECT 1 FROM relaties r WHERE r.soort='ouder' AND r.persoon_b = p.id) ORDER BY p.geboortedatum LIMIT 6`).all().map(leesPersoon);
  return {
    app: sleutel('app_naam', 'Werdens Stamboom'),
    familie_naam: sleutel('familie_naam', ''),
    ondertitel: sleutel('ondertitel', 'Jouw familie, jouw verhaal'),
    versie: VERSIE,
    totaal, mannen, vrouwen, levend, fotos, bronnen, gebeurtenissen,
    relaties: aantal('SELECT COUNT(*) AS n FROM relaties'),
    van: generaties && generaties.van ? generaties.van : null,
    tot: generaties && generaties.tot ? generaties.tot : null,
    oudste: oudste ? leesPersoon(oudste) : null,
    midden: middenPersoon(),
    recent, topAchternamen, plaatsen, wortels,
    openbaar: OPENBAAR,
  };
}

function persoonVolledig(id) {
  const p = persoon(id);
  if (!p) return null;
  return {
    persoon: p,
    ouders: oudersVan(id),
    partners: partnersVan(id),
    kinderen: kinderenVan(id),
    broers_zussen: broersZussen(id),
    gebeurtenissen: gebeurtenissenVan(id),
    fotos: fotosVan(id),
    getagd_op: getagdOp(id),
    bronnen: db.prepare(`SELECT DISTINCT b.* FROM bronnen b JOIN gebeurtenissen g ON g.bron_id=b.id WHERE g.persoon_id=?`).all(heel(id)),
  };
}

function zoekPersonen({ q = '', geslacht = '', levend = '', sorteer = 'naam', limit = 60, offset = 0 }) {
  const waar = [];
  const p = [];
  const term = String(q || '').trim();
  if (term) {
    const like = '%' + term.toLowerCase() + '%';
    waar.push(`(lower(voornamen||' '||tussenvoegsels||' '||achternaam) LIKE ? OR lower(roepnaam) LIKE ? OR lower(geboorteplaats) LIKE ? OR lower(beroep) LIKE ? OR lower(bio) LIKE ?)`);
    p.push(like, like, like, like, like);
  }
  if (geslacht === 'm' || geslacht === 'v') { waar.push('geslacht = ?'); p.push(geslacht); }
  if (levend === 'ja') waar.push("sterfdatum = ''");
  if (levend === 'nee') waar.push("sterfdatum != ''");
  const order = {
    naam: "achternaam COLLATE NOCASE, voornamen COLLATE NOCASE",
    geboorte: "CASE WHEN geboortedatum='' THEN 1 ELSE 0 END, geboortedatum",
    recent: 'id DESC',
  }[sorteer] || 'achternaam COLLATE NOCASE, voornamen COLLATE NOCASE';
  const waarSql = waar.length ? 'WHERE ' + waar.join(' AND ') : '';
  const totaal = db.prepare(`SELECT COUNT(*) AS n FROM personen ${waarSql}`).get(...p).n;
  const rijen = db.prepare(`SELECT * FROM personen ${waarSql} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...p, Math.min(200, Math.max(1, heel(limit) || 60)), Math.max(0, heel(offset) || 0));
  return { totaal, personen: rijen.map(leesPersoon) };
}

// Zonder systemd (of in tests) herstarten we niet: dan blijft het antwoord geldig
// en is er niets dat het proces onder de voeten wegtrekt.
const MAG_HERSTARTEN = process.env.STAMBOOM_GEEN_HERSTART !== '1' && !process.env.NODE_TEST_CONTEXT;

async function verwerk(req, res) {
  const ip = req.socket.remoteAddress || '';
  let url;
  try {
    url = new URL(String(req.url || '/').replace(/^\/+/, '/'), 'http://localhost');
  } catch {
    return fout(res, 400, 'Ongeldig adres');
  }
  const pad = decodeURIComponent(url.pathname);
  const methode = req.method || 'GET';
  const s = sessie(req);
  const schrijf = methode !== 'GET' && methode !== 'HEAD';
  const magLezen = Boolean(s) || OPENBAAR;
  // Privé-regel per verzoek: gasten en kijkers krijgen levenden afgeschermd.
  priveActief = priveLevenden() && !magWijzigen(s);

  if (pad === '/healthz') return json(res, 200, { ok: true, versie: VERSIE });
  if (pad === '/api/versie') return json(res, 200, { versie: VERSIE, app: 'Werdens Stamboom' });

  if (pad === '/api/login' && methode === 'POST') {
    let body;
    try { body = await leesBody(req, 4096); } catch { return fout(res, 400, 'Ongeldig verzoek'); }
    const naamIn = String(body.naam || '').trim() || 'beheerder';
    const pogingSleutel = `${ip}|${naamIn.toLowerCase()}`;
    if (!magProberen(pogingSleutel)) return fout(res, 429, 'Te veel pogingen; wacht een minuut.');
    noteerPoging(pogingSleutel);
    const gebruiker = db.prepare('SELECT * FROM gebruikers WHERE naam = ? COLLATE NOCASE').get(naamIn);
    let gelukt = false;
    if (gebruiker) gelukt = Boolean(gebruiker.actief) && checkWachtwoord(body.wachtwoord || '', gebruiker.wachtwoord_hash);
    // Compatibel met een installatie van vóór de gebruikerslijst.
    else if (naamIn.toLowerCase() === 'beheerder') gelukt = checkWachtwoord(body.wachtwoord || '', sleutel('admin_hash'));

    if (!gelukt) {
      logActie(s, 'inloggen-mislukt', naamIn, 'onjuist wachtwoord of account uit', ip);
      return fout(res, 401, 'Onjuiste naam of wachtwoord');
    }
    if (gebruiker) {
      db.prepare('UPDATE gebruikers SET laatste_login = ? WHERE id = ?').run(nu(), gebruiker.id);
    }
    nieuweSessie(res, gebruiker ? { id: gebruiker.id, naam: gebruiker.naam } : { id: null, naam: 'beheerder' });
    logActie({ gebruiker: gebruiker ? gebruiker.naam : 'beheerder', rol: gebruiker ? rolVan(gebruiker.rol) : 'beheerder' },
      'inloggen', gebruiker ? gebruiker.naam : 'beheerder', 'geslaagd', ip);
    return json(res, 200, { ok: true, rol: gebruiker ? rolVan(gebruiker.rol) : 'beheerder' });
  }
  if (pad === '/api/logout' && methode === 'POST') {
    const token = koekjes(req).stamboom_sessie;
    if (token) db.prepare('DELETE FROM sessies WHERE token = ?').run(token);
    if (s) logActie(s, 'uitloggen', s.gebruiker, '', ip);
    res.setHeader('set-cookie', 'stamboom_sessie=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
    return json(res, 200, { ok: true });
  }
  if (pad === '/api/ik') {
    return json(res, 200, {
      ingelogd: Boolean(s),
      gebruiker: s ? s.gebruiker : null,
      rol: s ? s.rol : null,
      rol_tekst: s ? ROL_TEKST[s.rol] : '',
      mag_wijzigen: magWijzigen(s),
      mag_beheren: isBeheerder(s),
      rollen: ROL_TEKST,
      openbaar: OPENBAAR,
    });
  }

  // Iedereen met een account mag zijn eigen wachtwoord kiezen, ook een kijker.
  if (pad === '/api/mijn-wachtwoord' && methode === 'POST') {
    if (!s) return fout(res, 401, 'Log eerst in');
    let body;
    try { body = await leesBody(req, 4096); } catch { return fout(res, 400, 'Ongeldig verzoek'); }
    if (String(body.nieuw || '').length < 8) return fout(res, 400, 'Kies een wachtwoord van minstens 8 tekens.');
    const gebruiker = s.gebruiker_id
      ? db.prepare('SELECT * FROM gebruikers WHERE id = ?').get(s.gebruiker_id)
      : null;
    const huidig = gebruiker ? gebruiker.wachtwoord_hash : sleutel('admin_hash');
    if (!checkWachtwoord(body.oud || '', huidig)) return fout(res, 403, 'Het huidige wachtwoord klopt niet.');
    const afdruk = hashWachtwoord(body.nieuw);
    if (gebruiker) db.prepare('UPDATE gebruikers SET wachtwoord_hash = ? WHERE id = ?').run(afdruk, gebruiker.id);
    else zetSleutel('admin_hash', afdruk);
    logActie(s, 'wachtwoord-gewijzigd', s.gebruiker, 'eigen account', ip);
    return json(res, 200, { ok: true });
  }

  // Vanaf hier: leesrechten nodig voor API-routes.
  if (pad.startsWith('/api/')) {
    if (schrijf && !s) return fout(res, 401, 'Log eerst in');
    if (schrijf && !magWijzigen(s)) return fout(res, 403, 'Dit account mag alleen lezen.');
    if (!schrijf && !magLezen) return fout(res, 401, 'Log eerst in');
    try {
      return await api(req, res, pad, methode, url, s, ip);
    } catch (e) {
      console.error('[stamboom] API-fout', pad, e);
      return fout(res, 500, 'Er ging iets mis bij het verwerken.');
    }
  }

  if (pad.startsWith('/media/')) {
    if (!magLezen) return fout(res, 401, 'Log eerst in');
    return stuurMedia(res, pad.slice('/media/'.length));
  }

  return stuurStatisch(req, res, pad);
}

/** Alleen voor de beheerder. */
const eisBeheerder = (res, s) => (isBeheerder(s) ? null : fout(res, 403, 'Alleen een beheerder mag dit.'));

async function api(req, res, pad, methode, url, s, ip = '') {
  /* ---- overzicht & zoeken ---- */
  if (pad === '/api/overzicht' && methode === 'GET') return json(res, 200, overzicht());
  if (pad === '/api/zoek' && methode === 'GET') {
    const q = url.searchParams;
    return json(res, 200, zoekPersonen({
      q: q.get('q') || '', geslacht: q.get('geslacht') || '', levend: q.get('levend') || '',
      sorteer: q.get('sorteer') || 'naam', limit: q.get('limit'), offset: q.get('offset'),
    }));
  }
  if (pad === '/api/stamboom' && methode === 'GET') {
    const id = heel(url.searchParams.get('persoon'));
    if (!id) return fout(res, 400, 'Geef een persoon op');
    if (!persoon(id)) return fout(res, 404, 'Persoon niet gevonden');
    const richting = url.searchParams.get('richting') === 'nakomelingen' ? 'nakomelingen' : 'voorouders';
    // 2 tot 40 generaties; 'alles' of 0 betekent: zo diep als de gegevens gaan.
    const ruw = String(url.searchParams.get('generaties') || '').toLowerCase();
    const gevraagd = ruw === 'alles' ? 0 : heel(ruw);
    const generaties = ruw === 'alles' || gevraagd === 0
      ? 40
      : Math.min(40, Math.max(2, gevraagd || 4));
    const wortel = persoon(id);
    return json(res, 200, {
      richting, generaties, wortel: KORT(wortel),
      lagen: richting === 'voorouders' ? trimLagen(voorouders(id, generaties)) : null,
      boom: richting === 'nakomelingen' ? nakomelingen(id, generaties) : null,
    });
  }
  if (pad === '/api/kwartierstaat' && methode === 'GET') {
    const id = heel(url.searchParams.get('persoon')) || middenPersoon();
    if (!id || !persoon(id)) return fout(res, 404, 'Persoon niet gevonden');
    const generaties = Math.min(5, Math.max(3, heel(url.searchParams.get('generaties')) || 4));
    return json(res, 200, kwartierstaat(id, generaties));
  }
  const mTijdlijn = pad.match(/^\/api\/tijdlijn\/(\d+)$/);
  if (mTijdlijn && methode === 'GET') {
    const d = tijdlijn(Number(mTijdlijn[1]));
    return d ? json(res, 200, d) : fout(res, 404, 'Persoon niet gevonden');
  }
  if (pad === '/api/verwantschap' && methode === 'GET') {
    const van = heel(url.searchParams.get('van'));
    const naar = heel(url.searchParams.get('naar'));
    if (!van || !naar) return fout(res, 400, 'Geef twee personen op (van en naar).');
    const u = verwantschap(van, naar);
    if (!u) return fout(res, 404, 'Persoon niet gevonden');
    return json(res, 200, u);
  }
  if (pad === '/api/gedcom' && methode === 'GET') {
    const tekst = gedcomVanAlles();
    logActie(s, 'gedcom-export', 'alle personen', `${tekst.split('\n').length} regels`, ip);
    res.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': `attachment; filename="werdens-stamboom-${new Date().toISOString().slice(0, 10)}.ged"`,
    });
    return res.end(tekst);
  }
  if (pad === '/api/gedcom' && methode === 'POST') {
    const nee = eisBeheerder(res, s);
    if (nee) return nee;
    const body = await leesBody(req, 24 * 1024 * 1024);
    if (!body.gedcom || !/0\s+HEAD/.test(body.gedcom)) return fout(res, 400, 'Dit lijkt geen GEDCOM-bestand (geen HEAD-regel).');
    const uitkomst = importeerGedcom(body.gedcom);
    logActie(s, 'gedcom-import', 'bestand',
      `${uitkomst.personen} personen, ${uitkomst.bijgewerkt} aangevuld, ${uitkomst.relaties} relaties, ${uitkomst.gebeurtenissen} gebeurtenissen`, ip);
    return json(res, 200, { ok: true, ...uitkomst });
  }
  if (pad === '/api/gedcom/controle' && methode === 'POST') {
    const body = await leesBody(req, 24 * 1024 * 1024);
    if (!body.gedcom || !/0\s+HEAD/.test(body.gedcom)) return fout(res, 400, 'Dit lijkt geen GEDCOM-bestand (geen HEAD-regel).');
    const uitkomst = controleerGedcom(body.gedcom);
    logActie(s, 'gedcom-controle', 'bestand',
      `${uitkomst.personen} personen, ${uitkomst.gezinnen} gezinnen, ${uitkomst.problemen.length} problemen`, ip);
    return json(res, 200, uitkomst);
  }

  /* ---- drukwerk ---- */
  if (pad === '/api/pdf/kwartierstaat' && methode === 'GET') {
    const q = url.searchParams;
    const id = heel(q.get('persoon')) || middenPersoon();
    if (!id || !persoon(id)) return fout(res, 404, 'Persoon niet gevonden');
    const generaties = Math.min(8, Math.max(2, heel(q.get('generaties')) || 4));
    const formaat = ['a3', 'a4', 'a5'].includes(String(q.get('formaat'))) ? String(q.get('formaat')) : 'a3';
    const stand = q.get('stand') === 'staand' ? 'staand' : 'liggend';
    const pdf = drukwerk.kwartierstaat(drukFuncs, { persoonId: id, generaties, formaat, stand });
    const buffer = pdf.eindig();
    logActie(s, 'pdf-kwartierstaat', persoon(id).naam, `${formaat} ${stand}, ${generaties} generaties`, ip);
    return stuurPdf(res, buffer, `kwartierstaat-${slug(persoon(id).naam)}-${generaties}gen.pdf`);
  }
  if (pad === '/api/pdf/boek' && methode === 'GET') {
    const q = url.searchParams;
    const id = heel(q.get('persoon')) || middenPersoon();
    if (!id || !persoon(id)) return fout(res, 404, 'Persoon niet gevonden');
    const generaties = Math.min(10, Math.max(2, heel(q.get('generaties')) || 3));
    const pdf = drukwerk.boek(drukFuncs, { persoonId: id, generaties, fotos: q.get('fotos') !== '0' });
    const buffer = pdf.eindig();
    logActie(s, 'pdf-boek', persoon(id).naam, `${generaties} generaties, ${pdf.paginas.length} pagina's`, ip);
    return stuurPdf(res, buffer, `familieboek-${slug(persoon(id).naam)}.pdf`);
  }

  /* ---- personen ---- */
  if (pad === '/api/personen' && methode === 'GET') {
    const q = url.searchParams;
    return json(res, 200, zoekPersonen({
      q: q.get('q') || '', geslacht: q.get('geslacht') || '', levend: q.get('levend') || '',
      sorteer: q.get('sorteer') || 'naam', limit: q.get('limit'), offset: q.get('offset'),
    }));
  }
  if (pad === '/api/personen' && methode === 'POST') {
    const body = await leesBody(req);
    if (!schoon(body.voornamen) && !schoon(body.achternaam)) return fout(res, 400, 'Vul minstens een voor- of achternaam in.');
    const waarden = PERSOON_VELDEN.map((v) => schoon(body[v], v === 'bio' ? 8000 : 300));
    const r = db.prepare(`INSERT INTO personen (${PERSOON_VELDEN.join(',')}, aangemaakt, gewijzigd)
      VALUES (${PERSOON_VELDEN.map(() => '?').join(',')}, ?, ?)`).run(...waarden, nu(), nu());
    const nieuw = persoonVolledig(Number(r.lastInsertRowid));
    logActie(s, 'persoon-toegevoegd', nieuw.persoon.naam, '', ip);
    return json(res, 201, nieuw);
  }

  const mPersoon = pad.match(/^\/api\/personen\/(\d+)$/);
  if (mPersoon) {
    const id = Number(mPersoon[1]);
    if (methode === 'GET') {
      const p = persoonVolledig(id);
      return p ? json(res, 200, p) : fout(res, 404, 'Persoon niet gevonden');
    }
    if (methode === 'PATCH' || methode === 'PUT') {
      const bestaand = persoon(id);
      if (!bestaand) return fout(res, 404, 'Persoon niet gevonden');
      const body = await leesBody(req);
      const velden = PERSOON_VELDEN.filter((v) => body[v] !== undefined);
      if (!velden.length) return fout(res, 400, 'Niets om te wijzigen');
      const sql = velden.map((v) => `${v} = ?`).join(', ');
      db.prepare(`UPDATE personen SET ${sql}, gewijzigd = ? WHERE id = ?`)
        .run(...velden.map((v) => schoon(body[v], v === 'bio' ? 8000 : 300)), nu(), id);
      logActie(s, 'persoon-gewijzigd', bestaand.naam, velden.join(', '), ip);
      return json(res, 200, persoonVolledig(id));
    }
    if (methode === 'DELETE') {
      const bestaand = persoon(id);
      if (!bestaand) return fout(res, 404, 'Persoon niet gevonden');
      db.prepare('DELETE FROM relaties WHERE persoon_a = ? OR persoon_b = ?').run(id, id);
      db.prepare('DELETE FROM gebeurtenissen WHERE persoon_id = ?').run(id);
      db.prepare('DELETE FROM foto_personen WHERE persoon_id = ?').run(id);
      db.prepare('DELETE FROM foto_personen WHERE foto_id IN (SELECT id FROM fotos WHERE persoon_id = ?)').run(id);
      for (const f of fotosVan(id)) {
        try { fs.unlinkSync(path.join(MEDIA, f.bestand)); } catch { /* bestand al weg */ }
      }
      db.prepare('DELETE FROM fotos WHERE persoon_id = ?').run(id);
      db.prepare('DELETE FROM personen WHERE id = ?').run(id);
      logActie(s, 'persoon-verwijderd', bestaand.naam, '', ip);
      return json(res, 200, { ok: true });
    }
  }

  /* ---- relaties ---- */
  if (pad === '/api/relaties' && methode === 'POST') {
    const body = await leesBody(req);
    const soort = body.soort === 'partner' ? 'partner' : 'ouder';
    const a = heel(body.persoon_a);
    const b = heel(body.persoon_b);
    if (!a || !b || a === b) return fout(res, 400, 'Kies twee verschillende personen.');
    if (!persoon(a) || !persoon(b)) return fout(res, 404, 'Persoon niet gevonden');
    if (soort === 'ouder') {
      if (a === b) return fout(res, 400, 'Iemand kan niet zijn eigen ouder zijn.');
      const heeft = db.prepare(`SELECT id FROM relaties WHERE soort='ouder' AND persoon_a=? AND persoon_b=?`).get(a, b);
      if (heeft) return fout(res, 409, 'Deze ouderrelatie bestaat al.');
      const rol = body.rol === 'moeder' ? 'moeder' : body.rol === 'vader' ? 'vader' : (persoon(b).geslacht === 'v' ? 'moeder' : 'vader');
      const r = db.prepare(`INSERT INTO relaties (soort, persoon_a, persoon_b, rol) VALUES ('ouder', ?, ?, ?)`).run(a, b, rol);
      logActie(s, 'relatie-toegevoegd', persoon(a).naam, `${rol}: ${persoon(b).naam}`, ip);
      return json(res, 201, { id: Number(r.lastInsertRowid), soort, persoon_a: a, persoon_b: b, rol });
    }
    const bestaat = db.prepare(`SELECT id FROM relaties WHERE soort='partner' AND ((persoon_a=? AND persoon_b=?) OR (persoon_a=? AND persoon_b=?))`).get(a, b, b, a);
    if (bestaat) return fout(res, 409, 'Deze partnerrelatie bestaat al.');
    const r = db.prepare(`INSERT INTO relaties (soort, persoon_a, persoon_b, datum, plaats, status, notitie) VALUES ('partner',?,?,?,?,?,?)`)
      .run(a, b, schoon(body.datum, 40), schoon(body.plaats, 200), schoon(body.status, 40), schoon(body.notitie));
    logActie(s, 'partnerschap-toegevoegd', persoon(a).naam, `met ${persoon(b).naam}`, ip);
    return json(res, 201, { id: Number(r.lastInsertRowid) });
  }
  const mRel = pad.match(/^\/api\/relaties\/(\d+)$/);
  if (mRel && methode === 'DELETE') {
    const r = db.prepare('SELECT id, soort, persoon_a, persoon_b FROM relaties WHERE id = ?').get(Number(mRel[1]));
    if (!r) return fout(res, 404, 'Relatie niet gevonden');
    db.prepare('DELETE FROM relaties WHERE id = ?').run(Number(mRel[1]));
    logActie(s, 'relatie-verwijderd', r.soort, `${r.persoon_a} ↔ ${r.persoon_b}`, ip);
    return json(res, 200, { ok: true });
  }

  /* ---- gebeurtenissen ---- */
  if (pad === '/api/gebeurtenissen' && methode === 'POST') {
    const body = await leesBody(req);
    const pid = heel(body.persoon_id);
    if (!pid || !persoon(pid)) return fout(res, 404, 'Persoon niet gevonden');
    const r = db.prepare(`INSERT INTO gebeurtenissen (persoon_id, soort, datum, plaats, omschrijving, bron_id) VALUES (?,?,?,?,?,?)`)
      .run(pid, schoon(body.soort) || 'anders', schoon(body.datum, 40), schoon(body.plaats, 200), schoon(body.omschrijving, 2000), heel(body.bron_id));
    logActie(s, 'gebeurtenis-toegevoegd', persoon(pid).naam, schoon(body.soort) || 'anders', ip);
    return json(res, 201, { id: Number(r.lastInsertRowid) });
  }
  const mGeb = pad.match(/^\/api\/gebeurtenissen\/(\d+)$/);
  if (mGeb && methode === 'DELETE') {
    const g = db.prepare('SELECT * FROM gebeurtenissen WHERE id = ?').get(Number(mGeb[1]));
    db.prepare('DELETE FROM gebeurtenissen WHERE id = ?').run(Number(mGeb[1]));
    if (g) logActie(s, 'gebeurtenis-verwijderd', persoon(g.persoon_id) ? persoon(g.persoon_id).naam : '', g.soort, ip);
    return json(res, 200, { ok: true });
  }

  /* ---- bronnen ---- */
  if (pad === '/api/bronnen' && methode === 'GET') {
    return json(res, 200, { bronnen: db.prepare('SELECT * FROM bronnen ORDER BY titel COLLATE NOCASE').all() });
  }
  if (pad === '/api/bronnen' && methode === 'POST') {
    const body = await leesBody(req);
    if (!schoon(body.titel)) return fout(res, 400, 'Geef de bron een titel.');
    const r = db.prepare(`INSERT INTO bronnen (titel, soort, auteur, jaar, url, bewaarplaats, citaat) VALUES (?,?,?,?,?,?,?)`)
      .run(schoon(body.titel, 300), schoon(body.soort, 60), schoon(body.auteur, 200), schoon(body.jaar, 20), schoon(body.url, 500), schoon(body.bewaarplaats, 300), schoon(body.citaat, 2000));
    logActie(s, 'bron-toegevoegd', schoon(body.titel, 300), '', ip);
    return json(res, 201, db.prepare('SELECT * FROM bronnen WHERE id = ?').get(Number(r.lastInsertRowid)));
  }
  const mBron = pad.match(/^\/api\/bronnen\/(\d+)$/);
  if (mBron && methode === 'DELETE') {
    const b = db.prepare('SELECT * FROM bronnen WHERE id = ?').get(Number(mBron[1]));
    db.prepare('UPDATE gebeurtenissen SET bron_id = NULL WHERE bron_id = ?').run(Number(mBron[1]));
    db.prepare('DELETE FROM bronnen WHERE id = ?').run(Number(mBron[1]));
    if (b) logActie(s, 'bron-verwijderd', b.titel, '', ip);
    return json(res, 200, { ok: true });
  }

  /* ---- foto's ---- */
  if (pad === '/api/fotos' && methode === 'GET') {
    const rijen = db.prepare(`SELECT f.*, trim(p.voornamen || ' ' || p.tussenvoegsels || ' ' || p.achternaam) AS eigenaar
      FROM fotos f JOIN personen p ON p.id = f.persoon_id ORDER BY f.id DESC LIMIT 300`).all();
    return json(res, 200, { fotos: rijen.map((f) => ({ ...f, tags: tagsVanFoto(f.id) })) });
  }
  if (pad === '/api/fotos' && methode === 'POST') {
    const body = await leesBody(req, 12 * 1024 * 1024);
    const pid = heel(body.persoon_id);
    if (!pid || !persoon(pid)) return fout(res, 404, 'Persoon niet gevonden');
    const m = String(body.data || '').match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/);
    if (!m) return fout(res, 400, 'Alleen PNG, JPEG of WebP-afbeeldingen.');
    const buffer = Buffer.from(m[2], 'base64');
    if (buffer.length > 8 * 1024 * 1024) return fout(res, 413, 'Afbeelding is groter dan 8 MB.');
    const ext = m[1] === 'jpg' ? 'jpeg' : m[1];
    const bestand = `${crypto.randomUUID()}.${ext}`;
    fs.writeFileSync(path.join(MEDIA, bestand), buffer);
    const r = db.prepare('INSERT INTO fotos (persoon_id, bestand, bijschrift, jaar, volgorde) VALUES (?,?,?,?,?)')
      .run(pid, bestand, schoon(body.bijschrift, 300), schoon(body.jaar, 20), heel(body.volgorde) || 0);
    if (!persoon(pid).foto) db.prepare('UPDATE personen SET foto = ? WHERE id = ?').run(bestand, pid);
    logActie(s, 'foto-toegevoegd', persoon(pid).naam, schoon(body.bijschrift, 120), ip);
    return json(res, 201, db.prepare('SELECT * FROM fotos WHERE id = ?').get(Number(r.lastInsertRowid)));
  }
  const mFoto = pad.match(/^\/api\/fotos\/(\d+)$/);
  if (mFoto && methode === 'GET') {
    const f = db.prepare('SELECT * FROM fotos WHERE id = ?').get(Number(mFoto[1]));
    if (!f) return fout(res, 404, 'Foto niet gevonden');
    return json(res, 200, { ...f, tags: tagsVanFoto(f.id) });
  }
  if (mFoto && methode === 'DELETE') {
    const f = db.prepare('SELECT * FROM fotos WHERE id = ?').get(Number(mFoto[1]));
    if (!f) return fout(res, 404, 'Foto niet gevonden');
    db.prepare('DELETE FROM foto_personen WHERE foto_id = ?').run(f.id);
    db.prepare('DELETE FROM fotos WHERE id = ?').run(f.id);
    db.prepare('UPDATE personen SET foto = (SELECT bestand FROM fotos WHERE persoon_id = ? ORDER BY volgorde, id LIMIT 1) WHERE id = ? AND foto = ?')
      .run(f.persoon_id, f.persoon_id, f.bestand);
    try { fs.unlinkSync(path.join(MEDIA, f.bestand)); } catch { /* al weg */ }
    logActie(s, 'foto-verwijderd', persoon(f.persoon_id) ? persoon(f.persoon_id).naam : '', f.bijschrift, ip);
    return json(res, 200, { ok: true });
  }

  /* ---- personen op foto's taggen ---- */
  const mTags = pad.match(/^\/api\/fotos\/(\d+)\/tags$/);
  if (mTags && methode === 'POST') {
    const foto = db.prepare('SELECT * FROM fotos WHERE id = ?').get(Number(mTags[1]));
    if (!foto) return fout(res, 404, 'Foto niet gevonden');
    const body = await leesBody(req, 8192);
    const pid = heel(body.persoon_id);
    if (!pid || !persoon(pid)) return fout(res, 404, 'Persoon niet gevonden');
    const x = Math.min(1, Math.max(0, Number(body.x)));
    const y = Math.min(1, Math.max(0, Number(body.y)));
    const bestaat = db.prepare('SELECT id FROM foto_personen WHERE foto_id = ? AND persoon_id = ?').get(foto.id, pid);
    if (bestaat) {
      db.prepare('UPDATE foto_personen SET x = ?, y = ? WHERE id = ?').run(Number.isFinite(x) ? x : 0.5, Number.isFinite(y) ? y : 0.5, bestaat.id);
    } else {
      db.prepare('INSERT INTO foto_personen (foto_id, persoon_id, x, y) VALUES (?,?,?,?)')
        .run(foto.id, pid, Number.isFinite(x) ? x : 0.5, Number.isFinite(y) ? y : 0.5);
    }
    logActie(s, 'persoon-getagd', persoon(pid).naam, `foto ${foto.id}`, ip);
    return json(res, 200, { ok: true, tags: tagsVanFoto(foto.id) });
  }
  const mTagDel = pad.match(/^\/api\/fotos\/(\d+)\/tags\/(\d+)$/);
  if (mTagDel && methode === 'DELETE') {
    const foto = db.prepare('SELECT * FROM fotos WHERE id = ?').get(Number(mTagDel[1]));
    if (!foto) return fout(res, 404, 'Foto niet gevonden');
    const tag = db.prepare('SELECT * FROM foto_personen WHERE id = ? AND foto_id = ?').get(Number(mTagDel[2]), foto.id);
    if (!tag) return fout(res, 404, 'Tag niet gevonden');
    db.prepare('DELETE FROM foto_personen WHERE id = ?').run(tag.id);
    logActie(s, 'tag-verwijderd', persoon(tag.persoon_id) ? persoon(tag.persoon_id).naam : '', `foto ${foto.id}`, ip);
    return json(res, 200, { ok: true, tags: tagsVanFoto(foto.id) });
  }

  /* ---- gebruikers & rollen ---- */
  /* ---- onderzoek: zelf zoeken in open archieven ---- */
  const mOnderzoek = pad.match(/^\/api\/onderzoek\/(\d+)$/);
  if (mOnderzoek && methode === 'GET') {
    const p = persoon(Number(mOnderzoek[1]));
    if (!p) return fout(res, 404, 'Persoon niet gevonden');
    const uitslag = await onderzoek.zoek(p, { force: url.searchParams.get('force') === '1' });
    logActie(s, 'onderzoek-gezocht', p.naam, `${uitslag.vondsten.length} vondsten bij ${uitslag.bron}`, ip);
    return json(res, 200, uitslag);
  }
  const mOvernemen = pad.match(/^\/api\/onderzoek\/(\d+)\/overnemen$/);
  if (mOvernemen && methode === 'POST') {
    const p = persoon(Number(mOvernemen[1]));
    if (!p) return fout(res, 404, 'Persoon niet gevonden');
    const body = await leesBody(req);
    const v = body.vondst || {};
    if (!schoon(v.naam) || !schoon(v.eventtype)) return fout(res, 400, 'Onvolledige vondst');
    if (onderzoek.lijktLevend(p)) return fout(res, 403, 'Levende personen worden niet opgezocht.');
    const vondst = {
      identifier: schoon(v.identifier, 120),
      naam: schoon(v.naam, 200),
      rol: schoon(v.rol, 60),
      soort: schoon(v.soort, 40),
      eventtype: schoon(v.eventtype, 60),
      datum: schoon(v.datum, 20),
      plaats: schoon(v.plaats, 200),
      archief: schoon(v.archief, 200),
      brontype: schoon(v.brontype, 80),
      url: schoon(v.url, 500),
    };
    const voorstel = onderzoek.bouwVoorstel(vondst, p);
    const b = db.prepare(`INSERT INTO bronnen (titel, soort, auteur, jaar, url, bewaarplaats, citaat) VALUES (?,?,?,?,?,?,?)`)
      .run(voorstel.bron.titel, voorstel.bron.soort, voorstel.bron.auteur, voorstel.bron.jaar,
        voorstel.bron.url, voorstel.bron.bewaarplaats, voorstel.bron.citaat);
    db.prepare(`INSERT INTO gebeurtenissen (persoon_id, soort, datum, plaats, omschrijving, bron_id) VALUES (?,?,?,?,?,?)`)
      .run(p.id, voorstel.gebeurtenis.soort, voorstel.gebeurtenis.datum, voorstel.gebeurtenis.plaats,
        voorstel.gebeurtenis.omschrijving, Number(b.lastInsertRowid));
    const velden = Object.entries(voorstel.velden);
    if (velden.length) {
      db.prepare(`UPDATE personen SET ${velden.map(([k]) => `${k} = ?`).join(', ')}, gewijzigd = ? WHERE id = ?`)
        .run(...velden.map(([, w]) => w), nu(), p.id);
    }
    logActie(s, 'onderzoek-overnemen', p.naam, `${vondst.eventtype} ${vondst.datum} — ${vondst.archief}`.trim(), ip);
    return json(res, 200, {
      ok: true,
      velden: Object.keys(voorstel.velden),
      persoon: persoonVolledig(p.id),
    });
  }
  const mNegeren = pad.match(/^\/api\/onderzoek\/(\d+)\/negeren$/);
  if (mNegeren && methode === 'POST') {
    const p = persoon(Number(mNegeren[1]));
    if (!p) return fout(res, 404, 'Persoon niet gevonden');
    const body = await leesBody(req);
    logActie(s, 'onderzoek-negeren', p.naam, schoon((body.vondst || {}).naam, 200), ip);
    return json(res, 200, { ok: true });
  }

  /* ---- AI-onderzoekshulp ---- */
  if (pad === '/api/ai' && methode === 'GET') {
    return json(res, 200, {
      ...aiStatus(),
      auto: autoInstellingen(),
      scan: { ...scanner },
      vondsten: db.prepare('SELECT COUNT(*) AS n FROM ai_vondsten').get().n,
      statussen: VONDST_STATUSSEN,
    });
  }
  if (pad === '/api/ai' && methode === 'PATCH') {
    const nee = eisBeheerder(res, s);
    if (nee) return nee;
    const body = await leesBody(req, 4096);
    const gewijzigd = [];
    if (body.sleutel !== undefined) {
      const k = String(body.sleutel || '').trim();
      if (k && !/^sk-or-[A-Za-z0-9._~-]{10,}$/.test(k)) {
        return fout(res, 400, 'Dat lijkt geen OpenRouter-sleutel; die begint met sk-or-.');
      }
      zetSleutel('ai_sleutel', k);
      gewijzigd.push(k ? 'sleutel gezet' : 'sleutel gewist');
    }
    if (body.model !== undefined) {
      zetSleutel('ai_model', schoon(body.model, 80) || ai.MODELLEN.standaard);
      gewijzigd.push('model');
    }
    if (body.daglimiet !== undefined) {
      zetSleutel('ai_daglimiet', String(Math.max(1, Math.min(2000, Number(body.daglimiet) || 200))));
      gewijzigd.push('daglimiet');
    }
    if (body.auto !== undefined) {
      const stand = String(body.auto);
      zetSleutel('ai_auto', AUTO_STANDEN.includes(stand) ? stand : 'uit');
      gewijzigd.push(`automatisch ${AUTO_STANDEN.includes(stand) ? stand : 'uit'}`);
    }
    if (body.auto_tijd !== undefined) {
      const t = String(body.auto_tijd).trim();
      if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(t)) return fout(res, 400, 'Geef een tijd als 03:00.');
      zetSleutel('ai_auto_tijd', t.padStart(5, '0'));
      gewijzigd.push('auto-tijd');
    }
    if (body.auto_aantal !== undefined) {
      zetSleutel('ai_auto_aantal', String(Math.max(1, Math.min(100, Number(body.auto_aantal) || 10))));
      gewijzigd.push('auto-aantal');
    }
    if (body.scan_dagen !== undefined) {
      zetSleutel('ai_scan_dagen', String(Math.max(0, Math.min(3650, Number(body.scan_dagen) || 14))));
      gewijzigd.push('herhaaltermijn');
    }
    if (gewijzigd.length) logActie(s, 'ai-ingesteld', 'app', gewijzigd.join(', '), ip);
    return json(res, 200, { ...aiStatus(), auto: autoInstellingen() });
  }

  /* ---- AI-vondstenarchief ---- */
  if (pad === '/api/ai/vondsten' && methode === 'GET') {
    return json(res, 200, vondstenLijst({
      persoon: url.searchParams.get('persoon') || '',
      soort: url.searchParams.get('soort') || '',
      status: url.searchParams.get('status') || '',
      limit: url.searchParams.get('limit') || 60,
      offset: url.searchParams.get('offset') || 0,
    }));
  }
  const mVondst = pad.match(/^\/api\/ai\/vondsten\/(\d+)$/);
  if (mVondst && methode === 'GET') {
    const v = vondst(Number(mVondst[1]));
    if (!v) return fout(res, 404, 'Vondst niet gevonden');
    return json(res, 200, v);
  }
  if (mVondst && (methode === 'PATCH' || methode === 'DELETE')) {
    const v = vondst(Number(mVondst[1]));
    if (!v) return fout(res, 404, 'Vondst niet gevonden');
    if (methode === 'DELETE') {
      db.prepare('DELETE FROM ai_vondsten WHERE id = ?').run(v.id);
      logActie(s, 'ai-vondst-verwijderd', v.titel, '', ip);
      return json(res, 200, { ok: true });
    }
    const body = await leesBody(req, 4096);
    const status = String(body.status || '');
    if (!VONDST_STATUSSEN.includes(status)) return fout(res, 400, 'Onbekende status.');
    db.prepare('UPDATE ai_vondsten SET status = ? WHERE id = ?').run(status, v.id);
    logActie(s, 'ai-vondst-status', v.titel, status, ip);
    return json(res, 200, { ok: true, id: v.id, status });
  }

  /* ---- ronde over alle personen ---- */
  if (pad === '/api/ai/scan' && methode === 'GET') {
    return json(res, 200, {
      ...scanner,
      kandidaten_nu: scanKandidaten(200).length,
      instellingen: autoInstellingen(),
    });
  }
  if (pad === '/api/ai/scan' && methode === 'POST') {
    const body = await leesBody(req, 4096);
    const aantal = Math.max(1, Math.min(200, Number(body.aantal) || 10));
    const uitslag = await startScan({ aantal, gebruiker: s ? s.gebruiker : '', ip });
    if (uitslag.fout) return fout(res, 400, uitslag.fout);
    return json(res, 200, { ...uitslag, scan: { ...scanner } });
  }

  const mAiPlan = pad.match(/^\/api\/ai\/plan\/(\d+)$/);
  if (mAiPlan && methode === 'GET') {
    const p = persoon(Number(mAiPlan[1]));
    if (!p) return fout(res, 404, 'Persoon niet gevonden');
    const rem = aiRem();
    if (rem) return fout(res, 429, rem);
    try {
      const uitslag = await onderzoekshulp.plan(p, { force: url.searchParams.get('force') === '1' });
      let vondstId = null;
      if (uitslag.mag) {
        noteerAi(s, 'plan', uitslag.gebruik, p.id);
        vondstId = bewaarVondst({
          persoonId: p.id, soort: 'plan', gebruiker: s ? s.gebruiker : '',
          titel: `Zoekplan — ${p.naam}`,
          samenvatting: [uitslag.plan.samenvatting,
            uitslag.plan.gaten.length ? `Ontbreekt: ${uitslag.plan.gaten.join('; ')}` : ''].filter(Boolean).join(' '),
          data: uitslag,
        });
        logActie(s, 'ai-plan', p.naam, `${uitslag.bronnen.length} bronnen · ${uitslag.plan.gaten.length} gaten`, ip);
      }
      return json(res, 200, { ...uitslag, vondst_id: vondstId });
    } catch (e) {
      if (e instanceof ai.AiFout) return fout(res, 502, e.message);
      throw e;
    }
  }

  const mAiAkte = pad.match(/^\/api\/ai\/akte\/(\d+)$/);
  if (mAiAkte && methode === 'POST') {
    const p = persoon(Number(mAiAkte[1]));
    if (!p) return fout(res, 404, 'Persoon niet gevonden');
    const rem = aiRem();
    if (rem) return fout(res, 429, rem);
    const body = await leesBody(req, 512 * 1024);
    try {
      const uitslag = await onderzoekshulp.leesAkte(
        { url: schoon(body.url, 500), tekst: String(body.tekst || '').slice(0, 40000) }, p,
      );
      if (uitslag.mag) {
        noteerAi(s, 'akte', uitslag.gebruik, p.id);
        uitslag.vondst_id = bewaarVondst({
          persoonId: p.id, soort: 'akte', gebruiker: s ? s.gebruiker : '',
          titel: `${uitslag.akte.aktesoort} — ${p.naam}`,
          samenvatting: [uitslag.akte.citaat, uitslag.akte.waarom].filter(Boolean).join(' — '),
          bronUrl: uitslag.bron.url, data: uitslag,
        });
        logActie(s, 'ai-akte', p.naam, `${uitslag.akte.aktesoort} · ${uitslag.akte.zekerheid}`, ip);
      }
      return json(res, 200, uitslag);
    } catch (e) {
      if (e instanceof ai.AiFout) return fout(res, 502, e.message);
      return fout(res, 400, e.message || 'De akte kon niet gelezen worden.');
    }
  }

  const mAiOordeel = pad.match(/^\/api\/ai\/oordeel\/(\d+)$/);
  if (mAiOordeel && methode === 'POST') {
    const p = persoon(Number(mAiOordeel[1]));
    if (!p) return fout(res, 404, 'Persoon niet gevonden');
    const rem = aiRem();
    if (rem) return fout(res, 429, rem);
    const body = await leesBody(req);
    try {
      const uitslag = await onderzoekshulp.beoordeelVondsten(p, body.vondsten || []);
      if (uitslag.mag) {
        noteerAi(s, 'oordeel', uitslag.gebruik, p.id);
        bewaarVondst({
          persoonId: p.id, soort: 'oordeel', gebruiker: s ? s.gebruiker : '',
          titel: `Weging — ${p.naam}`,
          samenvatting: uitslag.oordelen.map((o) => `${o.verdict}: ${o.uitleg}`).join(' | '),
          data: { oordelen: uitslag.oordelen, vondsten: (body.vondsten || []).slice(0, 8) },
        });
        logActie(s, 'ai-oordeel', p.naam, `${uitslag.oordelen.length} vondsten beoordeeld`, ip);
      }
      return json(res, 200, uitslag);
    } catch (e) {
      if (e instanceof ai.AiFout) return fout(res, 502, e.message);
      throw e;
    }
  }

  const mAiOvernemen = pad.match(/^\/api\/ai\/akte\/(\d+)\/overnemen$/);
  if (mAiOvernemen && methode === 'POST') {
    const p = persoon(Number(mAiOvernemen[1]));
    if (!p) return fout(res, 404, 'Persoon niet gevonden');
    const body = await leesBody(req);
    const akte = body.akte || {};
    const citaat = schoon(akte.citaat, 900);
    if (!citaat) return fout(res, 400, 'Een akte zonder citaat nemen we niet over; er moet iets staan dat je kunt nalopen.');

    const voorstel = onderzoekshulp.bouwAkteVoorstel({
      aktesoort: schoon(akte.aktesoort, 80),
      datum: schoon(akte.datum, 20),
      plaats: schoon(akte.plaats, 120),
      archief: schoon(akte.archief, 160),
      aktenummer: schoon(akte.aktenummer, 60),
      personen: Array.isArray(akte.personen) ? akte.personen.slice(0, 12) : [],
      ouders: Array.isArray(akte.ouders) ? akte.ouders.slice(0, 4) : [],
      getuigen: Array.isArray(akte.getuigen) ? akte.getuigen.slice(0, 8) : [],
      citaat,
    }, p);

    voorstel.bron.url = schoon(body.url || (body.bron && body.bron.url), 500);
    const b = db.prepare(`INSERT INTO bronnen (titel, soort, auteur, jaar, url, bewaarplaats, citaat) VALUES (?,?,?,?,?,?,?)`)
      .run(voorstel.bron.titel, voorstel.bron.soort, voorstel.bron.auteur, voorstel.bron.jaar,
        voorstel.bron.url, voorstel.bron.bewaarplaats, voorstel.bron.citaat);
    const bronId = Number(b.lastInsertRowid);
    db.prepare(`INSERT INTO gebeurtenissen (persoon_id, soort, datum, plaats, omschrijving, bron_id) VALUES (?,?,?,?,?,?)`)
      .run(p.id, voorstel.gebeurtenis.soort, voorstel.gebeurtenis.datum, voorstel.gebeurtenis.plaats,
        voorstel.gebeurtenis.omschrijving, bronId);
    const velden = Object.entries(voorstel.velden);
    if (velden.length) {
      db.prepare(`UPDATE personen SET ${velden.map(([k]) => `${k} = ?`).join(', ')}, gewijzigd = ? WHERE id = ?`)
        .run(...velden.map(([, w]) => w), nu(), p.id);
    }

    // Ouders uit de akte: alleen als de gebruiker dat aanvinkt, en nooit dubbel.
    const toegevoegd = [];
    if (body.ouders) {
      const bestaande = oudersVan(p.id).map((o) => o.persoon.naam.toLowerCase());
      for (const o of voorstel.personen) {
        if (toegevoegd.length >= 2) break;
        if (!o.naam || bestaande.includes(o.naam.toLowerCase())) continue;
        const delen = splitsNaam(o.naam);
        if (!delen.achternaam && !delen.voornamen) continue;
        const r = db.prepare(`INSERT INTO personen (voornamen, roepnaam, tussenvoegsels, achternaam, geslacht,
          beroep, aangemaakt, gewijzigd) VALUES (?,?,?,?,?,?,?,?)`)
          .run(delen.voornamen, '', delen.tussenvoegsels, delen.achternaam,
            o.rol === 'moeder' ? 'v' : 'm', o.beroep || '', nu(), nu());
        const ouderId = Number(r.lastInsertRowid);
        db.prepare(`INSERT INTO relaties (soort, persoon_a, persoon_b, rol) VALUES ('ouder', ?, ?, ?)`)
          .run(p.id, ouderId, o.rol === 'moeder' ? 'moeder' : 'vader');
        db.prepare(`INSERT INTO gebeurtenissen (persoon_id, soort, datum, plaats, omschrijving, bron_id) VALUES (?,?,?,?,?,?)`)
          .run(ouderId, 'anders', '', '', `Genoemd als ${o.rol} in ${voorstel.bron.titel}`, bronId);
        toegevoegd.push({ id: ouderId, naam: o.naam, rol: o.rol });
      }
    }

    logActie(s, 'ai-akte-overnemen', p.naam,
      `${voorstel.gebeurtenis.soort} ${voorstel.gebeurtenis.datum}${toegevoegd.length ? ` · ${toegevoegd.length} ouder(s)` : ''}`.trim(), ip);
    if (body.vondst_id) {
      db.prepare("UPDATE ai_vondsten SET status = 'overgenomen' WHERE id = ?").run(heel(body.vondst_id));
    }
    return json(res, 200, {
      ok: true,
      velden: Object.keys(voorstel.velden),
      ouders: toegevoegd,
      persoon: persoonVolledig(p.id),
    });
  }

  /* ---- alles leegmaken (alleen beheerder, met wachtwoord) ---- */
  if (pad === '/api/leegmaken' && methode === 'POST') {
    const nee = eisBeheerder(res, s);
    if (nee) return nee;
    const body = await leesBody(req, 4096);
    if (String(body.bevestig || '').trim().toUpperCase() !== 'LEEGMAKEN') {
      return fout(res, 400, 'Typ LEEGMAKEN om te bevestigen.');
    }
    const gebruiker = s.gebruiker_id
      ? db.prepare('SELECT * FROM gebruikers WHERE id = ?').get(s.gebruiker_id)
      : null;
    const huidig = gebruiker ? gebruiker.wachtwoord_hash : sleutel('admin_hash');
    if (!checkWachtwoord(body.wachtwoord || '', huidig)) {
      logActie(s, 'leegmaken-mislukt', '', 'onjuist wachtwoord', ip);
      return fout(res, 403, 'Het wachtwoord klopt niet.');
    }
    const tel = (tabel) => db.prepare(`SELECT COUNT(*) AS n FROM ${tabel}`).get().n;
    const voor = {
      personen: tel('personen'), relaties: tel('relaties'), gebeurtenissen: tel('gebeurtenissen'),
      bronnen: tel('bronnen'), fotos: tel('fotos'),
    };
    // Eerst de foto's van schijf, dan de rijen: anders raak je de bestandsnamen kwijt.
    for (const f of db.prepare('SELECT bestand FROM fotos').all()) {
      try { fs.unlinkSync(path.join(MEDIA, f.bestand)); } catch { /* al weg */ }
    }
    db.exec('DELETE FROM foto_personen; DELETE FROM fotos; DELETE FROM gebeurtenissen; DELETE FROM relaties; DELETE FROM bronnen; DELETE FROM personen;');
    // Accounts, instellingen en het logboek blijven staan: anders sluit je jezelf buiten.
    logActie(s, 'leegmaken', `${voor.personen} personen`,
      `${voor.relaties} relaties, ${voor.gebeurtenissen} gebeurtenissen, ${voor.bronnen} bronnen, ${voor.fotos} foto's`, ip);
    return json(res, 200, { ok: true, verwijderd: voor });
  }

  /* ---- zelf bijwerken ---- */
  if (pad === '/api/update' && methode === 'GET') {
    const nee = eisBeheerder(res, s);
    if (nee) return nee;
    return json(res, 200, await update.overzicht());
  }
  if (pad === '/api/update' && methode === 'POST') {
    const nee = eisBeheerder(res, s);
    if (nee) return nee;
    const body = await leesBody(req, 4096);
    if (body.bevestig !== true) return fout(res, 400, 'Bevestig eerst dat de app bijgewerkt mag worden.');
    let uitslag;
    try {
      uitslag = await update.werkBij({ sha: schoon(body.sha, 40), force: body.force === true });
    } catch (e) {
      logActie(s, 'update-mislukt', '', e.message, ip);
      return fout(res, e.status || 500, e.message || 'Bijwerken mislukte.');
    }
    logActie(s, 'update', `naar ${uitslag.naar}`, uitslag.sha || '', ip);
    if (!uitslag.ongewijzigd && MAG_HERSTARTEN) {
      // Eerst antwoorden, dan stoppen: systemd (Restart=always) start de nieuwe code.
      setTimeout(() => { console.log('[stamboom] herstart na bijwerken naar', uitslag.naar); process.exit(0); }, 900);
      uitslag.herstart = true;
    } else {
      uitslag.herstart = false;
    }
    return json(res, 200, uitslag);
  }
  if (pad === '/api/update/terug' && methode === 'POST') {
    const nee = eisBeheerder(res, s);
    if (nee) return nee;
    let uitslag;
    try {
      uitslag = await update.draaiTerug();
    } catch (e) {
      return fout(res, e.status || 500, e.message || 'Terugzetten mislukte.');
    }
    logActie(s, 'update-terug', `naar ${uitslag.naar}`, '', ip);
    if (MAG_HERSTARTEN) setTimeout(() => process.exit(0), 900);
    return json(res, 200, { ...uitslag, herstart: MAG_HERSTARTEN });
  }

  if (pad === '/api/gebruikers' && methode === 'GET') {
    const nee = eisBeheerder(res, s);
    if (nee) return nee;
    return json(res, 200, { gebruikers: gebruikersLijst(), rollen: ROL_TEKST });
  }
  if (pad === '/api/gebruikers' && methode === 'POST') {
    const nee = eisBeheerder(res, s);
    if (nee) return nee;
    const body = await leesBody(req, 8192);
    const naamIn = schoon(body.naam, 60);
    if (naamIn.length < 2) return fout(res, 400, 'Kies een naam van minstens 2 tekens.');
    if (String(body.wachtwoord || '').length < 8) return fout(res, 400, 'Kies een wachtwoord van minstens 8 tekens.');
    const rol = ROLLEN[body.rol] ? body.rol : 'kijker';
    const bestaat = db.prepare('SELECT id FROM gebruikers WHERE naam = ? COLLATE NOCASE').get(naamIn);
    if (bestaat) return fout(res, 409, 'Er is al een account met deze naam.');
    const r = db.prepare('INSERT INTO gebruikers (naam, wachtwoord_hash, rol, aangemaakt) VALUES (?,?,?,?)')
      .run(naamIn, hashWachtwoord(body.wachtwoord), rol, nu());
    logActie(s, 'gebruiker-toegevoegd', naamIn, rol, ip);
    return json(res, 201, { id: Number(r.lastInsertRowid), naam: naamIn, rol });
  }
  const mGebruiker = pad.match(/^\/api\/gebruikers\/(\d+)$/);
  if (mGebruiker) {
    const nee = eisBeheerder(res, s);
    if (nee) return nee;
    const id = Number(mGebruiker[1]);
    const doel = db.prepare('SELECT * FROM gebruikers WHERE id = ?').get(id);
    if (!doel) return fout(res, 404, 'Account niet gevonden');

    if (methode === 'PATCH') {
      const body = await leesBody(req, 8192);
      const wijzigingen = [];
      const waarden = [];
      if (body.rol !== undefined) {
        if (!ROLLEN[body.rol]) return fout(res, 400, 'Onbekende rol.');
        if (doel.rol === 'beheerder' && body.rol !== 'beheerder' && aantalBeheerders() <= 1) {
          return fout(res, 409, 'Er moet minstens één actieve beheerder blijven.');
        }
        wijzigingen.push('rol = ?');
        waarden.push(body.rol);
      }
      if (body.actief !== undefined) {
        const actief = body.actief ? 1 : 0;
        if (!actief && doel.rol === 'beheerder' && aantalBeheerders() <= 1) {
          return fout(res, 409, 'Er moet minstens één actieve beheerder blijven.');
        }
        if (!actief && s.gebruiker_id === id) return fout(res, 409, 'Je kunt je eigen account niet uitzetten.');
        wijzigingen.push('actief = ?');
        waarden.push(actief);
      }
      if (body.wachtwoord) {
        if (String(body.wachtwoord).length < 8) return fout(res, 400, 'Kies een wachtwoord van minstens 8 tekens.');
        wijzigingen.push('wachtwoord_hash = ?');
        waarden.push(hashWachtwoord(body.wachtwoord));
      }
      if (!wijzigingen.length) return fout(res, 400, 'Niets om te wijzigen');
      db.prepare(`UPDATE gebruikers SET ${wijzigingen.join(', ')} WHERE id = ?`).run(...waarden, id);
      if (body.actief !== undefined && !body.actief) db.prepare('DELETE FROM sessies WHERE gebruiker_id = ?').run(id);
      logActie(s, 'gebruiker-gewijzigd', doel.naam, [body.rol, body.actief !== undefined ? (body.actief ? 'actief' : 'uitgezet') : '', body.wachtwoord ? 'nieuw wachtwoord' : ''].filter(Boolean).join(', '), ip);
      return json(res, 200, { ok: true });
    }
    if (methode === 'DELETE') {
      if (s.gebruiker_id === id) return fout(res, 409, 'Je kunt je eigen account niet verwijderen.');
      if (doel.rol === 'beheerder' && aantalBeheerders() <= 1) return fout(res, 409, 'Er moet minstens één actieve beheerder blijven.');
      db.prepare('DELETE FROM sessies WHERE gebruiker_id = ?').run(id);
      db.prepare('DELETE FROM gebruikers WHERE id = ?').run(id);
      logActie(s, 'gebruiker-verwijderd', doel.naam, doel.rol, ip);
      return json(res, 200, { ok: true });
    }
  }

  /* ---- logboek ---- */
  if (pad === '/api/logboek' && methode === 'GET') {
    const nee = eisBeheerder(res, s);
    if (nee) return nee;
    const limiet = Math.min(500, Math.max(1, heel(url.searchParams.get('limit')) || 120));
    const gebruiker = String(url.searchParams.get('gebruiker') || '').trim();
    const actie = String(url.searchParams.get('actie') || '').trim();
    const waar = [];
    const p = [];
    if (gebruiker) { waar.push('gebruiker = ?'); p.push(gebruiker); }
    if (actie) { waar.push('actie LIKE ?'); p.push(`${actie}%`); }
    const rijen = db.prepare(`SELECT * FROM logboek ${waar.length ? 'WHERE ' + waar.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`)
      .all(...p, limiet);
    return json(res, 200, { regels: rijen, acties: db.prepare('SELECT actie, COUNT(*) AS n FROM logboek GROUP BY actie ORDER BY n DESC').all() });
  }

  /* ---- instellingen ---- */
  if (pad === '/api/instellingen' && methode === 'GET') {
    return json(res, 200, {
      app_naam: sleutel('app_naam', 'Werdens Stamboom'),
      familie_naam: sleutel('familie_naam', ''),
      ondertitel: sleutel('ondertitel', 'Jouw familie, jouw verhaal'),
      prive_levenden: priveLevenden(),
      openbaar: OPENBAAR,
      ai: aiStatus(),
    });
  }
  if (pad === '/api/instellingen' && methode === 'PATCH') {
    const nee = eisBeheerder(res, s);
    if (nee) return nee;
    const body = await leesBody(req);
    for (const k of ['app_naam', 'familie_naam', 'ondertitel']) {
      if (body[k] !== undefined) zetSleutel(k, schoon(body[k], 80));
    }
    if (body.prive_levenden !== undefined) {
      zetSleutel('prive_levenden', body.prive_levenden ? '1' : '0');
    }
    if (body.nieuw_wachtwoord) {
      if (String(body.nieuw_wachtwoord).length < 8) return fout(res, 400, 'Kies een wachtwoord van minstens 8 tekens.');
      const afdruk = hashWachtwoord(body.nieuw_wachtwoord);
      zetSleutel('admin_hash', afdruk);
      if (s.gebruiker_id) db.prepare("UPDATE gebruikers SET wachtwoord_hash = ? WHERE id = ?").run(afdruk, s.gebruiker_id);
      logActie(s, 'wachtwoord-gewijzigd', s.gebruiker, 'via instellingen', ip);
    }
    logActie(s, 'instellingen-gewijzigd', 'app', Object.keys(body).filter((k) => body[k] !== undefined).join(', '), ip);
    return json(res, 200, { ok: true });
  }
  if (pad === '/api/wachtwoord/vergeten' && methode === 'POST') {
    return fout(res, 501, 'Herstel gaat via de terminal: deploy/reset-wachtwoord.sh in de container.');
  }

  return fout(res, 404, 'Onbekende route');
}

/* ---------------------------------------------------------------- pdf-hulp */

function stuurPdf(res, buffer, bestandsnaam) {
  res.writeHead(200, {
    'content-type': 'application/pdf',
    'content-disposition': `attachment; filename="${bestandsnaam}"`,
    'content-length': buffer.length,
    'cache-control': 'no-store',
  });
  res.end(buffer);
}
const slug = (tekst) => String(tekst || 'stamboom').toLowerCase()
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'stamboom';

/* ------------------------------------------------------------ drukwerkdata */

const drukFuncs = {
  persoon,
  persoonVolledig,
  voorouders,
  oudersVan,
  kinderenVan,
  partnersVan,
  gebeurtenissenVan,
  fotosVan,
  naam,
  korteNaam,
  sleutel,
  MEDIA,
  bronnenVan: () => db.prepare('SELECT * FROM bronnen ORDER BY titel COLLATE NOCASE').all(),
};

/* ---------------------------------------------------------------- statisch */

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};
const OPENBAAR_TOEGESTAAN = new Set(['/inloggen.html', '/favicon.svg', '/manifest.webmanifest', '/sw.js',
  '/icon-192.png', '/icon-512.png', '/icon-512-maskable.png', '/apple-touch-icon.png', '/social-card.png']);

function stuurStatisch(req, res, pad) {
  const s = sessie(req);
  if (!s && !OPENBAAR && !OPENBAAR_TOEGESTAAN.has(pad) && !pad.startsWith('/assets/')) {
    res.writeHead(302, { location: '/inloggen.html' });
    return res.end();
  }
  let bestand = pad === '/' ? '/index.html' : pad;
  if (bestand.includes('..')) return fout(res, 400, 'Ongeldig pad');
  const ext = path.extname(bestand).toLowerCase();
  if (!TYPES[ext]) return fout(res, 404, 'Niet gevonden');
  const volledig = path.join(MAP, 'public', bestand);
  if (!volledig.startsWith(path.join(MAP, 'public'))) return fout(res, 400, 'Ongeldig pad');
  if (!fs.existsSync(volledig)) return fout(res, 404, 'Niet gevonden');
  const inhoud = fs.readFileSync(volledig);
  res.writeHead(200, {
    'content-type': TYPES[ext],
    'content-length': inhoud.length,
    'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
  });
  res.end(inhoud);
}

function stuurMedia(res, naam) {
  if (!naam || naam.includes('..') || naam.includes('/')) return fout(res, 400, 'Ongeldig pad');
  const volledig = path.join(MEDIA, naam);
  if (!volledig.startsWith(MEDIA) || !fs.existsSync(volledig)) return fout(res, 404, 'Niet gevonden');
  const ext = path.extname(naam).toLowerCase();
  const inhoud = fs.readFileSync(volledig);
  res.writeHead(200, {
    'content-type': TYPES[ext] || 'application/octet-stream',
    'content-length': inhoud.length,
    'cache-control': 'private, max-age=86400',
  });
  res.end(inhoud);
}

const server = http.createServer((req, res) => {
  verwerk(req, res).catch((e) => {
    console.error('[stamboom] onverwacht', e);
    if (!res.headersSent) fout(res, 500, 'Er ging iets mis.');
  });
});

if (require.main === module) {
  server.listen(POORT, BIND, () => {
    console.log(`Werdens Stamboom ${VERSIE} op http://${BIND}:${POORT} (database: ${DB_PATH}${OPENBAAR ? ', lezen openbaar' : ''})`);
    if (autoInstellingen().auto !== 'uit') {
      console.log(`AI zoekt automatisch: ${autoInstellingen().auto} na ${autoInstellingen().auto_tijd}, ${autoInstellingen().auto_aantal} personen per ronde`);
    }
  });
  // Elke minuut kijken of het tijd is; de veer is de instelling, niet de klok.
  const klok = setInterval(() => { try { autoTick(); } catch (e) { console.error('[stamboom] auto-zoeken', e.message); } }, 60000);
  klok.unref();
}

module.exports = {
  server, db,
  app: {
    overzicht, persoonVolledig, zoekPersonen, voorouders, nakomelingen, kwartierstaat, tijdlijn,
    gedcomVanAlles, importeerGedcom, controleerGedcom, verwantschap, priveLevenden,
    hashWachtwoord, checkWachtwoord, DB_PATH, MEDIA,
    autoMoment, autoTick, autoInstellingen, startScan, scanKandidaten, scanner,
    bewaarVondst, vondstenLijst, vondst,
  },
};