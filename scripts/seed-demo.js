'use strict';
/*
 * Zet fictieve demo-data in de database: de familie Van Dalen, zeven generaties.
 * Gebruik: DEMO=1 node scripts/seed-demo.js [--leeg]
 * De app moet gestopt zijn of dezelfde DB_PATH hebben; het script opent de database zelf.
 */
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

process.env.DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'stamboom.db');
process.env.DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');

const { db } = require('../server.js');

const MEDIA = process.env.DATA_DIR ? path.join(process.env.DATA_DIR, 'media') : path.join(__dirname, '..', 'data', 'media');
fs.mkdirSync(MEDIA, { recursive: true });

/* ---------------------------------------------------------------- data */

const P = [
  // generatie 1
  { k: 'willem1', v: 'Willem', a: 'van Dalen', g: 'm', r: 'Willem', geb: '1831-03-14', gp: 'Zwolle', st: '1902-11-02', sp: 'Zwolle', b: 'Landbouwer',
    bio: 'Willem pachtte een boerderij aan de Rijnlaan onder Zwolle. In het bevolkingsregister staat hij te boek als landbouwer en later als veehandelaar; het bedrijf bleef tot 1901 in de familie.' },
  { k: 'johanna1', v: 'Johanna', a: 'de Ruiter', g: 'v', r: 'Johanna', geb: '1835-07-21', gp: 'Zwolle', st: '1911-01-09', sp: 'Zwolle', b: 'Zonder beroep',
    bio: 'Johanna kwam uit een familie van scheepstimmermans aan de IJssel. Ze overleefde haar man negen jaar en bleef op de boerderij wonen bij haar zoon Dirk.' },
  // generatie 2
  { k: 'hendrik1', v: 'Hendrik', a: 'van Dalen', g: 'm', r: 'Hendrik', geb: '1860-02-02', gp: 'Zwolle', st: '1932-06-18', sp: 'Deventer', b: 'Molenaar',
    bio: 'Hendrik nam in 1888 de molen aan de Zandweerd over. Hij stond bekend om zijn nauwkeurige administratie: zijn meelboekjes worden nog altijd in de familie bewaard.' },
  { k: 'maria1', v: 'Maria', a: 'Vermeulen', g: 'v', r: 'Maria', geb: '1863-09-12', gp: 'Deventer', st: '1940-04-30', sp: 'Deventer', b: 'Zonder beroep' },
  { k: 'anna1', v: 'Anna', a: 'van Dalen', g: 'v', r: 'Anna', geb: '1864-05-30', gp: 'Zwolle', st: '1938-12-03', sp: 'Kampen', b: 'Zonder beroep' },
  { k: 'pieter1', v: 'Pieter', a: 'Bakker', g: 'm', r: 'Pieter', geb: '1861-11-08', gp: 'Kampen', st: '1929-03-22', sp: 'Kampen', b: 'Timmerman' },
  { k: 'dirk1', v: 'Dirk', a: 'van Dalen', g: 'm', r: 'Dirk', geb: '1868-08-17', gp: 'Zwolle', st: '1945-02-11', sp: 'Zwolle', b: 'Veehandelaar' },
  { k: 'grietje1', v: 'Grietje', a: 'Smit', g: 'v', r: 'Grietje', geb: '1871-04-05', gp: 'Hasselt', st: '1954-08-19', sp: 'Zwolle', b: 'Zonder beroep' },
  { k: 'johanna2', v: 'Johanna', a: 'van Dalen', g: 'v', r: 'Johanna', geb: '1872-10-01', gp: 'Zwolle', st: '1873-08-14', sp: 'Zwolle', b: '',
    bio: 'Johanna overleed op tien maanden aan de mazelen. Ze staat als enige in het gezin niet op de familiefoto van 1874.' },
  // generatie 3
  { k: 'willem2', v: 'Willem', a: 'van Dalen', g: 'm', r: 'Willem', geb: '1889-01-24', gp: 'Deventer', st: '1961-07-30', sp: 'Deventer', b: 'Molenaar',
    bio: 'Willem nam de molen van zijn vader over en bouwde hem in 1924 om naar elektrische aandrijving. Tijdens de oorlog maalde hij voor de buurt, vaak zonder vergoeding.' },
  { k: 'cornelia1', v: 'Cornelia', a: 'van der Meer', g: 'v', r: 'Corrie', geb: '1892-06-11', gp: 'Zutphen', st: '1970-02-04', sp: 'Deventer', b: 'Zonder beroep' },
  { k: 'johannes1', v: 'Johannes', a: 'van Dalen', g: 'm', r: 'Jan', geb: '1891-04-09', gp: 'Deventer', st: '1918-11-21', sp: 'Deventer', b: 'Kantoorbediende',
    bio: 'Jan overleed op 27-jarige leeftijd aan de Spaanse griep, twee maanden voor zijn voorgenomen huwelijk.' },
  { k: 'maria2', v: 'Maria', a: 'van Dalen', g: 'v', r: 'Marie', geb: '1895-03-03', gp: 'Deventer', st: '1980-09-27', sp: 'Apeldoorn', b: 'Zonder beroep' },
  { k: 'gerrit1', v: 'Gerrit', a: 'Wolters', g: 'm', r: 'Gerrit', geb: '1893-12-15', gp: 'Apeldoorn', st: '1965-05-06', sp: 'Apeldoorn', b: 'Spoorwegbeambte' },
  { k: 'hendrik2', v: 'Hendrik', a: 'Bakker', g: 'm', r: 'Hendrik', geb: '1888-07-07', gp: 'Kampen', st: '1944-10-02', sp: 'Kampen', b: 'Timmerman' },
  { k: 'janna1', v: 'Janna', a: 'Bakker', g: 'v', r: 'Janna', geb: '1892-02-19', gp: 'Kampen', st: '1971-06-14', sp: 'Zwolle', b: 'Naaister' },
  { k: 'dirk2', v: 'Dirk', a: 'van Dalen', g: 'm', r: 'Dirk', geb: '1896-10-28', gp: 'Zwolle', st: '1972-04-03', sp: 'Zwolle', b: 'Veehandelaar' },
  { k: 'aaltje1', v: 'Aaltje', a: 'Bos', g: 'v', r: 'Aaltje', geb: '1899-01-16', gp: 'Genemuiden', st: '1985-11-11', sp: 'Zwolle', b: 'Zonder beroep' },
  { k: 'grietje2', v: 'Grietje', a: 'van Dalen', g: 'v', r: 'Grietje', geb: '1900-05-25', gp: 'Zwolle', st: '1968-03-08', sp: 'Hardenberg', b: 'Zonder beroep' },
  // generatie 4
  { k: 'hendrik3', v: 'Hendrik', a: 'van Dalen', g: 'm', r: 'Hendrik', geb: '1918-08-12', gp: 'Deventer', st: '1994-12-19', sp: 'Deventer', b: 'Molenaar en loonwerker',
    bio: 'Hendrik zat tijdens de oorlog ondergedoken in Twente en kwam in 1945 terug naar de molen. In 1952 zette hij de eerste loonwerk-combine van de streek in.' },
  { k: 'antje1', v: 'Antje', a: 'Postma', g: 'v', r: 'Antje', geb: '1921-04-27', gp: 'Leeuwarden', st: '2008-09-02', sp: 'Deventer', b: 'Verpleegster',
    bio: 'Antje werkte in het Diaconessenhuis in Leeuwarden en leerde Hendrik kennen toen hij daar in 1945 herstelde van een longontsteking.' },
  { k: 'maria3', v: 'Maria', a: 'van Dalen', g: 'v', r: 'Marie', geb: '1922-11-05', gp: 'Deventer', st: '2011-04-16', sp: 'Apeldoorn', b: 'Zonder beroep' },
  { k: 'klaas1', v: 'Klaas', a: 'Havinga', g: 'm', r: 'Klaas', geb: '1920-06-30', gp: 'Apeldoorn', st: '1990-01-23', sp: 'Apeldoorn', b: 'Electricien' },
  { k: 'cornelis1', v: 'Cornelis', a: 'van Dalen', g: 'm', r: 'Cor', geb: '1925-02-14', gp: 'Deventer', st: '1945-05-04', sp: 'Deventer', b: 'Molenaarsknecht',
    bio: 'Cor kwam op 4 mei 1945, twee dagen voor de bevrijding, om bij een verdwaalde granaat op de kade. Hij is 20 jaar geworden.' },
  { k: 'willem3', v: 'Willem', a: 'Wolters', g: 'm', r: 'Wim', geb: '1922-09-09', gp: 'Apeldoorn', st: '2005-02-18', sp: 'Apeldoorn', b: 'Onderwijzer' },
  { k: 'aaltje2', v: 'Aaltje', a: 'van Dalen', g: 'v', r: 'Aaltje', geb: '1927-07-19', gp: 'Zwolle', st: '2019-12-24', sp: 'Zwolle', b: 'Zonder beroep' },
  { k: 'dirk3', v: 'Dirk', a: 'van Dalen', g: 'm', r: 'Dirk', geb: '1929-03-11', gp: 'Zwolle', st: '2001-08-08', sp: 'Zwolle', b: 'Veehandelaar' },
  { k: 'jantje1', v: 'Jantje', a: 'de Vries', g: 'v', r: 'Jantje', geb: '1931-10-02', gp: 'Lemmer', st: '2014-06-12', sp: 'Zwolle', b: 'Zonder beroep' },
  // generatie 5
  { k: 'willem4', v: 'Willem', a: 'van Dalen', g: 'm', r: 'Willem', geb: '1949-06-06', gp: 'Deventer', b: 'Leraar geschiedenis',
    bio: 'Willem begon in 1975 met het uitzoeken van de familiegeschiedenis. Vrijwel alles in deze stamboom komt uit zijn kaartenbak: honderden akten, uitgeleend van het Historisch Centrum Overijssel.' },
  { k: 'els1', v: 'Elisabeth', a: 'Kuiper', g: 'v', r: 'Els', geb: '1951-09-23', gp: 'Hengelo', b: 'Bibliothecaresse' },
  { k: 'johanna3', v: 'Johanna', a: 'van Dalen', g: 'v', r: 'Hanneke', geb: '1952-12-01', gp: 'Deventer', b: 'Verpleegkundige' },
  { k: 'henk1', v: 'Henk', a: 'Bakker', g: 'm', r: 'Henk', geb: '1950-05-17', gp: 'Kampen', b: 'Scheepsbouwer' },
  { k: 'dirk4', v: 'Dirk', a: 'van Dalen', g: 'm', r: 'Dirk', geb: '1956-04-22', gp: 'Deventer', b: 'Automotive-ingenieur' },
  { k: 'inge1', v: 'Inge', a: 'Mulder', g: 'v', r: 'Inge', geb: '1958-08-30', gp: 'Enschede', b: 'Apothekersassistente' },
  { k: 'antje2', v: 'Antje', a: 'Havinga', g: 'v', r: 'Antje', geb: '1948-02-08', gp: 'Apeldoorn', b: 'Kraamverzorgster' },
  { k: 'klaas2', v: 'Klaas', a: 'Havinga', g: 'm', r: 'Klaas', geb: '1951-11-26', gp: 'Apeldoorn', b: 'Werktuigbouwkundige' },
  { k: 'hendrik4', v: 'Hendrik', a: 'van Dalen', g: 'm', r: 'Henk', geb: '1958-01-30', gp: 'Zwolle', st: '2009-07-14', sp: 'Zwolle', b: 'Slager' },
  { k: 'jetty1', v: 'Jetty', a: 'van Dalen', g: 'v', r: 'Jetty', geb: '1961-09-04', gp: 'Zwolle', b: 'Fysiotherapeute' },
  // generatie 6
  { k: 'hendrik5', v: 'Hendrik', a: 'van Dalen', g: 'm', r: 'Hendrik', geb: '1979-03-18', gp: 'Deventer', b: 'Werkvoorbereider bouw',
    bio: 'Hendrik beheert sinds 2019 de digitale stamboom en de originelen: de akten zitten in zuurvrije mappen, de foto’s zijn gescand op 1200 dpi.' },
  { k: 'sanne1', v: 'Sanne', a: 'Visser', g: 'v', r: 'Sanne', geb: '1981-07-07', gp: 'Zwolle', b: 'Huisarts' },
  { k: 'marijke1', v: 'Marijke', a: 'van Dalen', g: 'v', r: 'Marijke', geb: '1982-10-14', gp: 'Deventer', b: 'Stedenbouwkundige' },
  { k: 'jeroen1', v: 'Jeroen', a: 'Prins', g: 'm', r: 'Jeroen', geb: '1980-04-02', gp: 'Utrecht', b: 'Adviseur waterbeheer' },
  { k: 'willem5', v: 'Willem', a: 'van Dalen', g: 'm', r: 'Willem', geb: '1984-06-25', gp: 'Deventer', b: 'Bakker' },
  { k: 'emma1', v: 'Emma', a: 'Bakker', g: 'v', r: 'Emma', geb: '1983-12-09', gp: 'Kampen', b: 'Dierenarts' },
  { k: 'bram1', v: 'Bram', a: 'Bakker', g: 'm', r: 'Bram', geb: '1986-02-21', gp: 'Kampen', b: 'Softwareontwikkelaar' },
  { k: 'lisa1', v: 'Lisa', a: 'van Dalen', g: 'v', r: 'Lisa', geb: '1988-05-13', gp: 'Deventer', b: 'Journaliste' },
  { k: 'daan1', v: 'Daan', a: 'van Dalen', g: 'm', r: 'Daan', geb: '1990-08-08', gp: 'Enschede', b: 'Civiel ingenieur' },
  // generatie 7
  { k: 'willem6', v: 'Willem', a: 'van Dalen', g: 'm', r: 'Willem', geb: '2012-04-11', gp: 'Deventer', b: '' },
  { k: 'nora1', v: 'Nora', a: 'van Dalen', g: 'v', r: 'Nora', geb: '2015-10-23', gp: 'Deventer', b: '' },
  { k: 'tim1', v: 'Tim', a: 'Prins', g: 'm', r: 'Tim', geb: '2010-01-19', gp: 'Utrecht', b: '' },
  { k: 'sofie1', v: 'Sofie', a: 'Prins', g: 'v', r: 'Sofie', geb: '2013-09-06', gp: 'Utrecht', b: '' },
  // Deze ene persoon komt uit een échte akte (Stadsarchief Rotterdam), zodat je de
  // archiefzoeker op een echte bron kunt proberen. De rest van de familie is fictief.
  { k: 'aalbert1', v: 'Aalbert Willem', a: 'van Dalen', g: 'm', r: 'Aalbert', geb: '', gp: '', st: '1871-01-27', sp: 'Rotterdam', b: '',
    bio: 'Overleden in Rotterdam, 27 januari 1871. Zijn gegevens komen uit een echte akte van het Stadsarchief Rotterdam — open deze persoon en druk op "Zoek in archieven" om te zien hoe de app die akte zelf terugvindt.' },
];

