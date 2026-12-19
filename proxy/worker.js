// Tonttu Cycling – Dienst-Server (Cloudflare Worker)
//
// Hält die API-Schlüssel vom Gerät fern und liefert der App Antworten in der Form,
// die sie von Open-Meteo und Overpass schon kennt. Schlüssel liegen nur als Secrets im Worker:
//   GEOAPIFY_KEY                       Orte entlang der Strecke und Ortssuche (Geoapify)
//   WK_TEAM_ID, WK_SERVICE_ID,
//   WK_KEY_ID, WK_PRIVATE_KEY          Wetter über Apple WeatherKit (optional). Ohne: Wetter von MET Norway (kostenlos, ohne Schlüssel)
//   MET_CONTACT                        Kontakt für MET Norway im User-Agent (E-Mail oder Website; optional, Standard: GitHub-Adresse)
//   WEATHER                            "off" = kein Wetter über den Worker (App nutzt dann Open-Meteo direkt)
//   GOOGLE_MAPS_BROWSER_KEY            Google-Karte in der App (Maps JavaScript API, im Google-Konto auf die App-Adresse beschränkt)
//   GOOGLE_PLACES_KEY                  Öffnungszeiten von Google beim Antippen eines Orts (Places API New, nur für diesen Worker)
//   ALLOWED_ORIGINS                    erlaubte Herkunft, durch Komma getrennt (Variable in wrangler.toml)
//   POI                                R2-Bucket mit den eigenen Orte-Kacheln (Bindung in wrangler.toml, gefüllt von .github/workflows/poi-tiles.yml)
//   POI_PREFIX                         Ordner im Bucket, Standard „poi“ (zum Testen „poi-test“)
//   MAP                                R2-Bucket mit der Grundkarte (map/current.json + PMTiles-Datei, gefüllt von .github/workflows/basemap.yml);
//                                      darf derselbe Bucket wie POI sein
//   LICENSES, ADMIN_TOKEN,
//   LICENSE_REQUIRED                   Freischaltcodes pro Gerät (Abschnitt ganz unten); ohne bleibt die App frei
//
// Wege:
//   GET  /v1/ping                       -> { ok, weather, wsrc, places, map, hours, poi, basemap, license, mapsKey }
//   GET  /v1/poi/index.json             -> { v, built, tile, regions: [{ id, name, keys, bytes }], size: { Kachel: Bytes } }
//   GET  /v1/poi/t/<Kachel>.json?b=..   -> [[id, lat, lon, Kategorie, Name, Öffnungszeiten, Adresse], …]
//   GET  /v1/map/info                   -> { file, built, minzoom, maxzoom, bounds }
//   GET  /v1/map/<z>/<x>/<y>.mvt?v=..   -> Vektorkachel (Protomaps-Basemap aus OpenStreetMap), leer wo nichts ist
//   GET  /v1/wind?lat=a,b&lon=c,d&start=unix&end=unix -> [{ hourly: { time, wind_speed_10m, wind_direction_10m, wind_gusts_10m } }, …]
//   GET  /v1/temp?latitude=..&longitude=..             -> { current: { temperature_2m } }
//   POST /v1/places { boxes: [[s,w,n,e], …] }          -> { elements: [{ type, id, lat, lon, tags }, …] }
//   GET  /v1/geocode?q=..&bbox=w,s,e,n                 -> [{ label, lat, lon }, …]
//   GET  /v1/hours?q=Name&lat=..&lon=..                -> { found, name, oh, week, status, url, d }
//   /v1/license/…, /v1/admin/…                         -> Freischaltcodes, siehe Abschnitt ganz unten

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

// Landingpage und App unter tonttu.cc: dürfen immer anfragen, auch wenn ALLOWED_ORIGINS im Dashboard sie noch nicht kennt
const SITE_ORIGINS = ['https://tonttu.cc', 'https://www.tonttu.cc', 'https://app.tonttu.cc'];

