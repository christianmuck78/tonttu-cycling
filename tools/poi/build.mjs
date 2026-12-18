// Orte-Kacheln für Tonttu Cycling aus OpenStreetMap (Geofabrik-Extrakte), gebaut von tools/poi/build.sh.
//
//   node build.mjs regions <geofabrik-index.json>            Regionen (Länder Europas, große als Teilregionen), je Zeile „id url“
//                                                            mit POI_SHARD=i/n nur jede n-te ab i (paralleler Bau, siehe Workflow)
//   node build.mjs ingest  <region> <orte.geojsonseq> <work>  Orte einer Region auf Kacheln verteilen (work/tiles/*.ndjson)
//   node build.mjs finish  <geofabrik-index.json> <work> <out> Kacheln zusammenführen: out/t/<Kachel>.json und out/index.json
//
// Ein Ort ist [id, lat, lon, Kategorie, Name, Öffnungszeiten, Adresse], genau wie die App ihn speichert (osmEl in js/core.js).
// Daten © OpenStreetMap-Mitwirkende, ODbL. Die Kacheln sind eine abgeleitete Datenbank und stehen ebenfalls unter ODbL.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { createRequire } from 'node:module';
const C = createRequire(import.meta.url)('../../js/core.js');

// Länder Europas aus dem Geofabrik-Index; Sammel-Extrakte (doppelt) und sehr große Nicht-EU-Teile lassen wir weg.
const SKIP = new Set((process.env.POI_SKIP || 'alps,britain-and-ireland,dach,russia').split(',').map(s => s.trim()).filter(Boolean));
const PARENT = process.env.POI_PARENT || 'europe';
const ONLY = (process.env.POI_ONLY || '').split(',').map(s => s.trim()).filter(Boolean);

// Große Länder als Teilregionen (Bundesländer usw.), damit die Pakete für offline klein bleiben
const SPLIT = new Set((process.env.POI_SPLIT || 'germany,france,italy,spain,poland,great-britain').split(',').map(s => s.trim()).filter(Boolean));
// Überseegebiete (z. B. Réunion unter Frankreich) gehören nicht dazu: Mitte der Region muss in Europa liegen
const inEurope = g => { if (!g) return true; let w = 180, e = -180, s = 90, n = -90;
  const walk = a => { if (typeof a[0] === 'number') { w = Math.min(w, a[0]); e = Math.max(e, a[0]); s = Math.min(s, a[1]); n = Math.max(n, a[1]); } else a.forEach(walk); };
  walk(g.coordinates); const x = (w + e) / 2, y = (s + n) / 2; return x > -32 && x < 46 && y > 33 && y < 72; };

const readIndex = f => JSON.parse(fs.readFileSync(f, 'utf8')).features;
function regionsOf(feats) {
  const top = feats.filter(f => f.properties.parent === PARENT && !SKIP.has(f.properties.id)), out = [];
  for (const f of top) {
    const kids = SPLIT.has(f.properties.id) ? feats.filter(k => k.properties.parent === f.properties.id && inEurope(k.geometry)) : [];
    if (kids.length) kids.forEach(k => out.push(Object.assign(k, { country: f.properties }))); else out.push(f);
  }
  return out.filter(f => !ONLY.length || ONLY.includes(f.properties.id) || (f.country && ONLY.includes(f.country.id)));
}
// Teil i von n (POI_SHARD=i/n): jede n-te Region, damit große und kleine sich auf die parallelen Läufe verteilen
export function shard(list, spec = process.env.POI_SHARD || '') {
  const m = /^(\d+)\/(\d+)$/.exec(spec); if (!m) return list;
  const i = +m[1], n = +m[2]; return list.filter((_, k) => k % n === i);
}
function deName(f) {
  const land = p => { const iso = (p['iso3166-1:alpha2'] || [])[0];
    try { if (iso) return new Intl.DisplayNames(['de'], { type: 'region' }).of(iso); } catch (e) { /* kein ICU */ }
    return p.name; };
  return f.country ? `${land(f.country)}: ${f.properties.name}` : land(f.properties);
}

// Mitte einer GeoJSON-Geometrie (Mitte des Umrisses, wie Overpass „out center“)
function center(g) {
  if (g.type === 'Point') return g.coordinates;
  let w = 180, e = -180, s = 90, n = -90;
  const walk = a => { if (typeof a[0] === 'number') { w = Math.min(w, a[0]); e = Math.max(e, a[0]); s = Math.min(s, a[1]); n = Math.max(n, a[1]); } else a.forEach(walk); };
  walk(g.coordinates);
  return [(w + e) / 2, (s + n) / 2];
}
// osmium-Feature -> Element in Overpass-Form ({type, id, lat, lon, tags}) oder null
export function featureObj(f) {
  const p = f.properties || {}, tags = {};
  for (const [k, v] of Object.entries(p)) if (k[0] !== '@') tags[k] = String(v);
  const type = String(p['@type'] || 'node'), id = p['@id'];
  if (id == null || !f.geometry) return null;
  const [lon, lat] = center(f.geometry);
  return { type, id, lat, lon, tags };
}
export function featureEl(f, places) { const o = featureObj(f); return o ? C.osmEl(o, places) : null; }

