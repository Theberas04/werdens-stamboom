'use strict';
/*
 * Drukwerk: de kwartierstaat-poster en het familieboek als PDF.
 *
 * De opmaak is bewust rustig en papierachtig: veel wit, één accentkleur, geen
 * schaduwen. Alles wordt met de hand gezet in lib/pdf.js, dus er is geen
 * browser of externe bibliotheek nodig om een PDF te maken.
 */
const fs = require('node:fs');
const path = require('node:path');
const { Pdf, tekstBreedte } = require('./pdf');

const KLEUR = {
  tekst: '#0f172a',
  zacht: '#5a6b82',
  lijn: '#e3eaf4',
  accent: '#2ea3f2',
  diep: '#1e73be',
  vlak: '#f4f7fb',
  wit: '#ffffff',
};

const MAANDEN = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli',
  'augustus', 'september', 'oktober', 'november', 'december'];

/** '1831-03-14' → '14 maart 1831'; '1831-03' → 'maart 1831'; '1831' → '1831'. */
function mooieDatum(waarde) {
  const t = String(waarde || '').trim();
  if (!t) return '';
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return `${Number(m[3])} ${MAANDEN[Number(m[2]) - 1] || ''} ${m[1]}`.replace(/\s+/g, ' ');
  m = t.match(/^(\d{4})-(\d{1,2})$/);
  if (m) return `${MAANDEN[Number(m[2]) - 1] || ''} ${m[1]}`.trim();
  if (/^\d{4}$/.test(t)) return t;
  return t;
}

function jarenVan(p) {
  const van = (String(p.geboortedatum || '').match(/\d{4}/) || [])[0];
  const tot = (String(p.sterfdatum || '').match(/\d{4}/) || [])[0];
  if (van && tot) return `${van}–${tot}`;
  if (van) return `* ${van}`;
  if (tot) return `† ${tot}`;
  return '';
}

/** Twee regels levensdata: geboren/overleden met plaats. */
function levenRegels(p) {
  const uit = [];
  const g = [mooieDatum(p.geboortedatum), p.geboorteplaats].filter(Boolean).join(' · ');
  const s = [mooieDatum(p.sterfdatum), p.sterfplaats].filter(Boolean).join(' · ');
  if (g) uit.push(`* ${g}`);
  if (s) uit.push(`† ${s}`);
  return uit;
}

function initialenVan(p) {
  const eerste = (String(p.roepnaam || p.voornamen || '').trim().split(/\s+/)[0] || '?')[0];
  const laatste = (String(p.achternaam || '').trim()[0] || '');
  return `${eerste}${laatste}`.toUpperCase();
}

/** Foto's die de PDF aankan (JPEG/PNG); de camee-SVG's vallen af. */
function leesbareFotos(funcs, persoonId) {
  const uit = [];
  for (const f of funcs.fotosVan(persoonId) || []) {
    const ext = path.extname(f.bestand || '').toLowerCase();
    if (ext !== '.jpg' && ext !== '.jpeg' && ext !== '.png') continue;
    try {
      uit.push({ ...f, buffer: fs.readFileSync(path.join(funcs.MEDIA, f.bestand)) });
    } catch { /* bestand weg: overslaan */ }
  }
  return uit;
}

/* ============================================================ kwartierstaat */

