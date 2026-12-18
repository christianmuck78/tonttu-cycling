// node --test tools/poi/build.test.mjs   (ohne Netz und ohne osmium)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { featureEl, coverTiles } from './build.mjs';
const C = createRequire(import.meta.url)('../../js/core.js');

test('osmium-Feature wird zum Ort der App', () => {
  assert.deepEqual(featureEl({ type: 'Feature', geometry: { type: 'Point', coordinates: [11.51, 48.11] },
    properties: { '@type': 'node', '@id': 2, shop: 'bakery', name: 'Bäckerei Huber', opening_hours: 'Mo-Sa 06:00-18:00', 'addr:street': 'Hauptstraße', 'addr:housenumber': '3', 'addr:postcode': '80331', 'addr:city': 'München' } }),
  ['n2', 48.11, 11.51, 1, 'Bäckerei Huber', 'Mo-Sa 06:00-18:00', 'Hauptstraße 3, 80331 München']);
  // Friedhof als Fläche: Mitte des Umrisses
  assert.deepEqual(featureEl({ type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: [[[[11.8, 48.3], [11.81, 48.3], [11.81, 48.31], [11.8, 48.31], [11.8, 48.3]]]] },
    properties: { '@type': 'way', '@id': 10, landuse: 'cemetery', name: 'Waldfriedhof' } }), ['w10', 48.305, 11.805, 8, 'Waldfriedhof', '', '']);
  // Brunnen ohne Trinkwasser und Eingänge fallen weg
  assert.equal(featureEl({ type: 'Feature', geometry: { type: 'Point', coordinates: [11, 48] }, properties: { '@type': 'node', '@id': 3, amenity: 'fountain' } }), null);
  assert.equal(featureEl({ type: 'Feature', geometry: { type: 'Point', coordinates: [11, 48] }, properties: { '@type': 'node', '@id': 7, entrance: 'yes' } }), null);
});

test('Overpass-Element: Refill und Toilette mit Trinkwasser bekommen einen Namen', () => {
  assert.equal(C.osmEl({ type: 'node', id: 1, lat: 48, lon: 11, tags: { amenity: 'cafe', 'drinking_water:refill': 'yes', name: 'Café Rad' } })[4], 'Refill: Café Rad');
  assert.equal(C.osmEl({ type: 'way', id: 1, center: { lat: 48, lon: 11 }, tags: { amenity: 'toilets', drinking_water: 'yes' } })[4], 'Toilette mit Trinkwasser');
  assert.equal(C.osmEl({ type: 'node', id: 1, lat: 48, lon: 11, tags: { amenity: 'bench' } }), null);
});

test('Kacheln: Schlüssel, Rechteck und Abdeckung einer Region', () => {
  assert.equal(C.tileKey(48.1, 11.5), '192_46');
  assert.equal(C.tileKey(-0.1, -0.1), '-1_-1');
  assert.deepEqual(C.rectTiles([48.1, 11.4, 48.3, 11.6]), ['192_45', '192_46', '193_45', '193_46']);
  const cov = coverTiles({ type: 'Polygon', coordinates: [[[10, 47.5], [10.5, 47.5], [10.5, 48], [10, 48], [10, 47.5]]] });
  assert.ok(cov.has('190_40') && cov.has('191_41') && !cov.has('189_40'));
});

test('Laden ohne Adresse bekommt den nächsten Ortsnamen', async () => {
  const { placeGrid } = await import('./build.mjs');
  const near = placeGrid([['Oberdorf', 48.11, 11.51, 1], ['Fernstadt', 49.5, 12.5, 1]]);
  const el = featureEl({ type: 'Feature', geometry: { type: 'Point', coordinates: [11.52, 48.115] }, properties: { '@type': 'node', '@id': 9, shop: 'bakery', name: 'Beck' } }, near(48.115, 11.52));
  assert.equal(el[6], 'Oberdorf');
  assert.deepEqual(near(49.5, 12.5).map(p => p[0]), ['Fernstadt']);
});

test('Aufteilen auf parallele Läufe: jede Region genau einmal', async () => {
  const { shard } = await import('./build.mjs');
  const l = [...'abcdefghij'];
  const parts = [0, 1, 2].map(i => shard(l, `${i}/3`));
  assert.deepEqual(parts[0], ['a', 'd', 'g', 'j']); assert.deepEqual(parts.flat().sort(), l);
  assert.deepEqual(shard(l, ''), l);
});
