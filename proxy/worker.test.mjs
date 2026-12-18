// node --test proxy/worker.test.mjs   (ohne Netz: Geoapify und WeatherKit werden nachgebildet)
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { featToEl, hourlyToOM, wkToken, tileId, metToOM, metNow } from './worker.js';
import { gzipSync } from 'node:zlib';

const ORIGIN = 'https://christianmuck78.github.io';
const call = (path, env, init = {}) => worker.fetch(new Request('https://proxy.test' + path, { headers: { Origin: ORIGIN, ...(init.headers || {}) }, ...init }), env, {});
const ENV = { GEOAPIFY_KEY: 'k', ALLOWED_ORIGINS: ORIGIN };
function mockFetch(fn) { const orig = globalThis.fetch, seen = []; globalThis.fetch = async (u, i) => { seen.push(String(u)); return fn(String(u), i); }; return { seen, done: () => { globalThis.fetch = orig; } }; }
const ok = j => new Response(JSON.stringify(j), { status: 200 });

test('ping zeigt, was eingerichtet ist', async () => {
  const r = await call('/v1/ping', ENV); assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, weather: true, wsrc: 'met', places: true, map: false, hours: false, poi: false, basemap: false, license: false, mapsKey: '' });
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), ORIGIN);
});

test('fremde Herkunft wird abgewiesen', async () => {
  const r = await worker.fetch(new Request('https://proxy.test/v1/ping', { headers: { Origin: 'https://evil.example' } }), ENV, {});
  assert.equal(r.status, 403);
});

test('Wetter abschaltbar mit WEATHER=off', async () => {
  const r = await call('/v1/wind?lat=50&lon=10&start=1&end=2', { ...ENV, WEATHER: 'off' }); assert.equal(r.status, 501);
  assert.equal((await (await call('/v1/ping', { ...ENV, WEATHER: 'off' })).json()).weather, false);
});

test('Orte: Geoapify-Antwort wird zu Overpass-Elementen', async () => {
  const m = mockFetch(() => ok({ features: [
    { type: 'Feature', geometry: { type: 'Point', coordinates: [10.1, 50.1] }, properties: { lat: 50.1, lon: 10.1, name: 'Bäckerei Mayer', categories: ['commercial', 'commercial.food_and_drink', 'commercial.food_and_drink.bakery'],
      datasource: { sourcename: 'openstreetmap', raw: { osm_id: 123, osm_type: 'n', shop: 'bakery', name: 'Bäckerei Mayer', opening_hours: 'Mo-Sa 06:00-18:00' } } } },
    { type: 'Feature', geometry: { type: 'Point', coordinates: [10.2, 50.2] }, properties: { lat: 50.2, lon: 10.2, place_id: 'abc', categories: ['amenity', 'amenity.drinking_water'], datasource: { sourcename: 'openstreetmap' } } },
  ] }));
  try {
    const r = await call('/v1/places', ENV, { method: 'POST', body: JSON.stringify({ boxes: [[50, 10, 50.3, 10.3]] }), headers: { 'Content-Type': 'application/json' } });
    assert.equal(r.status, 200);
    const { elements } = await r.json();
    assert.equal(elements.length, 2);
    assert.deepEqual(elements[0], { type: 'node', id: 123, lat: 50.1, lon: 10.1, tags: { osm_id: '123', osm_type: 'n', shop: 'bakery', name: 'Bäckerei Mayer', opening_hours: 'Mo-Sa 06:00-18:00' } });
    assert.equal(elements[1].tags.amenity, 'drinking_water');
    assert.match(m.seen[0], /filter=rect:10,50,10.3,50.3/);
    assert.match(m.seen[0], /categories=[^&]*commercial\.food_and_drink\.bakery/);
  } finally { m.done(); }
});

test('Orte: falsche Eingaben', async () => {
  const r = await call('/v1/places', ENV, { method: 'POST', body: JSON.stringify({ boxes: [[1, 2, 3]] }) }); assert.equal(r.status, 400);
});

test('Ortssuche mit Bias auf die Strecke', async () => {
  const m = mockFetch(() => ok({ results: [{ formatted: 'Cham, Landkreis Cham, Bayern, Deutschland', lat: 49.22, lon: 12.66 }] }));
  try {
    const r = await call('/v1/geocode?q=Cham&bbox=11,48,13,50', ENV);
    assert.deepEqual(await r.json(), [{ label: 'Cham, Landkreis Cham, Bayern', lat: 49.22, lon: 12.66 }]);
    assert.match(m.seen[0], /geocode\/search\?text=Cham&lang=de/); assert.match(m.seen[0], /bias=rect:11,48,13,50/);
  } finally { m.done(); }
});