const HUWELIJKEN = [
  ['willem1', 'johanna1', '1857-05-09', 'Zwolle', 'huwelijk'],
  ['hendrik1', 'maria1', '1886-04-21', 'Deventer', 'huwelijk'],
  ['pieter1', 'anna1', '1887-08-11', 'Kampen', 'huwelijk'],
  ['dirk1', 'grietje1', '1894-11-14', 'Zwolle', 'huwelijk'],
  ['willem2', 'cornelia1', '1917-05-05', 'Deventer', 'huwelijk'],
  ['gerrit1', 'maria2', '1919-09-13', 'Apeldoorn', 'huwelijk'],
  ['dirk2', 'aaltje1', '1923-03-30', 'Zwolle', 'huwelijk'],
  ['hendrik3', 'antje1', '1946-07-18', 'Deventer', 'huwelijk'],
  ['klaas1', 'maria3', '1947-10-09', 'Apeldoorn', 'huwelijk'],
  ['dirk3', 'jantje1', '1954-02-06', 'Zwolle', 'huwelijk'],
  ['willem4', 'els1', '1976-06-12', 'Deventer', 'huwelijk'],
  ['henk1', 'johanna3', '1977-09-24', 'Kampen', 'huwelijk'],
  ['dirk4', 'inge1', '1981-05-16', 'Deventer', 'huwelijk'],
  ['hendrik5', 'sanne1', '2007-08-25', 'Deventer', 'huwelijk'],
  ['jeroen1', 'marijke1', '2008-04-19', 'Utrecht', 'huwelijk'],
];

