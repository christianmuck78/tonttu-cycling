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
//
// Wege:
//   GET  /v1/ping                       -> { ok, weather, places, map, hours, poi, mapsKey }
//   GET  /v1/poi/index.json             -> { v, built, tile, regions: [{ id, name, keys, bytes }], size: { Kachel: Bytes } }
//   GET  /v1/poi/t/<Kachel>.json?b=..   -> [[id, lat, lon, Kategorie, Name, Öffnungszeiten, Adresse], …]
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
      if (path === '/v1/ping') return json({ ok: true, weather: hasWK(env), places: !!env.GEOAPIFY_KEY, map: !!env.GOOGLE_MAPS_BROWSER_KEY, hours: !!env.GOOGLE_PLACES_KEY, poi: !!env.POI, mapsKey: env.GOOGLE_MAPS_BROWSER_KEY || '' });
      if (path === '/v1/hours') return json(await hours(url, env));
      if (path === '/v1/wind') return json(await wind(url, env, ctx), 200, { 'Cache-Control': 'private, max-age=600' });
      if (path === '/v1/temp') return json(await temp(url, env), 200, { 'Cache-Control': 'private, max-age=600' });
      if (path === '/v1/places' && req.method === 'POST') return json(await places(await req.json(), env));
      if (path === '/v1/geocode') return json(await geocode(url, env));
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
