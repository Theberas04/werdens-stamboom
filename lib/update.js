'use strict';
/*
 * Zelf bijwerken: de app haalt de nieuwste versie van GitHub, controleert hem,
 * bewaart de oude en vervangt de bestanden. Daarna stopt het proces en start
 * systemd hem opnieuw (Restart=always) — daar is geen root voor nodig, en dat
 * is precies de bedoeling: de dienst draait als gewone gebruiker.
 *
 * De app schrijft alleen binnen zijn eigen map (ReadWritePaths in de unit), dus
 * alles wat hier gebeurt blijft binnen MAP. `data/` wordt nooit aangeraakt.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const REPO = process.env.REPO || 'Theberas04/werdens-stamboom';
const BRANCH = process.env.BRANCH || 'main';

// Wat een update vervangt. `data/`, `.env` en de database staan hier bewust niet bij.
const DELEN = ['server.js', 'package.json', 'public', 'lib', 'scripts', 'deploy'];
const BACKUP = '.vorige';
const MAX_BYTES = 60 * 1024 * 1024;

let MAP = path.resolve(__dirname, '..');
let haal = (...args) => globalThis.fetch(...args);

/** Alleen voor tests: een andere map en een neppe netwerklaag. */
function stelOmgeving({ map, fetchImpl } = {}) {
  if (map) MAP = path.resolve(map);
  if (fetchImpl) haal = fetchImpl;
}

/* --------------------------------------------------------------- helpers */

function leesVersie(map = MAP) {
  try {
    return JSON.parse(fs.readFileSync(path.join(map, 'package.json'), 'utf8')).version || '0.0.0';
  } catch { return '0.0.0'; }
}

/** 1.2.10 > 1.2.9 — geen semver-bibliotheek nodig voor dit doel. */
function vergelijk(a, b) {
  const heel = (v) => String(v || '0').split(/[.+-]/).slice(0, 3).map((n) => Number(n) || 0);
  const x = heel(a); const y = heel(b);
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  }
  return 0;
}

const run = (cmd, args, opties = {}) => new Promise((los, mis) => {
  execFile(cmd, args, { maxBuffer: 8 * 1024 * 1024, ...opties }, (fout, uit, fout2) => {
    if (fout) { fout.stderr = fout2; return mis(fout); }
    los(uit);
  });
});

function isGitMap() {
  return fs.existsSync(path.join(MAP, '.git'));
}

/** Draait deze installatie uit een git-checkout? Dan blijft git de baas. */
function kanBijwerken() {
  if (isGitMap()) {
    return { kan: false, reden: 'Deze map is een git-checkout; werk bij met git pull en een herstart.' };
  }
  if (!fs.existsSync(path.join(MAP, 'server.js'))) {
    return { kan: false, reden: 'De installatiemap is niet gevonden.' };
  }
  return { kan: true, reden: '' };
}

/* --------------------------------------------------------------- ophalen */

async function tekst(url) {
  const r = await haal(url, { headers: { 'user-agent': `WerdensStamboom/${leesVersie()}` } });
  if (!r.ok) throw new Error(`GitHub antwoordde ${r.status}`);
  return r.text();
}

/**
 * Wat staat er op main?
 *
 * De versie op de branch-URL kan minuten oud zijn: GitHub's CDN bewaart hem
 * vijf minuten en verschillende uitgaande routes zien zelfs verschillende
 * kopieën (curl kreeg 1.1.0 terwijl node nog 1.0.0 zag). Daarom eerst de
 * commit-sha via api.github.com — dat is één verzoek per controle, ruim binnen
 * de 60 per uur — en dan package.json op die sha: een sha-URL verandert nooit
 * meer, dus daar kan geen oude kopie tussen zitten. Lukt de API niet (limiet),
 * dan valt het terug op de Atom-feed en de branch-URL.
 */
