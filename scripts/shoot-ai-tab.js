'use strict';
/* Schermafbeeldingen van de AI-tab. BASE=… WACHTWOORD=… node scripts/shoot-ai-tab.js docs/img */
const fs = require('node:fs');
const path = require('node:path');
const { start, wacht } = require('./cdp.js');

const BASE = process.env.BASE || 'http://127.0.0.1:8137';
const WACHTWOORD = process.env.WACHTWOORD || 'demostamboom';
const UIT = path.resolve(process.argv[2] || 'docs/img');
fs.mkdirSync(UIT, { recursive: true });

(async () => {
  const b = await start({ breedte: 1440, hoogte: 1000 });
  try {
    await b.instellen(1440, 1000, 1, false);
    await b.naar(BASE + '/inloggen.html');
    await wacht(500);
    await b.eval_(`(() => {
      const i = document.querySelector('#wachtwoord');
      i.value = ${JSON.stringify(WACHTWOORD)};
      i.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('inlogform').requestSubmit();
      return 1;
    })()`);
    await wacht(2400);
    await b.naar(`${BASE}/?r=${Date.now()}#ai`);
    for (let i = 0; i < 40; i++) {
      if (await b.eval_('!!document.getElementById("knop-ai-scan")')) break;
      await wacht(300);
    }
    await wacht(1200);
    console.log('ai-tab', await b.schiet(path.join(UIT, 'ai-tab-desktop.png')), 'bytes');
    // de vondstenlijst los in beeld
    await b.eval_('document.querySelector("#ai-vondsten-lijst").scrollIntoView({block:"start"})');
    await wacht(500);
    console.log('vondsten', await b.schiet(path.join(UIT, 'ai-vondsten-desktop.png')), 'bytes');
    await b.instellen(430, 900, 1, true);
    await wacht(900);
    await b.naar(`${BASE}/?r=${Date.now()}#ai`);
    await wacht(1800);
    console.log('mobiel', await b.schiet(path.join(UIT, 'ai-tab-mobiel.png')), 'bytes');
  } catch (e) {
    console.error('FOUT', e.message);
    process.exitCode = 1;
  } finally {
    await b.sluit();
  }
})();