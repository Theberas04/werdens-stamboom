'use strict';
/*
 * Een kleine, afhankelijkheidsvrije PDF-schrijver.
 *
 * Genoeg voor drukwerk uit deze app: tekst in de standaardlettertypen, kaders,
 * lijnen, cirkels en foto's (JPEG rechtstreeks, PNG via de originele
 * zlib-stroom). Geen npm-pakketten, geen native bibliotheken — alleen `zlib`.
 *
 * Coördinaten gaan van boven naar beneden (zoals je een pagina leest); intern
 * wordt de y-as omgeklapt naar PDF-spraak.
 */
const zlib = require('node:zlib');

const FORMATEN = {
  a3: [841.89, 1190.55],
  a4: [595.28, 841.89],
  a5: [419.53, 595.28],
  letter: [612, 792],
};

// Helvetica-tekstbreedtes (1/1000 em), ASCII 32-126. Vet wordt iets breder gerekend.
const BREEDTES = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

/** Breedte van een tekst in punten. */
function tekstBreedte(tekst, maat, vet = false) {
  let som = 0;
  for (const teken of String(tekst)) {
    const code = teken.codePointAt(0);
    if (code >= 32 && code <= 126) som += BREEDTES[code - 32];
    else if (code === 32 || code === 0xa0) som += 278;
    else som += 556; // accentletters en leestekens: gemiddelde breedte
  }
  const schaal = (vet ? 1.04 : 1) * (maat / 1000);
  return som * schaal;
}

/** Tekst veilig als cp1252-bytes (hex-string in de PDF, dus geen escaping nodig). */
function cp1252(tekst) {
  const bijzonder = {
    '\u20ac': 0x80, '\u201a': 0x82, '\u0192': 0x83, '\u201e': 0x84, '\u2026': 0x85,
    '\u2020': 0x86, '\u2021': 0x87, '\u02c6': 0x88, '\u2030': 0x89, '\u0160': 0x8a,
    '\u2039': 0x8b, '\u0152': 0x8c, '\u017d': 0x8e, '\u2018': 0x91, '\u2019': 0x92,
    '\u201c': 0x93, '\u201d': 0x94, '\u2022': 0x95, '\u2013': 0x96, '\u2014': 0x97,
    '\u02dc': 0x98, '\u2122': 0x99, '\u0161': 0x9a, '\u203a': 0x9b, '\u0153': 0x9c,
    '\u017e': 0x9e, '\u0178': 0x9f,
  };
  const bytes = [];
  for (const teken of String(tekst)) {
    if (bijzonder[teken] !== undefined) bytes.push(bijzonder[teken]);
    else {
      const code = teken.codePointAt(0);
      bytes.push(code <= 0xff ? code : 0x3f); // buiten cp1252 → ?
    }
  }
  return Buffer.from(bytes).toString('hex');
}