function kwartierstaat(funcs, { persoonId, generaties = 5, formaat = 'a3', stand = 'liggend' }) {
  const wortel = funcs.persoon(persoonId);
  if (!wortel) throw new Error('Persoon niet gevonden');
  const lagen = funcs.voorouders(persoonId, generaties);
  const kolommen = lagen.length;

  const pdf = new Pdf({ formaat, stand, marge: 30, titel: `Kwartierstaat van ${funcs.naam(wortel)}` });
  const { breedte, hoogte } = pdf;
  const marge = 30;
  const titelHoogte = 84;
  const voetHoogte = 26;
  const beschikbaar = hoogte - marge * 2 - titelHoogte - voetHoogte;

  // Kop
  pdf.tekst('KWARTIERSTAAT', marge, marge + 18, { maat: 9, font: 'vet', kleur: KLEUR.accent });
  pdf.tekst(pdf.kort(funcs.naam(wortel), breedte - marge * 2, 26, true), marge, marge + 46, { maat: 26, font: 'vet' });
  const familie = funcs.sleutel('familie_naam', '');
  const onder = [
    familie ? `familie ${familie}` : '',
    `${kolommen} generatie${kolommen === 1 ? '' : 's'}`,
    `${lagen.flat().filter(Boolean).length} van ${2 ** kolommen - 1} voorouders bekend`,
    `opgemaakt ${mooieDatum(new Date().toISOString().slice(0, 10))}`,
  ].filter(Boolean).join(' · ');
  pdf.tekst(onder, marge, marge + 64, { maat: 9, kleur: KLEUR.zacht });
  pdf.lijn(marge, marge + titelHoogte - 8, breedte - marge, marge + titelHoogte - 8, { kleur: KLEUR.lijn });

  const kolomBreedte = (breedte - marge * 2) / kolommen;
  const boxBreedte = Math.min(kolomBreedte - 16, 240);
  const boven = marge + titelHoogte;

  const posities = new Map(); // `${g}:${slot}` → {x, y, w, h}
  lagen.forEach((laag, g) => {
    const slotHoogte = beschikbaar / laag.length;
    const boxHoogte = Math.min(38, Math.max(15, slotHoogte - 6));
    laag.forEach((p, slot) => {
      const x = marge + g * kolomBreedte;
      const midden = boven + slotHoogte * (slot + 0.5);
      posities.set(`${g}:${slot}`, { x, y: midden - boxHoogte / 2, w: boxBreedte, h: boxHoogte, p });
    });
  });

  // Verbindingslijnen eerst, zodat de kaders eroverheen vallen.
  lagen.forEach((laag, g) => {
    if (g === 0) return;
    laag.forEach((p, slot) => {
      const kind = posities.get(`${g - 1}:${Math.floor(slot / 2)}`);
      const ouder = posities.get(`${g}:${slot}`);
      if (!kind || !ouder || !ouder.p) return;
      const x1 = kind.x + kind.w;
      const y1 = kind.y + kind.h / 2;
      const x2 = ouder.x;
      const y2 = ouder.y + ouder.h / 2;
      const tussen = x1 + (x2 - x1) / 2;
      const kleur = ouder.p.geslacht === 'v' ? '#d9a4c4' : '#bcd6ef';
      pdf.lijn(x1, y1, tussen, y1, { kleur, dikte: 0.9 });
      pdf.lijn(tussen, y1, tussen, y2, { kleur, dikte: 0.9 });
      pdf.lijn(tussen, y2, x2, y2, { kleur, dikte: 0.9 });
    });
  });

  lagen.forEach((laag, g) => {
    laag.forEach((p, slot) => {
      const box = posities.get(`${g}:${slot}`);
      if (!box) return;
      const nummer = 2 ** g + slot;
      // Lege sleuven blijven leeg: een poster vol grijze vakjes leest als een fout.
      if (!p) return;
      const vrouw = p.geslacht === 'v';
      pdf.kader(box.x, box.y, box.w, box.h, {
        vulling: vrouw ? '#fdf6fa' : KLEUR.wit,
        lijn: vrouw ? '#e9cfe0' : '#cfe0f2',
        radius: 5,
      });
      const naamMaat = Math.min(11, Math.max(6.4, box.h / 3.4));
      pdf.tekst(`${nummer}`, box.x + 6, box.y + box.h / 2 + 2.4, { maat: 6, font: 'vet', kleur: KLEUR.diep });
      const tekstX = box.x + 6 + tekstBreedte(`${lagen.length * 4}X `, 6, true);
      pdf.tekst(pdf.kort(p.volledig, box.w - (tekstX - box.x) - 6, naamMaat, true), tekstX, box.y + box.h / 2 + 1, {
        maat: naamMaat, font: 'vet', kleur: KLEUR.tekst,
      });
      const datum = [jarenVan(p), p.geboorteplaats].filter(Boolean).join(' · ');
      if (datum && box.h > 22) {
        const datumMaat = Math.max(5.8, naamMaat * 0.72);
        pdf.tekst(pdf.kort(datum, box.w - (tekstX - box.x) - 6, datumMaat), tekstX, box.y + box.h / 2 + datumMaat + 3, {
          maat: datumMaat, kleur: KLEUR.zacht,
        });
      }
    });
  });

  // Voet
  pdf.lijn(marge, hoogte - marge - 10, breedte - marge, hoogte - marge - 10, { kleur: KLEUR.lijn });
  pdf.tekst('Werdens Stamboom', marge, hoogte - marge, { maat: 7.5, kleur: KLEUR.zacht });
  pdf.tekstRechts(`Kekulé-nummering · proband links, voorouders naar rechts`, breedte - marge, hoogte - marge, {
    maat: 7.5, kleur: KLEUR.zacht,
  });
  return pdf;
}

