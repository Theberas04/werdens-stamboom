'use strict';
/*
 * Maakt de PWA-iconen (192, 512, maskable, apple-touch) uit het merklogo:
 * gradientvierkant met het logo erin, precies op maat via CDP.
 * Gebruik: node scripts/maak-iconen.js
 */
const fs = require('node:fs');
const path = require('node:path');
const { start, wacht } = require('./cdp.js');

const PUB = path.join(__dirname, '..', 'public');
const LOGO = 'data:image/png;base64,' + fs.readFileSync(path.join(PUB, 'assets', 'werdens-media-logo.png')).toString('base64');

function pagina(maat, marge) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;width:${maat}px;height:${maat}px;overflow:hidden}
    .vlak{width:${maat}px;height:${maat}px;display:flex;align-items:center;justify-content:center;
      background:linear-gradient(135deg,#5ff0e8 0%,#2ea3f2 52%,#1e73be 100%)}
    img{width:${Math.round(maat * marge)}px;height:${Math.round(maat * marge)}px;object-fit:contain}
  </style></head><body><div class="vlak"><img src="${LOGO}" alt=""></div></body></html>`;
}

(async () => {
  const b = await start();
  try {
    const doelen = [
      { bestand: 'icon-512.png', maat: 512, marge: 0.62 },
      { bestand: 'icon-512-maskable.png', maat: 512, marge: 0.46 },
      { bestand: 'icon-192.png', maat: 192, marge: 0.62 },
      { bestand: 'apple-touch-icon.png', maat: 180, marge: 0.62 },
    ];
    for (const d of doelen) {
      const bestand = path.join('/tmp', 'icoon-' + d.bestand + '.html');
      fs.writeFileSync(bestand, pagina(d.maat, d.marge));
      await b.instellen(d.maat, d.maat, 1, false);
      await b.naar('file://' + bestand);
      await wacht(350);
      await b.schiet(path.join(PUB, d.bestand));
      console.log(d.bestand, d.maat + 'px');
    }
    // social card 1200×630 voor de repository
    const kaart = `<!doctype html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;width:1200px;height:630px;overflow:hidden;font-family:"Inter",system-ui,Arial,sans-serif}
      .vlak{width:1200px;height:630px;display:flex;flex-direction:column;justify-content:center;padding:0 90px;
        background:radial-gradient(900px 500px at 80% -10%,#dff0ff,transparent 60%),#f4f7fb;color:#0f172a}
      .rij{display:flex;align-items:center;gap:18px;margin-bottom:34px}
      img{width:64px;height:64px;border-radius:15px}
      small{font-size:15px;letter-spacing:.18em;text-transform:uppercase;color:#5b6b82;font-weight:700}
      h1{margin:0 0 14px;font-size:66px;letter-spacing:-.03em;line-height:1.05}
      p{margin:0;font-size:24px;color:#5b6b82;max-width:760px}
      .chips{display:flex;gap:10px;margin-top:34px}
      span{background:#fff;border:1px solid #e3eaf4;border-radius:999px;padding:9px 16px;font-size:17px;font-weight:600;color:#1e73be}
    </style></head><body><div class="vlak">
      <div class="rij"><img src="${LOGO}" alt=""><small>Werdens Media · Genealogie</small></div>
      <h1>Werdens Stamboom</h1>
      <p>Je familiegeschiedenis zelf gehost: personen, relaties, bronnen, foto's en een interactieve stamboom.</p>
      <div class="chips"><span>GEDCOM in/uit</span><span>Eigen LXC</span><span>Nederlands</span></div>
    </div></body></html>`;
    fs.writeFileSync('/tmp/social-card.html', kaart);
    await b.instellen(1200, 630, 1, false);
    await b.naar('file:///tmp/social-card.html');
    await wacht(400);
    await b.schiet(path.join(PUB, 'social-card.png'));
    console.log('social-card.png 1200×630');
  } finally {
    await b.sluit();
  }
})();