test('WeatherKit: JWT ist ES256 und prüfbar', async () => {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', kp.privateKey)).toString('base64');
  const env = { WK_TEAM_ID: 'TEAM123456', WK_SERVICE_ID: 'de.tonttu.weather', WK_KEY_ID: 'KEY1234567', WK_PRIVATE_KEY: `-----BEGIN PRIVATE KEY-----\n${der}\n-----END PRIVATE KEY-----` };
  const jwt = await wkToken(env, 1000);
  const [h, b, sig] = jwt.split('.'), dec = x => JSON.parse(Buffer.from(x, 'base64url').toString());
  assert.deepEqual(dec(h), { alg: 'ES256', kid: 'KEY1234567', id: 'TEAM123456.de.tonttu.weather' });
  assert.deepEqual(dec(b), { iss: 'TEAM123456', iat: 1000, exp: 4600, sub: 'de.tonttu.weather' });
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, kp.publicKey, Buffer.from(sig, 'base64url'), new TextEncoder().encode(`${h}.${b}`)));
});

test('WeatherKit-Stunden in Open-Meteo-Form', () => {
  const j = hourlyToOM({ forecastHourly: { hours: [{ forecastStart: '2027-05-01T10:00:00Z', windSpeed: 12.5, windDirection: 270, windGust: 30 }] } });
  assert.deepEqual(j, { hourly: { time: [1809165600], wind_speed_10m: [12.5], wind_direction_10m: [270], wind_gusts_10m: [30] } });
});

test('featToEl ohne Roh-Tags nimmt die Kategorie', () => {
  const el = featToEl({ properties: { lat: 1, lon: 2, place_id: 'x', categories: ['service.vehicle.fuel'], opening_hours: '24/7' } });
  assert.deepEqual(el.tags, { amenity: 'fuel', opening_hours: '24/7' });
});

import { periodsToOH } from './worker.js';
test('Google-Öffnungszeiten werden zu OSM opening_hours', () => {
  assert.equal(periodsToOH({ periods: [{ open: { day: 0, hour: 0, minute: 0 } }] }), '24/7');
  const p = (d, h, m, cd, ch, cm) => ({ open: { day: d, hour: h, minute: m }, close: { day: cd, hour: ch, minute: cm } });
  assert.equal(periodsToOH({ periods: [p(1, 6, 0, 1, 12, 0), p(1, 14, 0, 1, 18, 30), p(6, 7, 0, 6, 12, 0), p(5, 18, 0, 6, 2, 0), p(0, 8, 0, 1, 0, 0)] }),
    'Mo 06:00-12:00,14:00-18:30; Fr 18:00-02:00; Sa 07:00-12:00; Su 08:00-24:00');
});

test('Öffnungszeiten: Textsuche nur nach ID, dann Details', async () => {
  const m = mockFetch((u, i) => {
    if (u.includes(':searchText')) { assert.equal(i.headers['X-Goog-FieldMask'], 'places.id'); return ok({ places: [{ id: 'ChIJ1' }] }); }
    return ok({ id: 'ChIJ1', displayName: { text: 'Bäckerei Mayer' }, location: { latitude: 50.0001, longitude: 10.0001 }, businessStatus: 'OPERATIONAL',
      regularOpeningHours: { weekdayDescriptions: ['Montag: 06:00–18:00'], periods: [{ open: { day: 1, hour: 6, minute: 0 }, close: { day: 1, hour: 18, minute: 0 } }] },
      currentOpeningHours: { openNow: true }, googleMapsUri: 'https://maps.google.com/?cid=1' });
  });
  try {
    const r = await call('/v1/hours?q=B%C3%A4ckerei%20Mayer&lat=50&lon=10', { ...ENV, GOOGLE_PLACES_KEY: 'g' });
    const j = await r.json();
    assert.equal(j.found, true); assert.equal(j.oh, 'Mo 06:00-18:00'); assert.equal(j.openNow, true); assert.ok(j.d < 20);
    assert.match(m.seen[1], /places\/ChIJ1\?languageCode=de/);
  } finally { m.done(); }
});

test('ping meldet Google-Karte und Schlüssel', async () => {
  const r = await call('/v1/ping', { ...ENV, GOOGLE_MAPS_BROWSER_KEY: 'browser', GOOGLE_PLACES_KEY: 'srv' });
  const j = await r.json(); assert.equal(j.map, true); assert.equal(j.hours, true); assert.equal(j.mapsKey, 'browser');
  assert.ok(!JSON.stringify(j).includes('srv'));
});

