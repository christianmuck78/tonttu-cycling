// Tonttu Cycling – Dienst-Server (Cloudflare Worker)
//
// Hält die API-Schlüssel vom Gerät fern und liefert der App Antworten in der Form,
// die sie von Open-Meteo und Overpass schon kennt. Schlüssel liegen nur als Secrets im Worker:
//   GEOAPIFY_KEY                       Orte entlang der Strecke und Ortssuche (Geoapify)
//   WK_TEAM_ID, WK_SERVICE_ID,
//   WK_KEY_ID, WK_PRIVATE_KEY          Wetter über Apple WeatherKit (optional; ohne bleibt die App bei Open-Meteo)
//   GOOGLE_MAPS_BROWSER_KEY            Google-Karte in der App (Maps JavaScript API, im Google-Konto auf die App-Adresse beschränkt)
//   GOOGLE_PLACES_KEY                  Öffnungszeiten von Google beim Antippen eines Orts (Places API New, nur für diesen Worker)
//   ALLOWED_ORIGINS                    erlaubte Herkunft, durch Komma getrennt (Variable in wrangler.toml)
//   POI                                R2-Bucket mit den eigenen Orte-Kacheln (Bindung in wrangler.toml, gefüllt von .github/workflows/poi-tiles.yml)
//   POI_PREFIX                         Ordner im Bucket, Standard „poi“ (zum Testen „poi-test“)
//   MAP                                R2-Bucket mit der Grundkarte (map/current.json + PMTiles-Datei, gefüllt von .github/workflows/basemap.yml);
//                                      darf derselbe Bucket wie POI sein
//
// Wege:
//   GET  /v1/ping                       -> { ok, weather, places, map, hours, poi, mapsKey }
//   GET  /v1/poi/index.json             -> { v, built, tile, regions: [{ id, name, keys, bytes }], size: { Kachel: Bytes } }
//   GET  /v1/poi/t/<Kachel>.json?b=..   -> [[id, lat, lon, Kategorie, Name, Öffnungszeiten, Adresse], …]
//   GET  /v1/map/info                   -> { file, built, minzoom, maxzoom, bounds }
//   GET  /v1/map/<z>/<x>/<y>.mvt?v=..   -> Vektorkachel (Protomaps-Basemap aus OpenStreetMap), leer wo nichts ist
//   GET  /v1/wind?lat=a,b&lon=c,d&start=unix&end=unix -> [{ hourly: { time, wind_speed_10m, wind_direction_10m, wind_gusts_10m } }, …]
//   GET  /v1/temp?latitude=..&longitude=..             -> { current: { temperature_2m } }
//   POST /v1/places { boxes: [[s,w,n,e], …] }          -> { elements: [{ type, id, lat, lon, tags }, …] }
//   GET  /v1/geocode?q=..&bbox=w,s,e,n                 -> [{ label, lat, lon }, …]
//   GET  /v1/hours?q=Name&lat=..&lon=..                -> { found, name, oh, week, status, url, d }

const MAX_POINTS = 30, MAX_BOXES = 10;

// Geoapify-Kategorien für die Verpflegungsorte der App (siehe osmCat in js/core.js)
// Je Kategorie die OSM-Tags, falls Geoapify keine Roh-Tags mitliefert. Friedhöfe, Wasserhähne und Dorfläden kennt Geoapify nicht.
export const CAT_TAGS = {
  'amenity.drinking_water': { amenity: 'drinking_water' }, 'waterway.water_point': { amenity: 'water_point' },
  'natural.water.spring': { natural: 'spring' },
  'catering.restaurant': { amenity: 'restaurant' }, 'catering.fast_food': { amenity: 'fast_food' }, 'catering.cafe': { amenity: 'cafe' },
  'catering.pub': { amenity: 'pub' }, 'catering.biergarten': { amenity: 'biergarten' }, 'catering.food_court': { amenity: 'food_court' },
  'commercial.supermarket': { shop: 'supermarket' }, 'commercial.convenience': { shop: 'convenience' },
  'commercial.food_and_drink.bakery': { shop: 'bakery' }, 'commercial.food_and_drink.confectionery': { shop: 'pastry' },
  'commercial.food_and_drink.butcher': { shop: 'butcher' }, 'service.vehicle.fuel': { amenity: 'fuel' },
};
export const GEO_CATS = Object.keys(CAT_TAGS).join(',');