export default {
  async fetch(req, env, ctx) {
    const origin = req.headers.get('Origin') || '';
    const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    const okOrigin = !origin || !allowed.length || allowed.includes(origin) || SITE_ORIGINS.includes(origin);
    const cors = { 'Access-Control-Allow-Origin': okOrigin && origin ? origin : allowed[0] || '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Max-Age': '86400', Vary: 'Origin' };
    const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors, ...extra } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!okOrigin) return json({ error: 'origin not allowed' }, 403);
    const url = new URL(req.url), path = url.pathname.replace(/\/+$/, '');
    try {
      if (path === '/v1/ping') return json({ ok: true, weather: wxSrc(env) !== '', wsrc: wxSrc(env), places: !!env.GEOAPIFY_KEY, map: !!env.GOOGLE_MAPS_BROWSER_KEY, hours: !!env.GOOGLE_PLACES_KEY, poi: !!env.POI, basemap: !!env.MAP, license: licenseOn(env), mapsKey: env.GOOGLE_MAPS_BROWSER_KEY || '' });
      const lic = await license(req, path, env, ctx); if (lic) return json(lic, 200, { 'Cache-Control': 'no-store' });
      if (path === '/v1/hours') return json(await hours(url, env));
      if (path === '/v1/wind') return json(await wind(url, env, ctx), 200, { 'Cache-Control': 'private, max-age=600' });
      if (path === '/v1/temp') return json(await temp(url, env, ctx), 200, { 'Cache-Control': 'private, max-age=600' });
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
async function wind(url, env, ctx) {
  if (!wxSrc(env)) throw bad('weather not configured', 501);
  const la = nums(url.searchParams.get('lat')), lo = nums(url.searchParams.get('lon'));
  const start = +url.searchParams.get('start'), end = +url.searchParams.get('end');
  if (!la.length || la.length !== lo.length || la.length > MAX_POINTS || la.some(isNaN) || lo.some(isNaN)) throw bad('lat/lon');
  if (!(start > 0 && end > start)) throw bad('start/end');
  if (wxSrc(env) === 'met') return Promise.all(la.map((x, i) => met(x, lo[i], env, ctx).then(j => metToOM(j, start, end))));
  // WeatherKit liefert höchstens 240 Stunden im Voraus
  const s = new Date(start * 1000), e = new Date(Math.min(end * 1000, Date.now() + 240 * 3600e3));
  const qs = `dataSets=forecastHourly&hourlyStart=${s.toISOString()}&hourlyEnd=${e.toISOString()}`;
  return Promise.all(la.map((x, i) => wk(env, x, lo[i], qs).then(hourlyToOM)));
}
async function temp(url, env, ctx) {
  if (!wxSrc(env)) throw bad('weather not configured', 501);
  const lat = +url.searchParams.get('latitude'), lon = +url.searchParams.get('longitude');
  if (isNaN(lat) || isNaN(lon)) throw bad('latitude/longitude');
  if (wxSrc(env) === 'met') return { current: { temperature_2m: metNow(await met(lat, lon, env, ctx)) } };
  const j = await wk(env, lat, lon, 'dataSets=currentWeather');
  return { current: { temperature_2m: j && j.currentWeather ? j.currentWeather.temperature : null } };
}

// ---------- MET Norway (Locationforecast 2.0) ----------
// Kostenlos, auch kommerziell (CC BY 4.0, Hinweis „MET Norway“). Regeln: eigener Server statt Abruf vom Handy,
// User-Agent mit Kontakt, höchstens 4 Nachkommastellen, nicht vor „Expires“ erneut fragen, If-Modified-Since nutzen.
// Wir runden auf 2 Nachkommastellen (gut 1 km) und speichern je Punkt im Cloudflare-Cache: Fahrer in derselben Gegend teilen sich die Abrufe.
export const wxSrc = env => String(env.WEATHER || '') === 'off' ? '' : hasWK(env) ? 'wk' : 'met';
const metUA = env => `tonttu-cycling/1.0 ${env.MET_CONTACT || 'https://github.com/christianmuck78/tonttu-cycling'}`;
export async function met(lat, lon, env, ctx, now = Date.now()) {
  const la = lat.toFixed(2), lo = lon.toFixed(2), u = `https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=${la}&lon=${lo}`;
  const cache = typeof caches !== 'undefined' && caches.default, key = new Request('https://cache.tonttu/met/' + la + '/' + lo);
  const hit = cache ? await cache.match(key) : null;
  const exp = hit ? Date.parse(hit.headers.get('X-Expires') || '') || 0 : 0;
  if (hit && exp > now) return hit.json();
  const head = { 'User-Agent': metUA(env), Accept: 'application/json' };
  if (hit && hit.headers.get('X-Last-Modified')) head['If-Modified-Since'] = hit.headers.get('X-Last-Modified');
  const r = await fetch(u, { headers: head });
  let body;
  if (r.status === 304 && hit) body = await hit.text();
  else if (r.ok) body = await r.text();
  else if (hit) return hit.json(); // MET gerade nicht erreichbar: alte Vorhersage ist besser als keine
  else throw bad(`upstream api.met.no: HTTP ${r.status}`, 502);
  const expires = r.headers.get('Expires') || new Date(now + 30 * 60e3).toUTCString();
  if (cache) {
    const save = new Response(body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=21600', 'X-Expires': expires, 'X-Last-Modified': r.headers.get('Last-Modified') || (hit && hit.headers.get('X-Last-Modified')) || '' } });
    const p = cache.put(key, save); if (ctx && ctx.waitUntil) ctx.waitUntil(p); else await p;
  }
  return JSON.parse(body);
}
// MET-Zeitreihe -> Open-Meteo-Form (km/h, Grad woher, Unix-Sekunden). Böen gibt MET nur im Norden und für 60 Stunden;
// fehlen sie, steht dort die mittlere Geschwindigkeit, dann erwähnt die App keine Böen.
export function metToOM(j, start = 0, end = Infinity) {
  const ts = ((j && j.properties && j.properties.timeseries) || []).map(x => ({ t: Math.round(Date.parse(x.time) / 1000), d: (x.data && x.data.instant && x.data.instant.details) || {} }))
    .filter(x => x.d.wind_speed != null && x.d.wind_from_direction != null);
  // für die Interpolation je einen Wert vor dem Anfang und nach dem Ende behalten
  let a = ts.findIndex(x => x.t >= start); a = a < 0 ? ts.length : Math.max(0, a - 1);
  let b = ts.findIndex(x => x.t > end); b = b < 0 ? ts.length : b + 1;
  const sel = ts.slice(a, b), kmh = v => Math.round(v * 3.6 * 10) / 10;
  return { hourly: { time: sel.map(x => x.t), wind_speed_10m: sel.map(x => kmh(x.d.wind_speed)), wind_direction_10m: sel.map(x => x.d.wind_from_direction),
    wind_gusts_10m: sel.map(x => kmh(x.d.wind_speed_of_gust ?? x.d.wind_speed)) } };
}
export function metNow(j, now = Date.now()) {
  const ts = (j && j.properties && j.properties.timeseries) || [];
  let best = null, d = Infinity;
  for (const x of ts) { const dt = Math.abs(Date.parse(x.time) - now), T = x.data && x.data.instant && x.data.instant.details && x.data.instant.details.air_temperature; if (dt < d && typeof T === 'number') { d = dt; best = T; } }
  return d <= 3 * 3600e3 ? best : null;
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

// ---------- Freischaltcodes, gebunden an einen Geräteschlüssel ----------
// Die App erzeugt beim ersten Start ein Schlüsselpaar (ECDSA P-256). Der private Teil verlässt das Gerät nie.
// Beim Freischalten schickt die App Code und öffentlichen Schlüssel, unterschrieben mit dem privaten.
// Der Worker bindet den Code an diesen Schlüssel; danach gilt er auf keinem anderen Gerät.
//
// Einrichtung (siehe proxy/README.md, „Freischaltcodes“):
//   LICENSES           KV-Namespace (Bindung in wrangler.toml)
//   ADMIN_TOKEN        Secret für die Verwaltung (admin.html), nur du kennst es
//   LICENSE_REQUIRED   "1" = App zeigt die Einstiegsseite mit Codeeingabe; sonst bleibt alles frei
//   STRIPE_WEBHOOK_SECRET  Secret des Stripe-Webhooks (whsec_…): nach jeder Zahlung entsteht ein Code
//   RESEND_KEY, MAIL_FROM  Versand der E-Mails über Resend (RESEND_KEY kommt als GitHub-Secret über die Bereitstellung;
//                          MAIL_FROM Standard "Tonttu Cycling <hello@tonttu.cc>", Domain muss bei Resend bestätigt sein)
//   APP_URL                Adresse der App für den Link in der E-Mail (optional)
//   WELCOME                "off" = keine Willkommens-Mail mit Anleitung nach der ersten Freischaltung
//   GUIDE_URL              Anleitung als PDF für den Anhang (Standard: APP_URL + anleitung/Tonttu-Cycling-Anleitung-DE-EN.pdf)
//   REPLY_TO               Antwortadresse für die E-Mails (Standard siehe replyTo, "off" = keine)
//   NOTIFY_TO              Hinweis-Mail bei jeder neuen Anmeldung mit einem Code an diese Adresse (Standard siehe notifyTo, "off" = keine)
//
// Wege:
//   POST /v1/license/activate { code, email, name, lang, pub, ts, sig } -> { ok, code, dev } | { ok:false, reason } (E-Mail, Name und Sprache landen beim Code)
//   POST /v1/license/check    { code, ts, sig }      -> { ok } | { ok:false, reason }
//   POST /v1/license/claim    { pub, ts, sig }       -> { ok, code } wenn für dieses Gerät bezahlt wurde (Stripe client_reference_id)
//   POST /v1/license/mail     { code, email, name, lang } -> { ok } E-Mail, Name und Sprache zum Code ablegen (Testphase, ohne Bindung)
//   POST /v1/license/resend   { email }              -> { ok } schickt die Codes zu dieser Adresse nochmal (höchstens alle 10 Minuten)
//   POST /v1/stripe/webhook                          -> Stripe-Ereignisse: Zahlung -> Code + E-Mail, Erstattung/Rückbuchung -> Code sperren
//   Verwaltung, mit Kopfzeile Authorization: Bearer <ADMIN_TOKEN>:
//   GET  /v1/admin/codes                    -> { codes: [{ code, s, note, email, name, made, bound, moves }] }
//   POST /v1/admin/welcome { email, name, lang } -> { ok } Willkommens-Mail als Test schicken (lang 'de'/'en', leer = beide)
//   POST /v1/admin/codes { n, note, email, name, days } -> { codes: ["ABCD-EFGH-JKLM", …], mailed } (mit email: Codes gehen per E-Mail raus, mit name: „Hallo Name,“)
//   POST /v1/admin/import { codes, note, days }   -> { added, skipped } vorhandene Codes übernehmen (z. B. die Testcodes)
//   days > 0 = Testcode: läuft so viele Tage ab der ersten Freischaltung (exp), danach reason 'expired'.
//   Je Gerät nur ein Testcode: ein weiterer Testcode auf demselben Gerät -> reason 'trial-used'.
//   Freigeben setzt die Laufzeit nicht zurück.
//   POST /v1/admin/move-mail { send, test } -> Umzugsmail (app.tonttu.cc + Umzugscode) an alle Tester mit E-Mail und gültigem Code.
//                                     ohne send: nur { count, to: [{ email, name, lang }] }; test = eine Adresse für eine Probe;
//                                     send: true schickt jeder Adresse höchstens einmal (Merker mm:<E-Mail>) -> { sent, skipped, failed }
//   POST /v1/admin/release { code }         -> Code wieder frei für ein neues Gerät (Gerätewechsel)
//   POST /v1/admin/revoke { code }          -> Code gesperrt (z. B. nach Erstattung)
//   Umzug auf eine neue Adresse oder ein neues Gerät (Umzugscode, 7 Tage gültig, einmal einlösbar):
//   POST /v1/license/move/start { data, code?, ts?, sig? } -> { ok, move: "ABCD-EFGH" }  data = Einstellungen und Strecken als Text;
//                                     mit gebundenem Code unterschreibt das alte Gerät „move“, dann zieht die Freischaltung mit um
//   POST /v1/license/move/claim { move, pub, ts, sig } -> { ok, data, license: { code, dev, exp } | null } | { ok:false, reason }
//                                     sig = Unterschrift des neuen Geräts über „moveclaim“ und den Umzugscode

const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // ohne 0/O und 1/I, damit niemand sich vertippt
const MAX_SKEW = 10 * 60 * 1000, DAY = 864e5;
const cleanDays = d => Math.min(365, Math.max(0, parseInt(d, 10) || 0));
const expired = rec => !!rec.exp && Date.now() > rec.exp;
const enc = s => new TextEncoder().encode(s);
const unb64u = s => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

export const licenseOn = env => !!env.LICENSES && String(env.LICENSE_REQUIRED || '') === '1';
export const normCode = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const fmtCode = s => normCode(s).replace(/(.{4})(?=.)/g, '$1-');
export function newCode() {
  const r = crypto.getRandomValues(new Uint8Array(12));
  return fmtCode([...r].map(x => ABC[x & 31]).join(''));
}
// Text, den die App unterschreibt; derselbe Aufbau auf beiden Seiten
export const signText = (kind, code, ts) => `tonttu:${kind}:${normCode(code)}:${ts}`;

// Geräte-ID = Prüfsumme des öffentlichen Schlüssels
export async function devId(jwk) {
  const raw = new Uint8Array([...unb64u(jwk.x), ...unb64u(jwk.y)]);
  return b64u(await crypto.subtle.digest('SHA-256', raw)).slice(0, 22);
}
function cleanJwk(j) {
  if (!j || j.kty !== 'EC' || j.crv !== 'P-256' || typeof j.x !== 'string' || typeof j.y !== 'string' || j.d) throw bad('Geräteschlüssel ungültig');
  return { kty: 'EC', crv: 'P-256', x: j.x, y: j.y };
}
async function verify(jwk, text, sig) {
  try {
    const k = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, k, unb64u(sig), enc(text));
  } catch (e) { return false; }
}
const fresh = ts => Number.isFinite(+ts) && Math.abs(Date.now() - +ts) <= MAX_SKEW;

const kvKey = code => 'c:' + normCode(code);
async function load(env, code) { const v = await env.LICENSES.get(kvKey(code)); return v ? JSON.parse(v) : null; }
async function store(env, rec) {
  // Metadaten fürs Auflisten, ohne jeden Eintrag einzeln zu lesen
  await env.LICENSES.put(kvKey(rec.code), JSON.stringify(rec), { metadata: { s: rec.s, note: rec.note || '', email: rec.email || '', name: rec.name || '', made: rec.made, bound: rec.bound || 0, moves: rec.moves || 0, src: rec.src || '', days: rec.days || 0, exp: rec.exp || 0, lang: rec.lang || '' } });
}

async function activate(b, env, ctx) {
  const code = normCode(b.code);
  if (code.length !== 12) return { ok: false, reason: 'unknown' };
  const pub = cleanJwk(b.pub);
  if (!fresh(b.ts)) return { ok: false, reason: 'clock' };
  if (!(await verify(pub, signText('activate', code, b.ts), b.sig))) return { ok: false, reason: 'signature' };
  const rec = await load(env, code);
  if (!rec) return { ok: false, reason: 'unknown' };
  if (rec.s === 'off') return { ok: false, reason: 'revoked' };
  if (expired(rec)) return { ok: false, reason: 'expired' };
  const dev = await devId(pub);
  if (rec.s === 'bound' && rec.dev !== dev) return { ok: false, reason: 'other-device' };
  if (rec.s === 'bound') { await setMail(env, rec, b.email, true, b.name, b.lang); await welcome(env, rec, ctx); return { ok: true, code: fmtCode(code), dev, exp: rec.exp || 0 }; } // E-Mail nachtragen
  // Ein Testcode je Gerät: ein zweiter Testcode auf demselben Gerät (anderer Code) wird abgelehnt
  const dk = 'dt:' + dev;
  if (rec.days > 0) { const had = await env.LICENSES.get(dk); if (had && had !== normCode(code)) return { ok: false, reason: 'trial-used' }; }
  Object.assign(rec, { s: 'bound', dev, pub, bound: Date.now() });
  if (rec.days > 0) await env.LICENSES.put(dk, normCode(code));
  if (rec.days > 0 && !rec.exp) rec.exp = rec.bound + rec.days * DAY; // Testzeit läuft ab der ersten Freischaltung
  await setMail(env, rec, b.email, false, b.name, b.lang);
  await store(env, rec);
  await welcome(env, rec, ctx);
  await notifyNew(env, rec, ctx);
  return { ok: true, code: fmtCode(code), dev, exp: rec.exp || 0 };
}

async function check(b, env) {
  const code = normCode(b.code), rec = code.length === 12 ? await load(env, code) : null;
  if (!rec) return { ok: false, reason: 'unknown' };
  if (rec.s === 'off') return { ok: false, reason: 'revoked' };
  if (rec.s !== 'bound') return { ok: false, reason: 'released' };
  if (!fresh(b.ts)) return { ok: false, reason: 'clock' };
  if (!(await verify(rec.pub, signText('check', code, b.ts), b.sig))) return { ok: false, reason: 'other-device' };
  if (expired(rec)) return { ok: false, reason: 'expired' };
  return { ok: true, exp: rec.exp || 0 };
}

function same(a, b) { // Vergleich in fester Zeit
  a = enc(String(a)); b = enc(String(b)); let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a[i] || 0) ^ (b[i] || 0);
  return d === 0;
}

async function admin(req, path, env) {
  const auth = req.headers.get('Authorization') || '';
  if (!env.ADMIN_TOKEN || !same(auth, 'Bearer ' + env.ADMIN_TOKEN)) throw bad('Admin-Schlüssel falsch', 401);
  if (path === '/v1/admin/codes' && req.method === 'GET') {
    const codes = []; let cursor;
    do { const r = await env.LICENSES.list({ prefix: 'c:', cursor }); r.keys.forEach(k => codes.push({ code: fmtCode(k.name.slice(2)), ...(k.metadata || {}) })); cursor = r.list_complete ? null : r.cursor; } while (cursor);
    codes.sort((a, b) => (b.made || 0) - (a.made || 0));
    return { codes };
  }
  const b = await req.json().catch(() => ({}));
  if (path === '/v1/admin/codes' && req.method === 'POST') {
    const n = Math.min(100, Math.max(1, parseInt(b.n, 10) || 1)), note = String(b.note || '').slice(0, 120), email = mailOk(b.email) ? normMail(b.email) : '', name = cleanName(b.name), days = cleanDays(b.days), codes = [];
    for (let i = 0; i < n; i++) codes.push((await mkCode(env, { note, email, ...(name ? { name } : {}), src: 'admin', ...(days ? { days } : {}) })).code);
    const mailed = email ? await sendCodes(env, email, codes, name) : false;
    return { codes, mailed };
  }
  if (path === '/v1/admin/import' && req.method === 'POST') {
    const note = String(b.note || '').slice(0, 120), days = cleanDays(b.days), list = Array.isArray(b.codes) ? b.codes.slice(0, 500) : [];
    const added = [], skipped = [];
    for (const raw of list) { const c = normCode(raw);
      if (c.length !== 12 || [...c].some(x => !ABC.includes(x)) || await load(env, c)) { skipped.push(String(raw).slice(0, 20)); continue; }
      await store(env, { code: fmtCode(c), s: 'new', note, made: Date.now(), moves: 0, src: 'import', ...(days ? { days } : {}) }); added.push(fmtCode(c)); }
    return { added, skipped };
  }
  if (path === '/v1/admin/welcome' && req.method === 'POST') { // Testversand der Willkommens-Mail, ohne die Adresse als „bekommen“ zu markieren
    if (!mailOk(b.email)) throw bad('E-Mail fehlt');
    if (!env.RESEND_KEY) throw bad('RESEND_KEY fehlt (GitHub-Secret RESEND_KEY anlegen, dann „Worker bereitstellen“ laufen lassen)', 501);
    return { ok: await sendWelcome(env, normMail(b.email), cleanName(b.name), b.lang) };
  }
  if (path === '/v1/admin/move-mail' && req.method === 'POST') return moveMail(b, env);
  const rec = await load(env, b.code);
  if (!rec) throw bad('Code unbekannt', 404);
  if (path === '/v1/admin/release' && req.method === 'POST') { Object.assign(rec, { s: 'new', dev: null, pub: null, bound: 0, moves: (rec.moves || 0) + (rec.dev ? 1 : 0) }); await store(env, rec); return { ok: true, code: rec.code, s: rec.s }; }
  if (path === '/v1/admin/revoke' && req.method === 'POST') { rec.s = 'off'; await store(env, rec); return { ok: true, code: rec.code, s: rec.s }; }
  throw bad('not found', 404);
}

// Antwort für /v1/license/* und /v1/admin/*, sonst null
export async function license(req, path, env, ctx) {
  if (!path.startsWith('/v1/license/') && !path.startsWith('/v1/admin/') && path !== '/v1/stripe/webhook') return null;
  if (!env.LICENSES) throw bad('Freischaltcodes nicht eingerichtet', 501);
  if (path === '/v1/stripe/webhook' && req.method === 'POST') return stripeHook(req, env);
  if (path.startsWith('/v1/admin/')) return admin(req, path, env);
  if (req.method !== 'POST') throw bad('not found', 404);
  if (+(req.headers.get('Content-Length') || 0) > MOVE_MAX + 4096) throw bad('zu groß', 413);
  const b = await req.json().catch(() => { throw bad('JSON erwartet'); });
  if (path === '/v1/license/activate') return activate(b, env, ctx);
  if (path === '/v1/license/check') return check(b, env);
  if (path === '/v1/license/claim') return claim(b, env);
  if (path === '/v1/license/resend') return resend(b, env);
  if (path === '/v1/license/trial') return trial(b, env);
  if (path === '/v1/license/move/start') return moveStart(b, env, req);
  if (path === '/v1/license/move/claim') return moveClaim(b, env, req);
  if (path === '/v1/license/mail') { // Testphase ohne Gerätebindung: E-Mail zum Code ablegen
    const rec = normCode(b.code).length === 12 ? await load(env, b.code) : null;
    if (!rec || rec.s === 'off' || !mailOk(b.email)) return { ok: false };
    await setMail(env, rec, b.email, true, b.name, b.lang); await welcome(env, rec, ctx); await notifyNew(env, rec, ctx); return { ok: true };
  }
  throw bad('not found', 404);
}

// ---------- Kauf über Stripe, E-Mail ----------
const normMail = e => String(e || '').trim().toLowerCase();
const mailOk = e => /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i.test(String(e || '').trim());
async function mkCode(env, extra) {
  let code; do code = newCode(); while (await load(env, code));
  const rec = { code, s: 'new', made: Date.now(), moves: 0, ...extra };
  await store(env, rec);
  if (rec.email) await addMail(env, rec.email, code);
  if (rec.devWant) await env.LICENSES.put('d:' + rec.devWant, code, { expirationTtl: 30 * 86400 });
  return rec;
}
// Name, mit dem wir die Person ansprechen („Wie sollen wir dich nennen?“ in der App, sonst aus Stripe)
export const cleanName = s => String(s || '').replace(/[<>"\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
// Letzte angegebene E-Mail und letzter Name gelten (wer den Code gerade hat); alle Adressen bleiben für „Codes nochmal schicken“ verknüpft
// Sprache der App ('de' oder 'en'), aus der die Freischaltung kommt: Willkommens-Mail nur in dieser Sprache
const cleanLang = l => (l === 'de' || l === 'en' ? l : '');
async function setMail(env, rec, email, save, name, lang) {
  const n = cleanName(name), m = mailOk(email) ? normMail(email) : '', l = cleanLang(lang);
  const newMail = m && m !== rec.email, newName = n && n !== rec.name, newLang = l && l !== rec.lang;
  if (!newMail && !newName && !newLang) return;
  if (newName) rec.name = n;
  if (newLang) rec.lang = l;
  if (newMail) { rec.email = m; await addMail(env, m, rec.code); }
  if (save) await store(env, rec);
}
async function addMail(env, email, code) { const k = 'e:' + email, l = JSON.parse((await env.LICENSES.get(k)) || '[]'); if (!l.includes(code)) { l.push(code); await env.LICENSES.put(k, JSON.stringify(l.slice(-20))); } }
export function codesText(codes, name, app) {
  const one = codes.length === 1, n = cleanName(name), list = codes.map(c => `    ${c}`).join('\n');
  return `Hallo${n ? ' ' + n : ''},

danke für deinen Kauf von Tonttu Cycling. ${one ? 'Dein Freischaltcode' : 'Deine Freischaltcodes'}:

${list}

So geht es weiter:
1. Öffne ${app} auf deinem Handy und installiere Tonttu, wie auf der Seite beschrieben
   (iPhone: Safari › Teilen › Zum Home-Bildschirm, Android: Chrome › ⋮ › App installieren).
2. Öffne Tonttu über das neue Symbol und gib den Code ein.

Ein Code gilt für ein Gerät. Bekommst du ein neues Handy, antworte einfach auf diese E-Mail.

Gute Fahrt!
Tonttu Cycling`;
}
// Umzugsmail an die Tester: neue Adresse und Umzugscode
export function moveMailText(name, lang, app) {
  const n = cleanName(name), en = lang === 'en';
  if (en) return `Hi${n ? ' ' + n : ''},

Tonttu has a new home: ${app}

The old address (christianmuck78.github.io/tonttu-cycling) will keep working for a while and now shows a moving notice. Take your activation, settings and routes along in one step:

1. Open your current Tonttu and tap “Move” at the bottom (or ⚙ › More › Move › “Create move code”). You get a code like ABCD-EFGH.
   Don’t see the notice? Close Tonttu completely once and open it again.
2. Open ${app} on your phone and install it
   (iPhone: Safari › Share › Add to Home Screen, Android: Chrome › ⋮ › Install app).
3. Open the new Tonttu, tap “I have a move code” and enter the code.
4. Once everything works, you can delete the old Tonttu icon.

The move code is valid for 7 days and only once. If anything gets stuck, just reply to this email.

Enjoy the ride!
Tonttu Cycling`;
  return `Hallo${n ? ' ' + n : ''},

Tonttu hat eine neue Adresse: ${app}

Die alte Adresse (christianmuck78.github.io/tonttu-cycling) läuft noch eine Weile weiter und zeigt ab jetzt einen Umzugshinweis. Deine Freischaltung, Einstellungen und Strecken nimmst du in einem Schritt mit:

1. Öffne dein bisheriges Tonttu und tippe unten auf „Umziehen“ (oder ⚙ › Weiteres › Umzug › „Umzugscode erstellen“). Du bekommst einen Code wie ABCD-EFGH.
   Siehst du den Hinweis nicht? Schließ Tonttu einmal ganz und öffne es neu.
2. Öffne ${app} auf deinem Handy und installiere die App
   (iPhone: Safari › Teilen › Zum Home-Bildschirm, Android: Chrome › ⋮ › App installieren).
3. Öffne das neue Tonttu, tippe auf „Ich habe einen Umzugscode“ und gib den Code ein.
4. Klappt alles, kannst du das alte Tonttu-Symbol löschen.

Der Umzugscode gilt 7 Tage und nur einmal. Wenn etwas hakt, antworte einfach auf diese E-Mail.

Gute Fahrt!
Tonttu Cycling`;
}
// Empfänger: je E-Mail-Adresse einmal, nur mit gültigem Code (nicht gesperrt, nicht abgelaufen); Name und Sprache vom neuesten Code
export async function moveMailList(env) {
  const by = new Map(); let cursor;
  do { const r = await env.LICENSES.list({ prefix: 'c:', cursor });
    for (const k of r.keys) { const m = k.metadata || {};
      if (!mailOk(m.email) || m.s === 'off' || (m.exp && Date.now() > m.exp)) continue;
      const e = normMail(m.email), o = by.get(e);
      if (!o || (m.made || 0) > o.made) by.set(e, { email: e, name: m.name || (o && o.name) || '', lang: m.lang || (o && o.lang) || '', made: m.made || 0 }); }
    cursor = r.list_complete ? null : r.cursor; } while (cursor);
  return [...by.values()].sort((a, b) => a.email.localeCompare(b.email)).map(({ email, name, lang }) => ({ email, name, lang }));
}
const moveMailOne = (env, x) => { const text = moveMailText(x.name, x.lang, env.APP_URL || 'https://app.tonttu.cc/');
  return { from: mailFrom(env), to: [x.email], ...replyTo(env), subject: x.lang === 'en' ? 'Tonttu has moved: app.tonttu.cc' : 'Tonttu ist umgezogen: app.tonttu.cc', text,
    html: `<div style="font:16px/1.5 system-ui,sans-serif;max-width:560px">${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/(https:\/\/app\.tonttu\.cc\/?)/g, '<a href="$1">$1</a>').replace(/\n/g, '<br>')}</div>` }; };
async function moveMail(b, env) {
  const list = await moveMailList(env);
  if (!b.send) return { count: list.length, to: list };
  if (!env.RESEND_KEY) throw bad('RESEND_KEY fehlt', 501);
  if (b.test) { // Probe an eine Adresse, ohne Merker
    if (!mailOk(b.test)) throw bad('Test-Adresse ungültig');
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + env.RESEND_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(moveMailOne(env, { email: normMail(b.test), name: cleanName(b.name), lang: cleanLang(b.lang) })) });
    return { sent: r.ok ? 1 : 0, skipped: 0, failed: r.ok ? 0 : 1 };
  }
  const todo = [], skipped = [];
  for (const x of list) (await env.LICENSES.get('mm:' + x.email) ? skipped : todo).push(x);
  let sent = 0, failed = 0;
  for (let i = 0; i < todo.length; i += 100) { // Resend-Sammelversand: bis 100 Mails je Anfrage
    const part = todo.slice(i, i + 100);
    const r = await fetch('https://api.resend.com/emails/batch', { method: 'POST', headers: { Authorization: 'Bearer ' + env.RESEND_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(part.map(x => moveMailOne(env, x))) });
    if (!r.ok) { failed += part.length; continue; }
    for (const x of part) await env.LICENSES.put('mm:' + x.email, String(Date.now()));
    sent += part.length;
  }
  return { sent, skipped: skipped.length, failed };
}

// Testcode von der Landingpage
export function trialText(code, name, app) {
  const n = cleanName(name);
  return `Hallo${n ? ' ' + n : ''},

wir freuen uns, dass du mit Tonttu Probe fahren willst! Dein Testcode:

    ${code}

Er gilt 14 Tage ab der Freischaltung, mit allen Funktionen.

So geht es los:
1. Öffne ${app} auf deinem Handy und installiere Tonttu
   (iPhone: Safari › Teilen › Zum Home-Bildschirm, Android: Chrome › ⋮ › App installieren).
2. Öffne Tonttu über das neue Symbol und gib den Code ein.

Wir wünschen dir viel Spaß beim Ausprobieren und hoffen, dass Tonttu dich überzeugt. Wenn ja, empfiehl uns gerne weiter und erzähl deinen Freunden von uns.

Gute Fahrt!
Tonttu Cycling`;
}
async function sendCodes(env, to, codes, name, isTrial) {
  if (!env.RESEND_KEY || !codes.length) return false;
  const one = codes.length === 1, app = env.APP_URL || 'https://app.tonttu.cc/';
  const text = isTrial ? trialText(codes[0], name, app) : codesText(codes, name, app);
  const esc = t => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const html = `<div style="font:16px/1.5 system-ui,sans-serif;max-width:520px">${esc(text).replace(/^ {4}(.+)$/gm, '<div style="font:700 22px ui-monospace,Menlo,monospace;letter-spacing:.06em;margin:6px 0">$1</div>').replace(/\n/g, '<br>')}</div>`;
  const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + env.RESEND_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: mailFrom(env), to: [to], ...replyTo(env), subject: isTrial ? 'Dein Testcode für Tonttu Cycling' : one ? 'Dein Freischaltcode für Tonttu Cycling' : 'Deine Freischaltcodes für Tonttu Cycling', text, html }) });
  return r.ok;
}
// Standardwerte hier im Code, weil die automatische Bereitstellung nur den Code hochlädt; im Dashboard überschreibbar
const mailFrom = env => env.MAIL_FROM || 'Tonttu Cycling <hello@tonttu.cc>';
const replyTo = env => { const r = env.REPLY_TO === undefined ? 'christianmuck@gmail.com' : String(env.REPLY_TO).trim(); return mailOk(r) ? { reply_to: r } : {}; };