test('Orte-Kacheln aus R2', async () => {
  const files = { 'poi/index.json': '{"v":1}', 'poi/t/192_46.json': '[["n1",48.1,11.5,0,"","",""]]' }, asked = [];
  const env = { ...ENV, POI: { get: async k => { asked.push(k); return files[k] ? { body: files[k] } : null; } } };
  const ctx = { waitUntil() {} }, get = p => worker.fetch(new Request('https://proxy.test' + p, { headers: { Origin: ORIGIN } }), env, ctx);
  assert.equal((await (await get('/v1/ping')).json()).poi, true);
  let r = await get('/v1/poi/t/192_46.json?b=2026'); assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), [['n1', 48.1, 11.5, 0, '', '', '']]);
  assert.match(r.headers.get('Cache-Control'), /immutable/); assert.equal(r.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  r = await get('/v1/poi/t/-3_-12.json'); assert.equal(r.status, 200); assert.deepEqual(await r.json(), []);
  r = await get('/v1/poi/index.json'); assert.deepEqual(await r.json(), { v: 1 });
  assert.equal((await get('/v1/poi/../secret')).status, 404);
  assert.equal((await get('/v1/poi/t/abc.json')).status, 404);
  assert.ok(asked.every(k => k.startsWith('poi/')));
  delete files['poi/index.json']; assert.equal((await get('/v1/poi/index.json')).status, 404);
  assert.equal((await call('/v1/poi/index.json', ENV)).status, 501);
});

test('Grundkarte: Hilbert-IDs wie in der PMTiles-Spezifikation', () => {
  assert.deepEqual([[0, 0, 0], [1, 0, 0], [1, 0, 1], [1, 1, 1], [1, 1, 0], [2, 0, 0]].map(a => tileId(...a)), [0, 1, 2, 3, 4, 5]);
});