const KINDEREN = [
  ['hendrik1', 'willem1', 'johanna1'], ['anna1', 'willem1', 'johanna1'], ['dirk1', 'willem1', 'johanna1'], ['johanna2', 'willem1', 'johanna1'],
  ['willem2', 'hendrik1', 'maria1'], ['johannes1', 'hendrik1', 'maria1'], ['maria2', 'hendrik1', 'maria1'],
  ['hendrik2', 'pieter1', 'anna1'], ['janna1', 'pieter1', 'anna1'],
  ['dirk2', 'dirk1', 'grietje1'], ['grietje2', 'dirk1', 'grietje1'],
  ['hendrik3', 'willem2', 'cornelia1'], ['maria3', 'willem2', 'cornelia1'], ['cornelis1', 'willem2', 'cornelia1'],
  ['willem3', 'gerrit1', 'maria2'],
  ['aaltje2', 'dirk2', 'aaltje1'], ['dirk3', 'dirk2', 'aaltje1'],
  ['willem4', 'hendrik3', 'antje1'], ['johanna3', 'hendrik3', 'antje1'], ['dirk4', 'hendrik3', 'antje1'],
  ['antje2', 'klaas1', 'maria3'], ['klaas2', 'klaas1', 'maria3'],
  ['hendrik4', 'dirk3', 'jantje1'], ['jetty1', 'dirk3', 'jantje1'],
  ['hendrik5', 'willem4', 'els1'], ['marijke1', 'willem4', 'els1'], ['willem5', 'willem4', 'els1'],
  ['emma1', 'henk1', 'johanna3'], ['bram1', 'henk1', 'johanna3'],
  ['lisa1', 'dirk4', 'inge1'], ['daan1', 'dirk4', 'inge1'],
  ['willem6', 'hendrik5', 'sanne1'], ['nora1', 'hendrik5', 'sanne1'],
  ['tim1', 'jeroen1', 'marijke1'], ['sofie1', 'jeroen1', 'marijke1'],
];