// ---------- Willkommens-Mail mit Anleitung ----------
// Geht einmal pro E-Mail-Adresse raus, sobald ein Code zum ersten Mal mit dieser Adresse freigeschaltet
// (oder in der Testphase gemeldet) wird. Die Anleitung hängt als PDF an; Resend holt sie selbst von GUIDE_URL.
// Immer derselbe lockere Text, mit dem Namen aus „Wie darf ich dich nennen?“ in der Anrede („Hi Ben,“).
// Sprache wie in der App (lang 'de' oder 'en'); ohne bekannte Sprache (ältere App) beide Teile.
const GUIDE_FILE = 'Tonttu-Cycling-Anleitung-DE-EN.pdf';
const guideUrl = env => env.GUIDE_URL || (env.APP_URL || 'https://app.tonttu.cc/').replace(/\/?$/, '/') + 'anleitung/' + GUIDE_FILE;
export function welcomeText(name, guide, lang) {
  const n = cleanName(name), sp = n ? ' ' + n : '', l = cleanLang(lang);
  const de = `Hi${sp},

schön, dass du dabei bist! Im Anhang findest du unsere Anleitung als PDF. Darin steht, wie du Tonttu einrichtest, was du in den Einstellungen alles anpassen kannst und wie dir Overview, Burn it! und Refill im Rennen helfen.${l ? '' : ' Deutsch zuerst, Englisch ab Seite 13.'}

Unser Tipp: Spiel dein nächstes Rennen vorher einmal im Testmodus durch (⚙ › Testmodus) und tipp danach auf „Rennverlauf löschen“.

Fragen oder Ideen? Antworte einfach auf diese Mail.

Gute Beine und viel Spaß!
Dein Tonttu-Cycling-Team

Die Anleitung gibt es auch hier: ${guide}`;
  const en = `Hi${sp},

great to have you on board! Attached is our guide as a PDF: how to set up Tonttu, what you can adjust in the settings and how Overview, Burn it! and Refill help you during a race. The English part starts on page 13.

Our tip: rehearse your next race once in test mode (⚙ › ${l ? 'Test mode' : 'Testmodus'}), then tap ${l ? '“Clear race history”' : '„Rennverlauf löschen“ (clear race history)'}.

Questions or ideas? Just reply to this email.

Strong legs and have fun!
Your Tonttu Cycling team

The guide is also available here: ${guide}`;
  if (l === 'de') return { subject: `Willkommen bei Tonttu Cycling${n ? ', ' + n : ''}! 🚴`, text: de };
  if (l === 'en') return { subject: `Welcome to Tonttu Cycling${n ? ', ' + n : ''}! 🚴`, text: en };
  return { subject: `Willkommen bei Tonttu Cycling${n ? ', ' + n : ''}! 🚴 / Welcome!`, text: de + '\n\n---\n\n' + en };
}
async function sendWelcome(env, to, name, lang) {
  const guide = guideUrl(env), { subject, text } = welcomeText(name, guide, lang);
  const esc = t => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const html = `<div style="font:16px/1.5 system-ui,sans-serif;max-width:560px">${esc(text).replace(/^---$/m, '<hr style="border:0;border-top:1px solid #ccc;margin:24px 0">').replace(/(https:\/\/\S+)/g, '<a href="$1">$1</a>').replace(/\n/g, '<br>')}</div>`;
  const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + env.RESEND_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: mailFrom(env), to: [to], ...replyTo(env), subject, text, html, attachments: [{ filename: GUIDE_FILE, path: guide }] }) });
  return r.ok;
}
// Hinweis an den Betreiber: einmal pro Code, sobald er zum ersten Mal genutzt wird (Freischaltung oder Testphase)
export function notifyText(rec) {
  const art = rec.days ? `Testcode, ${rec.days} Tage` + (rec.exp ? ` (bis ${new Date(rec.exp).toISOString().slice(0, 10)})` : '') : 'Vollversion';
  return `Neue Anmeldung bei Tonttu Cycling

Name:   ${rec.name || '–'}
E-Mail: ${rec.email || '–'}
Code:   ${rec.code}
Art:    ${art}${rec.lang ? `\nSprache: ${rec.lang === 'en' ? 'Englisch' : 'Deutsch'}` : ''}${rec.note ? `\nNotiz:  ${rec.note}` : ''}
Zeit:   ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}
// Standardadresse steht hier, weil die automatische Bereitstellung nur den Code hochlädt (wrangler.toml wird dort nicht genutzt).
// Im Dashboard NOTIFY_TO setzen, um sie zu ändern, oder auf "off" zum Abschalten.
const notifyTo = env => env.NOTIFY_TO === undefined ? 'christianmuck@gmail.com' : String(env.NOTIFY_TO).trim();
async function notifyNew(env, rec, ctx) {
  const to = notifyTo(env); if (!mailOk(to) || !env.RESEND_KEY) return;
  const k = 'n:' + normCode(rec.code);
  const job = (async () => {
    if (await env.LICENSES.get(k)) return;
    await env.LICENSES.put(k, String(Date.now())); // vor dem Versand markieren: lieber ein Hinweis zu wenig als doppelt
    await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + env.RESEND_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: mailFrom(env), to: [to], ...(mailOk(rec.email) ? { reply_to: rec.email } : {}), subject: `Neue Anmeldung: ${rec.name || rec.email || rec.code}`, text: notifyText(rec) }) });
  })().catch(() => {});
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(job); else await job;
}
// Nach der Antwort an die App verschicken (ctx.waitUntil), damit die Freischaltung nicht wartet; Fehler stören die Freischaltung nie
async function welcome(env, rec, ctx) {
  if (!rec.email || String(env.WELCOME || '') === 'off' || !env.RESEND_KEY) return;
  const k = 'w:' + rec.email;
  const job = (async () => {
    if (await env.LICENSES.get(k)) return; // schon bekommen (auch mit einem anderen Code oder nach Gerätewechsel)
    if (await sendWelcome(env, rec.email, rec.name, rec.lang)) await env.LICENSES.put(k, String(Date.now()));
  })().catch(() => {});
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(job); else await job;
}

// ---------- Umzug ----------
// Das alte Gerät legt Einstellungen und Strecken unter einem kurzen Code ab, das neue holt sie damit einmal ab.
// War der Code an das alte Gerät gebunden und hat es den Umzug unterschrieben, bindet das Abholen ihn an das neue Gerät.
export const MOVE_MAX = 20 * 1024 * 1024, MOVE_TTL = 7 * 86400;
const moveKey = m => 'm:' + normCode(m);
async function limited(env, req, what, max) { // grobe Bremse je Adresse und Stunde gegen Durchprobieren
  const ip = req.headers.get('CF-Connecting-IP') || 'x', k = `l:${what}:${ip}:${new Date().toISOString().slice(0, 13)}`;
  const n = (parseInt(await env.LICENSES.get(k), 10) || 0) + 1;
  await env.LICENSES.put(k, String(n), { expirationTtl: 7200 });
  return n > max;
}
async function moveStart(b, env, req) {
  if (typeof b.data !== 'string' || !b.data || b.data.length > MOVE_MAX) return { ok: false, reason: 'data' };
  if (await limited(env, req, 'ms', 20)) return { ok: false, reason: 'limit' };
  let lic = null;
  const code = normCode(b.code), rec = code.length === 12 ? await load(env, code) : null;
  if (rec && rec.s === 'bound') { // gebunden: nur mit Unterschrift des alten Geräts
    if (!fresh(b.ts)) return { ok: false, reason: 'clock' };
    if (!(await verify(rec.pub, signText('move', code, b.ts), b.sig))) return { ok: false, reason: 'other-device' };
    lic = code;
  }
  // Kein Vorab-Lesen, ob es den Code schon gibt: KV merkt sich „nicht da“ bis zu einer Minute am Standort,
  // dann fände das Einlösen kurz danach den Code nicht. Bei 32^8 Möglichkeiten und 7 Tagen Laufzeit ist eine Dopplung ausgeschlossen.
  const move = newCode().slice(0, 9);
  await env.LICENSES.put(moveKey(move), JSON.stringify({ data: b.data, lic, at: Date.now() }), { expirationTtl: MOVE_TTL });
  return { ok: true, move };
}
async function moveClaim(b, env, req) {
  const m = normCode(b.move);
  if (m.length !== 8) return { ok: false, reason: 'unknown' };
  if (await limited(env, req, 'mc', 30)) return { ok: false, reason: 'limit' };
  const pub = cleanJwk(b.pub);
  if (!fresh(b.ts)) return { ok: false, reason: 'clock' };
  if (!(await verify(pub, signText('moveclaim', m, b.ts), b.sig))) return { ok: false, reason: 'signature' };
  const raw = await env.LICENSES.get(moveKey(m));
  if (!raw) return { ok: false, reason: 'unknown' };
  const box = JSON.parse(raw);
  let license = null;
  if (box.lic) {
    const rec = await load(env, box.lic);
    if (rec && rec.s !== 'off') {
      const dev = await devId(pub);
      if (rec.dev !== dev) Object.assign(rec, { s: 'bound', dev, pub, bound: Date.now(), moves: (rec.moves || 0) + 1 });
      await store(env, rec);
      license = { code: fmtCode(rec.code), dev, exp: rec.exp || 0 };
    }
  }
  await env.LICENSES.delete(moveKey(m));
  return { ok: true, data: box.data, license };
}

// App fragt nach dem Bezahlen: gibt es einen Code für dieses Gerät? Dann gleich binden.
async function claim(b, env) {
  const pub = cleanJwk(b.pub);
  if (!fresh(b.ts)) return { ok: false, reason: 'clock' };
  if (!(await verify(pub, signText('claim', '', b.ts), b.sig))) return { ok: false, reason: 'signature' };
  const dev = await devId(pub), code = await env.LICENSES.get('d:' + dev);
  if (!code) return { ok: false, reason: 'none' };
  const rec = await load(env, code);
  if (!rec || rec.s === 'off') return { ok: false, reason: 'none' };
  if (rec.s === 'bound') return rec.dev === dev ? { ok: true, code: fmtCode(code), dev } : { ok: false, reason: 'none' };
  Object.assign(rec, { s: 'bound', dev, pub, bound: Date.now() });
  await store(env, rec);
  return { ok: true, code: fmtCode(code), dev };
}

// Testcode von der Landingpage: je E-Mail-Adresse ein 14-Tage-Code, am Tag höchstens TRIAL_PER_DAY (Standard 50) neue.
// Wer schon einen hat, bekommt denselben Code nochmal (höchstens alle 10 Minuten). Antwort verrät nicht, ob die Adresse bekannt ist.
//   POST /v1/license/trial { first, last, email, lang, web } -> { ok } | { ok:false, reason: 'email' | 'name' | 'used' | 'limit' | 'mail' }
async function trial(b, env) {
  if (b.web) return { ok: true }; // verstecktes Feld ausgefüllt: Bot
  if (!mailOk(b.email)) return { ok: false, reason: 'email' };
  const first = cleanName(b.first), last = cleanName(b.last), name = cleanName(first + ' ' + last);
  if (!first || !last) return { ok: false, reason: 'name' };
  if (!env.RESEND_KEY) throw bad('E-Mail-Versand nicht eingerichtet', 501);
  const email = normMail(b.email), tk = 't:' + email, lock = 'r:' + email;
  if (await env.LICENSES.get(lock)) return { ok: true };
  const had = await env.LICENSES.get(tk), old = had ? await load(env, had) : null;
  if (old && old.s !== 'off' && !expired(old)) {
    await env.LICENSES.put(lock, '1', { expirationTtl: 600 });
    return (await sendCodes(env, email, [fmtCode(old.code)], first, true)) ? { ok: true } : { ok: false, reason: 'mail' };
  }
  if (old) return { ok: false, reason: 'used' }; // Testzeit schon genutzt
  const day = 'q:' + new Date().toISOString().slice(0, 10), n = parseInt(await env.LICENSES.get(day), 10) || 0;
  if (n >= (parseInt(env.TRIAL_PER_DAY, 10) || 50)) return { ok: false, reason: 'limit' };
  await env.LICENSES.put(day, String(n + 1), { expirationTtl: 2 * 86400 });
  const rec = await mkCode(env, { email, name, days: 14, src: 'web', note: 'Testcode Website', ...(cleanLang(b.lang) ? { lang: cleanLang(b.lang) } : {}) });
  await env.LICENSES.put(tk, rec.code);
  await env.LICENSES.put(lock, '1', { expirationTtl: 600 });
  const sent = await sendCodes(env, email, [rec.code], first, true);
  return sent ? { ok: true } : { ok: false, reason: 'mail' };
}

async function resend(b, env) {
  if (!mailOk(b.email)) return { ok: false, reason: 'email' };
  const email = normMail(b.email), lock = 'r:' + email;
  if (await env.LICENSES.get(lock)) return { ok: true }; // gerade erst geschickt; gleiche Antwort, damit niemand Adressen abfragen kann
  const codes = JSON.parse((await env.LICENSES.get('e:' + email)) || '[]');
  await env.LICENSES.put(lock, '1', { expirationTtl: 600 });
  const live = []; let name = '';
  for (const c of codes) { const r = await load(env, c); if (r && r.s !== 'off') { live.push(fmtCode(c)); if (r.name) name = r.name; } }
  if (live.length) await sendCodes(env, email, live, name);
  return { ok: true };
}

// Stripe-Signatur: HMAC-SHA256 über "t.payload", Kopfzeile Stripe-Signature: t=…,v1=…
export async function stripeSigOk(payload, header, secret, now = Date.now()) {
  const parts = Object.fromEntries(String(header || '').split(',').map(x => x.split('=')).filter(x => x.length === 2 && x[0] !== 'v1'));
  const v1 = String(header || '').split(',').filter(x => x.startsWith('v1=')).map(x => x.slice(3));
  const t = +parts.t; if (!t || Math.abs(now / 1000 - t) > 300 || !v1.length) return false;
  const k = await crypto.subtle.importKey('raw', enc(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = [...new Uint8Array(await crypto.subtle.sign('HMAC', k, enc(`${t}.${payload}`)))].map(x => x.toString(16).padStart(2, '0')).join('');
  return v1.some(v => same(v, mac));
}
async function stripeHook(req, env) {
  if (!env.STRIPE_WEBHOOK_SECRET) throw bad('Stripe nicht eingerichtet', 501);
  const payload = await req.text();
  if (!(await stripeSigOk(payload, req.headers.get('Stripe-Signature'), env.STRIPE_WEBHOOK_SECRET))) throw bad('Signatur ungültig', 400);
  const ev = JSON.parse(payload), o = (ev.data && ev.data.object) || {};
  // Karte und PayPal: sofort bezahlt; SEPA-Lastschrift: erst mit async_payment_succeeded
  if ((ev.type === 'checkout.session.completed' && o.payment_status === 'paid') || ev.type === 'checkout.session.async_payment_succeeded') {
    const sk = 's:' + o.id; if (await env.LICENSES.get(sk)) return { ok: true, dup: true };
    const email = normMail((o.customer_details && o.customer_details.email) || o.customer_email || '');
    // Anrede: Vorname aus dem Stripe-Bezahlformular, bis die App den gewünschten Namen meldet
    const name = cleanName(String((o.customer_details && o.customer_details.name) || '').split(' ')[0]);
    const devWant = /^[A-Za-z0-9_-]{22}$/.test(o.client_reference_id || '') ? o.client_reference_id : '';
    const rec = await mkCode(env, { email, ...(name ? { name } : {}), devWant, note: 'Stripe ' + ((o.amount_total || 0) / 100).toFixed(2) + ' ' + String(o.currency || '').toUpperCase(), src: 'stripe', session: o.id, pi: o.payment_intent || '' });
    await env.LICENSES.put(sk, rec.code);
    if (o.payment_intent) await env.LICENSES.put('p:' + o.payment_intent, rec.code);
    const mailed = email ? await sendCodes(env, email, [fmtCode(rec.code)], name) : false;
    return { ok: true, mailed };
  }
  // Erstattung oder Rückbuchung: Code sperren
  if (ev.type === 'charge.refunded' || ev.type === 'charge.dispute.created') {
    const code = o.payment_intent && await env.LICENSES.get('p:' + o.payment_intent);
    const rec = code && await load(env, code);
    if (rec && (ev.type === 'charge.dispute.created' || o.refunded)) { rec.s = 'off'; await store(env, rec); }
    return { ok: true };
  }
  return { ok: true, ignored: ev.type };
}