async function shaVanMain() {
  try {
    const r = await haal(`https://api.github.com/repos/${REPO}/commits/${BRANCH}`, {
      headers: {
        'user-agent': `WerdensStamboom/${leesVersie()}`,
        accept: 'application/vnd.github+json',
      },
    });
    if (r.ok) {
      const j = JSON.parse(await r.text());
      if (j && j.sha) return { sha: j.sha, datum: (j.commit && j.commit.author && j.commit.author.date) || '' };
    }
  } catch { /* geen API: hieronder verder */ }
  try {
    const feed = await tekst(`https://github.com/${REPO}/commits/${BRANCH}.atom`);
    const m = feed.match(/[0-9a-f]{40}/);
    const d = feed.match(/<updated>([^<]+)<\/updated>/);
    if (m) return { sha: m[0], datum: d ? d[1] : '' };
  } catch { /* ook dat niet */ }
  return { sha: '', datum: '' };
}

async function laatste() {
  const { sha, datum } = await shaVanMain();
  const adres = sha
    ? `https://raw.githubusercontent.com/${REPO}/${sha}/package.json`
    : `https://raw.githubusercontent.com/${REPO}/refs/heads/${BRANCH}/package.json?t=${Date.now()}`;
  let versie = '';
  try {
    versie = JSON.parse(await tekst(adres)).version || '';
  } catch { /* val terug op de branch */ }
  if (!versie) {
    try {
      versie = JSON.parse(await tekst(
        `https://raw.githubusercontent.com/${REPO}/refs/heads/${BRANCH}/package.json?t=${Date.now()}`,
      )).version || '';
    } catch { /* niets */ }
  }
  if (!versie) throw new Error('Kon de nieuwste versie niet bepalen (GitHub niet bereikbaar?).');
  return { versie, sha, datum, repo: REPO, branch: BRANCH };
}

async function overzicht() {
  const huidig = leesVersie();
  let nieuw = null;
  let fout = '';
  try { nieuw = await laatste(); } catch (e) { fout = e.message; }
  const mag = kanBijwerken();
  return {
    huidig,
    laatste: nieuw ? nieuw.versie : null,
    sha: nieuw ? nieuw.sha : '',
    datum: nieuw ? nieuw.datum : '',
    repo: REPO,
    branch: BRANCH,
    beschikbaar: Boolean(nieuw && vergelijk(nieuw.versie, huidig) > 0),
    kan: mag.kan,
    reden: fout || mag.reden,
    terug: fs.existsSync(path.join(MAP, BACKUP)) ? leesVersie(path.join(MAP, BACKUP)) : null,
  };
}

/* ------------------------------------------------------------ toepassen */

/** Controleert alle JavaScript voordat er ook maar iets vervangen wordt. */
async function keurGoed(bron) {
  const bestanden = [];
  const loop = (map) => {
    for (const naam of fs.readdirSync(map)) {
      const p = path.join(map, naam);
      if (naam === 'node_modules' || naam === 'data') continue;
      const st = fs.statSync(p);
      if (st.isDirectory()) loop(p);
      else if (naam.endsWith('.js') || naam.endsWith('.mjs')) bestanden.push(p);
    }
  };
  loop(path.join(bron, 'lib'));
  bestanden.push(path.join(bron, 'server.js'));
  for (const bestand of bestanden) {
    try {
      await run(process.execPath, ['--check', bestand]);
    } catch (e) {
      const rel = path.relative(bron, bestand);
      throw new Error(`De nieuwe versie heeft een fout in ${rel}: ${String(e.stderr || e.message).split('\n')[0]}`);
    }
  }
  return bestanden.length;
}

function maakBackup(versie) {
  const doel = path.join(MAP, BACKUP);
  fs.rmSync(doel, { recursive: true, force: true });
  fs.mkdirSync(doel, { recursive: true });
  fs.writeFileSync(path.join(doel, 'VERSIE.txt'), versie + '\n');
  for (const deel of DELEN) {
    const van = path.join(MAP, deel);
    if (!fs.existsSync(van)) continue;
    fs.cpSync(van, path.join(doel, deel), { recursive: true });
  }
  return doel;
}

