'use strict';
/*
 * Schermafbeeldingen voor de AI-onderzoekshulp.
 * Gebruik: BASE=http://127.0.0.1:8137 WACHTWOORD=demostamboom node scripts/shoot-ai.js docs/img
 */
const fs = require('node:fs');
const path = require('node:path');
const { start, wacht } = require('./cdp.js');

const BASE = process.env.BASE || 'http://127.0.0.1:8137';
const WACHTWOORD = process.env.WACHTWOORD || 'demostamboom';
const PERSOON = Number(process.env.PERSOON || 1);
const VREEMD = Number(process.env.VREEMD || 53);
const AKTE_URL = process.env.AKTE_URL || '';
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

    const wachtOp = async (selector, pogingen = 60) => {
      for (let i = 0; i < pogingen; i++) {
        if (await b.eval_(`!!document.querySelector(${JSON.stringify(selector)})`)) return true;
        await wacht(400);
      }
      return false;
    };
    const schiet = async (naam) => console.log(naam, await b.schiet(path.join(UIT, naam)), 'bytes');

    // 1. Zoekplan op de stamvader
    await b.naar(`${BASE}/?r=${Date.now()}#persoon/${PERSOON}`);
    await wachtOp('#knop-ai-plan');
    await wacht(900);
    await b.eval_(`document.getElementById('ai-kaart').scrollIntoView({block:'start'})`);
    await wacht(400);
    await schiet('ai-hulp-desktop.png');

    await b.eval_(`document.getElementById('knop-ai-plan').click()`);
    const klaar = await wachtOp('#ai-plan .vondst', 120);
    console.log('plan klaar:', klaar);
    await wacht(500);
    await b.eval_(`document.getElementById('ai-plan').scrollIntoView({block:'start'})`);
    await wacht(400);
    await schiet('ai-plan-desktop.png');

    // 2. Akte lezen (buitenlandse bron: Kalmthout, België)
    if (AKTE_URL) {
      await b.naar(`${BASE}/?r=${Date.now()}#persoon/${VREEMD}`);
      await wachtOp('#ai-akte-url');
      await wacht(800);
      await b.eval_(`(() => {
        const u = document.getElementById('ai-akte-url');
        u.value = ${JSON.stringify(AKTE_URL)};
        u.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('knop-ai-akte').click();
        return 1;
      })()`);
      const akteKlaar = await wachtOp('#ai-akte-uitslag .vondst', 120);
      console.log('akte klaar:', akteKlaar);
      await wacht(600);
      await b.eval_(`document.getElementById('ai-akte-uitslag').scrollIntoView({block:'center'})`);
      await wacht(400);
      await schiet('ai-akte-desktop.png');
    }

    // 3. Beheer → AI
    await b.naar(`${BASE}/?r=${Date.now()}#beheer`);
    await wachtOp('#form-ai');
    await wacht(1500);
    await b.eval_(`document.getElementById('ai-beheer').scrollIntoView({block:'center'})`);
    await wacht(500);
    await schiet('ai-beheer-desktop.png');
  } catch (e) {
    console.error('FOUT', e.message);
    process.exitCode = 1;
  } finally {
    await b.sluit();
  }
})();