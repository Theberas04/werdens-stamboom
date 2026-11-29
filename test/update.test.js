'use strict';
/* Tests voor zelf bijwerken: met een neppe GitHub en een tijdelijke installatiemap. */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const update = require('../lib/update');

const SHA = 'a'.repeat(40);

/** Bouwt een tarball zoals GitHub die levert: één map met de sha erin. */
function maakTarball({ versie, serverJs, lib = {}, extraBestanden = {} }) {
  const werk = fs.mkdtempSync(path.join(os.tmpdir(), 'stamboom-tar-'));
  const map = path.join(werk, `werdens-stamboom-${SHA.slice(0, 7)}`);
  fs.mkdirSync(path.join(map, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(map, 'public'), { recursive: true });
  fs.writeFileSync(path.join(map, 'package.json'), JSON.stringify({ name: 'werdens-stamboom', version: versie }));
  fs.writeFileSync(path.join(map, 'server.js'), serverJs);
  fs.writeFileSync(path.join(map, 'public', 'index.html'), '<!doctype html><title>nieuw</title>');
  for (const [naam, inhoud] of Object.entries(lib)) fs.writeFileSync(path.join(map, 'lib', naam), inhoud);
  for (const [naam, inhoud] of Object.entries(extraBestanden)) fs.writeFileSync(path.join(map, naam), inhoud);
  const tar = path.join(werk, 'bron.tar.gz');
  execFileSync('tar', ['-czf', tar, '-C', werk, path.basename(map)]);
  const buf = fs.readFileSync(tar);
  fs.rmSync(werk, { recursive: true, force: true });
  return buf;
}

/** Een bestaande installatie om bij te werken. */
function maakInstallatie(versie = '1.0.0') {
  const map = fs.mkdtempSync(path.join(os.tmpdir(), 'stamboom-inst-'));
  fs.mkdirSync(path.join(map, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(map, 'public'), { recursive: true });
  fs.mkdirSync(path.join(map, 'data', 'media'), { recursive: true });
  fs.writeFileSync(path.join(map, 'package.json'), JSON.stringify({ name: 'werdens-stamboom', version: versie }));
  fs.writeFileSync(path.join(map, 'server.js'), "'use strict';\nconsole.log('oud');\n");
  fs.writeFileSync(path.join(map, 'lib', 'a.js'), "'use strict';\nmodule.exports = 1;\n");
  fs.writeFileSync(path.join(map, 'public', 'index.html'), '<!doctype html><title>oud</title>');
  fs.writeFileSync(path.join(map, 'data', 'stamboom.db'), 'DE-DATABASE');
  return map;
}

/** De neppe GitHub: tarball, ruwe package.json en de Atom-feed. */
function nepGitHub(tarball, versie) {
  return async (url) => {
    if (url.includes('codeload.github.com')) {
      return { ok: true, status: 200, arrayBuffer: async () => tarball, text: async () => '' };
    }
    if (url.includes('raw.githubusercontent.com')) {
      if (!versie) return { ok: false, status: 404, text: async () => 'niet gevonden' };
      return { ok: true, status: 200, text: async () => JSON.stringify({ version: versie }) };
    }
    if (url.includes('commits')) {
      return {
        ok: true,
        status: 200,
        text: async () => `<?xml version="1.0"?><feed><entry><updated>2026-11-29T10:00:00Z</updated><id>tag:github.com,2008:Grit::Commit/${SHA}</id></entry></feed>`,
      };
    }
    return { ok: false, status: 500, text: async () => 'onbekend adres' };
  };
}

test('vergelijk: versies op volgorde, ook met 10 tegen 9', () => {
  assert.equal(update.vergelijk('1.1.0', '1.0.0'), 1);
  assert.equal(update.vergelijk('1.0.0', '1.0.0'), 0);
  assert.equal(update.vergelijk('1.0.9', '1.0.10'), -1);
  assert.equal(update.vergelijk('2.0', '1.9.9'), 1);
});

test('kanBijwerken: een git-checkout blijft van git', () => {
  const map = maakInstallatie();
  fs.mkdirSync(path.join(map, '.git'));
  update.stelOmgeving({ map });
  const uit = update.kanBijwerken();
  assert.equal(uit.kan, false);
  assert.match(uit.reden, /git/i);
});

test('overzicht: ziet dat er een nieuwe versie klaarstaat', async () => {
  const map = maakInstallatie('1.0.0');
  update.stelOmgeving({ map, fetchImpl: nepGitHub(Buffer.from('leeg'), '1.1.0') });
  const o = await update.overzicht();
  assert.equal(o.huidig, '1.0.0');
  assert.equal(o.laatste, '1.1.0');
  assert.equal(o.beschikbaar, true);
  assert.equal(o.kan, true);
  assert.equal(o.sha, SHA);
});

test('overzicht: zonder bereikbare GitHub blijft de app bruikbaar', async () => {
  const map = maakInstallatie('1.0.0');
  update.stelOmgeving({ map, fetchImpl: nepGitHub(Buffer.from(''), '') });
  const o = await update.overzicht();
  assert.equal(o.beschikbaar, false);
  assert.ok(o.reden, 'er moet een reden staan');
});

test('werkBij: bestanden vervangen, data blijft, oude versie bewaard', async () => {
  const map = maakInstallatie('1.0.0');
  const tarball = maakTarball({
    versie: '1.1.0',
    serverJs: "'use strict';\nconsole.log('nieuw');\n",
    lib: { 'a.js': "'use strict';\nmodule.exports = 2;\n", 'b.js': "'use strict';\nmodule.exports = 3;\n" },
  });
  update.stelOmgeving({ map, fetchImpl: nepGitHub(tarball, '1.1.0') });

  const uit = await update.werkBij();
  assert.equal(uit.van, '1.0.0');
  assert.equal(uit.naar, '1.1.0');
  assert.equal(uit.sha, SHA);

  assert.match(fs.readFileSync(path.join(map, 'server.js'), 'utf8'), /nieuw/);
  assert.ok(fs.existsSync(path.join(map, 'lib', 'b.js')), 'nieuw bestand meegekomen');
  assert.ok(fs.existsSync(path.join(map, 'lib', 'a.js')), 'en de bestaande lib blijft compleet');
  assert.equal(fs.readFileSync(path.join(map, 'data', 'stamboom.db'), 'utf8'), 'DE-DATABASE');
  assert.equal(update.leesVersie(map), '1.1.0');

  const vorige = path.join(map, '.vorige');
  assert.match(fs.readFileSync(path.join(vorige, 'server.js'), 'utf8'), /oud/);
  assert.equal(update.leesVersie(vorige), '1.0.0');
});

test('werkBij: een syntaxfout in de nieuwe versie vervangt niets', async () => {
  const map = maakInstallatie('1.0.0');
  const tarball = maakTarball({
    versie: '1.2.0',
    serverJs: "'use strict';\nfunction ( {\n",
    lib: {},
  });
  update.stelOmgeving({ map, fetchImpl: nepGitHub(tarball, '1.2.0') });

  await assert.rejects(() => update.werkBij(), /fout in server\.js|SyntaxError|Unexpected/i);
  assert.match(fs.readFileSync(path.join(map, 'server.js'), 'utf8'), /oud/, 'de oude versie staat er nog');
  assert.equal(update.leesVersie(map), '1.0.0');
  assert.equal(fs.existsSync(path.join(map, '.vorige')), false, 'geen halve backup achterlaten');
});

test('werkBij: al bijgewerkt betekent niets doen', async () => {
  const map = maakInstallatie('1.1.0');
  const tarball = maakTarball({ versie: '1.1.0', serverJs: "'use strict';\n" });
  update.stelOmgeving({ map, fetchImpl: nepGitHub(tarball, '1.1.0') });
  const uit = await update.werkBij();
  assert.equal(uit.ongewijzigd, true);
  assert.deepEqual(uit.bestanden, []);
});

test('draaiTerug: zet de bewaarde versie terug', async () => {
  const map = maakInstallatie('1.0.0');
  const tarball = maakTarball({ versie: '1.1.0', serverJs: "'use strict';\nconsole.log('nieuw');\n" });
  update.stelOmgeving({ map, fetchImpl: nepGitHub(tarball, '1.1.0') });
  await update.werkBij();
  assert.equal(update.leesVersie(map), '1.1.0');

  const terug = await update.draaiTerug();
  assert.equal(terug.naar, '1.0.0');
  assert.match(fs.readFileSync(path.join(map, 'server.js'), 'utf8'), /oud/);
  assert.equal(fs.readFileSync(path.join(map, 'data', 'stamboom.db'), 'utf8'), 'DE-DATABASE');
  // De bewaarde versie blijft staan, zodat je nog eens kunt terugzetten.
  assert.ok(fs.existsSync(path.join(map, '.vorige', 'server.js')));
});

test('draaiTerug: zonder bewaarde versie een nette melding', async () => {
  const map = maakInstallatie('1.0.0');
  update.stelOmgeving({ map });
  await assert.rejects(() => update.draaiTerug(), /geen vorige versie/i);
});