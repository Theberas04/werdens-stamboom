'use strict';
/*
 * Neemt een demo-opname van de app op: CDP-frame-loop + ffmpeg.
 * Gebruik: BASE=http://127.0.0.1:8137 WACHTWOORD=demostamboom node scripts/neem-demo-op.mjs docs/video/demo.mp4
 * De ruwe frames gaan naar een tijdelijke map en komen niet in git.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { start } = require('./cdp.js');

const BASE = process.env.BASE || 'http://127.0.0.1:8137';
const WACHTWOORD = process.env.WACHTWOORD || 'demostamboom';
const UIT = path.resolve(process.argv[2] || 'docs/video/werdens-stamboom-demo.mp4');
const FRAMES = fs.mkdtempSync(path.join(os.tmpdir(), 'stamboom-frames-'));
fs.mkdirSync(path.dirname(UIT), { recursive: true });
const wacht = (ms) => new Promise((r) => setTimeout(r, ms));

const CURSOR_JS = `
window.__cursor = (() => {
  const c = document.createElement('div');
  c.id = '__cursor';
  c.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;width:16px;height:16px;border-radius:50%;' +
    'background:rgba(46,163,242,.30);border:2px solid #2ea3f2;box-shadow:0 2px 8px rgba(15,23,42,.25);' +
    'transition:transform .22s ease-out;pointer-events:none;will-change:transform';
  document.body.appendChild(c);
  window.__naar = (x, y) => { c.style.transform = 'translate(' + (x - 8) + 'px,' + (y - 8) + 'px)'; };
  window.__tik = (x, y) => {
    const el = document.elementFromPoint(x, y);
    if (!el) return 'leeg';
    for (const soort of ['pointerdown', 'pointerup']) {
      el.dispatchEvent(new PointerEvent(soort, { bubbles: true, clientX: x, clientY: y, pointerId: 1 }));
    }
    if (el.click) el.click();
    return el.tagName + '.' + (el.className || '');
  };
  window.__midden = (sel) => {
    const el = typeof sel === 'string' ? document.querySelector(sel) : sel;
    if (!el) return null;
    let b = el.getBoundingClientRect();
    // Buiten beeld? Eerst in beeld scrollen, anders tikt de cursor in het niets.
    if (b.top < 0 || b.bottom > window.innerHeight) {
      el.scrollIntoView({ block: 'center' });
      b = el.getBoundingClientRect();
    }
    if (b.top < 0 || b.bottom > window.innerHeight) return null;
    return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2), top: Math.round(b.top) };
  };
  return c;
})();`;

const frames = [];
let loopActief = false;

async function tik(b, selector, extra) {
  const m = await b.eval_(`window.__midden(${JSON.stringify(selector)})`);
  if (!m) { console.log('  overgeslagen (niet gevonden):', selector); return false; }
  await b.eval_(`window.__naar(${m.x}, ${m.y})`);
  await wacht(320);
  const raak = await b.eval_(`window.__tik(${m.x}, ${m.y})`);
  console.log('  tik', selector, '→', raak);
  await wacht(extra || 1400);
  return true;
}

async function main() {
  const b = await start({ breedte: 1440, hoogte: 900 });
  try {
    await b.instellen(1440, 900, 1, false);
    await b.naar(BASE + '/inloggen.html');
    await wacht(900);
    // Bewijs dat we de juiste app in beeld hebben
    const titel = await b.eval_('document.title');
    if (!/Stamboom/i.test(titel)) throw new Error('Verkeerde pagina: ' + titel);
    await b.eval_(CURSOR_JS);

    // wachtwoord intypen
    const veld = await b.eval_(`window.__midden('#wachtwoord')`);
    await b.eval_(`window.__naar(${veld.x}, ${veld.y})`);
    await wacht(300);
    await b.eval_(`(() => { const i = document.getElementById('wachtwoord'); i.focus(); return true; })()`);
    for (const teken of WACHTWOORD) {
      await b.eval_(`(() => { const i = document.getElementById('wachtwoord'); i.value += ${JSON.stringify(teken)};
        i.dispatchEvent(new Event('input', { bubbles: true })); return i.value.length; })()`);
      await wacht(45);
    }
    await wacht(500);
    await tik(b, '#knop', 2600);
    await b.eval_(CURSOR_JS + '\n');
    await b.eval_(`window.__naar(720, 860)`);

    // frameloop starten ná de login (geen reload meer tijdens de opname)
    loopActief = true;
    (async () => {
      while (loopActief) {
        const t = Date.now();
        try {
          const r = await b.stuur('Page.captureScreenshot', { format: 'jpeg', quality: 82, fromSurface: true }, 8000);
          const bestand = path.join(FRAMES, `f${String(frames.length).padStart(5, '0')}.jpg`);
          fs.writeFileSync(bestand, Buffer.from(r.result.data, 'base64'));
          frames.push({ bestand, t });
        } catch (e) {
          console.error('frame overgeslagen:', e.message);
        }
        await wacht(Math.max(0, 110 - (Date.now() - t)));
      }
    })();

    await wacht(1800);
    await b.eval_('window.scrollTo(0, 260)');
    await wacht(1800);
    await b.eval_('window.scrollTo(0, 0)');
    await wacht(900);

    // personen
    await tik(b, '.tab[data-tab="personen"]', 2200);
    // een persoon met een gevulde tijdlijn en gezin, niet de eerste de beste kaart
    const rijk = await b.eval_(`(async () => {
      const o = await (await fetch('/api/overzicht')).json();
      return o.midden || null;
    })()`);
    await tik(b, rijk ? `#personen-lijst .pk[data-persoon="${rijk}"]` : '#personen-lijst .pk', 2600);
    await b.eval_('window.scrollTo(0, 380)');
    await wacht(2200);
    await b.eval_('window.scrollTo(0, 0)');
    await wacht(600);

    // foto's taggen: de gezinsfoto openen en de tags laten zien
    const groep = await b.eval_(`(async () => {
      const d = await (await fetch('/api/fotos')).json();
      const f = d.fotos.find((x) => x.tags && x.tags.length);
      return f ? { foto: f.id, persoon: f.persoon_id } : null;
    })()`);
    if (groep) {
      await b.eval_(`location.hash = '#persoon/${groep.persoon}'`);
      await wacht(2000);
      await b.eval_('window.scrollTo(0, 0)');
      await wacht(400);
      await tik(b, `[data-foto="${groep.foto}"]`, 2600);
      await wacht(600);
      await tik(b, '#modal-dicht', 900);
    }

    // beheer: drukwerk, gebruikers, logboek
    await tik(b, '.tab[data-tab="beheer"]', 2400);
    await b.eval_('document.getElementById("paneel-drukwerk").scrollIntoView({block:"start"})');
    await wacht(2200);
    await b.eval_('document.getElementById("paneel-gebruikers").scrollIntoView({block:"start"})');
    await wacht(2400);
    await b.eval_('document.getElementById("paneel-logboek").scrollIntoView({block:"start"})');
    await wacht(2400);
    await b.eval_('window.scrollTo(0, 0)');
    await wacht(700);

    // stamboom
    await tik(b, '.tab[data-tab="stamboom"]', 2600);
    await tik(b, '#zoom-in', 900);
    await tik(b, '#zoom-in', 900);
    await tik(b, '#zoom-pas', 1200);
    // slepen
    await b.eval_(`(() => {
      const svg = document.querySelector('.boom-vlak svg');
      const r = svg.getBoundingClientRect();
      const x = r.left + r.width * 0.6, y = r.top + r.height * 0.5;
      svg.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: x, clientY: y, pointerId: 1 }));
      return true;
    })()`);
    for (let i = 1; i <= 8; i++) {
      await b.eval_(`(() => {
        const svg = document.querySelector('.boom-vlak svg');
        const r = svg.getBoundingClientRect();
        svg.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + r.width * 0.6 - ${i * 22}, clientY: r.top + r.height * 0.5 + ${i * 8}, pointerId: 1 }));
        return true;
      })()`);
      await wacht(90);
    }
    await b.eval_(`document.querySelector('.boom-vlak svg').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }))`);
    await wacht(1200);

    // nakomelingen
    await tik(b, '#boom-richting [data-richting="nakomelingen"]', 2600);

    // terug naar overzicht
    await tik(b, '.tab[data-tab="overzicht"]', 2400);
    await b.eval_('window.scrollTo(0, 0)');
    await wacht(1200);

    loopActief = false;
    await wacht(400);
  } finally {
    await b.sluit();
  }

  if (frames.length < 20) throw new Error(`Te weinig frames: ${frames.length}`);
  console.log(`frames: ${frames.length}, duur ~${((frames.at(-1).t - frames[0].t) / 1000).toFixed(1)}s`);

  // concat-lijst met de echte tussenpozen
  const lijst = path.join(FRAMES, 'frames.txt');
  const regels = [];
  let vorige = null;
  for (const f of frames) {
    if (vorige) regels.push(`duration ${Math.min(1.2, Math.max(0.03, (f.t - vorige) / 1000)).toFixed(3)}`);
    regels.push(`file '${f.bestand}'`);
    vorige = f.t;
  }
  regels.push(`file '${frames.at(-1).bestand}'`);
  fs.writeFileSync(lijst, regels.join('\n') + '\n');

  await new Promise((los, af) => {
    const ff = spawn('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', lijst,
      '-vf', 'scale=1440:900:flags=lanczos,fps=12', '-c:v', 'libx264', '-preset', 'slow', '-crf', '23',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', UIT], { stdio: ['ignore', 'ignore', 'pipe'] });
    let log = '';
    ff.stderr.on('data', (d) => { log += d.toString(); });
    ff.on('close', (code) => {
      if (code === 0) los();
      else { console.error(log.split('\n').slice(-12).join('\n')); af(new Error('ffmpeg faalde')); }
    });
  });
  fs.rmSync(FRAMES, { recursive: true, force: true });
  console.log('opgenomen:', UIT, (fs.statSync(UIT).size / 1024 / 1024).toFixed(1), 'MB');
}

main().catch((e) => {
  loopActief = false;
  console.error('fout:', e.message);
  process.exit(1);
});