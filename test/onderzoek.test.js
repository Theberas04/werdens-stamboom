'use strict';
/* Losse tests voor de onderzoeksassistent (geen server nodig). */
const { test } = require('node:test');
const assert = require('node:assert');
const o = require('../lib/onderzoek');

const persoon = (extra = {}) => ({
  id: 1, voornamen: 'Willem', tussenvoegsels: 'van', achternaam: 'Dalen', roepnaam: '',
  geboortedatum: '1867-06-28', geboorteplaats: 'Axel', sterfdatum: '', sterfplaats: '', ...extra,
});

test('varianten: met en zonder tussenvoegsel, en met ij/y', () => {
  const v = o.varianten({ voornamen: 'Willem Jan', tussenvoegsels: 'van', achternaam: 'Dalen' });
  assert.ok(v.includes('Willem Jan van Dalen'));
  assert.ok(v.includes('Willem Dalen'));
  assert.ok(v.length <= 3);
  assert.deepEqual(o.varianten({ voornamen: 'A', achternaam: '' }), []);
});

test('datumVan: volledig, maand alleen, jaar alleen', () => {
  assert.equal(o.datumVan({ day: 4, month: 5, year: 1900 }), '1900-05-04');
  assert.equal(o.datumVan({ month: 5, year: 1900 }), '1900-05');
  assert.equal(o.datumVan({ year: 1900 }), '1900');
  assert.equal(o.datumVan(null), '');
});

test('beoordeel: alles klopt is sterk, niets klopt is zwak', () => {
  const goed = o.beoordeel({
    personname: 'Willem van Dalen', relationtype: 'Overledene', eventtype: 'Overlijden',
    eventdate: { day: 2, month: 3, year: 1868 }, eventplace: ['Axel'],
  }, persoon({ sterfdatum: '1868-03-02', sterfplaats: 'Axel' }));
  assert.equal(goed.label, 'sterk');
  assert.ok(goed.score >= 90);

  const fout = o.beoordeel({
    personname: 'Karel Bakker', eventtype: 'Geboorte',
    eventdate: { year: 1811 }, eventplace: ['Groningen'],
  }, persoon());
  assert.equal(fout.label, 'zwak');
  assert.ok(fout.score < 50);
});

test('beoordeel: naam alleen geeft een middenmoot', () => {
  const u = o.beoordeel({
    personname: 'Willem van Dalen', eventtype: 'Geboorte', eventdate: { year: 1867 }, eventplace: ['Axel'],
  }, persoon({ geboorteplaats: '' }));
  assert.ok(u.score >= 60 && u.score < 100);
  assert.ok(u.redenen.length >= 2);
});

test('bouwVoorstel: vult alleen lege velden en maakt een bron met citaat', () => {
  const vondst = {
    naam: 'Willem van Dalen', rol: 'Overledene', soort: 'overlijden', eventtype: 'Overlijden',
    datum: '1935-04-12', plaats: 'Axel', archief: 'Regionaal Archief', brontype: 'BS Overlijden',
    url: 'https://www.openarchieven.nl/x:1',
  };
  const leeg = o.bouwVoorstel(vondst, persoon());
  assert.equal(leeg.gebeurtenis.soort, 'overlijden');
  assert.equal(leeg.velden.sterfdatum, '1935-04-12');
  assert.equal(leeg.velden.sterfplaats, 'Axel');
  assert.match(leeg.bron.url, /openarchieven/);
  assert.match(leeg.bron.citaat, /Willem van Dalen/);

  const gevuld = o.bouwVoorstel(vondst, persoon({ sterfdatum: '1935-04-12', sterfplaats: 'Axel' }));
  assert.deepEqual(gevuld.velden, {}, 'bestaande gegevens blijven staan');
});

test('lijktLevend: zonder datum of recent geboren wel, met sterfdatum niet', () => {
  const nuJaar = 2026;
  assert.equal(o.lijktLevend({ geboortedatum: '', sterfdatum: '' }, nuJaar), true);
  assert.equal(o.lijktLevend({ geboortedatum: '1990-01-01', sterfdatum: '' }, nuJaar), true);
  assert.equal(o.lijktLevend({ geboortedatum: '1850-01-01', sterfdatum: '' }, nuJaar), false);
  assert.equal(o.lijktLevend({ geboortedatum: '1990-01-01', sterfdatum: '1991-01-01' }, nuJaar), false);
});

test('zoek: levende personen worden niet opgezocht', async () => {
  const u = await o.zoek(persoon({ geboortedatum: '1990-01-01' }));
  assert.equal(u.mag, false);
  assert.equal(u.vondsten.length, 0);
  assert.match(u.reden, /kan nog leven/);
});

test('zoek: dubbele akten worden één vondst', async () => {
  const doc = {
    identifier: 'A', pid: 'P1', personname: 'Willem van Dalen', relationtype: 'Overledene',
    eventtype: 'Overlijden', eventdate: { day: 12, month: 4, year: 1935 },
    eventplace: ['Axel'], archive: 'Regionaal Archief', sourcetype: 'BS Overlijden',
    url: 'https://www.openarchieven.nl/a:1',
  };
  o.stelZoeker(async () => ({ ok: true, json: async () => ({ response: { docs: [doc, { ...doc, identifier: 'B' }] } }) }));
  o.cache.clear();
  const u = await o.zoek(persoon({ sterfdatum: '1935-04-12', sterfplaats: 'Axel' }), { force: true });
  assert.equal(u.vondsten.length, 1, 'dezelfde akte twee keer binnen = één vondst');
  assert.equal(u.vondsten[0].label, 'sterk');
});

test('zoek: cache voorkomt opnieuw vragen aan de bron', async () => {
  let keer = 0;
  o.stelZoeker(async () => {
    keer += 1;
    return { ok: true, json: async () => ({ response: { docs: [] } }) };
  });
  o.cache.clear();
  const p = persoon({ achternaam: 'Cachetest', tussenvoegsels: '' });
  await o.zoek(p);
  await o.zoek(p);
  assert.equal(keer, 1);
});