const GEBEURTENISSEN = [
  { p: 'willem1', s: 'beroep', d: '1855', pl: 'Zwolle', o: 'Pacht boerderij aan de Rijnlaan van de familie Van Haersolte.' },
  { p: 'willem1', s: 'verhuizing', d: '1888', pl: 'Zwolle', o: 'Verhuist met pensioen naar het huis van zijn zoon Dirk aan de Zandweerd.' },
  { p: 'hendrik1', s: 'beroep', d: '1888', pl: 'Deventer', o: 'Neemt de molen aan de Zandweerd over van de familie Scholten.' },
  { p: 'hendrik1', s: 'anders', d: '1911-02', pl: 'Deventer', o: 'Wordt benoemd tot dijkgraaf van het waterschap Zandweerd.' },
  { p: 'willem2', s: 'beroep', d: '1924', pl: 'Deventer', o: 'Bouwt de molen om van wind- naar elektrische aandrijving.' },
  { p: 'willem2', s: 'anders', d: '1944-11', pl: 'Deventer', o: 'Maalt in de hongerwinter voor de buurt, often zonder vergoeding.' },
  { p: 'johannes1', s: 'anders', d: '1918-11', pl: 'Deventer', o: 'Overlijdt aan de Spaanse griep, twee maanden voor het geplande huwelijk.' },
  { p: 'hendrik3', s: 'anders', d: '1943-05', pl: 'Twente', o: 'Duikt onder op een boerderij bij Delden.' },
  { p: 'hendrik3', s: 'beroep', d: '1952', pl: 'Deventer', o: 'Zet de eerste loonwerk-combine van de streek in.' },
  { p: 'cornelis1', s: 'anders', d: '1945-05-04', pl: 'Deventer', o: 'Komt om bij een verdwaalde granaat op de kade, twee dagen voor de bevrijding.' },
  { p: 'antje1', s: 'beroep', d: '1942', pl: 'Leeuwarden', o: 'Aangesteld als verpleegster in het Diaconessenhuis.' },
  { p: 'willem4', s: 'anders', d: '1975', pl: 'Deventer', o: 'Begint met het uitzoeken van de familiegeschiedenis; eerste bezoek aan het Rijksarchief.' },
  { p: 'willem4', s: 'anders', d: '1998', pl: 'Deventer', o: 'Rondt het onderzoek naar de tak Van Dalen-de Ruiter af: 214 akten.' },
  { p: 'hendrik5', s: 'anders', d: '2019-06', pl: 'Deventer', o: 'Neemt het beheer van de stamboom en de originelen over.' },
  { p: 'hendrik4', s: 'beroep', d: '1984', pl: 'Zwolle', o: 'Begint een eigen slagerij aan de Diezerstraat.' },
  { p: 'maria2', s: 'anders', d: '1940-05', pl: 'Apeldoorn', o: 'Vlucht met de kinderen naar familie in Friesland tijdens de meidagen.' },
];