// Ortsnamen in einem Raster von 0,1°, damit jeder Laden nur die Orte in seiner Nähe prüft (nearTown sucht bis 5 km)
export function placeGrid(list) {
  const g = new Map(), k = (la, lo) => `${Math.floor(la * 10)}_${Math.floor(lo * 10)}`;
  list.forEach(p => { const key = k(p[1], p[2]); if (!g.has(key)) g.set(key, []); g.get(key).push(p); });
  return (la, lo) => { const y = Math.floor(la * 10), x = Math.floor(lo * 10), out = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const c = g.get(`${y + dy}_${x + dx}`); if (c) out.push(...c); }
    return out; };
}

async function ingest(region, file, work) {
  const dir = path.join(work, 'tiles'); fs.mkdirSync(dir, { recursive: true });
  const by = new Map(), objs = [], places = []; let n = 0;
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (let line of rl) {
    line = line.replace(/^\x1e/, '').trim(); if (!line) continue;
    const o = featureObj(JSON.parse(line)); if (!o) continue;
    const pl = o.type === 'node' && C.osmPlace(o.tags, o.lat, o.lon); if (pl) places.push(pl);
    if (C.osmCat(o.tags) >= 0) objs.push(o);
  }
  // Läden ohne Adresse bekommen den nächsten Ortsnamen (wie bei Overpass), damit der Google-Maps-Link im richtigen Ort sucht
  const near = placeGrid(places);
  for (const o of objs) {
    const el = C.osmEl(o, near(o.lat, o.lon)); if (!el) continue;
    const k = C.tileKey(el[1], el[2]); if (!by.has(k)) by.set(k, []); by.get(k).push(JSON.stringify(el)); n++;
  }
  for (const [k, list] of by) fs.appendFileSync(path.join(dir, k + '.ndjson'), list.join('\n') + '\n');
  fs.mkdirSync(path.join(work, 'regions'), { recursive: true });
  fs.writeFileSync(path.join(work, 'regions', region + '.json'), JSON.stringify([...by.keys()]));
  console.log(`${region}: ${n} Orte in ${by.size} Kacheln`);
}

// Punkt in (Multi-)Polygon, Ray-Casting; Löcher zählen mit (gerade/ungerade)
function inPoly(x, y, polys) {
  let inside = false;
  for (const poly of polys) for (const ring of poly) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// Kacheln, die das Gebiet der Region berühren (auch leere): so weiß die App, wo es keine Orte gibt und nicht bloß keine Daten
export function coverTiles(geom) {
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates, T = C.TILE, out = new Set();
  let w = 180, e = -180, s = 90, n = -90;
  for (const poly of polys) for (const [x, y] of poly[0]) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y);
    out.add(C.tileKey(y, x)); }
  for (let ty = Math.floor(s / T); ty <= Math.floor(n / T); ty++) for (let tx = Math.floor(w / T); tx <= Math.floor(e / T); tx++) {
    const y0 = ty * T, x0 = tx * T, pts = [[x0 + T / 2, y0 + T / 2], [x0 + 1e-6, y0 + 1e-6], [x0 + T - 1e-6, y0 + 1e-6], [x0 + 1e-6, y0 + T - 1e-6], [x0 + T - 1e-6, y0 + T - 1e-6]];
    if (pts.some(([x, y]) => inPoly(x, y, polys))) out.add(`${ty}_${tx}`);
  }
  return out;
}

function finish(indexFile, work, out) {
  const feats = regionsOf(readIndex(indexFile)), tdir = path.join(work, 'tiles'), odir = path.join(out, 't');
  fs.mkdirSync(odir, { recursive: true });
  const size = {}; let total = 0;
  for (const f of fs.existsSync(tdir) ? fs.readdirSync(tdir) : []) {
    if (!f.endsWith('.ndjson')) continue;
    const k = f.slice(0, -7), m = new Map();
    // Grenzgebiete stehen in zwei Extrakten: je ID nur einmal
    for (const l of fs.readFileSync(path.join(tdir, f), 'utf8').split('\n')) if (l) { const el = JSON.parse(l); m.set(el[0], el); }
    const els = [...m.values()].sort((a, b) => a[1] - b[1] || a[2] - b[2]);
    const body = JSON.stringify(els); fs.writeFileSync(path.join(odir, k + '.json'), body);
    size[k] = Buffer.byteLength(body); total += els.length;
  }
  const regions = [];
  for (const f of feats) {
    const p = f.properties, rf = path.join(work, 'regions', p.id + '.json');
    if (!fs.existsSync(rf)) continue; // Region nicht gebaut (Fehler beim Laden): nicht als abgedeckt melden
    const keys = new Set(JSON.parse(fs.readFileSync(rf, 'utf8')));
    if (f.geometry) coverTiles(f.geometry).forEach(k => keys.add(k));
    const ks = [...keys].sort();
    regions.push({ id: p.id, name: deName(f), keys: ks, bytes: ks.reduce((a, k) => a + (size[k] || 0), 0) });
  }
  regions.sort((a, b) => a.name.localeCompare(b.name, 'de'));
  const idx = { v: 1, built: new Date().toISOString(), tile: C.TILE, src: '© OpenStreetMap-Mitwirkende (ODbL)', regions, size };
  fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(idx));
  console.log(`${total} Orte, ${Object.keys(size).length} Kacheln, ${regions.length} Regionen`);
}

const [cmd, ...a] = process.argv.slice(2);
if (cmd === 'regions') shard(regionsOf(readIndex(a[0]))).forEach(f => console.log(f.properties.id, f.properties.urls.pbf));
else if (cmd === 'ingest') await ingest(a[0], a[1], a[2]);
else if (cmd === 'finish') finish(a[0], a[1], a[2]);
else if (cmd) { console.error('unbekannt: ' + cmd); process.exit(2); }