function hexKleur(kleur, stand = [0.1, 0.15, 0.23]) {
  if (Array.isArray(kleur)) return kleur;
  const m = String(kleur || '').match(/^#?([0-9a-f]{6})$/i);
  if (!m) return stand;
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
const getal = (n) => (Math.round(n * 1000) / 1000).toString();

/** Afmetingen van een JPEG uit de SOF-marker. */
function jpegMaat(buf) {
  let i = 2;
  while (i < buf.length - 1) {
    if (buf[i] !== 0xff) { i += 1; continue; }
    const marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    const lengte = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { hoogte: buf.readUInt16BE(i + 5), breedte: buf.readUInt16BE(i + 7), kanalen: buf[i + 9] };
    }
    i += 2 + lengte;
  }
  return null;
}

/**
 * PNG in stukken knippen zodat de PDF hem kan tekenen.
 * Alleen 8-bits, niet-verweven: grijs, RGB of RGBA.
 */
function pngOnderdelen(buf) {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  let i = 8;
  let ihdr = null;
  const idat = [];
  while (i < buf.length - 8) {
    const lengte = buf.readUInt32BE(i);
    const type = buf.toString('latin1', i + 4, i + 8);
    const data = buf.subarray(i + 8, i + 8 + lengte);
    if (type === 'IHDR') {
      ihdr = {
        breedte: data.readUInt32BE(0), hoogte: data.readUInt32BE(4),
        diepte: data[8], kleurtype: data[9], interlace: data[12],
      };
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    i += 12 + lengte;
  }
  if (!ihdr || !idat.length) return null;
  if (ihdr.diepte !== 8 || ihdr.interlace !== 0 || ![0, 2, 6].includes(ihdr.kleurtype)) return null;

  const kanalen = { 0: 1, 2: 3, 6: 4 }[ihdr.kleurtype];
  const kleurruimte = kanalen === 1 ? '/DeviceGray' : '/DeviceRGB';
  const ruw = zlib.inflateSync(Buffer.concat(idat));

  if (kanalen < 4) {
    // De PNG-rijen zijn al filter+data: precies wat /Predictor 15 verwacht.
    return {
      breedte: ihdr.breedte, hoogte: ihdr.hoogte, kleurruimte,
      kleuren: kanalen, stroom: zlib.deflateSync(ruw, { level: 9 }), alfa: null,
    };
  }

  // RGBA: splitsen in kleur en transparantie; elke rij krijgt filterbyte 0.
  const rij = ihdr.breedte * 4;
  const kleurRijen = Buffer.alloc(ihdr.breedte * 3 * ihdr.hoogte + ihdr.hoogte);
  const alfaRijen = Buffer.alloc(ihdr.breedte * ihdr.hoogte + ihdr.hoogte);
  let vorige = Buffer.alloc(rij);
  for (let y = 0; y < ihdr.hoogte; y += 1) {
    const start = y * (rij + 1);
    const filter = ruw[start];
    const bron = Buffer.from(ruw.subarray(start + 1, start + 1 + rij));
    for (let x = 0; x < rij; x += 1) {
      const a = x >= 4 ? bron[x - 4] : 0;
      const b = vorige[x];
      const c = x >= 4 ? vorige[x - 4] : 0;
      let waarde = bron[x];
      if (filter === 1) waarde += a;
      else if (filter === 2) waarde += b;
      else if (filter === 3) waarde += Math.floor((a + b) / 2);
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        waarde += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      bron[x] = waarde & 0xff;
    }
    vorige = bron;
    const kUit = y * (ihdr.breedte * 3 + 1);
    const aUit = y * (ihdr.breedte + 1);
    kleurRijen[kUit] = 0;
    alfaRijen[aUit] = 0;
    for (let x = 0; x < ihdr.breedte; x += 1) {
      kleurRijen[kUit + 1 + x * 3] = bron[x * 4];
      kleurRijen[kUit + 2 + x * 3] = bron[x * 4 + 1];
      kleurRijen[kUit + 3 + x * 3] = bron[x * 4 + 2];
      alfaRijen[aUit + 1 + x] = bron[x * 4 + 3];
    }
  }
  return {
    breedte: ihdr.breedte, hoogte: ihdr.hoogte, kleurruimte, kleuren: 3,
    stroom: zlib.deflateSync(kleurRijen, { level: 9 }), alfa: zlib.deflateSync(alfaRijen, { level: 9 }),
  };
}

class Pdf {
  constructor({ formaat = 'a4', stand = 'staand', marge = 46, titel = '', auteur = 'Werdens Stamboom' } = {}) {
    const [b, h] = FORMATEN[String(formaat).toLowerCase()] || FORMATEN.a4;
    const liggend = stand === 'liggend' || stand === 'landscape';
    this.breedte = liggend ? h : b;
    this.hoogte = liggend ? b : h;
    this.marge = marge;
    this.titel = titel;
    this.auteur = auteur;
    this.paginas = [];
    this.afbeeldingen = [];
    this.voettekst = null;
    this.nieuwePagina();
  }

  nieuwePagina() {
    if (this.paginas.length) this._sluit();
    this.stroom = [];
    this.paginas.push({ stroom: this.stroom });
    return this;
  }

  _sluit() {
    if (this.voettekst) {
      const nummer = this.paginas.length;
      this.voettekst(this, nummer);
    }
  }

  _y(y) { return this.hoogte - y; }

  tekst(tekst, x, y, { maat = 11, font = 'normaal', kleur = '#0f172a' } = {}) {
    if (tekst === undefined || tekst === null || tekst === '') return this;
    const naam = { normaal: '/F1', vet: '/F2', cursief: '/F3' }[font] || '/F1';
    const [r, g, b] = hexKleur(kleur);
    this.stroom.push(`BT ${getal(r)} ${getal(g)} ${getal(b)} rg ${naam} ${getal(maat)} Tf 1 0 0 1 ${getal(x)} ${getal(this._y(y))} Tm <${cp1252(tekst)}> Tj ET`);
    return this;
  }

  tekstMidden(tekst, y, opts = {}) {
    const x = (this.breedte - tekstBreedte(tekst, opts.maat || 11, opts.font === 'vet')) / 2;
    return this.tekst(tekst, x, y, opts);
  }

  tekstRechts(tekst, xRechts, y, opts = {}) {
    const x = xRechts - tekstBreedte(tekst, opts.maat || 11, opts.font === 'vet');
    return this.tekst(tekst, x, y, opts);
  }

  /** Tekst afkappen op een breedte, met … */
  kort(tekst, breedte, maat = 11, vet = false) {
    let uit = String(tekst || '');
    if (tekstBreedte(uit, maat, vet) <= breedte) return uit;
    while (uit.length > 1 && tekstBreedte(`${uit}…`, maat, vet) > breedte) uit = uit.slice(0, -1);
    return `${uit.replace(/[ ,;:.-]+$/, '')}…`;
  }

  /** Woorden afbreken op een breedte. */
  breek(tekst, breedte, maat = 11, vet = false) {
    const woorden = String(tekst || '').split(/\s+/).filter(Boolean);
    const regels = [];
    let regel = '';
    for (const woord of woorden) {
      const poging = regel ? `${regel} ${woord}` : woord;
      if (tekstBreedte(poging, maat, vet) <= breedte || !regel) regel = poging;
      else { regels.push(regel); regel = woord; }
    }
    if (regel) regels.push(regel);
    return regels;
  }

  /** Alinea met terugloop; geeft de y ná de alinea terug. */
  paragraaf(tekst, x, y, breedte, { maat = 11, interlinie = 1.45, font = 'normaal', kleur = '#0f172a', ruimteNa = 6 } = {}) {
    const regels = this.breek(tekst, breedte, maat, font === 'vet');
    let cursor = y;
    for (const regel of regels) {
      this.tekst(regel, x, cursor, { maat, font, kleur });
      cursor += maat * interlinie;
    }
    return cursor - maat * interlinie + ruimteNa;
  }

  kader(x, y, w, h, { vulling = null, lijn = null, lijndikte = 0.8, radius = 0 } = {}) {
    const delen = ['q'];
    if (radius > 0) {
      // Afgeronde rechthoek via vier bogen (bezier-benadering).
      const r = Math.min(radius, w / 2, h / 2);
      const k = r * 0.5523;
      const x0 = x, y0 = this._y(y + h), x1 = x + w, y1 = this._y(y);
      delen.push(`${getal(x0 + r)} ${getal(y0)} m`);
      delen.push(`${getal(x1 - r)} ${getal(y0)} l`);
      delen.push(`${getal(x1 - r + k)} ${getal(y0)} ${getal(x1)} ${getal(y0 + r - k)} ${getal(x1)} ${getal(y0 + r)} c`);
      delen.push(`${getal(x1)} ${getal(y1 - r)} l`);
      delen.push(`${getal(x1)} ${getal(y1 - r + k)} ${getal(x1 - r + k)} ${getal(y1)} ${getal(x1 - r)} ${getal(y1)} c`);
      delen.push(`${getal(x0 + r)} ${getal(y1)} l`);
      delen.push(`${getal(x0 + r - k)} ${getal(y1)} ${getal(x0)} ${getal(y1 - r + k)} ${getal(x0)} ${getal(y1 - r)} c`);
      delen.push(`${getal(x0)} ${getal(y0 + r)} l`);
      delen.push(`${getal(x0)} ${getal(y0 + r - k)} ${getal(x0 + r - k)} ${getal(y0)} ${getal(x0 + r)} ${getal(y0)} c`);
      delen.push('h');
    } else {
      delen.push(`${getal(x)} ${getal(this._y(y + h))} ${getal(w)} ${getal(h)} re`);
    }
    if (vulling) {
      const [r, g, b] = hexKleur(vulling);
      delen.push(`${getal(r)} ${getal(g)} ${getal(b)} rg f`);
    }
    if (lijn) {
      const [r, g, b] = hexKleur(lijn);
      delen.push(`${getal(lijndikte)} w ${getal(r)} ${getal(g)} ${getal(b)} RG S`);
    }
    delen.push('Q');
    this.stroom.push(delen.join(' '));
    return this;
  }

  lijn(x1, y1, x2, y2, { kleur = '#e3eaf4', dikte = 1 } = {}) {
    const [r, g, b] = hexKleur(kleur);
    this.stroom.push(`q ${getal(dikte)} w ${getal(r)} ${getal(g)} ${getal(b)} RG ${getal(x1)} ${getal(this._y(y1))} m ${getal(x2)} ${getal(this._y(y2))} l S Q`);
    return this;
  }

  cirkel(x, y, straal, { vulling = null, lijn = null, lijndikte = 1 } = {}) {
    const k = straal * 0.5523;
    const cx = x, cy = this._y(y);
    const delen = [`q ${getal(cx + straal)} ${getal(cy)} m`];
    delen.push(`${getal(cx + straal)} ${getal(cy + k)} ${getal(cx + k)} ${getal(cy + straal)} ${getal(cx)} ${getal(cy + straal)} c`);
    delen.push(`${getal(cx - k)} ${getal(cy + straal)} ${getal(cx - straal)} ${getal(cy + k)} ${getal(cx - straal)} ${getal(cy)} c`);
    delen.push(`${getal(cx - straal)} ${getal(cy - k)} ${getal(cx - k)} ${getal(cy - straal)} ${getal(cx)} ${getal(cy - straal)} c`);
    delen.push(`${getal(cx + k)} ${getal(cy - straal)} ${getal(cx + straal)} ${getal(cy - k)} ${getal(cx + straal)} ${getal(cy)} c h`);
    if (vulling) {
      const [r, g, b] = hexKleur(vulling);
      delen.push(`${getal(r)} ${getal(g)} ${getal(b)} rg f`);
    }
    if (lijn) {
      const [r, g, b] = hexKleur(lijn);
      delen.push(`${getal(lijndikte)} w ${getal(r)} ${getal(g)} ${getal(b)} RG S`);
    }
    delen.push('Q');
    this.stroom.push(delen.join(' '));
    return this;
  }

  /**
   * Foto plaatsen. `stand` = 'passend' (binnen het vak, gecentreerd) of 'vullen'.
   * Geeft false terug als het formaat niet kan (bijv. WebP) — de aanroeper tekent dan zelf iets.
   */
  afbeelding(buffer, x, y, w, h, { stand = 'passend', radius = 0 } = {}) {
    const afb = this._afbeelding(buffer);
    if (!afb) return false;

    let dx = x, dy = y, dw = w, dh = h;
    if (stand === 'passend') {
      const schaal = Math.min(w / afb.breedte, h / afb.hoogte);
      dw = afb.breedte * schaal;
      dh = afb.hoogte * schaal;
      dx = x + (w - dw) / 2;
      dy = y + (h - dh) / 2;
    }

    if (radius > 0) {
      // Masker: eerst een afgerond kader als clip, dan de afbeelding.
      this.stroom.push('q');
      this._clipAfgerond(x, y, w, h, radius);
    }
    this.stroom.push(`q ${getal(dw)} 0 0 ${getal(dh)} ${getal(dx)} ${getal(this._y(dy + dh))} cm /Im${afb.nr} Do Q`);
    if (radius > 0) this.stroom.push('Q');
    return true;
  }

  _clipAfgerond(x, y, w, h, r0) {
    const r = Math.min(r0, w / 2, h / 2);
    const k = r * 0.5523;
    const x0 = x, x1 = x + w, y0 = this._y(y + h), y1 = this._y(y);
    this.stroom.push(`${getal(x0 + r)} ${getal(y0)} m`);
    this.stroom.push(`${getal(x1 - r)} ${getal(y0)} l`);
    this.stroom.push(`${getal(x1 - r + k)} ${getal(y0)} ${getal(x1)} ${getal(y0 + r - k)} ${getal(x1)} ${getal(y0 + r)} c`);
    this.stroom.push(`${getal(x1)} ${getal(y1 - r)} l`);
    this.stroom.push(`${getal(x1)} ${getal(y1 - r + k)} ${getal(x1 - r + k)} ${getal(y1)} ${getal(x1 - r)} ${getal(y1)} c`);
    this.stroom.push(`${getal(x0 + r)} ${getal(y1)} l`);
    this.stroom.push(`${getal(x0 + r - k)} ${getal(y1)} ${getal(x0)} ${getal(y1 - r + k)} ${getal(x0)} ${getal(y1 - r)} c`);
    this.stroom.push(`${getal(x0)} ${getal(y0 + r)} l`);
    this.stroom.push(`${getal(x0)} ${getal(y0 + r - k)} ${getal(x0 + r - k)} ${getal(y0)} ${getal(x0 + r)} ${getal(y0)} c h W n`);
  }

  _afbeelding(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 16) return null;
    const sleutel = `${buffer.length}:${buffer.subarray(0, 24).toString('hex')}:${buffer.subarray(-16).toString('hex')}`;
    const bestaand = this.afbeeldingen.find((a) => a.sleutel === sleutel);
    if (bestaand) return bestaand;

    let afb = null;
    if (buffer[0] === 0xff && buffer[1] === 0xd8) {
      const maat = jpegMaat(buffer);
      if (maat) {
        afb = {
          sleutel, breedte: maat.breedte, hoogte: maat.hoogte,
          kleurruimte: maat.kanalen === 1 ? '/DeviceGray' : maat.kanalen === 4 ? '/DeviceCMYK' : '/DeviceRGB',
          stroom: buffer, filter: '/DCTDecode', kleuren: maat.kanalen, alfa: null,
        };
      }
    } else {
      const png = pngOnderdelen(buffer);
      if (png) afb = { sleutel, ...png, filter: '/FlateDecode' };
    }
    if (!afb) return null;
    afb.nr = this.afbeeldingen.length + 1;
    this.afbeeldingen.push(afb);
    return afb;
  }

  eindig() {
    this._sluit();
    const objecten = [];
    let teller = 0;
    const reserveer = () => { teller += 1; return teller; };
    const zet = (nr, inhoud) => { objecten[nr - 1] = inhoud; };

    zet(reserveer(), '<< /Type /Catalog /Pages 2 0 R >>');
    zet(reserveer(), null); // pages, verderop gevuld
    zet(reserveer(), '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    zet(reserveer(), '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    zet(reserveer(), '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>');

    for (const afb of this.afbeeldingen) {
      afb.objNr = reserveer();
      let kop = `<< /Type /XObject /Subtype /Image /Width ${afb.breedte} /Height ${afb.hoogte} ` +
        `/ColorSpace ${afb.kleurruimte} /BitsPerComponent 8`;
      if (afb.kleuren === 4) kop += ' /Decode [1 0 1 0 1 0 1 0]';
      kop += ` /Filter ${afb.filter}`;
      if (afb.filter === '/FlateDecode') {
        kop += ` /DecodeParms << /Predictor 15 /Colors ${afb.kleuren} /BitsPerComponent 8 /Columns ${afb.breedte} >>`;
      }
      if (afb.alfa) {
        afb.alfaNr = reserveer();
        kop += ` /SMask ${afb.alfaNr} 0 R`;
      }
      zet(afb.objNr, `${kop} /Length ${afb.stroom.length} >>\nstream\n${afb.stroom.toString('latin1')}\nendstream`);
      if (afb.alfa) {
        zet(afb.alfaNr,
          `<< /Type /XObject /Subtype /Image /Width ${afb.breedte} /Height ${afb.hoogte} ` +
          '/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode ' +
          `/DecodeParms << /Predictor 15 /Colors 1 /BitsPerComponent 8 /Columns ${afb.breedte} >> ` +
          `/Length ${afb.alfa.length} >>\nstream\n${afb.alfa.toString('latin1')}\nendstream`);
      }
    }

    const paginanummers = [];
    for (const pagina of this.paginas) {
      const inhoud = pagina.stroom.join('\n');
      const inhoudNr = reserveer();
      zet(inhoudNr, `<< /Length ${Buffer.byteLength(inhoud, 'latin1')} >>\nstream\n${inhoud}\nendstream`);
      const xobjecten = this.afbeeldingen.length
        ? ` /XObject << ${this.afbeeldingen.map((a) => `/Im${a.nr} ${a.objNr} 0 R`).join(' ')} >>`
        : '';
      const paginaNr = reserveer();
      zet(paginaNr,
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${getal(this.breedte)} ${getal(this.hoogte)}] ` +
        `/Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >>${xobjecten} >> ` +
        `/Contents ${inhoudNr} 0 R >>`);
      paginanummers.push(paginaNr);
    }

    zet(2, `<< /Type /Pages /Kids [${paginanummers.map((n) => `${n} 0 R`).join(' ')}] /Count ${paginanummers.length} >>`);

    const datum = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const infoNr = reserveer();
    zet(infoNr, `<< /Title <${cp1252(this.titel)}> /Author <${cp1252(this.auteur)}> /Producer (Werdens Stamboom) /CreationDate (D:${datum}) >>`);

    const delen = ['%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n'];
    const offsets = [];
    let positie = Buffer.byteLength(delen[0], 'latin1');
    for (let i = 0; i < objecten.length; i += 1) {
      const stuk = `${i + 1} 0 obj\n${objecten[i]}\nendobj\n`;
      offsets.push(positie);
      delen.push(stuk);
      positie += Buffer.byteLength(stuk, 'latin1');
    }

    const xrefStart = positie;
    let xref = `xref\n0 ${objecten.length + 1}\n0000000000 65535 f \n`;
    for (const offset of offsets) xref += `${String(offset).padStart(10, '0')} 00000 n \n`;
    xref += `trailer\n<< /Size ${objecten.length + 1} /Root 1 0 R /Info ${infoNr} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
    delen.push(xref);

    return Buffer.from(delen.join(''), 'latin1');
  }
}

module.exports = { Pdf, tekstBreedte, FORMATEN, cp1252, jpegMaat, pngOnderdelen };