function vervang(bron) {
  const gedaan = [];
  for (const deel of DELEN) {
    const van = path.join(bron, deel);
    if (!fs.existsSync(van)) continue; // niet elke versie heeft alles
    const naar = path.join(MAP, deel);
    if (fs.statSync(van).isDirectory()) {
      fs.rmSync(naar, { recursive: true, force: true });
      fs.cpSync(van, naar, { recursive: true });
    } else {
      fs.copyFileSync(van, naar);
      fs.chmodSync(naar, 0o644);
    }
    gedaan.push(deel);
  }
  return gedaan;
}

/** Downloadt de tarball, pakt hem uit en geeft de hoofdmap terug. */
async function haalVersie(sha) {
  const url = sha
    ? `https://codeload.github.com/${REPO}/tar.gz/${sha}`
    : `https://codeload.github.com/${REPO}/tar.gz/refs/heads/${BRANCH}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stamboom-update-'));
  const antwoord = await haal(url, { headers: { 'user-agent': `WerdensStamboom/${leesVersie()}` } });
  if (!antwoord.ok) throw new Error(`Downloaden mislukte (${antwoord.status}).`);
  const buf = Buffer.from(await antwoord.arrayBuffer());
  if (!buf.length || buf.length > MAX_BYTES) throw new Error('De download is leeg of veel te groot.');
  const tar = path.join(tmp, 'bron.tar.gz');
  fs.writeFileSync(tar, buf);
  await run('tar', ['-xzf', tar, '-C', tmp]);
  const map = fs.readdirSync(tmp).map((n) => path.join(tmp, n))
    .find((p) => fs.statSync(p).isDirectory() && fs.existsSync(path.join(p, 'server.js')));
  if (!map) throw new Error('Onverwachte inhoud in de download.');
  return { tmp, map };
}

/**
 * De hele operatie. Geeft terug wat er gebeurd is; de herstart doet de
 * aanroeper (na het antwoord), zodat de browser nog netjes "klaar" te zien krijgt.
 */
async function werkBij({ sha = '', force = false } = {}) {
  const mag = kanBijwerken();
  if (!mag.kan) throw Object.assign(new Error(mag.reden), { status: 409 });
  const van = leesVersie();
  const info = await laatste();
  const doelSha = sha || info.sha;
  if (!force && vergelijk(info.versie, van) <= 0 && !sha) {
    return { van, naar: van, sha: doelSha, ongewijzigd: true, bestanden: [] };
  }

  const { tmp, map } = await haalVersie(doelSha);
  try {
    await keurGoed(map);
    const nieuweVersie = leesVersie(map);
    maakBackup(van);
    const bestanden = vervang(map);
    fs.writeFileSync(path.join(MAP, '.bijgewerkt-op'), new Date().toISOString() + '\n');
    return { van, naar: nieuweVersie, sha: doelSha, bestanden, ongewijzigd: nieuweVersie === van };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Terug naar de vorige versie (de kopie die bij de laatste update gemaakt is). */
async function draaiTerug() {
  const doel = path.join(MAP, BACKUP);
  if (!fs.existsSync(doel)) throw Object.assign(new Error('Er is geen vorige versie bewaard.'), { status: 404 });
  const terug = leesVersie(doel);
  for (const deel of DELEN) {
    const van = path.join(doel, deel);
    if (!fs.existsSync(van)) continue;
    const naar = path.join(MAP, deel);
    if (fs.statSync(van).isDirectory()) {
      fs.rmSync(naar, { recursive: true, force: true });
      fs.cpSync(van, naar, { recursive: true });
    } else {
      fs.copyFileSync(van, naar);
    }
  }
  return { naar: terug };
}

module.exports = {
  overzicht, werkBij, draaiTerug, laatste, leesVersie, vergelijk, kanBijwerken,
  stelOmgeving, DELEN, BACKUP, map: () => MAP,
};