const BRONNEN = [
  { t: 'Bevolkingsregister Zwolle, 1860-1900', s: 'Archief', a: 'Historisch Centrum Overijssel', j: '1900', u: '', b: 'Zwolle, toegang 0700', c: 'Register van geboorten en overlijden, wijk B, blad 44.' },
  { t: 'Stamboomonderzoek familie Van Dalen', s: 'Eigen onderzoek', a: 'W. van Dalen', j: '1998', u: '', b: 'Particulier bezit, Deventer', c: 'Kaartenbak met 214 akten en aantekeningen.' },
  { t: 'Fotoalbum familie Van Dalen, 1900-1960', s: 'Particulier bezit', a: 'Familie Van Dalen', j: '1960', u: '', b: 'Deventer', c: 'Zwart-witfoto’s en negatieven, gescand in 2020.' },
  { t: 'Overlijdensadvertentie H. van Dalen', s: 'Krant', a: 'Deventer Dagblad', j: '1994', u: '', b: 'Deventer', c: 'Advertentie 21 december 1994.' },
];

/* ---------------------------------------------------------------- portretten */

/** Tekent een camee-portret (SVG) in archieftinten: fictief, geen echte personen. */
function portret(geslacht, initialen) {
  const id = crypto.randomBytes(4).toString('hex');
  const haar = geslacht === 'v'
    ? `<ellipse cx="200" cy="188" rx="66" ry="60" fill="#a3855f"/>
       <circle cx="200" cy="122" r="23" fill="#a3855f"/>`
    : `<path d="M142 202 A58 58 0 0 1 258 202 L258 186 Q200 148 142 186 Z" fill="#a3855f"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 480" width="400" height="480">
<defs>
  <radialGradient id="v${id}" cx="50%" cy="36%" r="74%">
    <stop offset="0%" stop-color="#f7efdf"/><stop offset="62%" stop-color="#ebdfc9"/><stop offset="100%" stop-color="#d6c4a4"/>
  </radialGradient>
  <linearGradient id="k${id}" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0%" stop-color="#f1e8d7"/><stop offset="100%" stop-color="#ddcfb4"/>
  </linearGradient>
  <clipPath id="o${id}"><ellipse cx="200" cy="212" rx="132" ry="166"/></clipPath>
  <filter id="g${id}"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="3" seed="7"/>
    <feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncA type="linear" slope="0.07"/></feComponentTransfer></filter>
</defs>
<rect width="400" height="480" fill="url(#k${id})"/>
<rect x="16" y="16" width="368" height="448" fill="none" stroke="#c6b391" stroke-width="1.6"/>
<ellipse cx="200" cy="212" rx="140" ry="174" fill="#fbf6ec"/>
<g clip-path="url(#o${id})">
  <rect width="400" height="480" fill="url(#v${id})"/>
  <path d="M58 480 C 70 366 130 330 200 330 C 270 330 330 366 342 480 Z" fill="#b1906a"/>
  <rect x="186" y="244" width="28" height="90" fill="#b1906a"/>
  <circle cx="200" cy="204" r="57" fill="#b1906a"/>
  ${haar}
  <rect width="400" height="480" filter="url(#g${id})" opacity=".55"/>
</g>
<ellipse cx="200" cy="212" rx="132" ry="166" fill="none" stroke="#b9a684" stroke-width="1.6"/>
<ellipse cx="200" cy="212" rx="140" ry="174" fill="none" stroke="#d3c2a4" stroke-width="1"/>
<text x="200" y="440" text-anchor="middle" font-family="Georgia,serif" font-size="21" fill="#7d6a4d" letter-spacing="7">${initialen}</text>
</svg>`;
}

