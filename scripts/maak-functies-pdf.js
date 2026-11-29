'use strict';
/*
 * Zet docs/100-functies.md om naar een nette PDF in de huisstijl.
 * Gebruik: node scripts/maak-functies-pdf.js [docs/100-functies.pdf]
 *
 * De opmaak is bewust rustig: één accentkleur, veel wit, geen logo-ruis. De
 * moeiteletter (S/M/L) staat als klein label rechts, zodat je in één oogopslag
 * ziet wat een middag werk is en wat een week.
 */
const fs = require('node:fs');
const path = require('node:path');
const { Pdf, tekstBreedte } = require('../lib/pdf');

const BRON = path.resolve(process.argv[2] || path.join(__dirname, '..', 'docs', '100-functies.md'));
const UIT = path.resolve(process.argv[3] || BRON.replace(/\.md$/, '.pdf'));

const KLEUR = {
  tekst: '#0f172a',
  zacht: '#5a6b82',
  lijn: '#e3eaf4',
  accent: '#2ea3f2',
  diep: '#1e73be',
  vlak: '#f4f7fb',
  wit: '#ffffff',
};
const MOEITE = {
  S: { vulling: '#e9f7ef', tekst: '#1b7a4b', uitleg: 'een middag' },
  M: { vulling: '#eaf4fd', tekst: '#1e73be', uitleg: 'een paar dagen' },
  L: { vulling: '#fdf2e4', tekst: '#a2591a', uitleg: 'een week of meer' },
};

/* ------------------------------------------------------------- inlezen */

const ruw = fs.readFileSync(BRON, 'utf8');
const regels = ruw.split('\n');

