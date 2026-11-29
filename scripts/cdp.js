'use strict';
/* Kleine CDP-client: start de gebundelde Chromium zelf (met LD_LIBRARY_PATH) en
 * praat via de WebSocket van Node 22 met één tab. Geen npm-afhankelijkheden. */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CHROOM = process.env.CHROOM || (() => {
  const basis = path.join(os.homedir(), '.hermes/tools');
  const kandidaten = fs.existsSync(basis)
    ? fs.readdirSync(basis).filter((d) => d.startsWith('chromium-')).sort()
    : [];
  for (const k of kandidaten.reverse()) {
    const p = path.join(basis, k, 'chrome-linux64/chrome');
    if (fs.existsSync(p)) return p;
  }
  return 'chromium';
})();
const BIB = process.env.CHROMELIB || path.join(os.homedir(), '.local/lib');

const wacht = (ms) => new Promise((r) => setTimeout(r, ms));

async function start({ breedte = 1440, hoogte = 900 } = {}) {
  const profiel = fs.mkdtempSync(path.join(os.tmpdir(), 'stamboom-chrome-'));
  const chrome = spawn(CHROOM, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    '--disable-dev-shm-usage', '--remote-debugging-port=0',
    `--window-size=${breedte},${hoogte}`,
    '--force-color-profile=srgb',
    `--user-data-dir=${profiel}`, 'about:blank',
  ], { env: { ...process.env, LD_LIBRARY_PATH: BIB }, stdio: ['ignore', 'ignore', 'pipe'] });

  let poort = 0;
  for (let i = 0; i < 150; i++) {
    const bestand = path.join(profiel, 'DevToolsActivePort');
    if (fs.existsSync(bestand)) {
      const inhoud = fs.readFileSync(bestand, 'utf8').split('\n');
      if (inhoud[0]) { poort = Number(inhoud[0]); break; }
    }
    await wacht(100);
  }
  if (!poort) throw new Error('Chromium startte niet (geen DevToolsActivePort)');

  let doel = null;
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${poort}/json/list`);
      const lijst = await r.json();
      doel = lijst.find((t) => t.type === 'page');
      if (doel) break;
    } catch { /* browser nog niet klaar */ }
    await wacht(100);
  }
  if (!doel) throw new Error('Geen tab gevonden');

  const ws = new WebSocket(doel.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let teller = 0;
  const wachtenden = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && wachtenden.has(m.id)) {
      wachtenden.get(m.id)(m);
      wachtenden.delete(m.id);
    }
  };
  const stuur = (method, params = {}, timeout = 20000) => new Promise((los, af) => {
    const id = ++teller;
    const timer = setTimeout(() => {
      wachtenden.delete(id);
      af(new Error(`CDP ${method} antwoordde niet`));
    }, timeout);
    wachtenden.set(id, (m) => { clearTimeout(timer); los(m); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const eval_ = async (expressie) => {
    const r = await stuur('Runtime.evaluate', { expression: expressie, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) {
      const tekst = r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description;
      console.error('JS-fout:', tekst || r.result.exceptionDetails.text);
    }
    return r.result && r.result.result ? r.result.result.value : undefined;
  };

  const api = {
    poort, stuur, eval_, wacht,
    async instellen(w, h, schaal = 1, mobiel = false) {
      await stuur('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: schaal, mobile: mobiel });
    },
    async naar(url) {
      await stuur('Page.navigate', { url });
      await wacht(900);
    },
    async schiet(pad) {
      const r = await stuur('Page.captureScreenshot', { format: 'png' });
      const b = Buffer.from(r.result.data, 'base64');
      fs.mkdirSync(path.dirname(pad), { recursive: true });
      fs.writeFileSync(pad, b);
      return b.length;
    },
    async sluit() {
      try { ws.close(); } catch { /* al dicht */ }
      try { chrome.kill('SIGKILL'); } catch { /* al weg */ }
      try { fs.rmSync(profiel, { recursive: true, force: true }); } catch { /* niet erg */ }
    },
    chroom: CHROOM,
  };
  await stuur('Page.enable');
  await stuur('Runtime.enable');
  return api;
}

module.exports = { start, wacht, CHROOM, BIB };