export default {
  async fetch(req, env, ctx) {
    const origin = req.headers.get('Origin') || '';
    const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    const okOrigin = !origin || !allowed.length || allowed.includes(origin);
    const cors = { 'Access-Control-Allow-Origin': okOrigin && origin ? origin : allowed[0] || '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400', Vary: 'Origin' };
    const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors, ...extra } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!okOrigin) return json({ error: 'origin not allowed' }, 403);
    const url = new URL(req.url), path = url.pathname.replace(/\/+$/, '');
    try {
      if (path === '/v1/ping') return json({ ok: true, weather: hasWK(env), places: !!env.GEOAPIFY_KEY, map: !!env.GOOGLE_MAPS_BROWSER_KEY, hours: !!env.GOOGLE_PLACES_KEY, poi: !!env.POI, basemap: !!env.MAP, mapsKey: env.GOOGLE_MAPS_BROWSER_KEY || '' });
      if (path === '/v1/hours') return json(await hours(url, env));
      if (path === '/v1/wind') return json(await wind(url, env, ctx), 200, { 'Cache-Control': 'private, max-age=600' });
      if (path === '/v1/temp') return json(await temp(url, env), 200, { 'Cache-Control': 'private, max-age=600' });
      if (path === '/v1/places' && req.method === 'POST') return json(await places(await req.json(), env));
      if (path === '/v1/geocode') return json(await geocode(url, env));
      if (path.startsWith('/v1/map/') && req.method === 'GET') return await basemap(url, path, env, ctx, cors);
      if (path.startsWith('/v1/poi/') && req.method === 'GET') return await poi(req, url, path, env, ctx, cors);
      return json({ error: 'not found' }, 404);
    } catch (e) {
      return json({ error: e.message || String(e) }, e.status || 502);
    }
  },
};

const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const nums = s => String(s || '').split(',').filter(Boolean).map(Number);
async function getJSON(u, init) {
  const r = await fetch(u, init);
  if (!r.ok) throw bad(`upstream ${new URL(u).hostname}: HTTP ${r.status}`, 502);
  return r.json();
}

// ---------- Apple WeatherKit ----------
const hasWK = env => !!(env.WK_TEAM_ID && env.WK_SERVICE_ID && env.WK_KEY_ID && env.WK_PRIVATE_KEY);
let tok = null; // { jwt, exp }
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64uStr = s => b64u(new TextEncoder().encode(s));
export async function wkToken(env, nowSec = Math.floor(Date.now() / 1000)) {
  if (tok && tok.exp - 300 > nowSec) return tok.jwt;
  const pem = String(env.WK_PRIVATE_KEY).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = { alg: 'ES256', kid: env.WK_KEY_ID, id: `${env.WK_TEAM_ID}.${env.WK_SERVICE_ID}` };
  const exp = nowSec + 3600, body = { iss: env.WK_TEAM_ID, iat: nowSec, exp, sub: env.WK_SERVICE_ID };
  const data = `${b64uStr(JSON.stringify(head))}.${b64uStr(JSON.stringify(body))}`;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(data)); // liefert r||s, wie JWT es will
  tok = { jwt: `${data}.${b64u(sig)}`, exp };
  return tok.jwt;
}
async function wk(env, lat, lon, qs) {
  const jwt = await wkToken(env);
  return getJSON(`https://weatherkit.apple.com/api/v1/weather/de/${lat.toFixed(3)}/${lon.toFixed(3)}?${qs}`, { headers: { Authorization: `Bearer ${jwt}` } });
}
// Stündliche WeatherKit-Werte -> Open-Meteo-Form (km/h, Grad, Unix-Sekunden)
export function hourlyToOM(j) {
  const hrs = (j && j.forecastHourly && j.forecastHourly.hours) || [];
  return { hourly: {
    time: hrs.map(h => Math.round(Date.parse(h.forecastStart) / 1000)),
    wind_speed_10m: hrs.map(h => h.windSpeed),
    wind_direction_10m: hrs.map(h => h.windDirection),
    wind_gusts_10m: hrs.map(h => h.windGust ?? h.windSpeed),
  } };
}
async function wind(url, env) {
  if (!hasWK(env)) throw bad('weather not configured', 501);
  const la = nums(url.searchParams.get('lat')), lo = nums(url.searchParams.get('lon'));
  const start = +url.searchParams.get('start'), end = +url.searchParams.get('end');
  if (!la.length || la.length !== lo.length || la.length > MAX_POINTS || la.some(isNaN) || lo.some(isNaN)) throw bad('lat/lon');
  if (!(start > 0 && end > start)) throw bad('start/end');
  // WeatherKit liefert höchstens 240 Stunden im Voraus
  const s = new Date(start * 1000), e = new Date(Math.min(end * 1000, Date.now() + 240 * 3600e3));
  const qs = `dataSets=forecastHourly&hourlyStart=${s.toISOString()}&hourlyEnd=${e.toISOString()}`;
  return Promise.all(la.map((x, i) => wk(env, x, lo[i], qs).then(hourlyToOM)));
}
async function temp(url, env) {
  if (!hasWK(env)) throw bad('weather not configured', 501);
  const lat = +url.searchParams.get('latitude'), lon = +url.searchParams.get('longitude');
  if (isNaN(lat) || isNaN(lon)) throw bad('latitude/longitude');
  const j = await wk(env, lat, lon, 'dataSets=currentWeather');
  return { current: { temperature_2m: j && j.currentWeather ? j.currentWeather.temperature : null } };
}