// Titel, ondertitel en inleiding komen uit het document zelf, tenzij je ze meegeeft.
const h1 = (ruw.match(/^#\s+(.+)$/m) || [])[1] || 'Functies';
const titelKort = (process.env.TITEL || h1.replace(/\s+die je .*$/i, '')).trim();
const ondertitel = process.env.ONDER || 'voor Werdens Stamboom';
const inleiding = (() => {
  const na = ruw.split(/^#\s+.+$/m)[1] || '';
  const eerste = na.split(/\n\s*\n/).map((x) => x.trim()).find((x) => x && !x.startsWith('##'));
  return (eerste || '').replace(/[*`]/g, '').replace(/\s+/g, ' ').trim();
})();
const afsluiting = (process.env.AFSLUITING || '').split('\n\n').filter(Boolean);
const secties = [];
let huidig = null;

for (const regel of regels) {
  const kop = regel.match(/^##\s+(.+)$/);
  if (kop) {
    huidig = { titel: kop[1].trim(), items: [] };
    secties.push(huidig);
    continue;
  }
  const item = regel.match(/^(\d+)\.\s+(.+)$/);
  if (item && huidig) {
    let rest = item[2].trim();
    let moeite = '';
    const laatste = rest.match(/\s([SML])$/);
    if (laatste) {
      moeite = laatste[1];
      rest = rest.slice(0, -2).trim();
    }
    // **Titel** — uitleg  |  **Titel** uitleg  |  **Titel** (uitleg)
    let titel = '';
    let uitleg = '';
    const vet = rest.match(/^\*\*(.+?)\*\*\s*(.*)$/);
    if (vet) {
      titel = vet[1].replace(/\.$/, '');
      uitleg = vet[2].replace(/^[—–-]\s*/, '').replace(/^[.,;:]\s*/, '').trim();
    } else {
      const punt = rest.indexOf('. ');
      titel = punt > 0 ? rest.slice(0, punt) : rest;
      uitleg = punt > 0 ? rest.slice(punt + 2) : '';
    }
    huidig.items.push({ nummer: Number(item[1]), titel, uitleg, moeite });
  }
}

const totaal = secties.reduce((n, s) => n + s.items.length, 0);
if (!totaal) throw new Error('Geen functies gevonden in ' + BRON);

/* -------------------------------------------------------------- opmaak */

const pdf = new Pdf({ formaat: 'a4', marge: 54, titel: `${titelKort} ${ondertitel}`.trim() });
const { breedte, hoogte } = pdf;
const marge = 54;
const inhoud = breedte - marge * 2;
const onderkant = hoogte - marge - 26;

/* omslag */
pdf.kader(0, 0, breedte, hoogte, { vulling: '#fbfdff' });
pdf.kader(0, 0, breedte, 520, { vulling: KLEUR.vlak });
pdf.kader(0, 518, breedte, 3, { vulling: KLEUR.accent });
pdf.tekst('WERDENS MEDIA · GENEALOGIE', marge, 96, { maat: 9, font: 'vet', kleur: KLEUR.diep });
const groot = titelKort.length > 16;
pdf.tekst(titelKort, marge, groot ? 146 : 150, { maat: groot ? 30 : 40, font: 'vet' });
pdf.tekst(ondertitel, marge, 182, { maat: 17, kleur: KLEUR.zacht });
pdf.kader(marge, 206, 68, 3, { vulling: KLEUR.accent });
pdf.paragraaf(
  inleiding || 'Wat je nog kunt toevoegen aan de zelf-gehoste genealogie-app, van een middag werk tot een project van een week.',
  marge, 236, inhoud - 26, { maat: 10.5, interlinie: 1.6, ruimteNa: 10, kleur: KLEUR.tekst },
);

// legenda
let y = 380;
pdf.tekst('Moeite', marge, y, { maat: 9, font: 'vet', kleur: KLEUR.zacht });
y += 18;
for (const letter of ['S', 'M', 'L']) {
  const m = MOEITE[letter];
  pdf.kader(marge, y - 9, 17, 14, { vulling: m.vulling, lijn: null, radius: 4 });
  pdf.tekst(letter, marge + 8.5 - tekstBreedte(letter, 8, true) / 2, y + 1.5, { maat: 8, font: 'vet', kleur: m.tekst });
  pdf.tekst(m.uitleg, marge + 26, y + 1, { maat: 10, kleur: KLEUR.tekst });
  y += 22;
}

pdf.tekst(`${secties.length} thema's · ${totaal} functies · van een middag tot een week werk`, marge, 470,
  { maat: 10, kleur: KLEUR.zacht });
pdf.lijn(marge, hoogte - 132, breedte - marge, hoogte - 132, { kleur: KLEUR.lijn });
pdf.tekst('Werdens Stamboom', marge, hoogte - 112, { maat: 9.5, font: 'vet', kleur: KLEUR.diep });
pdf.tekst(`Opgemaakt ${new Date().toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' })}`,
  marge, hoogte - 98, { maat: 8.5, kleur: KLEUR.zacht });

/* inhoud */
pdf.nieuwePagina();
let cursor = marge + 6;
pdf.tekst('Inhoud', marge, cursor + 4, { maat: 20, font: 'vet' });
cursor += 34;
for (const sectie of secties) {
  if (cursor > onderkant - 40) { pdf.nieuwePagina(); cursor = marge + 6; }
  const eerste = sectie.items[0].nummer;
  const laatste = sectie.items[sectie.items.length - 1].nummer;
  pdf.tekst(sectie.titel, marge, cursor, { maat: 10.5, font: 'vet' });
  pdf.tekstRechts(`${eerste}–${laatste}`, breedte - marge, cursor, { maat: 9.5, kleur: KLEUR.accent });
  cursor += 15;
  pdf.lijn(marge, cursor - 4, breedte - marge, cursor - 4, { kleur: '#f0f4fa', dikte: 0.6 });
  cursor += 4;
}

/* de lijst */
const kop = (tekst) => {
  if (pdf.paginas.length === 1) return;
  pdf.tekst(tekst, marge, marge - 22, { maat: 7.5, kleur: KLEUR.zacht });
  pdf.lijn(marge, marge - 14, breedte - marge, marge - 14, { kleur: KLEUR.lijn, dikte: 0.5 });
};
const nieuwePagina = () => { pdf.nieuwePagina(); kop(`${totaal} functies · Werdens Stamboom`); return marge + 10; };

cursor = nieuwePagina();
for (const sectie of secties) {
  const hoogteKop = 52;
  if (cursor + hoogteKop + 60 > onderkant) cursor = nieuwePagina();

  pdf.tekst(sectie.titel, marge, cursor + 12, { maat: 14, font: 'vet', kleur: KLEUR.diep });
  pdf.tekstRechts(`${sectie.items.length} functies`, breedte - marge, cursor + 12, { maat: 8.5, kleur: KLEUR.zacht });
  cursor += 20;
  pdf.kader(marge, cursor, 42, 2.4, { vulling: KLEUR.accent });
  cursor += 16;

  for (const item of sectie.items) {
    const nummerBreedte = 26;
    const labelBreedte = 30;
    const tekstBreedteVak = inhoud - nummerBreedte - labelBreedte;
    const titelRegels = pdf.breek(item.titel, tekstBreedteVak, 10.5, true);
    const uitlegRegels = item.uitleg ? pdf.breek(item.uitleg, tekstBreedteVak, 9.2) : [];
    const hoogteItem = titelRegels.length * 14 + uitlegRegels.length * 12 + 10;

    if (cursor + hoogteItem > onderkant) cursor = nieuwePagina();

    const top = cursor;
    pdf.tekst(String(item.nummer), marge, top + 1, { maat: 9.5, font: 'vet', kleur: KLEUR.accent });

    let regelY = top + 1;
    for (const regel of titelRegels) {
      pdf.tekst(regel, marge + nummerBreedte, regelY, { maat: 10.5, font: 'vet', kleur: KLEUR.tekst });
      regelY += 14;
    }
    for (const regel of uitlegRegels) {
      pdf.tekst(regel, marge + nummerBreedte, regelY, { maat: 9.2, kleur: KLEUR.zacht });
      regelY += 12;
    }

    if (item.moeite && MOEITE[item.moeite]) {
      const m = MOEITE[item.moeite];
      const x = breedte - marge - 17;
      pdf.kader(x, top - 8, 17, 14, { vulling: m.vulling, lijn: null, radius: 4 });
      pdf.tekst(item.moeite, x + 8.5 - tekstBreedte(item.moeite, 8, true) / 2, top + 2.5,
        { maat: 8, font: 'vet', kleur: m.tekst });
    }

    cursor = top + hoogteItem;
  }
  cursor += 10;
}

/* slotpagina */
cursor = nieuwePagina();
pdf.tekst(process.env.SLOTKOP || 'Waar te beginnen', marge, cursor + 14, { maat: 18, font: 'vet' });
cursor += 44;
const slotAlleen = afsluiting.length ? afsluiting : [
  'Twee die veel opleveren voor weinig werk: verwantschap berekenen (de app weet alles al, het is een '
  + 'wandeling door de graaf) en een privélink per tak waarbij levende personen automatisch verborgen '
  + 'worden. Daarmee kan de rest van de familie meekijken zonder dat je wachtwoorden hoeft te delen.',
  'Daarna is de logische volgorde: eerst het controlescherm en samenvoegen van dubbele personen (anders '
  + 'groeit de rommel mee), dan de kaart en de statistieken (die maken het verhaal zichtbaar), en pas '
  + 'daarna de koppelingen met WieWasWie en Delpher.',
];
for (const alinea of slotAlleen) {
  cursor = pdf.paragraaf(alinea, marge, cursor, inhoud, { maat: 10.5, interlinie: 1.6, ruimteNa: 14 });
}
pdf.lijn(marge, cursor, breedte - marge, cursor, { kleur: KLEUR.lijn });
cursor += 20;
pdf.tekst(process.env.SLOTVOET || 'Elke functie is te bouwen zonder nieuwe afhankelijkheden: SQLite, Node en de browser zijn genoeg.',
  marge, cursor, { maat: 9, kleur: KLEUR.zacht });
cursor += 14;
pdf.tekst('Werdens Stamboom staat op github.com/Theberas04/werdens-stamboom', marge, cursor,
  { maat: 9, kleur: KLEUR.diep });

cursor += 34;
pdf.lijn(marge, cursor, breedte - marge, cursor, { kleur: KLEUR.lijn });
cursor += 26;
pdf.tekst('De thema\'s in één oogopslag', marge, cursor, { maat: 12, font: 'vet' });
cursor += 22;

const kolomBreedte = inhoud / 2;
secties.forEach((sectie, i) => {
  const kolom = i < Math.ceil(secties.length / 2) ? 0 : 1;
  const rij = kolom === 0 ? i : i - Math.ceil(secties.length / 2);
  const x = marge + kolom * kolomBreedte;
  const yy = cursor + rij * 16;
  const eerste = sectie.items[0].nummer;
  const laatste = sectie.items[sectie.items.length - 1].nummer;
  pdf.tekst(`${eerste}–${laatste}`, x, yy, { maat: 8.5, font: 'vet', kleur: KLEUR.accent });
  pdf.tekst(sectie.titel, x + 40, yy, { maat: 9.5, kleur: KLEUR.tekst });
});
cursor += Math.ceil(secties.length / 2) * 16 + 24;

pdf.kader(marge, cursor, inhoud, 52, { vulling: KLEUR.vlak, lijn: KLEUR.lijn, radius: 8 });
pdf.tekst('Noem het nummer en ik bouw het.', marge + 16, cursor + 21, { maat: 10.5, font: 'vet' });
pdf.tekst('Eén functie per keer, met tests en een schermafbeelding erbij — zoals de drie hierboven.',
  marge + 16, cursor + 37, { maat: 9, kleur: KLEUR.zacht });

/* paginanummers */
const aantal = pdf.paginas.length;
pdf.voettekst = (document, nummer) => {
  if (nummer === 1) return;
  document.tekst(`${nummer} / ${aantal}`, breedte / 2 - 10, hoogte - 30, { maat: 8, kleur: KLEUR.zacht });
};

fs.writeFileSync(UIT, pdf.eindig());
console.log(`${UIT} — ${aantal} pagina's, ${(fs.statSync(UIT).size / 1024).toFixed(0)} kB, ${totaal} functies in ${secties.length} thema's`);