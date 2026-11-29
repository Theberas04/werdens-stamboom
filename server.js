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
  verloopt INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS instellingen (
  sleutel TEXT PRIMARY KEY,
  waarde TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ix_rel_a ON relaties(persoon_a, soort);
CREATE INDEX IF NOT EXISTS ix_rel_b ON relaties(persoon_b, soort);
CREATE INDEX IF NOT EXISTS ix_gebeurte ON gebeurtenissen(persoon_id);
CREATE INDEX IF NOT EXISTS ix_fotos ON fotos(persoon_id);
`);

/* ---------------------------------------------------------------- hulpjes */

const nu = () => new Date().toISOString();
const sleutel = (k, std = '') => {
  const r = db.prepare('SELECT waarde FROM instellingen WHERE sleutel = ?').get(k);
  return r ? r.waarde : std;
};
const zetSleutel = (k, v) =>
  db.prepare('INSERT INTO instellingen (sleutel, waarde) VALUES (?, ?) ON CONFLICT(sleutel) DO UPDATE SET waarde = excluded.waarde').run(k, String(v));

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
  return {
    id: r.id,
    voornamen: r.voornamen,
    roepnaam: r.roepnaam,
    tussenvoegsels: r.tussenvoegsels,
    achternaam: r.achternaam,
    geslacht: r.geslacht,
    geboortedatum: r.geboortedatum,
    geboorteplaats: r.geboorteplaats,
    sterfdatum: r.sterfdatum,
    sterfplaats: r.sterfplaats,
    beroep: r.beroep,
    bio: r.bio,
    foto: r.foto,
    naam: naam(r),
    korte_naam: korteNaam(r),
    leven: levensteken(r),
    geboortejaar: jaarVan(r.geboortedatum),
    sterfjaar: jaarVan(r.sterfdatum),
    levend: !r.sterfdatum,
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
  return db.prepare('SELECT * FROM fotos WHERE persoon_id = ? ORDER BY volgorde, id').all(heel(id));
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
function sessie(req) {
  const token = koekjes(req).stamboom_sessie;
  if (!token) return null;
  const r = db.prepare('SELECT * FROM sessies WHERE token = ?').get(token);
  if (!r || r.verloopt < Date.now()) return null;
  return r;
}
function nieuweSessie(res) {
  const token = crypto.randomBytes(32).toString('hex');
  const verloopt = Date.now() + 30 * 24 * 3600 * 1000;
  db.prepare('INSERT INTO sessies (token, gebruiker, verloopt) VALUES (?, ?, ?)').run(token, 'beheerder', verloopt);
  const beveiligd = String(process.env.KOEKJE_BEVEILIGD || '0') === '1' ? '; Secure' : '';
  res.setHeader('set-cookie', `stamboom_sessie=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 3600}${beveiligd}`);
}
const loginPogingen = new Map();
function magProberen(ip) {
  const nuMs = Date.now();
  const lijst = (loginPogingen.get(ip) || []).filter((t) => nuMs - t < 60_000);
  loginPogingen.set(ip, lijst);
  return lijst.length < 8;
}
function noteerPoging(ip) {
  const lijst = loginPogingen.get(ip) || [];
  lijst.push(Date.now());
  loginPogingen.set(ip, lijst);
}

/** Zorgt dat er een beheerderswachtwoord is; bij een verse installatie wordt het weggeschreven. */
function zorgBeheerder() {
  if (sleutel('admin_hash')) return;
  const uitEnv = process.env.ADMIN_PASSWORD;
  const wachtwoord = uitEnv || crypto.randomBytes(9).toString('base64url');
  zetSleutel('admin_hash', hashWachtwoord(wachtwoord));
  if (!uitEnv) {
    fs.writeFileSync(path.join(DATA, 'admin-wachtwoord.txt'), `${wachtwoord}\n`, { mode: 0o600 });
    console.log(`[stamboom] Beheerderswachtwoord aangemaakt: zie ${path.join(DATA, 'admin-wachtwoord.txt')}`);
  }
}
zorgBeheerder();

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
    if (p.voornamen || p.achternaam) {
      kop(1, 'NAME', [p.voornamen, p.tussenvoegsels ? '/' + p.tussenvoegsels + ' ' + p.achternaam + '/' : p.achternaam ? '/' + p.achternaam + '/' : ''].filter(Boolean).join(' ').trim());
      if (p.voornamen) kop(2, 'GIVN', p.voornamen);
      if (p.achternaam) kop(2, 'SURN', [p.tussenvoegsels, p.achternaam].filter(Boolean).join(' '));
    }
    kop(1, 'SEX', p.geslacht === 'v' ? 'F' : p.geslacht === 'm' ? 'M' : 'U');
    if (p.geboortedatum || p.geboorteplaats) {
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
    if (p.bio) { kop(1, 'NOTE', p.bio.replace(/\r?\n/g, ' ')); }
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
        huidig = { id: kenteken, type: 'INDI', naam: '', givn: '', surn: '', sex: '', geb: '', gebpl: '', sterf: '', sterfpl: '', beroep: '', notitie: '', ouders: null, gezinnen: [] };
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
      if (tag === 'NAME') { waar.naam = waarde.replace(/\//g, '').replace(/\s+/g, ' ').trim(); laatsteTag = 'NAME'; }
      else if (tag === 'GIVN' && laatsteTag === 'NAME') waar.givn = waarde;
      else if (tag === 'SURN' && laatsteTag === 'NAME') waar.surn = waarde;
      else if (tag === 'SEX') waar.sex = waarde;
      else if (tag === 'DATE' && laatsteTag === 'BIRT') bewaar('geb');
      else if (tag === 'PLAC' && laatsteTag === 'BIRT') bewaar('gebpl');
      else if (tag === 'DATE' && laatsteTag === 'DEAT') bewaar('sterf');
      else if (tag === 'PLAC' && laatsteTag === 'DEAT') bewaar('sterfpl');
      else if (tag === 'OCCU') bewaar('beroep');
      else if (tag === 'NOTE') bewaar('notitie', (waar.notitie ? waar.notitie + ' ' : '') + waarde);
      else if (tag === 'FAMC') waar.ouders = waarde;
      else if (tag === 'FAMS') waar.gezinnen.push(waarde);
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
  const nieuweIds = new Map();
  const zoekBestaand = (p) => {
    if (!p.givn && !p.surn) return null;
    return db.prepare(`SELECT id FROM personen WHERE lower(voornamen)=lower(?) AND lower(tussenvoegsels||' '||achternaam)=lower(?) OR (lower(voornamen)=lower(?) AND lower(achternaam)=lower(?)) LIMIT 1`)
      .get(p.givn, p.surn, p.givn, p.surn) || null;
  };
  const splits = (surn) => {
    const delen = String(surn || '').split(/\s+/).filter(Boolean);
    if (delen.length <= 1) return ['', delen[0] || ''];
    return [delen.slice(0, -1).join(' '), delen[delen.length - 1]];
  };
  for (const [kenteken, p] of indi) {
    const [tussen, achter] = splits(p.surn);
    const voornamen = p.givn || p.naam.split(' ').slice(0, -1).join(' ') || p.naam;
    const bestaand = zoekBestaand({ givn: voornamen, surn: p.surn });
    if (bestaand) {
      nieuweIds.set(kenteken, bestaand.id);
      bijgewerkt += 1;
      continue;
    }
    const r = db.prepare(`INSERT INTO personen (voornamen, roepnaam, tussenvoegsels, achternaam, geslacht,
      geboortedatum, geboorteplaats, sterfdatum, sterfplaats, beroep, bio, aangemaakt, gewijzigd)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      voornamen, '', tussen, achter, p.sex === 'F' ? 'v' : p.sex === 'M' ? 'm' : '',
      isoVan(p.geb), p.gebpl, isoVan(p.sterf), p.sterfpl, p.beroep, p.notitie, nu(), nu());
    nieuweIds.set(kenteken, Number(r.lastInsertRowid));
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
  return { personen: toegevoegd, bijgewerkt, relaties };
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

  if (pad === '/healthz') return json(res, 200, { ok: true, versie: VERSIE });
  if (pad === '/api/versie') return json(res, 200, { versie: VERSIE, app: 'Werdens Stamboom' });
  if (pad === '/api/login' && methode === 'POST') {
    if (!magProberen(ip)) return fout(res, 429, 'Te veel pogingen; wacht een minuut.');
    noteerPoging(ip);
    let body;
    try { body = await leesBody(req, 4096); } catch { return fout(res, 400, 'Ongeldig verzoek'); }
    if (checkWachtwoord(body.wachtwoord || '', sleutel('admin_hash'))) {
      nieuweSessie(res);
      return json(res, 200, { ok: true });
    }
    return fout(res, 401, 'Onjuist wachtwoord');
  }
  if (pad === '/api/logout' && methode === 'POST') {
    const token = koekjes(req).stamboom_sessie;
    if (token) db.prepare('DELETE FROM sessies WHERE token = ?').run(token);
    res.setHeader('set-cookie', 'stamboom_sessie=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
    return json(res, 200, { ok: true });
  }
  if (pad === '/api/ik') return json(res, 200, { ingelogd: Boolean(s), gebruiker: s ? s.gebruiker : null, openbaar: OPENBAAR });

  // Vanaf hier: leesrechten nodig voor API-routes.
  if (pad.startsWith('/api/')) {
    if (schrijf && !s) return fout(res, 401, 'Log eerst in');
    if (!schrijf && !magLezen) return fout(res, 401, 'Log eerst in');
    try {
      return await api(req, res, pad, methode, url);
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

async function api(req, res, pad, methode, url) {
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
    const generaties = Math.min(8, Math.max(2, heel(url.searchParams.get('generaties')) || 4));
    const wortel = persoon(id);
    return json(res, 200, {
      richting, generaties, wortel: KORT(wortel),
      lagen: richting === 'voorouders' ? voorouders(id, generaties) : null,
      boom: richting === 'nakomelingen' ? nakomelingen(id, generaties) : null,
    });
  }
  if (pad === '/api/gedcom' && methode === 'GET') {
    const tekst = gedcomVanAlles();
    res.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': `attachment; filename="werdens-stamboom-${new Date().toISOString().slice(0, 10)}.ged"`,
    });
    return res.end(tekst);
  }
  if (pad === '/api/gedcom' && methode === 'POST') {
    const body = await leesBody(req, 24 * 1024 * 1024);
    if (!body.gedcom || !/0\s+HEAD/.test(body.gedcom)) return fout(res, 400, 'Dit lijkt geen GEDCOM-bestand (geen HEAD-regel).');
    return json(res, 200, { ok: true, ...importeerGedcom(body.gedcom) });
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
    return json(res, 201, persoonVolledig(Number(r.lastInsertRowid)));
  }

  const mPersoon = pad.match(/^\/api\/personen\/(\d+)$/);
  if (mPersoon) {
    const id = Number(mPersoon[1]);
    if (methode === 'GET') {
      const p = persoonVolledig(id);
      return p ? json(res, 200, p) : fout(res, 404, 'Persoon niet gevonden');
    }
    if (methode === 'PATCH' || methode === 'PUT') {
      if (!persoon(id)) return fout(res, 404, 'Persoon niet gevonden');
      const body = await leesBody(req);
      const velden = PERSOON_VELDEN.filter((v) => body[v] !== undefined);
      if (!velden.length) return fout(res, 400, 'Niets om te wijzigen');
      const sql = velden.map((v) => `${v} = ?`).join(', ');
      db.prepare(`UPDATE personen SET ${sql}, gewijzigd = ? WHERE id = ?`)
        .run(...velden.map((v) => schoon(body[v], v === 'bio' ? 8000 : 300)), nu(), id);
      return json(res, 200, persoonVolledig(id));
    }
    if (methode === 'DELETE') {
      if (!persoon(id)) return fout(res, 404, 'Persoon niet gevonden');
      db.prepare('DELETE FROM relaties WHERE persoon_a = ? OR persoon_b = ?').run(id, id);
      db.prepare('DELETE FROM gebeurtenissen WHERE persoon_id = ?').run(id);
      for (const f of fotosVan(id)) {
        try { fs.unlinkSync(path.join(MEDIA, f.bestand)); } catch { /* bestand al weg */ }
      }
      db.prepare('DELETE FROM fotos WHERE persoon_id = ?').run(id);
      db.prepare('DELETE FROM personen WHERE id = ?').run(id);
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
      return json(res, 201, { id: Number(r.lastInsertRowid), soort, persoon_a: a, persoon_b: b, rol });
    }
    const bestaat = db.prepare(`SELECT id FROM relaties WHERE soort='partner' AND ((persoon_a=? AND persoon_b=?) OR (persoon_a=? AND persoon_b=?))`).get(a, b, b, a);
    if (bestaat) return fout(res, 409, 'Deze partnerrelatie bestaat al.');
    const r = db.prepare(`INSERT INTO relaties (soort, persoon_a, persoon_b, datum, plaats, status, notitie) VALUES ('partner',?,?,?,?,?,?)`)
      .run(a, b, schoon(body.datum, 40), schoon(body.plaats, 200), schoon(body.status, 40), schoon(body.notitie));
    return json(res, 201, { id: Number(r.lastInsertRowid) });
  }
  const mRel = pad.match(/^\/api\/relaties\/(\d+)$/);
  if (mRel && methode === 'DELETE') {
    const r = db.prepare('SELECT id FROM relaties WHERE id = ?').get(Number(mRel[1]));
    if (!r) return fout(res, 404, 'Relatie niet gevonden');
    db.prepare('DELETE FROM relaties WHERE id = ?').run(Number(mRel[1]));
    return json(res, 200, { ok: true });
  }

  /* ---- gebeurtenissen ---- */
  if (pad === '/api/gebeurtenissen' && methode === 'POST') {
    const body = await leesBody(req);
    const pid = heel(body.persoon_id);
    if (!pid || !persoon(pid)) return fout(res, 404, 'Persoon niet gevonden');
    const r = db.prepare(`INSERT INTO gebeurtenissen (persoon_id, soort, datum, plaats, omschrijving, bron_id) VALUES (?,?,?,?,?,?)`)
      .run(pid, schoon(body.soort) || 'anders', schoon(body.datum, 40), schoon(body.plaats, 200), schoon(body.omschrijving, 2000), heel(body.bron_id));
    return json(res, 201, { id: Number(r.lastInsertRowid) });
  }
  const mGeb = pad.match(/^\/api\/gebeurtenissen\/(\d+)$/);
  if (mGeb && methode === 'DELETE') {
    db.prepare('DELETE FROM gebeurtenissen WHERE id = ?').run(Number(mGeb[1]));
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
    return json(res, 201, db.prepare('SELECT * FROM bronnen WHERE id = ?').get(Number(r.lastInsertRowid)));
  }
  const mBron = pad.match(/^\/api\/bronnen\/(\d+)$/);
  if (mBron && methode === 'DELETE') {
    db.prepare('UPDATE gebeurtenissen SET bron_id = NULL WHERE bron_id = ?').run(Number(mBron[1]));
    db.prepare('DELETE FROM bronnen WHERE id = ?').run(Number(mBron[1]));
    return json(res, 200, { ok: true });
  }

  /* ---- foto's ---- */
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
    return json(res, 201, db.prepare('SELECT * FROM fotos WHERE id = ?').get(Number(r.lastInsertRowid)));
  }
  const mFoto = pad.match(/^\/api\/fotos\/(\d+)$/);
  if (mFoto && methode === 'DELETE') {
    const f = db.prepare('SELECT * FROM fotos WHERE id = ?').get(Number(mFoto[1]));
    if (!f) return fout(res, 404, 'Foto niet gevonden');
    db.prepare('DELETE FROM fotos WHERE id = ?').run(f.id);
    db.prepare('UPDATE personen SET foto = (SELECT bestand FROM fotos WHERE persoon_id = ? ORDER BY volgorde, id LIMIT 1) WHERE id = ? AND foto = ?')
      .run(f.persoon_id, f.persoon_id, f.bestand);
    try { fs.unlinkSync(path.join(MEDIA, f.bestand)); } catch { /* al weg */ }
    return json(res, 200, { ok: true });
  }
  if (pad === '/api/instellingen' && methode === 'GET') {
    return json(res, 200, {
      app_naam: sleutel('app_naam', 'Werdens Stamboom'),
      familie_naam: sleutel('familie_naam', ''),
      ondertitel: sleutel('ondertitel', 'Jouw familie, jouw verhaal'),
      openbaar: OPENBAAR,
    });
  }
  if (pad === '/api/instellingen' && methode === 'PATCH') {
    const body = await leesBody(req);
    for (const k of ['app_naam', 'familie_naam', 'ondertitel']) {
      if (body[k] !== undefined) zetSleutel(k, schoon(body[k], 80));
    }
    if (body.nieuw_wachtwoord) {
      if (String(body.nieuw_wachtwoord).length < 8) return fout(res, 400, 'Kies een wachtwoord van minstens 8 tekens.');
      zetSleutel('admin_hash', hashWachtwoord(body.nieuw_wachtwoord));
    }
    return json(res, 200, { ok: true });
  }
  if (pad === '/api/wachtwoord/vergeten' && methode === 'POST') {
    return fout(res, 501, 'Herstel gaat via de terminal: deploy/reset-wachtwoord.sh in de container.');
  }

  return fout(res, 404, 'Onbekende route');
}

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
  });
}

module.exports = { server, db, app: { overzicht, persoonVolledig, zoekPersonen, voorouders, nakomelingen, gedcomVanAlles, importeerGedcom, hashWachtwoord, checkWachtwoord, DB_PATH, MEDIA } };