// kleines PMTiles-v3-Archiv: Kopf, gzip-Wurzelverzeichnis, Kacheldaten
function pmArchive(tiles) { // tiles: [[id, Text]], nach id sortiert
  const vint = n => { const o = []; while (n >= 128) { o.push((n % 128) | 128); n = Math.floor(n / 128); } o.push(n); return o; };
  const data = tiles.map(([, t]) => gzipSync(Buffer.from(t)));
  let off = 0; const offs = data.map(d => { const o = off; off += d.length; return o; });
  const dir = [...vint(tiles.length)]; let last = 0;
  tiles.forEach(([id]) => { dir.push(...vint(id - last)); last = id; });
  tiles.forEach(() => dir.push(...vint(1))); data.forEach(d => dir.push(...vint(d.length))); offs.forEach(o => dir.push(...vint(o + 1)));
  const root = gzipSync(Buffer.from(dir)), h = Buffer.alloc(127);
  h.write('PMTiles', 0); h.writeUInt8(3, 7);
  const set = (o, v) => h.writeBigUInt64LE(BigInt(v), o);
  set(8, 127); set(16, root.length); set(24, 127 + root.length); set(32, 0); set(40, 127 + root.length); set(48, 0); set(56, 127 + root.length); set(64, off);
  h.writeUInt8(1, 96); h.writeUInt8(2, 97); h.writeUInt8(2, 98); h.writeUInt8(1, 99); h.writeUInt8(0, 100); h.writeUInt8(2, 101);
  return Buffer.concat([h, root, ...data]);
}
test('Grundkarte: Kacheln aus der PMTiles-Datei in R2', async () => {
  const pm = pmArchive([[tileId(0, 0, 0), 'welt'], [tileId(1, 1, 0), 'nordost'], [tileId(2, 2, 1), 'mitte']]);
  const files = { 'map/current.json': JSON.stringify({ file: 'europe-1.pmtiles', built: '1', maxzoom: 2 }) };
  const env = { ...ENV, MAP: { get: async (k, o) => {
    if (k === 'map/europe-1.pmtiles') { const b = pm.subarray(o.range.offset, o.range.offset + o.range.length); return { arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; }
    return files[k] ? { json: async () => JSON.parse(files[k]) } : null; } } };
  const get = p => worker.fetch(new Request('https://proxy.test' + p, { headers: { Origin: ORIGIN } }), env, { waitUntil() {} });
  assert.equal((await (await get('/v1/ping')).json()).basemap, true);
  assert.equal((await (await get('/v1/map/info')).json()).file, 'europe-1.pmtiles');
  let r = await get('/v1/map/1/1/0.mvt?v=europe-1.pmtiles'); assert.equal(r.status, 200); assert.equal(await r.text(), 'nordost');
  assert.match(r.headers.get('Cache-Control'), /immutable/); assert.equal(r.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.equal(await (await get('/v1/map/2/2/1.mvt')).text(), 'mitte');
  r = await get('/v1/map/2/0/3.mvt'); assert.equal(r.status, 200); assert.equal((await r.arrayBuffer()).byteLength, 0); // keine Kachel: leer
  assert.equal((await get('/v1/map/9/0/0.mvt')).status, 200);
  assert.equal((await get('/v1/map/1/5/0.mvt')).status, 404);
  assert.equal((await get('/v1/map/x/0/0.mvt')).status, 404);
  assert.equal((await call('/v1/map/info', ENV)).status, 501);
});

// ---------- MET Norway ----------
const MET = { properties: { timeseries: [
  { time: '2026-12-18T10:00:00Z', data: { instant: { details: { air_temperature: 3.2, wind_speed: 5, wind_from_direction: 250, wind_speed_of_gust: 9 } } } },
  { time: '2026-12-18T11:00:00Z', data: { instant: { details: { air_temperature: 3.8, wind_speed: 6, wind_from_direction: 260 } } } },
  { time: '2026-12-18T12:00:00Z', data: { instant: { details: { air_temperature: 4.1, wind_speed: 7, wind_from_direction: 270 } } } },
  { time: '2026-12-21T18:00:00Z', data: { instant: { details: { air_temperature: 1, wind_speed: 2, wind_from_direction: 90 } } } },
] } };
const T0 = Date.parse('2026-12-18T10:00:00Z') / 1000;

test('MET: Zeitreihe wird zur Open-Meteo-Form (km/h), fehlende Böen = Mittelwind', () => {
  const h = metToOM(MET).hourly;
  assert.deepEqual(h.time.slice(0, 2), [T0, T0 + 3600]);
  assert.deepEqual(h.wind_speed_10m.slice(0, 3), [18, 21.6, 25.2]);
  assert.deepEqual(h.wind_gusts_10m.slice(0, 2), [32.4, 21.6]);
  assert.deepEqual(h.wind_direction_10m.slice(0, 3), [250, 260, 270]);
  // Zeitfenster: je ein Wert davor und danach bleibt für die Interpolation
  assert.deepEqual(metToOM(MET, T0 + 3600, T0 + 3600).hourly.time, [T0, T0 + 3600, T0 + 7200]);
});

test('MET: Temperatur zur nächsten vollen Stunde, nichts bei alter Vorhersage', () => {
  assert.equal(metNow(MET, Date.parse('2026-12-18T11:20:00Z')), 3.8);
  assert.equal(metNow(MET, Date.parse('2026-12-25T11:20:00Z')), null);
});

test('MET: Worker fragt mit User-Agent und gerundeten Koordinaten, ohne Schlüssel', async () => {
  const m = mockFetch((u, i) => { m.ua = i.headers['User-Agent']; return new Response(JSON.stringify(MET), { status: 200, headers: { Expires: new Date(Date.now() + 3600e3).toUTCString() } }); });
  try {
    const r = await call(`/v1/wind?lat=50.1234,48.5&lon=10.9876,11&start=${T0}&end=${T0 + 7200}`, ENV);
    assert.equal(r.status, 200);
    const j = await r.json(); assert.equal(j.length, 2); assert.equal(j[0].hourly.wind_speed_10m[0], 18);
    assert.deepEqual(m.seen, ['https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=50.12&lon=10.99', 'https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=48.50&lon=11.00']);
    assert.match(m.ua, /^tonttu-cycling\/1\.0 https:\/\/github\.com\//);
    const t = await call('/v1/temp?latitude=50&longitude=10', { ...ENV, MET_CONTACT: 'info@example.org' });
    assert.equal(t.status, 200); assert.ok('temperature_2m' in (await t.json()).current);
    assert.equal(m.ua, 'tonttu-cycling/1.0 info@example.org');
  } finally { m.done(); }
});

import { originOk } from './worker.js';
test('eigene Adressen sind immer erlaubt, fremde nicht', () => {
  const list = ['https://christianmuck78.github.io'];
  for (const o of ['https://tonttu.cc', 'https://www.tonttu.cc', 'https://tonttu.pages.dev', 'https://beta.tonttu.pages.dev', 'https://tonttu-4x2.pages.dev', 'https://christianmuck78.github.io', ''])
    assert.equal(originOk(o, list), true, o);
  for (const o of ['https://evil.com', 'http://tonttu.cc', 'https://tonttu.cc.evil.com', 'https://nottonttu.pages.dev', 'https://tonttu.pages.dev.evil.com'])
    assert.equal(originOk(o, list), false, o);
});