/** Een brede gezinsfoto in sepia: vier figuren voor een huis, fictief. */
function groepsfoto() {
  const figuur = (x, schaal, kleur) => `
    <g transform="translate(${x} 0) scale(${schaal})">
      <circle cx="0" cy="300" r="26" fill="${kleur}"/>
      <path d="M-38 420 C -34 350 -18 328 0 328 C 18 328 34 350 38 420 Z" fill="${kleur}"/>
      <rect x="-30" y="330" width="60" height="90" fill="${kleur}"/>
    </g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 600" width="1000" height="600">
<defs>
  <linearGradient id="lucht" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stop-color="#efe4cf"/><stop offset="70%" stop-color="#e3d3b6"/><stop offset="100%" stop-color="#d3bf9c"/>
  </linearGradient>
  <linearGradient id="vloer" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0%" stop-color="#c9b28b"/><stop offset="100%" stop-color="#a98f66"/>
  </linearGradient>
  <filter id="korrel"><feTurbulence type="fractalNoise" baseFrequency="0.8" numOctaves="3" seed="4"/>
    <feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncA type="linear" slope="0.09"/></feComponentTransfer></filter>
</defs>
<rect width="1000" height="600" fill="url(#lucht)"/>
<rect y="420" width="1000" height="180" fill="url(#vloer)"/>
<g opacity="0.55">
  <path d="M120 420 L120 250 L320 250 L320 420 Z" fill="#cbb897"/>
  <path d="M100 252 L220 178 L340 252 Z" fill="#b8a17c"/>
  <rect x="185" y="300" width="52" height="60" fill="#a8916d"/>
  <rect x="250" y="292" width="46" height="46" fill="#e6d8bd"/>
</g>
<g opacity="0.5">
  <path d="M700 420 L700 270 L880 270 L880 420 Z" fill="#c6b190"/>
  <path d="M684 272 L790 205 L896 272 Z" fill="#b29a75"/>
  <rect x="760" y="316" width="50" height="50" fill="#e6d8bd"/>
</g>
${figuur(200, 1.06, '#8f7a5c')}
${figuur(400, 0.92, '#7a664b')}
${figuur(610, 1.0, '#86724f')}
${figuur(800, 0.84, '#6f5c43')}
<rect width="1000" height="600" filter="url(#korrel)" opacity="0.5"/>
<rect x="18" y="18" width="964" height="564" fill="none" stroke="#f6eedd" stroke-width="14" opacity="0.75"/>
<rect x="18" y="18" width="964" height="564" fill="none" stroke="#b7a37f" stroke-width="2"/>
</svg>`;
}