// ---------- Eigene Orte-Kacheln (R2) ----------
// Kacheln ändern sich nur mit einem neuen Bau; die App hängt dessen Datum als ?b= an, also lange zwischenspeichern.
export const POI_PATH = /^\/v1\/poi\/(index\.json|t\/-?\d{1,3}_-?\d{1,3}\.json)$/;
async function poi(req, url, path, env, ctx, cors) {
  if (!env.POI) throw bad('poi not configured', 501);
  const m = path.match(POI_PATH); if (!m) throw bad('not found', 404);
  const isIndex = m[1] === 'index.json', cc = isIndex ? 'public, max-age=900' : url.searchParams.get('b') ? 'public, max-age=2592000, immutable' : 'public, max-age=86400';
  const cache = typeof caches !== 'undefined' && caches.default, key = new Request(url.toString(), { method: 'GET' });
  let r = cache ? await cache.match(key) : null;
  if (!r) {
    const obj = await env.POI.get(`${env.POI_PREFIX || 'poi'}/${m[1]}`);
    // Kachel ohne Datei = keine Orte dort (die App weiß aus dem Index, welche Kacheln abgedeckt sind)
    r = new Response(obj ? obj.body : '[]', { status: obj || !isIndex ? 200 : 404, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cc } });
    if (cache && r.status === 200) ctx.waitUntil(cache.put(key, r.clone()));
  }
  const h = new Headers(r.headers); for (const [k, v] of Object.entries(cors)) h.set(k, v);
  return new Response(r.body, { status: r.status, headers: h });
}