/* ==================================================================== boek */

function boek(funcs, { persoonId, generaties = 4, fotos = true }) {
  const wortel = funcs.persoon(persoonId);
  if (!wortel) throw new Error('Persoon niet gevonden');
  const lagen = funcs.voorouders(persoonId, generaties);
  const familie = funcs.sleutel('familie_naam', '') || wortel.achternaam;
  const vandaag = mooieDatum(new Date().toISOString().slice(0, 10));
  const aantalPersonen = lagen.flat().filter(Boolean).length;

  const pdf = new Pdf({ formaat: 'a4', marge: 56, titel: `Familieboek ${familie}`.trim(), auteur: 'Werdens Stamboom' });
  const { breedte, hoogte } = pdf;
  const marge = 56;
  const tekstBreedteVak = breedte - marge * 2;
  const onderkant = hoogte - marge - 28;

  const kop = () => {
    if (pdf.paginas.length === 1) return;
    pdf.tekst(`Familieboek ${familie}`.trim(), marge, marge - 20, { maat: 8, kleur: KLEUR.zacht });
    pdf.lijn(marge, marge - 12, breedte - marge, marge - 12, { kleur: KLEUR.lijn, dikte: 0.6 });
  };
  const nieuwePagina = () => { pdf.nieuwePagina(); kop(); return marge + 18; };
  let cursor = marge + 18;
  const nodig = (hoogteNodig) => {
    if (cursor + hoogteNodig <= onderkant) return false;
    cursor = nieuwePagina();
    return true;
  };

  // ---------------------------------------------------------------- omslag
  pdf.kader(0, 0, breedte, hoogte, { vulling: '#fbfdff' });
  pdf.kader(0, 0, breedte, 230, { vulling: KLEUR.vlak });
  pdf.kader(0, 228, breedte, 3, { vulling: KLEUR.accent });
  pdf.tekst('WERDENS MEDIA · GENEALOGIE', marge, 90, { maat: 9, font: 'vet', kleur: KLEUR.diep });
  pdf.tekst('Familieboek', marge, 140, { maat: 34, font: 'vet' });
  pdf.tekst(familie ? `de familie ${familie}` : funcs.naam(wortel), marge, 172, { maat: 16, kleur: KLEUR.zacht });
  pdf.kader(marge, 200, 64, 3, { vulling: KLEUR.accent });

  const eerste = lagen[0] && lagen[0][0];
  if (eerste && eerste.foto && /\.(jpe?g|png)$/i.test(eerste.foto)) {
    try {
      pdf.afbeelding(fs.readFileSync(path.join(funcs.MEDIA, eerste.foto)), marge, 270, tekstBreedteVak, 320, { stand: 'passend' });
    } catch { /* zonder omslagfoto verder */ }
  } else {
    pdf.cirkel(marge + 46, 330, 46, { vulling: '#eaf4fd', lijn: '#cfe6fa' });
    pdf.tekst(initialenVan(wortel), marge + 46 - tekstBreedte(initialenVan(wortel), 22, true) / 2, 337, { maat: 22, font: 'vet', kleur: KLEUR.diep });
    pdf.tekst(funcs.naam(wortel), marge + 108, 322, { maat: 13, font: 'vet' });
    pdf.tekst(jarenVan(wortel), marge + 108, 340, { maat: 10, kleur: KLEUR.zacht });
    pdf.tekst(`Proband · ${lagen.length} generatie${lagen.length === 1 ? '' : 's'}`, marge + 108, 356, { maat: 9, kleur: KLEUR.zacht });
  }

  pdf.tekst(`Samengesteld op ${vandaag}`, marge, hoogte - 120, { maat: 9.5, kleur: KLEUR.zacht });
  pdf.tekst(`${aantalPersonen} personen · ${lagen.length} generaties · bronnen per persoon`, marge, hoogte - 106, { maat: 9.5, kleur: KLEUR.zacht });
  pdf.lijn(marge, hoogte - 88, breedte - marge, hoogte - 88, { kleur: KLEUR.lijn });
  pdf.tekst('Werdens Stamboom', marge, hoogte - 70, { maat: 9, font: 'vet', kleur: KLEUR.diep });
  pdf.tekst('Gemaakt op een eigen server — niets van deze gegevens staat bij een derde.', marge, hoogte - 56, {
    maat: 8, kleur: KLEUR.zacht,
  });

  // ------------------------------------------------------------- inhoud
  cursor = nieuwePagina();
  pdf.tekst('Inhoud', marge, cursor + 6, { maat: 20, font: 'vet' });
  cursor += 34;
  const namen = ['de proband', 'ouders', 'grootouders', 'overgrootouders', 'betovergrootouders',
    'oudouders', 'oudgrootouders', 'oudovergrootouders'];
  lagen.forEach((laag, g) => {
    if (cursor > onderkant - 30) cursor = nieuwePagina();
    const aantal = laag.filter(Boolean).length;
    pdf.tekst(`${g + 1}`, marge, cursor, { maat: 11, font: 'vet', kleur: KLEUR.accent });
    pdf.tekst(`Generatie ${g + 1} — ${namen[g] || 'voorouders'}`, marge + 24, cursor, { maat: 11, font: 'vet' });
    pdf.tekst(`${aantal} van ${laag.length} bekend`, breedte - marge - 100, cursor, { maat: 9, kleur: KLEUR.zacht });
    cursor += 17;
  });
  cursor += 12;
  pdf.lijn(marge, cursor, breedte - marge, cursor, { kleur: KLEUR.lijn });
  cursor += 20;
  pdf.paragraaf(
    'Dit boek volgt de rechte lijn van voorouders: iedere generatie is een hoofdstuk, iedere persoon een blok met '
    + 'levensdata, het verhaal zoals het is vastgelegd, de gebeurtenissen en de bronnen die erbij horen.',
    marge, cursor, tekstBreedteVak, { maat: 10.5, interlinie: 1.55, kleur: KLEUR.tekst },
  );

  // ------------------------------------------------------- per generatie
  lagen.forEach((laag, g) => {
    const personen = laag.filter(Boolean);
    if (!personen.length) return;
    cursor = nieuwePagina();
    pdf.tekst(`Generatie ${g + 1}`, marge, cursor + 4, { maat: 8, font: 'vet', kleur: KLEUR.accent });
    const kopNaam = namen[g] ? namen[g][0].toUpperCase() + namen[g].slice(1) : 'Voorouders';
    pdf.tekst(kopNaam, marge, cursor + 26, { maat: 20, font: 'vet' });
    cursor += 46;
    pdf.lijn(marge, cursor, breedte - marge, cursor, { kleur: KLEUR.lijn });
    cursor += 24;

    for (const kort of personen) {
      const d = funcs.persoonVolledig(kort.id);
      if (!d) continue;
      const p = d.persoon;
      const fotosVanPersoon = fotos ? leesbareFotos(funcs, p.id).slice(0, 2) : [];
      const bioRegels = p.bio ? pdf.breek(p.bio, tekstBreedteVak - 96, 10) : [];
      const tijdlijn = d.gebeurtenissen || [];
      const hoogteSchatting = 54 + bioRegels.length * 14 + tijdlijn.length * 12 + fotosVanPersoon.length * 0;
      if (hoogteSchatting > 200) {
        // Grote blokken beginnen op een nieuwe pagina als ze anders afgekapt worden.
        nodig(Math.min(hoogteSchatting, 240));
      } else {
        nodig(110);
      }

      const top = cursor;
      // Camee of foto
      const fotosHier = fotosVanPersoon;
      if (fotosHier.length) {
        pdf.afbeelding(fotosHier[0].buffer, marge, top - 4, 72, 88, { stand: 'vullen', radius: 8 });
      } else {
        pdf.cirkel(marge + 30, top + 32, 26, { vulling: p.geslacht === 'v' ? '#fdf3f8' : '#eef6fe', lijn: p.geslacht === 'v' ? '#eccee0' : '#cfe6fa' });
        const ini = initialenVan(p);
        pdf.tekst(ini, marge + 30 - tekstBreedte(ini, 13, true) / 2, top + 36, { maat: 13, font: 'vet', kleur: KLEUR.diep });
      }

      const x = marge + 88;
      const breed = tekstBreedteVak - 88;
      pdf.tekst(pdf.kort(funcs.naam(p), breed, 15, true), x, top + 8, { maat: 15, font: 'vet' });
      const leven = levenRegels(p);
      let y = top + 24;
      for (const regel of leven) {
        pdf.tekst(pdf.kort(regel, breed, 9.5), x, y, { maat: 9.5, kleur: KLEUR.zacht });
        y += 12;
      }
      if (p.beroep) {
        pdf.tekst(pdf.kort(`Beroep: ${p.beroep}`, breed, 9), x, y, { maat: 9, kleur: KLEUR.diep });
        y += 12;
      }
      cursor = Math.max(top + 58, y + 6);

      if (p.bio) {
        cursor += 4;
        cursor = pdf.paragraaf(p.bio, marge, cursor, tekstBreedteVak, { maat: 10, interlinie: 1.5, ruimteNa: 10 });
        cursor += 4;
      }

      const gebeurtenissen = tijdlijn.filter((gb) => gb.soort !== 'geboorte' && gb.soort !== 'overlijden');
      if (gebeurtenissen.length) {
        nodig(gebeurtenissen.length * 12 + 18);
        pdf.tekst('Levensloop', marge, cursor + 4, { maat: 8, font: 'vet', kleur: KLEUR.zacht });
        cursor += 14;
        for (const gb of gebeurtenissen) {
          nodig(12);
          const links = [mooieDatum(gb.datum), gb.plaats].filter(Boolean).join(' · ');
          const titel = gb.omschrijving || gb.soort;
          pdf.tekst(pdf.kort(links || 'datum onbekend', 150, 8.5), marge, cursor, { maat: 8.5, kleur: KLEUR.zacht });
          pdf.tekst(pdf.kort(titel, tekstBreedteVak - 160, 8.5), marge + 156, cursor, { maat: 8.5 });
          cursor += 12;
        }
        cursor += 4;
      }

      // Gezin
      const gezin = [];
      if (d.partners && d.partners.length) {
        gezin.push(`Partner: ${d.partners.map((o) => funcs.naam(o.persoon)).join(', ')}`);
      }
      if (d.kinderen && d.kinderen.length) {
        gezin.push(`Kinderen: ${d.kinderen.map((o) => funcs.naam(o.persoon)).join(', ')}`);
      }
      if (gezin.length) {
        nodig(gezin.length * 12 + 6);
        for (const regel of gezin) {
          for (const stuk of pdf.breek(regel, tekstBreedteVak, 8.5)) {
            nodig(11);
            pdf.tekst(stuk, marge, cursor, { maat: 8.5, kleur: KLEUR.tekst });
            cursor += 11;
          }
        }
        cursor += 4;
      }

      // Bronnen bij deze persoon
      if (d.bronnen && d.bronnen.length) {
        nodig(d.bronnen.length * 10 + 16);
        pdf.tekst('Bronnen', marge, cursor, { maat: 8, font: 'vet', kleur: KLEUR.zacht });
        cursor += 11;
        for (const b of d.bronnen) {
          const regel = [b.titel, b.auteur, b.jaar].filter(Boolean).join(' · ');
          for (const stuk of pdf.breek(regel, tekstBreedteVak, 8)) {
            nodig(10);
            pdf.tekst(stuk, marge + 6, cursor, { maat: 8, kleur: KLEUR.zacht });
            cursor += 10;
          }
        }
        cursor += 4;
      }

      // Tweede foto, klein naast de tekst
      if (fotosHier.length > 1) {
        nodig(70);
        pdf.afbeelding(fotosHier[1].buffer, marge, cursor, 120, 70, { stand: 'passend', radius: 6 });
        pdf.tekst(pdf.kort(fotosHier[1].bijschrift || '', tekstBreedteVak - 130, 7.5), marge + 128, cursor + 6, {
          maat: 7.5, kleur: KLEUR.zacht,
        });
        cursor += 76;
      }

      pdf.lijn(marge, cursor, breedte - marge, cursor, { kleur: '#eef2f8', dikte: 0.7 });
      cursor += 18;
    }
  });

  // -------------------------------------------------------------- slot
  cursor = nieuwePagina();
  pdf.tekst('Verantwoording', marge, cursor + 4, { maat: 20, font: 'vet' });
  cursor += 30;
  cursor = pdf.paragraaf(
    'Dit boek is automatisch opgemaakt uit de gegevens in Werdens Stamboom. Datums en plaatsen zijn overgenomen '
    + 'zoals ze zijn vastgelegd; waar een bron ontbreekt, staat er geen. Een genealogie is nooit af: voeg akten toe, '
    + 'verbeter wat niet klopt en druk het boek opnieuw.',
    marge, cursor, tekstBreedteVak, { maat: 10.5, interlinie: 1.55, ruimteNa: 14 },
  );
  const alleBronnen = funcs.bronnenVan ? funcs.bronnenVan() : [];
  if (alleBronnen.length) {
    pdf.tekst('Bronnen in deze stamboom', marge, cursor + 8, { maat: 11, font: 'vet' });
    cursor += 28;
    for (const b of alleBronnen) {
      nodig(24);
      pdf.tekst(pdf.kort(b.titel, tekstBreedteVak, 9.5, true), marge, cursor, { maat: 9.5, font: 'vet' });
      cursor += 12;
      const regel = [b.auteur, b.jaar, b.bewaarplaats].filter(Boolean).join(' · ');
      if (regel) {
        pdf.tekst(pdf.kort(regel, tekstBreedteVak, 8.5), marge, cursor, { maat: 8.5, kleur: KLEUR.zacht });
        cursor += 12;
      }
      cursor += 4;
    }
  }

  // Paginanummers
  const totaal = pdf.paginas.length;
  pdf.voettekst = (document, nummer) => {
    if (nummer === 1) return;
    document.tekst(`${nummer} / ${totaal}`, breedte / 2 - 12, hoogte - 30, { maat: 8, kleur: KLEUR.zacht });
  };
  return pdf;
}

module.exports = { kwartierstaat, boek, mooieDatum, jarenVan, initialenVan };