/* ---------------------------------------------------------------- vullen */

const allesLeeg = process.argv.includes('--leeg');
if (allesLeeg) {
  for (const tabel of ['foto_personen', 'relaties', 'gebeurtenissen', 'fotos', 'bronnen', 'personen', 'logboek']) db.exec(`DELETE FROM ${tabel}`);
}
const bestaand = db.prepare('SELECT COUNT(*) AS n FROM personen').get().n;
if (bestaand > 0 && !allesLeeg) {
  console.log(`Database bevat al ${bestaand} personen; gebruik --leeg om de demo opnieuw te zetten.`);
  process.exit(0);
}

const nu = new Date().toISOString();
const ids = new Map();
const invoegen = db.prepare(`INSERT INTO personen (voornamen, roepnaam, tussenvoegsels, achternaam, geslacht,
  geboortedatum, geboorteplaats, sterfdatum, sterfplaats, beroep, bio, foto, aangemaakt, gewijzigd)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

// Tussenvoegsels uit de achternaam halen ('van Dalen' → 'van' + 'Dalen')
function splitsAchternaam(a) {
  const m = String(a).match(/^((?:van|de|der|den|ter|ten|te)\s+)+(.+)$/i);
  if (!m) return ['', a];
  return [m[0].slice(0, m[0].length - m[2].length).trim(), m[2]];
}

for (const p of P) {
  const [tussen, achter] = splitsAchternaam(p.a);
  const initialen = `${(p.v || '')[0] || ''}${achter[0] || ''}`.toUpperCase();
  const bestand = `demo-${p.k}.svg`;
  fs.writeFileSync(path.join(MEDIA, bestand), portret(p.g, initialen));
  const r = invoegen.run(p.v, p.r || p.v, tussen, achter, p.g, p.geb || '', p.gp || '', p.st || '', p.sp || '', p.b || '', p.bio || '', bestand, nu, nu);
  ids.set(p.k, Number(r.lastInsertRowid));
}
const id = (k) => ids.get(k);

const relatie = db.prepare(`INSERT INTO relaties (soort, persoon_a, persoon_b, rol, datum, plaats, status) VALUES (?,?,?,?,?,?,?)`);
for (const [a, b, datum, plaats, status] of HUWELIJKEN) relatie.run('partner', id(a), id(b), '', datum, plaats, status);
for (const [kind, vader, moeder] of KINDEREN) {
  relatie.run('ouder', id(kind), id(vader), 'vader', '', '', '');
  relatie.run('ouder', id(kind), id(moeder), 'moeder', '', '', '');
}

const bron = db.prepare('INSERT INTO bronnen (titel, soort, auteur, jaar, url, bewaarplaats, citaat) VALUES (?,?,?,?,?,?,?)');
const bronIds = BRONNEN.map((b) => {
  const r = bron.run(b.t, b.s, b.a, b.j, b.u, b.b, b.c);
  return Number(r.lastInsertRowid);
});

const geb = db.prepare('INSERT INTO gebeurtenissen (persoon_id, soort, datum, plaats, omschrijving, bron_id) VALUES (?,?,?,?,?,?)');
for (const g of GEBEURTENISSEN) geb.run(id(g.p), g.s, g.d, g.pl, g.o, bronIds[1]);

// Huwelijken als gebeurtenis op de tijdlijn van beide partners
for (const [a, b, datum, plaats] of HUWELIJKEN) {
  const oms = `Huwelijk met ${P.find((x) => x.k === b).v} ${P.find((x) => x.k === b).a}`;
  geb.run(id(a), 'huwelijk', datum, plaats, oms, bronIds[0]);
  geb.run(id(b), 'huwelijk', datum, plaats, `Huwelijk met ${P.find((x) => x.k === a).v} ${P.find((x) => x.k === a).a}`, bronIds[0]);
}

// De echte akte bij de ene niet-fictieve persoon.
const bronAkte = Number(bron.run(
  'BS Overlijden — Aalbert Willem van Dalen',
  'archief', 'Stadsarchief Rotterdam', '1871',
  'https://www.openarchieven.nl/srt:0BED6749-26CE-4950-98B2-FCC07B7D7D7E',
  'Stadsarchief Rotterdam',
  'Aalbert Willem van Dalen (Overledene) · Overlijden · 27-01-1871 · Rotterdam',
).lastInsertRowid);
geb.run(id('aalbert1'), 'overlijden', '1871-01-27', 'Rotterdam', 'Overlijden — Stadsarchief Rotterdam', bronAkte);
relatie.run('ouder', id('willem1'), id('aalbert1'), 'vader', '', '', '');

// Fotoalbum: dezelfde portretten ook als groepsfoto-notitie bij de stamouders
const fotos = db.prepare('INSERT INTO fotos (persoon_id, bestand, bijschrift, jaar, volgorde) VALUES (?,?,?,?,?)');
fotos.run(id('willem1'), 'demo-willem1.svg', 'Willem van Dalen en Johanna de Ruiter, studiofoto Zwolle', '1898', 0);
fotos.run(id('hendrik3'), 'demo-hendrik3.svg', 'Hendrik van Dalen, molen Zandweerd', '1955', 0);
fotos.run(id('willem4'), 'demo-willem4.svg', 'Willem van Dalen tijdens het archiefonderzoek', '1988', 0);

// Een brede gezinsfoto waar meerdere personen op staan: zo zie je de tags meteen.
const groepsbestand = 'demo-groepsfoto.svg';
fs.writeFileSync(path.join(MEDIA, groepsbestand), groepsfoto());
const groepsfotoRij = fotos.run(id('hendrik3'), groepsbestand, 'Familie Van Dalen voor het huis aan de Molenstraat', '1938', 1);
const tagInvoegen = db.prepare('INSERT INTO foto_personen (foto_id, persoon_id, x, y) VALUES (?,?,?,?)');
for (const [sleutel, x, y] of [['willem1', 0.2, 0.5], ['hendrik3', 0.41, 0.47], ['willem4', 0.8, 0.51]]) {
  if (ids.has(sleutel)) tagInvoegen.run(Number(groepsfotoRij.lastInsertRowid), ids.get(sleutel), x, y);
}

/* ---------------------------------------------------------------- demo-accounts */

// Twee extra accounts met een eigen rol, zodat de rollen meteen te proberen zijn.
// Wachtwoord is hetzelfde als het beheerderswachtwoord van de demo.
const demoWachtwoord = process.env.ADMIN_PASSWORD || 'demostamboom';
const zout = crypto.randomBytes(16).toString('hex');
const afdruk = `scrypt$${zout}$${crypto.scryptSync(demoWachtwoord, zout, 64).toString('hex')}`;
const beheerder = db.prepare("SELECT naam FROM gebruikers WHERE rol = 'beheerder' ORDER BY id LIMIT 1").get();
for (const [naam, rol] of [['archief', 'bijdrager'], ['familie', 'kijker']]) {
  const heeft = db.prepare('SELECT id FROM gebruikers WHERE naam = ? COLLATE NOCASE').get(naam);
  if (heeft) continue;
  db.prepare('INSERT INTO gebruikers (naam, wachtwoord_hash, rol, aangemaakt) VALUES (?,?,?,?)')
    .run(naam, afdruk, rol, nu);
}

// Een paar logregels die bij deze demo horen, zodat het logboek niet leeg is.
const log = db.prepare('INSERT INTO logboek (tijd, gebruiker, rol, actie, doel, details, ip) VALUES (?,?,?,?,?,?,?)');
log.run(nu, beheerder ? beheerder.naam : 'beheerder', 'beheerder', 'gedcom-import', 'van-dalen-2020.ged',
  `${P.length} personen, 15 huwelijken`, '192.168.1.10');
log.run(nu, 'archief', 'bijdrager', 'foto-toegevoegd', 'Willem van Dalen',
  'gezinsfoto Molenstraat 1938', '192.168.1.24');
log.run(nu, 'archief', 'bijdrager', 'persoon-getagd', 'Hendrik van Dalen', 'foto 4', '192.168.1.24');
log.run(nu, 'familie', 'kijker', 'inloggen', 'familie', 'geslaagd', '192.168.1.31');

const zet = db.prepare('INSERT INTO instellingen (sleutel, waarde) VALUES (?, ?) ON CONFLICT(sleutel) DO UPDATE SET waarde = excluded.waarde');
zet.run('app_naam', 'Werdens Stamboom');
zet.run('familie_naam', 'Van Dalen');
zet.run('ondertitel', 'Zeven generaties uit Zwolle, Deventer en Kampen');

console.log(`Demo geplaatst: ${P.length} personen, ${HUWELIJKEN.length} huwelijken, ${KINDEREN.length} ouderparen, ${GEBEURTENISSEN.length + HUWELIJKEN.length * 2} gebeurtenissen, ${BRONNEN.length} bronnen.`);