// ---------- Grundkarte (PMTiles in R2) ----------
// Eine einzige PMTiles-Datei (Spezifikation v3) für Europa; der Worker liest Kopf und Verzeichnisse per Range-Abruf
// und gibt einzelne Kacheln aus. Kacheln ändern sich nur mit einer neuen Datei; die App hängt deren Namen als ?v= an.
const u64 = (v, o) => Number(v.getBigUint64(o, true));
export function pmHeader(buf) {
  const v = new DataView(buf), m = new TextDecoder().decode(new Uint8Array(buf, 0, 7));
  if (m !== 'PMTiles' || v.getUint8(7) !== 3) throw bad('kein PMTiles v3', 502);
  return { rootOffset: u64(v, 8), rootLength: u64(v, 16), leafOffset: u64(v, 40), dataOffset: u64(v, 56),
    internalComp: v.getUint8(97), tileComp: v.getUint8(98), tileType: v.getUint8(99), minzoom: v.getUint8(100), maxzoom: v.getUint8(101),
    bounds: [v.getInt32(102, true) / 1e7, v.getInt32(106, true) / 1e7, v.getInt32(110, true) / 1e7, v.getInt32(114, true) / 1e7] };
}
async function inflate(buf, comp) {
  if (comp === 0 || comp === 1) return buf; // 1 = unbekannt, 0 = keine
  if (comp !== 2) throw bad('Kompression ' + comp + ' nicht unterstützt', 502);
  return new Response(new Response(buf).body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}
export function pmDir(buf) {
  const b = new Uint8Array(buf); let p = 0;
  const rv = () => { let x = 0, s = 1, c; do { c = b[p++]; x += (c & 0x7f) * s; s *= 128; } while (c & 0x80); return x; };
  const n = rv(), e = Array.from({ length: n }, () => ({ id: 0, run: 0, len: 0, off: 0 }));
  let last = 0; for (const x of e) { last += rv(); x.id = last; }
  for (const x of e) x.run = rv();
  for (const x of e) x.len = rv();
  e.forEach((x, i) => { const v = rv(); x.off = v === 0 && i > 0 ? e[i - 1].off + e[i - 1].len : v - 1; });
  return e;
}
// Hilbert-Kurve: z/x/y -> Kachel-ID wie in der PMTiles-Spezifikation
export function tileId(z, x, y) {
  let acc = 0; for (let i = 0; i < z; i++) acc += 4 ** i;
  const n = 2 ** z; let d = 0, tx = x, ty = y;
  for (let s = n / 2; s >= 1; s /= 2) {
    const rx = (tx & s) > 0 ? 1 : 0, ry = (ty & s) > 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    if (ry === 0) { if (rx === 1) { tx = n - 1 - tx; ty = n - 1 - ty; } [tx, ty] = [ty, tx]; }
  }
  return acc + d;
}
function findEntry(e, id) {
  let lo = 0, hi = e.length - 1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (e[m].id < id) lo = m + 1; else if (e[m].id > id) hi = m - 1; else return e[m]; }
  if (hi >= 0) { const x = e[hi]; if (x.run === 0 || id - x.id < x.run) return x; }
  return null;
}
// Kopf und Verzeichnisse bleiben im Speicher der Worker-Instanz, solange dieselbe Datei aktuell ist
const pmMem = { file: null, head: null, dirs: new Map() };
async function pmRange(env, key, offset, length) {
  const o = await env.MAP.get(key, { range: { offset, length } });
  if (!o) throw bad('Karte fehlt: ' + key, 502);
  return o.arrayBuffer();
}
export async function pmTile(env, key, z, x, y) {
  if (pmMem.file !== key) { pmMem.file = key; pmMem.dirs = new Map(); pmMem.head = pmHeader(await pmRange(env, key, 0, 127)); }
  const h = pmMem.head; if (z < h.minzoom || z > h.maxzoom) return null;
  const id = tileId(z, x, y);
  let off = h.rootOffset, len = h.rootLength;
  for (let depth = 0; depth < 4; depth++) {
    const dk = off + ':' + len;
    let dir = pmMem.dirs.get(dk);
    if (!dir) { dir = pmDir(await inflate(await pmRange(env, key, off, len), h.internalComp)); if (pmMem.dirs.size > 200) pmMem.dirs.clear(); pmMem.dirs.set(dk, dir); }
    const e = findEntry(dir, id); if (!e) return null;
    if (e.run > 0) return inflate(await pmRange(env, key, h.dataOffset + e.off, e.len), h.tileComp);
    off = h.leafOffset + e.off; len = e.len;
  }
  return null;
}
let mapCur = null; // { info, t }
async function mapInfo(env) {
  if (mapCur && Date.now() - mapCur.t < 300e3) return mapCur.info;
  const o = await env.MAP.get('map/current.json'); if (!o) throw bad('Karte noch nicht gebaut', 404);
  const info = await o.json(); mapCur = { info, t: Date.now() }; return info;
}
export const MAP_PATH = /^\/v1\/map\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.mvt$/;
async function basemap(url, path, env, ctx, cors) {
  if (!env.MAP) throw bad('map not configured', 501);
  const head = { ...cors };
  if (path === '/v1/map/info') {
    const info = await mapInfo(env);
    return new Response(JSON.stringify(info), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=300', ...head } });
  }
  const m = path.match(MAP_PATH); if (!m) throw bad('not found', 404);
  const z = +m[1], x = +m[2], y = +m[3]; if (z > 22 || x >= 2 ** z || y >= 2 ** z) throw bad('not found', 404);
  const cache = typeof caches !== 'undefined' && caches.default, ck = new Request(url.toString(), { method: 'GET' });
  let r = cache ? await cache.match(ck) : null;
  if (!r) {
    const info = await mapInfo(env), data = await pmTile(env, 'map/' + info.file, z, x, y);
    r = new Response(data || new ArrayBuffer(0), { headers: { 'Content-Type': 'application/vnd.mapbox-vector-tile',
      'Cache-Control': url.searchParams.get('v') === info.file ? 'public, max-age=2592000, immutable' : 'public, max-age=86400' } });
    if (cache) ctx.waitUntil(cache.put(ck, r.clone()));
  }
  const h = new Headers(r.headers); for (const [k, v] of Object.entries(head)) h.set(k, v);
  return new Response(r.body, { status: r.status, headers: h });
}

// ---------- Geoapify ----------
// Geoapify-Feature -> Element in Overpass-Form; die OSM-Tags stehen in datasource.raw
export function featToEl(f) {
  const p = f.properties || {}, raw = (p.datasource && p.datasource.raw) || {};
  const tags = {};
  for (const [k, v] of Object.entries(raw)) if (typeof v === 'string' || typeof v === 'number') tags[k] = String(v);
  // ohne Roh-Tags: aus der genauesten Kategorie ableiten
  if (!tags.amenity && !tags.shop && !tags.natural) {
    const c = (p.categories || []).filter(x => CAT_TAGS[x]).sort((a, b) => b.length - a.length)[0];
    if (c) Object.assign(tags, CAT_TAGS[c]);
  }
  if (!tags.opening_hours && p.opening_hours) tags.opening_hours = String(p.opening_hours);
  const t = String(raw.osm_type || 'n')[0];
  const id = raw.osm_id != null ? Math.abs(+raw.osm_id) : p.place_id;
  const [lon, lat] = f.geometry && f.geometry.type === 'Point' ? f.geometry.coordinates : [p.lon, p.lat];
  if (!tags.name && p.name) tags.name = p.name;
  // Adresse von Geoapify, wo die OSM-Tags keine haben (für den Google-Maps-Link der App)
  if (!tags['addr:city'] && !tags['addr:place'] && (p.city || p.village || p.town)) {
    tags['addr:city'] = String(p.city || p.town || p.village);
    if (!tags['addr:postcode'] && p.postcode) tags['addr:postcode'] = String(p.postcode);
    if (!tags['addr:street'] && p.street) { tags['addr:street'] = String(p.street); if (p.housenumber) tags['addr:housenumber'] = String(p.housenumber); }
  }
  return { type: t === 'w' ? 'way' : t === 'r' ? 'relation' : 'node', id, lat: p.lat ?? lat, lon: p.lon ?? lon, tags };
}
async function places(body, env) {
  if (!env.GEOAPIFY_KEY) throw bad('places not configured', 501);
  const boxes = body && Array.isArray(body.boxes) ? body.boxes : [];
  if (!boxes.length || boxes.length > MAX_BOXES || boxes.some(b => !Array.isArray(b) || b.length !== 4 || b.some(x => typeof x !== 'number' || isNaN(x)))) throw bad('boxes');
  const out = new Map();
  for (const [s, w, n, e] of boxes) {
    // bis 500 Orte je Abruf; bei vollen Seiten weiterblättern
    for (let off = 0; off < 2000; off += 500) {
      const u = `https://api.geoapify.com/v2/places?categories=${GEO_CATS}&filter=rect:${w},${s},${e},${n}&limit=500&offset=${off}&lang=de&apiKey=${encodeURIComponent(env.GEOAPIFY_KEY)}`;
      const j = await getJSON(u);
      const fs = j.features || [];
      fs.forEach(f => { const el = featToEl(f); out.set(el.type[0] + el.id, el); });
      if (fs.length < 500) break;
    }
  }
  return { elements: [...out.values()] };
}
async function geocode(url, env) {
  if (!env.GEOAPIFY_KEY) throw bad('places not configured', 501);
  const q = (url.searchParams.get('q') || '').trim().slice(0, 200);
  if (!q) throw bad('q');
  const bb = nums(url.searchParams.get('bbox'));
  let u = `https://api.geoapify.com/v1/geocode/search?text=${encodeURIComponent(q)}&lang=de&limit=6&format=json&apiKey=${encodeURIComponent(env.GEOAPIFY_KEY)}`;
  if (bb.length === 4 && !bb.some(isNaN)) u += `&bias=rect:${bb.join(',')}`;
  const j = await getJSON(u);
  return (j.results || []).map(r => ({ label: String(r.formatted || r.name || '').split(',').slice(0, 3).join(',').trim(), lat: +r.lat, lon: +r.lon }));
}

// ---------- Google Places (Öffnungszeiten beim Antippen) ----------
// Schritt 1: Textsuche nur nach der Ort-ID (bei Google kostenlos), eng begrenzt auf ±200 m um den OSM-Ort.
// Schritt 2: Place Details mit Öffnungszeiten (Enterprise, 1.000 im Monat frei). Nichts davon wird gespeichert.
const DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const hm = (h, m) => `${String(h).padStart(2, '0')}:${String(m || 0).padStart(2, '0')}`;
// Google-Öffnungszeiten (periods) -> OSM opening_hours, damit die App „offen bei Ankunft“ wie bei OSM rechnen kann
export function periodsToOH(roh) {
  const ps = (roh && roh.periods) || [];
  if (!ps.length) return '';
  if (ps.length === 1 && ps[0].open && !ps[0].close && (ps[0].open.hour || 0) === 0 && (ps[0].open.minute || 0) === 0) return '24/7';
  const byDay = new Map();
  for (const p of ps) {
    if (!p.open) continue;
    const o = p.open, c = p.close || { day: o.day, hour: 24, minute: 0 };
    const start = (o.hour || 0) * 60 + (o.minute || 0);
    let span = ((c.day - o.day + 7) % 7) * 1440 + (c.hour || 0) * 60 + (c.minute || 0);
    if (span <= start) span += 7 * 1440; // schließt erst in der Folgewoche
    // bis Mitternacht als 24:00, darüber hinaus wie in OSM als Uhrzeit nach Mitternacht (Fr 18:00-02:00)
    const end = span <= 1440 ? hm(Math.floor(span / 60), span % 60) : hm(c.hour, c.minute);
    if (!byDay.has(o.day)) byDay.set(o.day, []);
    byDay.get(o.day).push(`${hm(o.hour, o.minute)}-${end}`);
  }
  return [1, 2, 3, 4, 5, 6, 0].filter(d => byDay.has(d)).map(d => `${DAYS[d]} ${byDay.get(d).join(',')}`).join('; ');
}
const dist = (a, b, c, d) => { const r = Math.PI / 180, x = (d - b) * r * Math.cos((a + c) / 2 * r), y = (c - a) * r; return Math.hypot(x, y) * 6371e3; };
async function hours(url, env) {
  if (!env.GOOGLE_PLACES_KEY) throw bad('hours not configured', 501);
  const q = (url.searchParams.get('q') || '').trim().slice(0, 120), lat = +url.searchParams.get('lat'), lon = +url.searchParams.get('lon');
  if (!q || isNaN(lat) || isNaN(lon)) throw bad('q/lat/lon');
  const H = { 'Content-Type': 'application/json', 'X-Goog-Api-Key': env.GOOGLE_PLACES_KEY };
  const d = 0.002;
  const s = await getJSON('https://places.googleapis.com/v1/places:searchText', { method: 'POST', headers: { ...H, 'X-Goog-FieldMask': 'places.id' },
    body: JSON.stringify({ textQuery: q, languageCode: 'de', pageSize: 1, locationRestriction: { rectangle: { low: { latitude: lat - d, longitude: lon - d * 1.5 }, high: { latitude: lat + d, longitude: lon + d * 1.5 } } } }) });
  const id = s.places && s.places[0] && s.places[0].id;
  if (!id) return { found: false };
  const p = await getJSON(`https://places.googleapis.com/v1/places/${encodeURIComponent(id)}?languageCode=de`, { headers: { ...H, 'X-Goog-FieldMask': 'id,displayName,location,businessStatus,regularOpeningHours,currentOpeningHours,googleMapsUri' } });
  const m = p.location ? Math.round(dist(lat, lon, p.location.latitude, p.location.longitude)) : null;
  if (m != null && m > 250) return { found: false };
  const roh = p.regularOpeningHours || p.currentOpeningHours;
  return { found: true, name: p.displayName && p.displayName.text || '', status: p.businessStatus || '', oh: periodsToOH(roh),
    week: (roh && roh.weekdayDescriptions) || [], openNow: p.currentOpeningHours ? !!p.currentOpeningHours.openNow : null, url: p.googleMapsUri || '', d: m };
}
