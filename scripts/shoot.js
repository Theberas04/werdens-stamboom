'use strict';
/*
 * Maakt de schermafbeeldingen voor docs/img.
 * Gebruik: BASE=http://127.0.0.1:8137 WACHTWOORD=demostamboom node scripts/shoot.js docs/img
 */
const fs = require('node:fs');
const path = require('node:path');
const { start, wacht } = require('./cdp.js');

const BASE = process.env.BASE || 'http://127.0.0.1:8137';
const WACHTWOORD = process.env.WACHTWOORD || 'demostamboom';
const UIT = path.resolve(process.argv[2] || 'docs/img');
fs.mkdirSync(UIT, { recursive: true });

(async () => {
  const b = await start({ breedte: 1440, hoogte: 900 });
  try {
    await b.instellen(1440, 900, 1, false);
    await b.naar(BASE + '/inloggen.html');
    await wacht(600);
    await b.schiet(path.join(UIT, 'inloggen-desktop.png'));

    const ingelogd = await b.eval_(`(() => {
      const i = document.querySelector('#wachtwoord');
      if (!i) return 'geen formulier';
      i.value = ${JSON.stringify(WACHTWOORD)};
      i.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('inlogform').requestSubmit();
      return 'verzonden';
    })()`);
    console.log('inloggen:', ingelogd);
    await wacht(2600);

    const titel = await b.eval_('document.title + " | " + location.pathname');
    console.log('na inloggen:', titel);

    const schiet = async (naam) => {
      const maat = await b.schiet(path.join(UIT, naam));
      console.log(naam, maat, 'bytes');
    };

    // wachten tot een selector bestaat (begrensd)
    const wachtOp = async (selector, pogingen = 20) => {
      for (let i = 0; i < pogingen; i++) {
        if (await b.eval_(`!!document.querySelector(${JSON.stringify(selector)})`)) return true;
        await wacht(300);
      }
      return false;
    };

    await wachtOp('.hero h1');
    await wacht(700);
    await schiet('overzicht-desktop.png');

    const eerstePersoon = await b.eval_(`(() => {
      const k = document.querySelector('.pk');
      return k ? k.dataset.persoon : null;
    })()`);

    // stamboom
    await b.eval_('location.hash = "#stamboom"');
    await wachtOp('.boom-vlak svg');
    await wacht(1400);
    await schiet('stamboom-desktop.png');

    // stamboom vanaf de stamvader, 5 generaties
    await b.eval_(`(() => {
      const s = document.getElementById('boom-generaties');
      if (s) { s.value = '5'; s.dispatchEvent(new Event('change', { bubbles: true })); }
      return true;
    })()`);
    await wacht(1500);
    await schiet('stamboom-vijf-desktop.png');

    // nakomelingen van de stamvader: laat zien dat de boom ook naar beneden werkt
    await b.eval_(`(async () => {
      const o = await (await fetch('/api/overzicht')).json();
      if (o.midden) {
        const s = document.getElementById('boom-persoon');
        s.value = String(o.midden);
        s.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return true;
    })()`);
    await wacht(1500);
    await b.eval_(`(() => {
      const s = document.getElementById('boom-generaties');
      if (s) { s.value = '4'; s.dispatchEvent(new Event('change', { bubbles: true })); }
      const r = document.querySelector('#boom-richting [data-richting="nakomelingen"]');
      if (r) r.click();
      return true;
    })()`);
    await wacht(1800);
    await schiet('nakomelingen-desktop.png');

    // personen
    await b.eval_('location.hash = "#personen"');
    await wachtOp('#personen-lijst .pk');
    await wacht(900);
    await schiet('personen-desktop.png');

    // persoon detail: iemand uit het midden van de boom, met gezin én tijdlijn
    const midden = await b.eval_(`(async () => {
      const o = await (await fetch('/api/overzicht')).json();
      return o.midden || null;
    })()`);
    if (midden) {
      await b.eval_(`location.hash = '#persoon/${midden}'`);
      await wachtOp('.tijdlijn');
      await wacht(1200);
      await schiet('persoon-desktop.png');
    }

    // een persoon met een rijke tijdlijn: de stamvader
    const stamvader = await b.eval_(`(async () => {
      const r = await fetch('/api/zoek?q=Willem&limit=50');
      const d = await r.json();
      const p = d.personen.find(x => x.naam.startsWith('Willem van Dalen')) || d.personen[0];
      return p ? p.id : null;
    })()`);
    if (stamvader) {
      await b.eval_(`location.hash = '#persoon/${stamvader}'`);
      await wachtOp('.tijdlijn');
      await wacht(1100);
      await schiet('persoon-tijdlijn-desktop.png');
    }

    await b.eval_('location.hash = "#bronnen"');
    await wacht(1300);
    await schiet('bronnen-desktop.png');

    await b.eval_('location.hash = "#beheer"');
    await wachtOp('#form-persoon');
    await wacht(1100);
    await schiet('beheer-desktop.png');
    // de bijwerk-kaart, los in beeld
    if (await b.eval_('!!document.getElementById("kaart-bijwerken")')) {
      await wacht(1200);
      await b.eval_(`(() => { const k = document.getElementById('kaart-bijwerken');
        k.scrollIntoView({ block: 'center' }); return 1; })()`);
      await wacht(500);
      await schiet('bijwerken-desktop.png');
    }

    // gebruikers en rollen
    await wachtOp('#gebruikers-lijst [data-account]');
    await b.eval_('document.getElementById("paneel-gebruikers").scrollIntoView({block:"start"}); 1');
    await wacht(700);
    await schiet('gebruikers-desktop.png');

    // logboek
    await wachtOp('#log-lijst [data-account], #log-lijst strong');
    await b.eval_('document.getElementById("paneel-logboek").scrollIntoView({block:"start"}); 1');
    await wacht(700);
    await schiet('logboek-desktop.png');

    // foto's taggen: de brede gezinsfoto openen
    const groep = await b.eval_(`(async () => {
      const d = await (await fetch('/api/fotos')).json();
      const f = d.fotos.find((x) => x.tags && x.tags.length);
      return f ? { foto: f.id, persoon: f.persoon_id } : null;
    })()`);
    if (groep) {
      await b.eval_(`location.hash = '#persoon/${groep.persoon}'`);
      await wachtOp('.persoon-naam');
      await wacht(900);
      await b.eval_(`(() => {
        const f = document.querySelector('[data-foto="${groep.foto}"]');
        if (f) f.scrollIntoView({ block: 'center' });
        return !!f;
      })()`);
      await wacht(500);
      await b.eval_(`document.querySelector('[data-foto="${groep.foto}"]').click(); 1`);
      await wacht(1400);
      await schiet('fotos-taggen-desktop.png');
      await b.eval_('document.getElementById("modal-dicht").click(); 1');
      await wacht(400);
    }

    // onderzoek in archieven: zoeken en het voorstel-scherm
    const archiefPersoon = await b.eval_(`(async () => {
      const d = await (await fetch('/api/personen?limit=500&sorteer=naam')).json();
      const p = d.personen.find((x) => /Aalbert/.test(x.naam)) || d.personen.find((x) => x.sterfdatum && x.sterfplaats);
      return p ? p.id : null;
    })()`);
    const zoekInArchief = async () => {
      await b.eval_('(() => { const k = document.getElementById("knop-onderzoek"); if (k) k.click(); return 1; })()');
      for (let i = 0; i < 32; i++) {
        if (await b.eval_('document.querySelectorAll("#onderzoek-lijst .vondst").length > 0')) break;
        await wacht(400);
      }
      await wacht(500);
      return b.eval_('document.querySelectorAll("#onderzoek-lijst .vondst").length');
    };
    if (archiefPersoon) {
      await b.eval_(`location.hash = '#persoon/${archiefPersoon}'`);
      await wachtOp('#knop-onderzoek');
      await wacht(1000);
      console.log('onderzoek: vondsten', await zoekInArchief());
      await b.eval_('document.getElementById("onderzoek-kaart").scrollIntoView({ block: "start" }); window.scrollBy(0, -84); 1');
      await wacht(600);
      await schiet('onderzoek-desktop.png');
    }

    // mobiel
    await b.instellen(390, 844, 2, true);
    await b.eval_('location.hash = "#overzicht"');
    await wacht(1600);
    await schiet('overzicht-mobiel.png');
    await b.eval_('location.hash = "#stamboom"');
    await wachtOp('.boom-vlak svg');
    await wacht(1600);
    await schiet('stamboom-mobiel.png');
    if (stamvader) {
      await b.eval_(`location.hash = '#persoon/${stamvader}'`);
      await wachtOp('.persoon-naam');
      await wacht(1300);
      await schiet('persoon-mobiel.png');
      if (archiefPersoon) {
        await b.eval_(`location.hash = '#persoon/${archiefPersoon}'`);
        await wachtOp('#knop-onderzoek');
        await wacht(900);
        await zoekInArchief();
        await b.eval_('document.getElementById("onderzoek-kaart").scrollIntoView({ block: "start" }); window.scrollBy(0, -58); 1');
        await wacht(600);
        await schiet('onderzoek-mobiel.png');
      }
    }

    // controle: layoutmetingen in plaats van vertrouwen op het beeld
    const meting = await b.eval_(`(() => ({
      breedte: document.documentElement.clientWidth,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      legeFotos: Array.from(document.images).filter(i => !i.naturalWidth).length,
      knopen: document.querySelectorAll('.knoop').length,
    }))()`);
    console.log('meting mobiel:', JSON.stringify(meting));
    await b.instellen(1440, 900, 1, false);
    await b.eval_('location.hash = "#overzicht"');
    await wacht(1400);
    const metingDesktop = await b.eval_(`(() => ({
      breedte: document.documentElement.clientWidth,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }))()`);
    console.log('meting desktop:', JSON.stringify(metingDesktop));
    if (meting.overflow > 1 || metingDesktop.overflow > 1) {
      console.error('LET OP: horizontale overflow');
      process.exitCode = 1;
    }
  } finally {
    await b.sluit();
  }
})();