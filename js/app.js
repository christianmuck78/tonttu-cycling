// Tonttu Cycling – Oberfläche
'use strict';
(() => {
const C = window.CORE, { H, MIN, STEP } = C;
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// Sprache (js/i18n.js): TX('Deutsch', 'English'), Datums- und Zahlenformat
const TX = window.TX || (d => d), EN = !!(window.I18N && I18N.en), LOC = (window.I18N && I18N.LOC) || 'de-DE';
const num = s => String(+(+s).toFixed(2)).replace('.', EN ? '.' : ',');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const debounce = (f, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => f(...a), ms); }; };

// ---------- Speicher ----------
const KEY = 'ucbuddy-settings-v1';
let SET = { activeRoute: null, riders: [], pack: null, packUse: {}, tts: true, voice: '', rate: 1, wake: false, gps: false, tab: 'race', qHide: [], test: { on: false, base: null, at: null }, vp: { cats: ['wasser', 'baeckerei', 'metzgerei', 'imbiss', 'restaurant', 'tankstelle', 'supermarkt'], off: 150, ahead: 25 } };
try { Object.assign(SET, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) {}
// Tonttu ist eine Ein-Fahrer-App: von früher gespeicherte weitere Fahrer fallen weg.
if (Array.isArray(SET.riders) && SET.riders.length > 1) SET.riders = SET.riders.slice(0, 1);
if (!SET.pack) SET.pack = C.PACK_DEFAULT.map(x => ({ ...x }));
// Einheiten: SET.units '' = nach Handy-Region (USA, Liberia, Myanmar: imperial), sonst 'metric' / 'imperial'
const unitsDevice = () => /-(US|LR|MM)\b/i.test((navigator.languages && navigator.languages[0]) || navigator.language || '') ? 'imperial' : 'metric';
const UNITS = () => SET.units || unitsDevice();
C.setUnits(UNITS());
const saveSet = () => { try { localStorage.setItem(KEY, JSON.stringify(SET)); } catch (e) {} };
// Dienst-Server (Cloudflare Worker, Ordner proxy/): Wetter über Apple WeatherKit, Orte und Ortssuche über Geoapify.
// Leer = bisherige freie Dienste (Open-Meteo, Overpass, Nominatim). Adresse kommt aus js/config.js oder zum Testen aus ⚙ › Dienste.
const PROXY = () => String(SET.proxy || (typeof TONTTU_PROXY === 'string' ? TONTTU_PROXY : '') || '').trim().replace(/\/+$/, '');
async function px(path, opt) { const r = await fetch(PROXY() + path, opt); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }
// Was der Dienst-Server kann (aus /v1/ping): Wetter nur, wenn dort WeatherKit-Schlüssel hinterlegt sind, sonst bleibt Open-Meteo.
let PXCAP = { weather: false, places: false, map: false, hours: false, poi: false, basemap: false, mapsKey: '' };
const WXP = () => PROXY() && PXCAP.weather ? PROXY() : '';
const PLP = () => PROXY() && PXCAP.places ? PROXY() : '';
// Eigene Orte-Kacheln (vorab aus OpenStreetMap gebaut, im Worker aus R2): schnell und auch kommerziell erlaubt
const POIP = () => PROXY() && PXCAP.poi && typeof caches !== 'undefined' ? PROXY() : '';
async function pxPing() { if (!PROXY()) { PXCAP = { weather: false, places: false, map: false, hours: false, mapsKey: '' }; return PXCAP; }
  const j = await px('/v1/ping'); PXCAP = { weather: !!j.weather, wsrc: String(j.wsrc || (j.weather ? 'wk' : '')), places: !!j.places, map: !!j.map, hours: !!j.hours, poi: !!j.poi, basemap: !!j.basemap, mapsKey: String(j.mapsKey || '') }; SET.pxCap = PXCAP; saveSet(); PIDX = null; return PXCAP; }
const WX_DAYS = () => WXP() ? 10 : 16;
const WX_SRC = () => !WXP() ? null : PXCAP.wsrc === 'met' ? { text: TX('Wetterdaten: MET Norway (CC BY 4.0)', 'Weather data: MET Norway (CC BY 4.0)'), href: 'https://api.met.no/' } : { text: TX('Wetterdaten:  Weather · Datenquellen', 'Weather data:  Weather · data sources'), href: 'https://developer.apple.com/weatherkit/data-source-attribution/' };

let dbP = null;
function db() {
  if (!dbP) dbP = new Promise((ok, bad) => { const r = indexedDB.open('ucbuddy', 1); r.onupgradeneeded = () => r.result.createObjectStore('routes', { keyPath: 'id' }); r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error); });
  return dbP;
}
const tx = async (mode, f) => { const d = await db(); return new Promise((ok, bad) => { const t = d.transaction('routes', mode), s = t.objectStore('routes'); const r = f(s); t.oncomplete = () => ok(r && r.result); t.onerror = () => bad(t.error); }); };
const dbAll = () => tx('readonly', s => s.getAll());
const dbGet = id => tx('readonly', s => s.get(id));
const dbPut = rec => tx('readwrite', s => s.put(rec));
const dbDel = id => tx('readwrite', s => s.delete(id));

let ROUTE = null, R = null, POIS = null, ROUTES = [];
const MAX_ROUTES = 5; // höchstens so viele Strecken gleichzeitig
const saveRoute = debounce(() => { if (ROUTE) dbPut(ROUTE).catch(() => {}); }, 400);
const race = () => ROUTE.race;
const now = () => SET.test.on && SET.test.base ? SET.test.base + (Date.now() - SET.test.at) : Date.now();

function useRoute(rec) {
  ROUTE = rec; SET.activeRoute = rec ? rec.id : null; saveSet();
  if (!rec) { R = null; POIS = null; return; }
  rec.race = Object.assign({ km: null, kmT: null, log: [], arrivals: {}, temps: [], food: {} }, rec.race || {});
  C.setTZ(rec.tz || Intl.DateTimeFormat().resolvedOptions().timeZone);
  R = C.Route(rec);
  POIS = rec.pois && rec.pois.e && rec.pois.e.length ? C.placePOIs(R, rec.pois.e) : (rec.pois ? [] : null);
}
function rebuildR() { if (!ROUTE) return; R = C.Route(ROUTE); if (ROUTE.pois) POIS = C.placePOIs(R, ROUTE.pois.e || []); saveRoute(); renderAll(); }

// ---------- Vorlesen ----------
let lastSpeak = '';
const say = text => { lastSpeak = text; if (!SET.tts || !text) return; VOICE.speak(C.speakable(text), { voice: SET.voice, rate: SET.rate }); };
const hush = () => { try { speechSynthesis.cancel(); } catch (e) {} };
// Name aus „Wie darf ich dich nennen?“ (Einstiegsseite, js/license.js): wird zum Fahrernamen und steht in den Ansagen
const licName = () => { try { const l = window.TonttuLicense && TonttuLicense.state.license; return String((l && l.name) || '').trim(); } catch (e) { return ''; } };
const myName = () => String((SET.riders[0] && SET.riders[0].name) || '').trim();
function applyName(n) {
  n = String(n || '').trim(); if (!n || !SET.riders.length || SET.riders[0].name === n) return;
  SET.riders[0].name = n; saveSet(); if (ROUTE) buildTabs();
  if (SET.tab === 'set' && ROUTE) renderSettings();
  if (W && W.steps[W.i] === 'rider' && $('wzName')) $('wzName').value = n;
}
window.addEventListener('tonttu-name', e => applyName(e.detail));
// Ansagen sprechen dich mit Namen an, aber nicht jedes Mal: höchstens alle 10 Minuten (Motivation hat ihn schon im Schlusssatz)
let namedAt = 0;
const withName = (speak, title) => { const n = myName();
  if (!n || !speak || title === 'Motivation' || Date.now() - namedAt < 10 * MIN) return speak;
  namedAt = Date.now(); return `${n}, ${speak}`; };

// ---------- Reiter ----------
const riderById = id => SET.riders.find(r => r.id === id);
function buildTabs() {
  const t = [['race', 'Overview'], ...SET.riders.map(r => ['r:' + r.id, 'Burn it!']), ['vp', 'Refill'], ['set', '⚙']];
  if (!t.some(x => x[0] === SET.tab)) SET.tab = 'race';
  $('tabs').innerHTML = t.map(([k, l]) => `<button type="button" role="tab" data-tab="${esc(k)}" aria-selected="${SET.tab === k}"${k === 'set' ? ` class="gear" aria-label="${TX('Einstellungen', 'Settings')}"` : ''}>${esc(l)}</button>`).join('');
}
$('tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) setTab(b.dataset.tab); });
function setTab(t) {
  SET.tab = t; saveSet();
  document.querySelectorAll('#tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === t));
  $('vRace').hidden = t !== 'race'; $('vRider').hidden = !t.startsWith('r:'); $('vVp').hidden = t !== 'vp'; $('vSet').hidden = t !== 'set';
  if (t.startsWith('r:')) { pending = []; $('preview').textContent = ''; renderRider(); }
  if (t === 'vp') { vpRender(); vpInitMap(); }
  if (t === 'set') renderSettings();
  window.scrollTo(0, 0);
}

// ---------- Kopf ----------
const QS = EN ? [
  ['motiv', 'Motivate me!', 'when the going gets tough'],
  ['plan', 'How am I doing vs. plan?', 'ahead or behind'], ['puffer', 'Buffer to target time', 'forecast vs. plan'], ['cutoff', 'Buffer to cutoff', 'forecast vs. time limit'],
  ['schlaf', 'To the sleep stop', `${C.DU()}, elevation, arrival`], ['essen', 'To the food stop', `time, ${C.DU()}, elevation`], ['verlegen', 'Stop earlier or later?', `with alternative ${C.DU()}`],
  ['anstieg', 'Next climb', 'when, how high'], ['hm10', `Elevation next ${C.kmi(C.NEAR())} ${C.DU()}`, 'up, down, steepest bit'],
  ['ziel', 'To the finish', 'remaining and arrival'], ['licht', 'When does it get dark?', 'or light again'],
  ['wind', 'Wind on the route', C.IMP ? 'next 5, 30, 60 mi' : 'next 10, 50, 100 km'],
  ['vp', 'Next refill', 'based on your selection'], ['etappe', 'Stage notes', 'your notes'],
] : [
  ['motiv', 'Motivier mich!', 'wenn es gerade zäh ist'],
  ['plan', 'Wie liege ich zum Plan?', 'Vorsprung oder Rückstand'], ['puffer', 'Puffer zur Zielzeit', 'Prognose gegen Plan'], ['cutoff', 'Puffer zum Cutoff', 'Prognose gegen Zeitlimit'],
  ['schlaf', 'Bis zum Schlafstopp', `${C.DU()}, ${C.HMU()}, Ankunft`], ['essen', 'Bis zum Essensstopp', `Zeit, ${C.DU()}, ${C.HMU()}`], ['verlegen', 'Stopp früher oder später?', `mit Ausweich-${C.DU()}`],
  ['anstieg', 'Nächster Anstieg', 'wann, wie hoch'], ['hm10', `Höhenmeter nächste ${C.kmi(C.NEAR())} ${C.DU()}`, 'hoch, runter, steilstes Stück'],
  ['ziel', 'Bis ins Ziel', 'Rest und Ankunft'], ['licht', 'Wann wird es dunkel?', 'oder wieder hell'],
  ['wind', 'Wind auf der Strecke', C.IMP ? 'nächste 5, 30, 60 mi' : 'nächste 10, 50, 100 km'],
  ['vp', 'Nächste Verpflegung', 'nach deiner Auswahl'], ['etappe', 'Hinweise zur Etappe', 'deine Notizen'],
];
// Welche Fragen auf der Hauptseite stehen, wählt man in den Einstellungen (SET.qHide: ausgeblendete; neue Fragen erscheinen von selbst)
function buildGrid() {
  const vis = QS.filter(([k]) => !SET.qHide.includes(k));
  // Motivation steht breit oben, die übrigen in drei Spalten (damit alles ohne Scrollen passt);
  // bleibt in der letzten Reihe eine Frage übrig, wird sie breit, bei zweien teilen sie sich die Reihe
  const rest = vis.filter(([k]) => k !== 'motiv').length % 3, last = vis.length - 1;
  const cls = i => rest === 1 && i === last ? ' class="wide"' : rest === 2 && i >= last - 1 ? ' class="half"' : '';
  $('grid').innerHTML = vis.map(([k, a, b], i) => `<button type="button" data-q="${k}"${cls(i)}>${a}<small>${b}</small></button>`).join('')
    || `<p class="hint">${TX('Alle Fragen sind ausgeblendet. Unter Einstellungen › Fragen auf der Hauptseite wieder einschalten, sprechen oder tippen geht trotzdem.', 'All questions are hidden. Switch them back on under Settings › Questions on the main page; speaking or typing still works.')}</p>`;
}
buildGrid();
$('grid').addEventListener('click', e => { const b = e.target.closest('button'); if (b) ask(b.dataset.q); });
const notStarted = () => R && R.timed && now() < ROUTE.start - H && !SET.test.on;

function render() {
  if (!ROUTE) return;
  const n = now(), rc = race();
  $('title').textContent = ROUTE.name;
  document.title = `${ROUTE.name} · Tonttu Cycling`;
  $('clock').textContent = C.fmtT(n) + (SET.test.on ? ' (Test)' : '');
  $('kmBig').textContent = rc.km == null ? `${C.DU()} –` : `${C.DU()} ${C.kmi(rc.km)}`;
  if (document.activeElement !== $('kmIn')) $('kmIn').value = rc.km == null ? '' : Math.round(C.toDU(rc.km) * 10) / 10;
  const el = $('delta'); el.className = 'num';
  if (!R.timed) el.textContent = '–';
  else if (rc.km == null || notStarted()) el.textContent = notStarted() ? 'Start ' + C.fmtClock(ROUTE.start) : '–';
  else { const sit = R.situation(n, rc.km, rc.arrivals, rc.kmT), d = sit.atStop >= 0 && !sit.overdue ? sit.arrLate : sit.delta;
    el.textContent = Math.abs(d) < 5 * MIN ? TX('im Plan', 'on plan') : (d > 0 ? '+' : '−') + C.hhmm(d) + ' h';
    el.classList.add(d > 5 * MIN ? 'late' : d < -5 * MIN ? 'early' : 'x'); }
  const age = rc.kmT ? n - rc.kmT : 0;
  $('stale').textContent = rc.km != null && age > 30 * MIN && !notStarted() ? TX(`Position von ${C.fmtClock(rc.kmT)}, vor ${C.dur(age)}.`, `Position from ${C.fmtClock(rc.kmT)}, ${C.dur(age)} ago.`) + (SET.gps ? TX(' GPS wartet auf Empfang.', ' GPS is waiting for a signal.') : TX(' GPS einschalten oder km sagen.', ' Switch on GPS or say the km.')) : '';
  $('tempNow').textContent = rc.temps.length ? C.tmp(rc.temps[rc.temps.length - 1].T) : '';
  $('banner').textContent = SET.test.on ? TX('Testmodus: Uhrzeit ist vorgegeben', 'Test mode: the time is set by hand') : '';
  $('testOn').checked = !!SET.test.on;
  if (!$('testT').value || (SET.test.on && document.activeElement !== $('testT'))) $('testT').value = C.msToZoned(SET.test.on ? n : (ROUTE.start || n));
  $('planKm').disabled = !R.timed;
  drawProfile();
  if (SET.tab.startsWith('r:')) renderRider();
  if (SET.tab === 'vp') vpRender();
}
// Ausschnitt des Höhenprofils in km (null = ganze Strecke). Zwei Finger zoomen, ein Finger verschiebt, Doppeltippen zoomt rein bzw. zurück.
let PZ = null;
const PZ_MIN = 4; // kleinster Ausschnitt in km
function drawProfile() {
  const svg = $('prof'), w = svg.clientWidth || 360, h = svg.clientHeight || 100, top = 18, bot = 14, T = R.T, N = R.N, tot = R.total;
  if (PZ && (PZ.b - PZ.a >= tot * 0.98 || PZ.b > tot + 1e-6)) PZ = null;
  const v0 = PZ ? PZ.a : 0, v1 = PZ ? PZ.b : tot, zoom = tot / (v1 - v0);
  svg.classList.toggle('zoomed', !!PZ);
  // nur den sichtbaren Teil zeichnen, Höhe auf den Ausschnitt skalieren
  const i0 = Math.max(0, Math.floor(v0 / STEP) - 1), i1 = Math.min(N - 1, Math.ceil(v1 / STEP) + 1);
  const step = Math.max(1, Math.round((i1 - i0) / (w * 1.5)));
  let mx = -1e9, mn = 1e9; for (let i = i0; i <= i1; i += step) { mx = Math.max(mx, T.ele[i]); mn = Math.min(mn, T.ele[i]); }
  mn = Math.max(0, mn - (PZ ? 20 : 50)); if (mx - mn < (PZ ? 60 : 100)) mx = mn + (PZ ? 60 : 100);
  const x = km => (km - v0) / (v1 - v0) * w, y = e => top + (h - top - bot) * (1 - (e - mn) / (mx - mn));
  const vis = km => km >= v0 - 1 && km <= v1 + 1;
  let p = `M${x(i0 * STEP).toFixed(1)} ${h - bot}`; for (let i = i0; i <= i1; i += step) p += `L${x(i * STEP).toFixed(1)} ${y(T.ele[i]).toFixed(1)}`; p += `L${x(i1 * STEP).toFixed(1)} ${h - bot}Z`;
  const k = race().km ?? 0, n = now();
  // Schlafstopps: Ortsname, wenn genug Abstand zum vorigen Namen ist
  let lastL = -1e9;
  const stops = R.stops.map(s => { const xx = x(s.km); if (!vis(s.km)) return ''; const lab = esc(s.name.split(/[ ,]/)[0]);
    const lw = lab.length * 6.5, room = xx - lastL >= Math.max(44, lw + 8); if (room) lastL = xx;
    return `<line x1="${xx}" x2="${xx}" y1="${top - 4}" y2="${h - bot}" stroke="#fff" stroke-opacity=".45" stroke-dasharray="2 3"/>` + (room ? `<text x="${Math.max(lw / 2, Math.min(w - lw / 2, xx))}" y="11" fill="#d3dbe8" font-size="11" text-anchor="middle">${lab}</text>` : ''); }).join('') +
    // Essensstopps: Symbol, beim Reinzoomen mit Ortsnamen, wenn Platz ist
    R.food.map((s, i) => { const xx = x(s.km); if (!vis(s.km)) return '';
      const nx = i + 1 < R.food.length ? x(R.food[i + 1].km) : 1e9, lab = esc(String(s.name || '').split(/[ ,]/)[0]);
      const name = zoom >= 2 && lab && !/^km$/i.test(lab) && nx - xx > lab.length * 6.5 + 26 ? `<text x="${xx + 12}" y="${top + 8}" fill="#f2b84b" font-size="11">${lab}</text>` : '';
      return `<line x1="${xx}" x2="${xx}" y1="${top + 12}" y2="${h - bot}" stroke="#f2b84b" stroke-opacity=".6" stroke-dasharray="2 3"/><circle cx="${xx}" cy="${top + 4}" r="9" fill="#0a1630" stroke="#f2b84b" stroke-opacity=".7"/><text x="${xx}" y="${top + 8}" font-size="11" text-anchor="middle">🍴</text>${name}`; }).join('');
  let planM = '';
  if (R.timed && n >= ROUTE.start && n <= ROUTE.finish + 6 * H) {
    const pk = Math.min(tot, R.kmAtPlanTime(n)), px = x(pk), right = race().km == null ? px < w - 90 : (pk >= k ? px < w - 90 : px < 90);
    if (vis(pk)) planM = `<line x1="${px}" x2="${px}" y1="${top + 8}" y2="${h - bot}" stroke="#8fd3ff" stroke-width="2" stroke-dasharray="4 3"/><circle cx="${px}" cy="${y(R.eleAt(pk))}" r="4.5" fill="none" stroke="#8fd3ff" stroke-width="2"/><text x="${right ? px + 5 : px - 5}" y="${top + 6}" fill="#8fd3ff" font-size="11" font-weight="600" text-anchor="${right ? 'start' : 'end'}">Plan ${C.DU()} ${C.kmi(pk)}</text>`;
  }
  const axis = PZ ? `<text x="0" y="${h - 1}" fill="#c8d1e0" font-size="11">${C.DU()} ${C.kmi(v0)}</text><text x="${w}" y="${h - 1}" fill="#c8d1e0" font-size="11" text-anchor="end">${C.DU()} ${C.kmi(v1)}</text>` +
      `<g data-reset style="cursor:pointer"><rect x="${w / 2 - 65}" y="${h - 16}" width="130" height="16" fill="transparent"/><text x="${w / 2}" y="${h - 1}" fill="#fff" font-size="11" font-weight="600" text-anchor="middle">${TX('✕ ganze Strecke', '✕ whole route')}</text></g>`
    : `<text x="0" y="${h - 1}" fill="#c8d1e0" font-size="11">0</text><text x="${w}" y="${h - 1}" fill="#c8d1e0" font-size="11" text-anchor="end">${C.kmi(tot)} ${C.DU()} · ${C.hmf(R.ascAt(tot))} ${C.HM()}</text>`;
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.innerHTML = `<defs><clipPath id="done"><rect x="0" y="0" width="${Math.max(0, x(k))}" height="${h}"/></clipPath></defs><path d="${p}" fill="#c8d1e0" fill-opacity=".28"/><path d="${p}" fill="#d7193c" clip-path="url(#done)"/>${stops}${planM}` +
    (race().km != null && vis(k) ? `<line x1="${x(k)}" x2="${x(k)}" y1="${top - 4}" y2="${h - bot}" stroke="#fff" stroke-width="2"/><circle cx="${x(k)}" cy="${y(R.eleAt(k))}" r="5" fill="#fff"/>` : '') + axis;
}
// Gesten auf dem Höhenprofil
(() => {
  const svg = $('prof'), P = new Map(); let g = null, raf = 0, lastTap = null;
  const redraw = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (ROUTE) drawProfile(); }); };
  const view = () => PZ ? [PZ.a, PZ.b] : [0, R.total];
  // Ausschnitt mit Breite span so legen, dass km „at“ an der Stelle fx (0..1) des Profils steht
  const setView = (span, at, fx) => { const tot = R.total; span = Math.max(Math.min(PZ_MIN, tot), Math.min(tot, span));
    if (span >= tot * 0.98) { PZ = null; return; }
    const a = Math.max(0, Math.min(tot - span, at - fx * span)); PZ = { a, b: a + span }; };
  const rel = e => { const r = svg.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / (r.width || 1))); };
  const start = () => { const [a, b] = view(), pts = [...P.values()];
    if (pts.length >= 2) { const [p, q] = pts, fx = (rel(p) + rel(q)) / 2; g = { a, b, d: Math.hypot(p.clientX - q.clientX, p.clientY - q.clientY) || 1, at: a + fx * (b - a), pinch: true }; }
    else if (pts.length === 1) g = { a, b, x: rel(pts[0]), pinch: false }; else g = null; };
  svg.addEventListener('pointerdown', e => { if (!ROUTE || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (e.target.closest && e.target.closest('[data-reset]')) { PZ = null; g = null; P.clear(); redraw(); return; }
    P.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY, t: e.timeStamp, x0: e.clientX, y0: e.clientY });
    try { svg.setPointerCapture(e.pointerId); } catch (_) {}
    if (P.size > 1) lastTap = null; start(); });
  svg.addEventListener('pointermove', e => { const pt = P.get(e.pointerId); if (!pt || !g) return;
    pt.clientX = e.clientX; pt.clientY = e.clientY;
    if (g.pinch && P.size >= 2) { const [p, q] = [...P.values()], d = Math.hypot(p.clientX - q.clientX, p.clientY - q.clientY) || 1;
      setView((g.b - g.a) * g.d / d, g.at, (rel(p) + rel(q)) / 2); redraw(); }
    else if (!g.pinch && PZ) { const span = g.b - g.a; setView(span, g.a + g.x * span, rel(e)); redraw(); } });
  const up = e => { const pt = P.get(e.pointerId); if (!pt) return; const wasPinch = g && g.pinch; P.delete(e.pointerId);
    // Doppeltippen: 4× hinein bzw. zurück zur ganzen Strecke
    if (e.type === 'pointerup' && !P.size && !wasPinch && Math.hypot(e.clientX - pt.x0, e.clientY - pt.y0) < 10 && e.timeStamp - pt.t < 350) {
      if (lastTap && e.timeStamp - lastTap.t < 400 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
        const [a, b] = view(), fx = rel(e); if (PZ) PZ = null; else setView((b - a) / 4, a + fx * (b - a), fx); lastTap = null; g = null; redraw(); return; }
      lastTap = { t: e.timeStamp, x: e.clientX, y: e.clientY };
    }
    start(); };
  svg.addEventListener('pointerup', up); svg.addEventListener('pointercancel', up);
  // Beim Zoomen im Profil soll nicht die ganze Seite mitzoomen (iOS)
  svg.addEventListener('touchmove', e => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
  svg.addEventListener('dblclick', e => e.preventDefault());
  ['gesturestart', 'gesturechange'].forEach(t => svg.addEventListener(t, e => e.preventDefault()));
  // Trackpad-Pinch am Rechner (kommt als Strg + Mausrad)
  svg.addEventListener('wheel', e => { if (!ROUTE || !e.ctrlKey) return; e.preventDefault();
    const [a, b] = view(), fx = rel(e); setView((b - a) * Math.exp(e.deltaY * 0.01), a + fx * (b - a), fx); redraw(); }, { passive: false });
})();

// ---------- Fragen ----------
// Uhrzeiten in Ansagen mit „Uhr“ (bei Spannen wie „14:30–16:30“ nur am Ende)
const withUhr = s => (typeof s === 'string' && !EN ? s.replace(/(\d{1,2}:\d{2})(?!\d|\s?Uhr|\s?[–-]\s?\d)/g, '$1 Uhr') : s);
function show(a) {
  a = { ...a, lines: a.lines.map(withUhr), speak: withName(withUhr(a.speak), a.title) };
  $('ans').hidden = false; $('ansT').textContent = a.title; $('ansBig').textContent = a.big; $('ansBig').classList.toggle('long', String(a.big || '').length > 16);
  const box = $('ansL'); box.textContent = '';
  a.lines.forEach((l, i) => { const p = document.createElement('p'); p.textContent = l; if (a.opts && i > 0) p.className = 'opt' + (a.opts[i - 1] && a.opts[i - 1].plan ? ' plan' : ''); box.appendChild(p); });
  if (a.src) { const p = document.createElement('p'), l = document.createElement('a'); p.className = 'hint'; l.href = a.src.href; l.target = '_blank'; l.rel = 'noopener'; l.textContent = a.src.text; p.appendChild(l); box.appendChild(p); }
  $('ans').scrollIntoView({ block: 'nearest' }); say(a.speak);
}
const state = () => ({ now: now(), km: race().km ?? 0, kmT: race().kmT, arrivals: race().arrivals, log: race().log, cutoff: ROUTE.cutoff });
function ask(q) {
  document.querySelectorAll('#grid button').forEach(b => b.classList.toggle('sel', b.dataset.q === q));
  if (q === 'vp') return vpCommand('nächste verpflegung', true);
  if (race().km == null && q !== 'licht') return show({ title: TX('Erst die Position', 'Position first'), big: `${C.DU()}?`, lines: [C.IMP ? TX('Oben „GPS an“ tippen oder die Meile sagen, z. B. „Meile 290“.', 'Tap “GPS on” at the top or say the mile, e.g. “mile 290”.') : TX('Oben „GPS an“ tippen oder den Kilometer sagen, z. B. „km 470“.', 'Tap “GPS on” at the top or say the kilometre, e.g. “km 470”.')], speak: TX('Schalte das GPS ein oder sag den Kilometer.', 'Switch on GPS or tell me the kilometre.') });
  if (notStarted() && ['plan', 'puffer', 'cutoff', 'schlaf', 'essen', 'verlegen'].includes(q)) return show({ title: TX('Noch vor dem Start', 'Before the start'), big: C.fmtT(ROUTE.start), lines: [TX(`Start ist ${C.fmtDate(ROUTE.start)}. Bis dahin kannst du alles im Testmodus ausprobieren (Einstellungen).`, `The start is ${C.fmtDate(ROUTE.start)}. Until then you can try everything in test mode (settings).`)], speak: TX(`Start ist ${C.fmtT(ROUTE.start)}.`, `The start is ${C.fmtT(ROUTE.start)}.`) });
  if (q === 'wind') return windAsk();
  if (q === 'motiv') return motivAsk();
  show(C.answer(R, q, state()));
}
function setKm(k) {
  if (!isFinite(k)) return;
  const rc = race(); k = Math.max(0, Math.min(R.total, k)); const t0 = now();
  rc.km = Math.round(k * 10) / 10; rc.kmT = t0;
  rc.log.push({ t: t0, km: rc.km }); rc.log = rc.log.filter(p => t0 - p.t < 6 * H).slice(-400);
  R.stops.forEach((s, i) => { if (s.arr != null && Math.abs(rc.km - s.km) <= 2 && !rc.arrivals[i] && t0 > s.arr - 6 * H && t0 < s.dep + 6 * H) rc.arrivals[i] = t0; });
  R.food.forEach((s, i) => { if (s.arr != null && Math.abs(rc.km - s.km) <= 2 && !rc.arrivals['f' + i] && t0 > s.arr - 6 * H && t0 < s.dep + 6 * H) rc.arrivals['f' + i] = t0; });
  saveRoute(); render();
}
function run(text) {
  $('q').value = '';
  if (!text.trim()) return;
  if (vpCommand(text)) return;
  const c = C.parseCommand(text);
  if (c.type !== 'km' && c.type !== 'menu' && foodCommand(text)) return;
  if (c.type === 'km') { setKm(c.km); const extra = R.timed && !notStarted() ? ' ' + C.answer(R, 'plan', state()).lines[0] : '';
    show({ title: TX('Kilometer gesetzt', 'Kilometre set'), big: `${C.DU()} ${C.kmi(race().km)}`, lines: [TX(`Position ${C.DU()} ${C.kmf(race().km)} um ${C.fmtClock(race().kmT)}.${extra}`, `Position ${C.DU()} ${C.kmf(race().km)} at ${C.fmtClock(race().kmT)}.${extra}`)], speak: `${C.DU()} ${C.kmi(race().km)}.${extra}` }); }
  else if (c.type === 'menu') { $('grid').scrollIntoView({ block: 'start' }); say(TX('Wähle eine Frage aus der Liste.', 'Pick a question from the list.')); }
  else if (c.type === 'q') ask(c.q);
  else show({ title: TX('Nicht verstanden', 'Not understood'), big: '?', lines: [TX(`„${c.text}“ kenne ich nicht.`, `I don’t know “${c.text}”.`), TX('Sag zum Beispiel: Motivation, Plan, Puffer, Cutoff, Schlafstopp, früher schlafen, Anstieg, Wind, Ziel, dunkel, nächste Bäckerei, km 812 oder „2 Gels“.', 'Say for example: motivation, plan, buffer, cutoff, sleep stop, sleep earlier, climb, wind, finish, dark, next bakery, km 812 or “2 gels”.')], speak: TX('Das habe ich nicht verstanden.', 'Sorry, I didn’t get that.') });
}
$('askForm').addEventListener('submit', e => { e.preventDefault(); run($('q').value); });
$('again').addEventListener('click', () => { const t = SET.tts; SET.tts = true; say(lastSpeak); SET.tts = t; });
$('hush').addEventListener('click', hush);

// Spracheingabe (Browser)
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
if (SR) {
  const mic = $('mic'); mic.hidden = false; let rec = null;
  mic.addEventListener('click', () => {
    if (rec) { rec.stop(); return; }
    rec = new SR(); rec.lang = EN ? 'en-GB' : 'de-DE'; rec.interimResults = false; rec.maxAlternatives = 1;
    rec.onresult = e => { const t = e.results[0][0].transcript; $('q').value = t; run(t); };
    rec.onend = () => { mic.classList.remove('on'); rec = null; };
    rec.onerror = () => { mic.classList.remove('on'); rec = null; };
    mic.classList.add('on'); try { rec.start(); } catch (e) { mic.classList.remove('on'); rec = null; }
  });
}

// ---------- Wind (Apple WeatherKit über den Dienst-Server, sonst Open-Meteo) ----------
// Letzte Vorhersage je Strecke merken: hilft offline und spart Abfragen (neu nach 30 min oder wenn die Punkte nicht mehr passen).
let WIND = null;
const isoHour = ms => new Date(Math.floor(ms / H) * H).toISOString().slice(0, 13) + ':00';
function windFromCache(plan, times) {
  if (!WIND || WIND.route !== ROUTE.id) return null;
  const wx = plan.samples.map((s, i) => { let best = null, bd = 5000;
    WIND.locs.forEach(L => { const d = C.haversine(s.lat, s.lon, L.lat, L.lon); if (d < bd) { bd = d; best = L; } });
    return best ? C.windAt(best.h, times[i]) : null; });
  return wx.filter(Boolean).length >= Math.ceil(plan.samples.length * 0.8) ? wx : null;
}
// Vorhersage für die Messpunkte holen (Open-Meteo), merken und als wx-Liste zurückgeben
async function windFetch(plan, times, signal) {
  if (!navigator.onLine) throw new Error('offline');
  const t0 = Math.min(Date.now(), ...times) - H, t1 = Math.max(Date.now() + 24 * H, ...times) + 2 * H;
  const lats = plan.samples.map(s => s.lat.toFixed(3)).join(','), lons = plan.samples.map(s => s.lon.toFixed(3)).join(',');
  // Mit Dienst-Server: gleiche Antwortform wie Open-Meteo, Daten von MET Norway (oder Apple WeatherKit)
  const url = WXP() ? `${WXP()}/v1/wind?lat=${lats}&lon=${lons}&start=${Math.floor(t0 / 1000)}&end=${Math.ceil((t1 + H) / 1000)}`
    : `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
    `&hourly=wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=kmh&timeformat=unixtime&timezone=GMT&start_hour=${isoHour(t0)}&end_hour=${isoHour(t1 + H)}`;
  const res = await fetch(url, { signal }); if (!res.ok) throw new Error('HTTP ' + res.status);
  let j = await res.json(); if (!Array.isArray(j)) j = [j];
  WIND = { route: ROUTE.id, at: Date.now(), locs: j.map((x, i) => ({ lat: plan.samples[i].lat, lon: plan.samples[i].lon, h: x.hourly })) };
  return plan.samples.map((s, i) => C.windAt(WIND.locs[i].h, times[i]));
}
async function windAsk() {
  const w0 = SET.riders[0] && +SET.riders[0].weight, st = { ...state(), mass: w0 > 30 ? w0 + 13.5 : 97 }, plan = C.windPlan(R, st);
  if (!plan.sections.length) return show(C.windAnswer(R, st, plan, []));
  // Testmodus: Wind von jetzt, so als würdest du gerade an dieser Stelle fahren
  const shift = SET.test.on ? Date.now() - st.now : 0, times = plan.samples.map(s => s.t + shift);
  const note = shift && Math.abs(shift) > 30 * MIN ? TX('Testmodus: Vorhersage für die echte Uhrzeit, so als würdest du jetzt an dieser Stelle fahren.', 'Test mode: forecast for the real time, as if you were riding at this point right now.') : '';
  const WT = TX('Wind auf der Strecke', 'Wind on the route');
  if (Math.max(...times) > Date.now() + (WX_DAYS() - 0.5) * 24 * H) { const l = TX(`Eine Windvorhersage gibt es nur für die nächsten ${WX_DAYS()} Tage. Probier es im Testmodus aus, dann gilt die echte Uhrzeit.`, `A wind forecast is only available for the next ${WX_DAYS()} days. Try it in test mode, then the real time applies.`); return show({ title: WT, big: '–', lines: [l], speak: l }); }
  const fresh = WIND && Date.now() - WIND.at < 30 * MIN ? windFromCache(plan, times) : null;
  const wa = (...a) => ({ ...C.windAnswer(...a), src: WX_SRC() });
  if (fresh) return show(wa(R, st, plan, fresh, note));
  show({ title: WT, big: '…', lines: [TX('Hole die Windvorhersage …', 'Fetching the wind forecast …')], speak: '' });
  try {
    show(wa(R, st, plan, await windFetch(plan, times), note));
  } catch (e) {
    const old = windFromCache(plan, times);
    if (old) return show(wa(R, st, plan, old, [note, TX(`Kein Netz: Vorhersage von ${C.fmtClock(WIND.at)}.`, `No connection: forecast from ${C.fmtClock(WIND.at)}.`)].filter(Boolean).join(' ')));
    const l = navigator.onLine ? TX('Die Windvorhersage ist gerade nicht zu erreichen. Bitte gleich noch einmal.', 'The wind forecast can’t be reached right now. Please try again shortly.') : TX('Für die Windvorhersage brauche ich Netz.', 'I need a connection for the wind forecast.');
    show({ title: WT, big: '–', lines: [l], speak: l });
  }
}

// ---------- Motivation ----------
// Wind fließt mit ein, wenn eine Vorhersage da ist oder schnell (4 s) zu holen ist; sonst ohne Wind.
let motivBusy = false;
async function motivAsk() {
  if (motivBusy) return; motivBusy = true;
  try {
    const st = state(), n = st.now, km = st.km, timed = R.timed && !notStarted();
    let wind = null;
    const plan = C.windPlan(R, st), shift = SET.test.on ? Date.now() - n : 0, times = plan.samples.map(s => s.t + shift);
    if (plan.sections.length && Math.max(...times) < Date.now() + (WX_DAYS() - 0.5) * 24 * H) {
      let wx = WIND && Date.now() - WIND.at < 30 * MIN ? windFromCache(plan, times) : null;
      if (!wx && navigator.onLine) {
        show({ title: 'Motivation', big: '…', lines: [TX('Moment …', 'One moment …')], speak: '' });
        const ac = new AbortController(), to = setTimeout(() => ac.abort(), 4000);
        try { wx = await windFetch(plan, times, ac.signal); } catch (e) { wx = null; } finally { clearTimeout(to); }
      }
      if (!wx && WIND) wx = windFromCache(plan, times);
      if (wx) wind = C.windHeads(plan, wx);
    }
    const sit = timed ? R.situation(n, km, st.arrivals, st.kmT) : null, ni = R.nextStopIndex(km);
    const [lat, lon] = R.posAt(km), day = C.sunTimes(n, lat, lon), dawn = n < day.dawn ? day.dawn : n > day.dusk ? C.sunTimes(n + 864e5, lat, lon).dawn : null;
    show(C.motivation({ total: R.total, km, ascAt: R.ascAt, eleAt: R.eleAt, climbs: R.climbs, delta: sit ? sit.delta : null, trend: timed ? R.trend(st.log, n) : null,
      stop: ni >= 0 ? R.stops[ni] : null, atStop: !!(sit && sit.atStop >= 0), now: n, dawn, wind, names: SET.riders.map(r => (r.name || '').trim()) }));
  } finally { motivBusy = false; }
}

// ---------- GPS ----------
let watch = null, lastFix = 0, lastTemp = 0, POS = null;
async function fetchTemp(lat, lon) {
  if (Date.now() - lastTemp < 20 * MIN || !navigator.onLine) return; lastTemp = Date.now();
  try { const q = `latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}`, j = WXP() ? await px(`/v1/temp?${q}`) : await (await fetch(`https://api.open-meteo.com/v1/forecast?${q}&current=temperature_2m`)).json();
    const T = j && j.current && j.current.temperature_2m, rc = race();
    if (typeof T === 'number' && rc.km != null) { rc.temps = rc.temps.filter(x => x.km < rc.km - 0.5); rc.temps.push({ km: rc.km, T, t: Date.now() }); rc.temps = rc.temps.slice(-400); saveRoute(); render(); } } catch (e) { lastTemp = 0; }
}
function gpsOn(on) {
  SET.gps = on; saveSet(); $('gpsBtn').classList.toggle('on', on); $('gpsBtn').textContent = on ? TX('GPS aus', 'GPS off') : TX('GPS an', 'GPS on');
  if (watch != null) { navigator.geolocation.clearWatch(watch); watch = null; }
  if (!on) { $('gpsInfo').textContent = ''; return; }
  if (!navigator.geolocation) { $('gpsInfo').textContent = TX('GPS gibt es hier nicht.', 'GPS is not available here.'); return; }
  $('gpsInfo').textContent = TX('suche GPS …', 'searching for GPS …');
  watch = navigator.geolocation.watchPosition(p => {
    POS = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() }; vpShowMe();
    if (!R) return;
    const s = R.snap(POS.lat, POS.lon, race().km);
    if (s.off) { $('gpsInfo').textContent = TX(`${C.kmf(s.off / 1000)} ${C.DU()} neben der Strecke, ${C.DU()} bleibt`, `${C.kmf(s.off / 1000)} ${C.DU()} off the route, ${C.DU()} unchanged`); return; }
    $('gpsInfo').textContent = TX(`GPS ${C.fmtClock(Date.now())}, ${C.elv(s.d)} ${C.EU()} zur Strecke`, `GPS ${C.fmtClock(Date.now())}, ${C.elv(s.d)} ${C.EU()} from route`);
    if (SET.test.on) return;
    const t = Date.now();
    if (t - lastFix > 60000 || race().km == null || Math.abs(s.km - race().km) > 2) { lastFix = t; setKm(s.km); }
    fetchTemp(POS.lat, POS.lon);
  }, e => { $('gpsInfo').textContent = e.code === 1 ? TX('GPS nicht erlaubt (Einstellungen des Handys)', 'GPS not allowed (phone settings)') : TX('kein GPS-Empfang', 'no GPS signal'); },
  { enableHighAccuracy: false, maximumAge: 30000, timeout: 60000 });
}
$('gpsBtn').addEventListener('click', () => gpsOn(!SET.gps));

// ---------- Standort mit Strecke teilen ----------
function shareData(gp) {
  const rc = race(), n = now(), tot = R.total, names = SET.riders.map(r => r.name).filter(Boolean);
  const und = TX(' und ', ' and '), who = names.length > 2 ? names.slice(0, -1).join(', ') + und + names[names.length - 1] : names.join(und);
  const fresh = POS && Date.now() - POS.t < 15 * MIN && !SET.test.on;
  let km = rc.km;
  if (km == null && gp) { const s = R.snap(gp.lat, gp.lon, null); if (!s.off) km = Math.round(s.km * 10) / 10; }
  const pos = fresh ? [POS.lat, POS.lon] : gp ? [gp.lat, gp.lon] : km != null ? R.posAt(km) : null;
  const before = notStarted(), lines = [], foot = [];
  lines.push(`📍 ${who ? who + ' · ' : ''}${ROUTE.name}`);
  if (km != null) {
    const hmLeft = R.ascAt(tot) - R.ascAt(km), pct = Math.round(km / tot * 100);
    lines.push(TX(`${C.DU()} ${C.kmi(km)} von ${C.kmi(tot)} (${pct} %), Stand ${C.fmtT(rc.km != null && rc.kmT ? rc.kmT : n)}`, `${C.DU()} ${C.kmi(km)} of ${C.kmi(tot)} (${pct} %), as of ${C.fmtT(rc.km != null && rc.kmT ? rc.kmT : n)}`));
    lines.push(TX(`Noch ${C.kmi(tot - km)} ${C.DU()} und ${C.hmf(hmLeft)} ${C.HMU()} bis ins Ziel.`, `${C.kmi(tot - km)} ${C.DU()} and ${C.hmf(hmLeft)} ${C.HMU()} of climbing to the finish.`));
    foot.push(TX(`Noch ${C.kmi(tot - km)} ${C.DU()} · ${C.hmf(hmLeft)} ${C.HMU()} bis ins Ziel`, `${C.kmi(tot - km)} ${C.DU()} · ${C.hmf(hmLeft)} ${C.HMU()}↑ to the finish`));
  } else lines.push(TX(`Gesamtstrecke: ${C.kmi(tot)} ${C.DU()} und ${C.hmf(R.ascAt(tot))} ${C.HMU()}.`, `Whole route: ${C.kmi(tot)} ${C.DU()} and ${C.hmf(R.ascAt(tot))} ${C.HMU()} of climbing.`));
  if (R.timed && before) { lines.push(TX(`Start: ${C.fmtDate(ROUTE.start)}. Geplante Ankunft: ${C.fmtDate(ROUTE.finish)}.`, `Start: ${C.fmtDate(ROUTE.start)}. Planned arrival: ${C.fmtDate(ROUTE.finish)}.`)); foot.push(TX(`Start ${C.fmtDate(ROUTE.start)} · Ankunft geplant ${C.fmtDate(ROUTE.finish)}`, `Start ${C.fmtDate(ROUTE.start)} · planned arrival ${C.fmtDate(ROUTE.finish)}`)); }
  else if (R.timed && km != null) {
    const sit = R.situation(n, km, rc.arrivals, rc.kmT), d = sit.delta, ni = R.nextStopIndex(km), ns = R.stops[ni];
    const lage = sit.atStop >= 0 && !sit.overdue ? TX(`Gerade im Schlafstopp ${sit.stop.name}, Abfahrt etwa ${C.fmtT(sit.depNew)}.`, `Currently at the sleep stop ${sit.stop.name}, leaving around ${C.fmtT(sit.depNew)}.`)
      : TX(`Lage: ${Math.abs(d) < 5 * MIN ? 'im Plan' : C.dur(d) + (d > 0 ? ' hinter dem Plan' : ' vor dem Plan')}.`, `Status: ${Math.abs(d) < 5 * MIN ? 'on plan' : C.dur(d) + (d > 0 ? ' behind plan' : ' ahead of plan')}.`);
    lines.push(lage);
    if (ns && !(sit.atStop >= 0 && !sit.overdue)) lines.push(TX(`Nächster Schlafstopp: ${ns.name} (${C.DU()} ${C.kmi(ns.km)}), Ankunft etwa ${C.fmtT(R.eta(km, d, ns.km, 0, n))}.`, `Next sleep stop: ${ns.name} (${C.DU()} ${C.kmi(ns.km)}), arriving around ${C.fmtT(R.eta(km, d, ns.km, 0, n))}.`));
    const fin = R.eta(km, d, tot, 0, n);
    lines.push(TX(`Ankunft im Ziel etwa ${C.fmtDate(fin)}.`, `Finish around ${C.fmtDate(fin)}.`));
    foot.push(TX(`Ankunft im Ziel etwa ${C.fmtDate(fin)}`, `Finish around ${C.fmtDate(fin)}`) + (Math.abs(d) >= 5 * MIN ? ` · ${C.dur(d)} ${d > 0 ? TX('hinter', 'behind') : TX('vor', 'ahead of')} Plan` : TX(' · im Plan', ' · on plan')));
  }
  if (pos) lines.push(TX(`Position auf der Karte: https://maps.google.com/?q=${pos[0].toFixed(5)},${pos[1].toFixed(5)}`, `Position on the map: https://maps.google.com/?q=${pos[0].toFixed(5)},${pos[1].toFixed(5)}`));
  lines.push(km != null ? TX('Im Bild: die ganze Strecke, mein Standort (blauer Punkt) und wo ich im Höhenprofil bin.', 'In the picture: the whole route, my location (blue dot) and where I am on the elevation profile.') : TX('Im Bild: die ganze Strecke mit Höhenprofil.', 'In the picture: the whole route with elevation profile.'));
  if (SET.test.on) lines.unshift(TX('(Testmodus, keine echte Position)', '(test mode, not a real position)'));
  const step = Math.max(1, Math.round(R.N / 3000)), pts = [];
  for (let i = 0; i < R.N; i += step) pts.push([R.T.lat[i], R.T.lon[i]]);
  pts.push([R.T.lat[R.N - 1], R.T.lon[R.N - 1]]);
  foot.push(TX(`Stand ${C.fmtT(n)} · Tonttu Cycling`, `As of ${C.fmtT(n)} · Tonttu Cycling`));
  return {
    title: `${ROUTE.name}${km != null ? ` · ${C.DU()} ` + C.kmi(km) : ''}`,
    text: lines.join('\n'),
    gpxName: ROUTE.name,
    gpxPts: () => Array.from({ length: R.N }, (_, i) => [R.T.lat[i], R.T.lon[i], R.T.ele[i]]),
    img: { title: ROUTE.name, big: km != null ? TX(`${C.DU()} ${C.kmi(km)} von ${C.kmi(tot)} · ${Math.round(km / tot * 100)} %`, `${C.DU()} ${C.kmi(km)} of ${C.kmi(tot)} · ${Math.round(km / tot * 100)} %`) : `${C.kmi(tot)} ${C.DU()} · ${C.hmf(R.ascAt(tot))} ${C.HM()}`,
      sub: (who ? who + ' · ' : '') + TX(`Stand ${C.fmtT(n)}`, `As of ${C.fmtT(n)}`) + (SET.test.on ? ' (Test)' : ''), foot,
      pts, kmStep: STEP * step, ele: R.T.ele, eleStep: STEP, total: tot, km, pos: km != null || pos ? pos : null, posLabel: km != null ? `${C.DU()} ${C.kmi(km)}` : TX('hier', 'here'),
      stops: R.stops.map(s => { const [lat, lon] = R.posAt(s.km); return { lat, lon, km: s.km, name: s.name.split(/[ ,]/)[0] }; }),
      map: MAPP() && SET.mapInfo ? { url: `${MAPP()}/v1/map/{z}/{x}/{y}.mvt?v=${encodeURIComponent(SET.mapInfo.file)}`, maxzoom: SET.mapInfo.maxzoom } : null,
      profRight: `${C.kmi(tot)} ${C.DU()} · ${C.hmf(R.ascAt(tot))} ${C.HM()}` }
  };
}
$('shareBtn').addEventListener('click', () => {
  if (!R) return;
  if (race().km != null || (POS && Date.now() - POS.t < 15 * MIN) || !navigator.geolocation) return SHARE.open(shareData(null));
  // noch keine Position: einmal kurz das GPS fragen
  const t0 = setTimeout(() => { if (!done) { done = true; SHARE.open(shareData(null)); } }, 8000); let done = false;
  navigator.geolocation.getCurrentPosition(p => { if (done) return; done = true; clearTimeout(t0); POS = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() }; SHARE.open(shareData(POS)); },
    () => { if (done) return; done = true; clearTimeout(t0); SHARE.open(shareData(null)); }, { enableHighAccuracy: false, maximumAge: 120000, timeout: 7000 });
});

// ---------- Fahrer und Ernährung ----------
let pending = [];
const curRider = () => SET.tab.startsWith('r:') ? riderById(SET.tab.slice(2)) : SET.riders[0];
const foodLog = r => (race().food[r.id] = race().food[r.id] || []);
const packSorted = () => SET.pack.map((p, i) => ({ p, i })).sort((a, b) => (SET.packUse[b.p.id] || 0) - (SET.packUse[a.p.id] || 0) || a.i - b.i).map(x => x.p);
function addFood(r, items) {
  const t = now(), log = foodLog(r);
  items.forEach(it => { log.push({ t, km: race().km, name: it.name, qty: it.qty, kcal: it.kcal, kh: it.kh, id: t + Math.random() }); if (it.pack) SET.packUse[it.pack] = (SET.packUse[it.pack] || 0) + 1; });
  saveSet(); saveRoute(); renderRider();
}
function renderRider() {
  const r = curRider(); if (!r || !ROUTE) return;
  const t = now(), rc = race(), log = foodLog(r), n = C.nutrition(R, r, rc.km, t, rc.arrivals, rc.temps, ROUTE.draft, log);
  $('nTitle').textContent = `${r.name}: ${TX('Energie-Bilanz', 'energy balance')}`;
  if (!r.weight) { $('nBig').textContent = TX('Gewicht fehlt', 'Weight missing'); $('nNote').textContent = TX('In den Einstellungen (⚙) beim Fahrer eintragen oder aus intervals.icu holen.', 'Enter it under rider in the settings (⚙) or fetch it from intervals.icu.'); }
  else if (rc.km == null) { $('nBig').textContent = '–'; $('nNote').textContent = TX('Im Reiter „Overview“ GPS einschalten, dann rechnet die App den Verbrauch.', 'Switch on GPS in the “Overview” tab, then the app calculates what you burn.'); }
  else { $('nBig').textContent = n.deficit > 0 ? `−${C.kc(n.deficit)} kcal` : `+${C.kc(-n.deficit)} kcal`;
    $('nNote').textContent = TX((n.deficit > 0 ? 'Defizit' : 'Überschuss') + ` bis ${C.DU()} ${C.kmi(rc.km)}, grobe Schätzung` + (n.unknown ? `. ${n.unknown} Einträge ohne Kalorien zählen nicht mit.` : '.'),
      (n.deficit > 0 ? 'Deficit' : 'Surplus') + ` up to ${C.DU()} ${C.kmi(rc.km)}, rough estimate` + (n.unknown ? `. ${n.unknown} entries without calories are not counted.` : '.')); }
  $('nUsed').textContent = r.weight && rc.km != null ? `≈ ${C.kc(n.used)} kcal` : '–';
  $('nAte').textContent = `${C.kc(n.ate)} kcal`;
  $('nHour').textContent = `${C.kc(n.hour)} g`; $('nHourLab').textContent = TX(`KH letzte Stunde, Ziel ${n.khHour[0]}–${n.khHour[1]} g`, `carbs last hour, target ${n.khHour[0]}–${n.khHour[1]} g`);
  const hb = $('nHourBar'); hb.style.width = Math.min(100, n.hour / n.khHour[1] * 100) + '%'; hb.className = n.hour >= n.khHour[0] ? 'ok' : '';
  $('nKh').textContent = `${C.kc(n.kh)} g`; $('nKhLab').textContent = n.rh ? TX(`KH gesamt, Ziel ${C.kc(n.khTarget[0])}–${C.kc(n.khTarget[1])} g`, `carbs total, target ${C.kc(n.khTarget[0])}–${C.kc(n.khTarget[1])} g`) : TX('KH gesamt', 'carbs total');
  const kb = $('nKhBar'); kb.style.width = n.rh ? Math.min(100, n.kh / n.khTarget[1] * 100) + '%' : '0%'; kb.className = n.rh && n.kh >= n.khTarget[0] ? 'ok' : '';
  const cnt = {}; log.forEach(e => { if (t - e.t <= H) cnt[e.name] = (cnt[e.name] || 0) + (e.qty || 1); });
  $('packGrid').innerHTML = packSorted().map(p => `<button type="button" data-id="${esc(p.id)}">${esc(p.name)}<small>${C.kc(p.kh)} g ${TX('KH', 'carbs')} · ${C.kc(p.kcal)} kcal${cnt[p.name] ? ` · ${num(cnt[p.name])}× in 1 h` : ''}</small></button>`).join('') ||
    `<p class="hint">${TX('Noch keine Buttons. Unten frei eingeben und „Als Button merken“ wählen, oder in den Einstellungen anlegen.', 'No buttons yet. Type below and choose “Save as button”, or create them in the settings.')}</p>`;
  const last = [...log].sort((a, b) => b.t - a.t).slice(0, 40);
  $('logList').innerHTML = last.length ? last.map(e => `<li><span class="t">${C.fmtClock(e.t)}${e.km != null ? `<br>${C.DU()} ${C.kmi(e.km)}` : ''}</span><span>${esc((e.qty && e.qty !== 1 ? num(e.qty) + '× ' : '') + e.name)}</span><span class="v">${e.kcal == null ? '? kcal' : C.kc(e.kcal) + ' kcal'} · ${e.kh == null ? '?' : C.kc(e.kh)} g</span><button type="button" data-del="${e.id}" aria-label="${TX('Eintrag löschen', 'Delete entry')}">×</button></li>`).join('') : `<li><span></span><span class="t">${TX('Noch nichts eingetragen.', 'Nothing logged yet.')}</span></li>`;
  const m = r.model || C.MODEL_DEFAULT;
  $('modelNote').textContent = TX(`Verbrauch: ${m.src === 'intervals.icu' ? `kalibriert aus ${m.n} langen Fahrten in intervals.icu (Abweichung im Schnitt ${m.err} %)` : 'Standardwerte, in den Einstellungen mit intervals.icu kalibrierbar'}. Je km ${String(m.a).replace('.', ',')} kJ bei 15 °C, je Höhenmeter ${String(m.b).replace('.', ',')} kJ${ROUTE.draft ? ', Windschatten −8 %' : ''}, dazu Grundumsatz in den Schlafstopps.`,
    `Energy use: ${m.src === 'intervals.icu' ? `calibrated from ${m.n} long rides in intervals.icu (average deviation ${m.err} %)` : 'default values, can be calibrated with intervals.icu in the settings'}. ${m.a} kJ per km at 15 °C, ${m.b} kJ per metre of climbing${ROUTE.draft ? ', drafting −8 %' : ''}, plus basal metabolism at the sleep stops.`);
}
// Tippen trägt ein, langes Drücken fragt nach Entfernen
let lpTimer = null, lpFired = false;
$('packGrid').addEventListener('pointerdown', e => { const b = e.target.closest('button'); if (!b) return; lpFired = false;
  lpTimer = setTimeout(() => { lpFired = true; b.classList.add('del'); b.dataset.confirm = '1'; const old = b.innerHTML; b.innerHTML = TX('Entfernen?<small>Nochmal tippen = ja</small>', 'Remove?<small>Tap again = yes</small>'); setTimeout(() => { if (b.isConnected && b.dataset.confirm) { delete b.dataset.confirm; b.classList.remove('del'); b.innerHTML = old; } }, 3500); }, 650); });
['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => $('packGrid').addEventListener(ev, () => clearTimeout(lpTimer)));
$('packGrid').addEventListener('contextmenu', e => e.preventDefault());
$('packGrid').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (lpFired) { lpFired = false; return; }
  const id = b.dataset.id, p = SET.pack.find(x => x.id === id); if (!p) return;
  if (b.dataset.confirm) { SET.pack = SET.pack.filter(x => x.id !== id); saveSet(); renderRider(); say(TX(`${p.name} entfernt.`, `${p.name} removed.`)); return; }
  addFood(curRider(), [{ name: p.name, qty: 1, kcal: p.kcal, kh: p.kh, pack: p.id }]);
  const nb = $('packGrid').querySelector(`[data-id="${CSS.escape(id)}"]`); if (nb) { nb.classList.add('hit'); setTimeout(() => nb.classList.remove('hit'), 600); }
  say(TX(`${p.name} eingetragen.`, `${p.name} logged.`));
});
$('logList').addEventListener('click', e => { const b = e.target.closest('[data-del]'); if (!b) return; const r = curRider(); race().food[r.id] = foodLog(r).filter(x => String(x.id) !== b.dataset.del); saveRoute(); renderRider(); });
$('logClear').addEventListener('click', e => { const b = e.target; if (b.dataset.sure) { race().food[curRider().id] = []; saveRoute(); renderRider(); b.textContent = TX('Einträge dieses Fahrers löschen', 'Delete this rider’s entries'); delete b.dataset.sure; }
  else { b.dataset.sure = 1; b.textContent = TX('Wirklich alle löschen?', 'Really delete all?'); setTimeout(() => { if (b.dataset.sure) { delete b.dataset.sure; b.textContent = TX('Einträge dieses Fahrers löschen', 'Delete this rider’s entries'); } }, 4000); } });
function showPreview() {
  const box = $('preview');
  if (!pending.length) { box.textContent = ''; return; }
  box.innerHTML = pending.map((p, i) => `<div class="pr"><span>${esc((p.qty !== 1 ? num(p.qty) + '× ' : '') + p.name)}${p.known ? '' : ` <small class="hint">${TX('unbekannt, Werte eintragen', 'unknown, enter values')}</small>`}</span>
    <input data-pv="${i}" data-f="kcal" type="number" inputmode="decimal" placeholder="kcal" value="${p.kcal ?? ''}" aria-label="${TX('Kalorien', 'Calories')}"><input data-pv="${i}" data-f="kh" type="number" inputmode="decimal" placeholder="${TX('KH g', 'carbs g')}" value="${p.kh ?? ''}" aria-label="${TX('Kohlenhydrate', 'Carbohydrates')}">
    ${p.pack ? '' : `<label><input type="checkbox" data-keep="${i}"${p.keep ? ' checked' : ''}> ${TX(`Als Button merken (Werte je ${p.qty !== 1 ? 'Portion' : 'Stück'})`, `Save as button (values per ${p.qty !== 1 ? 'serving' : 'item'})`)}</label>`}</div>`).join('') +
    `<div class="row"><button type="button" class="main" id="pvOk">${TX(`Für ${esc(curRider().name)} eintragen`, `Log for ${esc(curRider().name)}`)}</button><button type="button" id="pvNo">${TX('Verwerfen', 'Discard')}</button></div>`;
}
$('preview').addEventListener('change', e => {
  const k = e.target.dataset.keep; if (k != null) { pending[k].keep = e.target.checked; return; }
  const i = e.target.dataset.pv; if (i == null) return; const v = parseFloat(e.target.value); pending[i][e.target.dataset.f] = isFinite(v) ? v : null; });
$('preview').addEventListener('click', e => {
  if (e.target.id === 'pvOk') {
    const items = pending; pending = []; $('preview').textContent = '';
    items.filter(x => x.keep && x.kcal != null).forEach(x => { const q = x.qty || 1, name = x.name.charAt(0).toUpperCase() + x.name.slice(1);
      if (!SET.pack.some(p => C.norm(p.name) === C.norm(name))) { const np = { id: 'u-' + uid(), name, kh: Math.round((x.kh || 0) / q), kcal: Math.round(x.kcal / q) }; SET.pack.push(np); x.pack = np.id; } });
    addFood(curRider(), items);
    const k = items.reduce((a, x) => a + (x.kcal || 0), 0), g = items.reduce((a, x) => a + (x.kh || 0), 0);
    say(TX(`Eingetragen, etwa ${C.kc(k)} Kilokalorien und ${C.kc(g)} Gramm Kohlenhydrate.`, `Logged, about ${C.kc(k)} kilocalories and ${C.kc(g)} grams of carbohydrates.`));
  }
  if (e.target.id === 'pvNo') { pending = []; $('preview').textContent = ''; }
});
$('foodForm').addEventListener('submit', e => { e.preventDefault(); const v = $('food').value.trim(); if (!v) return; pending = C.parseFood(v, SET.pack); pending.forEach(p => { if (!p.known) p.keep = true; }); $('food').value = ''; showPreview(); });
// Sprache: "2 Gels", "<Name> Döner und Cola"
function foodCommand(text) {
  let s = C.norm(text), r = SET.tab.startsWith('r:') ? curRider() : SET.riders[0];
  for (const x of SET.riders) { const nm = C.norm(x.name || ''); if (nm && s.startsWith(nm + ' ')) { r = x; s = s.slice(nm.length).replace(/^[:,]?\s*/, ''); } }
  if (!r) return false;
  s = s.replace(/\b(habe|hab|ich|wir|gerade|eben|i|we|just|have|had)\b/g, ' ').replace(/\b(gegessen|getrunken|eintragen|essen|ate|eaten|drank|drunk|log)\b\s*$/, '').trim();
  if (!s || /^(wann|wie|was|wo|wieviel|wie viel|nächst|when|how|what|where|next)/.test(s)) return false;
  const items = C.parseFood(s, SET.pack);
  if (!items.length || !items.every(x => x.known)) return false;
  addFood(r, items);
  const k = items.reduce((a, x) => a + (x.kcal || 0), 0);
  const g = C.kc(items.reduce((a, x) => a + (x.kh || 0), 0)), what = items.map(x => (x.qty !== 1 ? num(x.qty) + '× ' : '') + x.name).join(', ');
  show({ title: TX('Eingetragen', 'Logged'), big: `+${C.kc(k)} kcal`, lines: [TX(`${r.name}: ${what}. Etwa ${C.kc(k)} kcal und ${g} g Kohlenhydrate.`, `${r.name}: ${what}. About ${C.kc(k)} kcal and ${g} g of carbohydrates.`)], speak: TX(`Eingetragen für ${r.name}, etwa ${C.kc(k)} Kilokalorien.`, `Logged for ${r.name}, about ${C.kc(k)} kilocalories.`) });
  return true;
}

// ---------- Verpflegungsorte ----------
const VPC = C.VPC, VPI = Object.fromEntries(VPC.map((c, i) => [c[0], i]));
const OVP = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
let ovpBest = 0, dl = null; // dl: {running, done, total, err}
const BLK = 20, GROUP = 5;
// Rechteck [Süd, West, Nord, Ost] um einen Abschnitt, mit Rand für Orte bis 300 m neben der Strecke
function vpRect(b) {
  const T = R.T; let s = 90, w = 180, n = -90, e = -180;
  for (let i = b * BLK; i <= Math.min(R.N - 1, b * BLK + BLK); i++) { s = Math.min(s, T.lat[i]); n = Math.max(n, T.lat[i]); w = Math.min(w, T.lon[i]); e = Math.max(e, T.lon[i]); }
  return [s - 0.0042, w - 0.0066, n + 0.0042, e + 0.0066].map(x => +x.toFixed(5));
}
const KVM_LINK = 'https://kartevonmorgen.org/';
const vpBox = b => `(${vpRect(b).join(',')})`;
async function ovpFetch(blocks, sig) {
  const link = ac => { if (sig) { if (sig.aborted) ac.abort(); else sig.addEventListener('abort', () => ac.abort(), { once: true }); } return ac; };
  // Mit Dienst-Server: Geoapify Places, Antwort in derselben Form wie Overpass ({type, id, lat, lon, tags})
  if (PLP()) { const ac = link(new AbortController()), to = setTimeout(() => ac.abort(), 120000);
    try { return (await px('/v1/places', { method: 'POST', body: JSON.stringify({ boxes: blocks.map(vpRect) }), headers: { 'Content-Type': 'application/json' }, signal: ac.signal })).elements; } finally { clearTimeout(to); } }
  const st = blocks.map(vpBox).map(b => `nwr${b}[amenity~"^(drinking_water|water_point|fast_food|restaurant|pub|biergarten|food_court|fuel|cafe|grave_yard)$"];nwr${b}[shop~"^(bakery|pastry|butcher|supermarket|convenience|general)$"];node${b}[man_made=water_tap];node${b}[natural=spring][drinking_water=yes];nwr${b}[amenity~"^(fountain|toilets)$"][drinking_water=yes];node${b}[man_made=water_well][drinking_water=yes];nwr${b}["drinking_water:refill"=yes];way${b}[landuse=cemetery];`).concat(blocks.map(b => { const [s, w, n, e] = vpRect(b); return `node(${[s - 0.03, w - 0.045, n + 0.03, e + 0.045].map(x => +x.toFixed(5)).join(',')})[place~"^(city|town|village|hamlet)$"][name];`; }));
  const q = `[out:json][timeout:90];(${st.join('')});out center tags;`;
  let last;
  for (let k = 0; k < OVP.length; k++) {
    if (sig && sig.aborted) break;
    const n = (ovpBest + k) % OVP.length, ac = link(new AbortController()), to = setTimeout(() => ac.abort(), 120000);
    try { const r = await fetch(OVP[n], { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ac.signal });
      clearTimeout(to); if (!r.ok) throw new Error('HTTP ' + r.status); const j = await r.json(); ovpBest = n; return j.elements; }
    catch (e) { clearTimeout(to); last = e; }
  }
  throw last || new Error('Overpass');
}
// ---------- Eigene Orte-Kacheln ----------
// Index (welche Kacheln es gibt, Regionen für Offline-Pakete) und Kacheln kommen vom Dienst-Server.
// Offline-Pakete liegen im Cache „tonttu-poi“; beim Laden einer Strecke gehen sie vor, sonst wird frisch geladen.
const PCACHE = 'tonttu-poi';
let PIDX = null;
async function poiIndex(fresh) {
  if (!POIP()) return null;
  if (PIDX && !fresh && Date.now() - PIDX._t < 15 * 60e3) return PIDX;
  const c = await caches.open(PCACHE), u = POIP() + '/v1/poi/index.json';
  let j = null;
  try { if (!navigator.onLine) throw new Error('offline'); const r = await fetch(u); if (!r.ok) throw new Error('HTTP ' + r.status); j = await r.clone().json(); await c.put(u, r); }
  catch (e) { const r = await c.match(u); if (!r) throw e; j = await r.json(); }
  j._t = Date.now(); j._cov = new Set(j.regions.flatMap(r => r.keys)); PIDX = j; return j;
}
// Eine Kachel: aus dem Offline-Paket, sonst vom Server (keep: fürs Paket aufheben). Ohne Netz notfalls ein älterer Stand.
async function poiTile(k, idx, keep) {
  if (!(k in idx.size)) return []; // abgedeckt, aber keine Orte dort
  const base = `${POIP()}/v1/poi/t/${k}.json`, u = `${base}?b=${encodeURIComponent(idx.built)}`, c = await caches.open(PCACHE);
  const hit = await c.match(u); if (hit) return hit.json();
  try { const r = await fetch(u); if (!r.ok) throw new Error('HTTP ' + r.status);
    if (!keep) return r.json();
    const j = await r.clone().json(); await c.delete(base, { ignoreSearch: true }); await c.put(u, r); return j; }
  catch (e) { const old = await c.match(base, { ignoreSearch: true }); if (old) return old.json(); throw e; }
}
// höchstens n Abrufe gleichzeitig
async function pool(list, n, f) { const out = new Array(list.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length) { const j = i++; out[j] = await f(list[j], j); } })); return out; }
// Refill-Stationen von der „Karte von morgen“ (Refill Deutschland), offene API ohne Schlüssel.
// Ein Abruf je Gruppe von Abschnitten; geht er schief, bleiben die Orte aus OSM, nichts blockiert.
const KVM_API = 'https://api.ofdb.io/v0/search';
async function kvmFetch(blocks) {
  const r = blocks.map(vpRect), bb = [Math.min(...r.map(x => x[0])), Math.min(...r.map(x => x[1])), Math.max(...r.map(x => x[2])), Math.max(...r.map(x => x[3]))];
  const ac = new AbortController(), to = setTimeout(() => ac.abort(), 30000);
  try { const res = await fetch(`${KVM_API}?bbox=${bb.join(',')}&tags=refill-station&limit=2000`, { signal: ac.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status); const j = await res.json(); return j.visible || []; }
  finally { clearTimeout(to); }
}
// Zwei Arten zu laden (⚙ › Verpflegungsorte): ganze Strecke vorab (offline nutzbar) oder nur online,
// was gerade gebraucht wird: die Abschnitte im Kartenausschnitt und in der Vorausschau.
const vpOnline = () => SET.vp.mode === 'view';
const kmBlk = km => Math.floor(km / C.STEP / BLK);
let vpWantLater = false, vpNeedT = null, dlAgain = false;
function vpNeedSoon(ms = 700) { if (!vpOnline()) return; clearTimeout(vpNeedT); vpNeedT = setTimeout(vpNeed, ms); }
function vpNeed() {
  if (!ROUTE || !R || !vpOnline() || !navigator.onLine) return;
  const NB = Math.ceil((R.N - 1) / BLK), done = new Set(ROUTE.pois && ROUTE.pois.v === POIS_V ? ROUTE.pois.done : []), want = new Set();
  for (let b = Math.max(0, kmBlk(vpK0() - 0.3)); b <= Math.min(NB - 1, kmBlk(vpK0() + SET.vp.ahead)); b++) want.add(b);
  if (vpMap && vpMap._loaded && SET.tab === 'vp' && vpMap.getZoom() >= 10) {
    const bb = vpMap.getBounds();
    for (let b = 0; b < NB; b++) { const [s, w, n, e] = vpRect(b); if (bb.intersects([[s, w], [n, e]])) want.add(b); }
  }
  const list = [...want].filter(b => !done.has(b)).sort((a, b) => a - b).slice(0, 40);
  if (list.length) vpDownload(list);
}
// Lädt Orte entlang der aktiven Strecke: alle Abschnitte oder nur die in want; fortsetzbar, speichert nach jedem Abschnitt
async function vpDownload(want) {
  if (!ROUTE) return;
  // Läuft schon ein Download: Abschnitte für später merken; „Jetzt laden“ bricht ihn ab und startet neu (z. B. nach Proxy-Wechsel)
  if (dl && dl.running) { if (want) vpWantLater = true; else { dlAgain = true; dlStop(); } return; }
  const rec = ROUTE, NB = Math.ceil((R.N - 1) / BLK);
  rec.pois = rec.pois || { built: null, done: [], e: [], blocks: NB, v: POIS_V };
  if (rec.pois.blocks !== NB) { rec.pois = { built: null, done: [], e: [], blocks: NB, v: POIS_V }; }
  const done = new Set(rec.pois.done), els = new Map(rec.pois.e.map(x => [x[0], x]));
  const list = want || [...Array(NB).keys()];
  const D = dl = { running: true, part: !!want, stop: false, done: done.size, total: NB, err: '', route: rec.id, ac: new AbortController() }, P = rec.pois; vpStatus();
  const live = () => ROUTE === rec && rec.pois === P && !D.stop;
  if (pxStart) await pxStart;
  const commit = async blocks => { if (!live()) return; blocks.forEach(b => done.add(b)); rec.pois.done = [...done]; rec.pois.e = [...els.values()]; rec.pois.built = Date.now(); D.done = done.size; await dbPut(rec).catch(() => {});
    if (want || done.size % 25 < GROUP || done.size === NB) { POIS = C.placePOIs(R, rec.pois.e); if (SET.tab === 'vp') vpRender(); } vpStatus(); };
  const kvm = async blocks => { const gs = []; for (let i = 0; i < blocks.length; i += GROUP) gs.push(blocks.slice(i, i + GROUP));
    (await pool(gs, 3, g => kvmFetch(g).catch(() => []))).forEach(r => C.kvmEls(r, [...els.values()]).forEach(x => els.set(x[0], x))); };
  // 1) Abschnitte, für die es eigene Kacheln gibt: viele auf einmal, parallel, auch offline aus einem Paket
  let idx = null; try { idx = await poiIndex(); } catch (e) { /* kein Index: wie bisher */ }
  const todo = list.filter(b => !done.has(b)), viaTiles = b => idx && C.rectTiles(vpRect(b)).every(k => idx._cov.has(k));
  const tb = todo.filter(viaTiles), rest = todo.filter(b => !viaTiles(b));
  for (let g = 0; g < tb.length; g += 40) {
    if (!live()) break;
    const blocks = tb.slice(g, g + 40), rects = blocks.map(vpRect), keys = [...new Set(rects.flatMap(C.rectTiles))];
    try {
      const tiles = new Map((await pool(keys, 6, k => poiTile(k, idx))).map((t, i) => [keys[i], t]));
      rects.forEach(r => C.rectTiles(r).forEach(k => (tiles.get(k) || []).forEach(el => { if (C.inRect(el, r)) els.set(el[0], el); })));
      if (navigator.onLine) await kvm(blocks);
      D.err = ''; await commit(blocks);
    } catch (e) { if (!live()) break; rest.push(...tb.slice(g)); rest.sort((a, b) => a - b); break; } // Orte-Server nicht erreichbar: wie bisher über OpenStreetMap
  }
  // 2) übrige Abschnitte über Overpass bzw. Geoapify, in Gruppen nacheinander
  let fails = 0;
  for (let g = 0; g < rest.length; g += GROUP) {
    if (!live()) break;
    const blocks = rest.slice(g, g + GROUP).filter(b => !done.has(b));
    if (!blocks.length) continue;
    if (!navigator.onLine) { D.err = TX('Kein Netz. Das Laden geht weiter, sobald du wieder Empfang hast und die App offen ist.', 'No connection. Loading continues as soon as you have signal again and the app is open.'); break; }
    try {
      const res = await ovpFetch(blocks, D.ac.signal); fails = 0; D.err = '';
      // Ortsnamen (nur Overpass) für Läden ohne Adresse, damit der Google-Maps-Link den Laden im richtigen Ort sucht
      const places = res.map(e => C.osmPlace(e.tags, e.lat, e.lon)).filter(Boolean);
      res.forEach(e => { const el = C.osmEl(e, places); if (el) els.set(el[0], el); });
      await kvm(blocks);
      await commit(blocks);
    } catch (e) {
      if (!live()) break;
      fails++; D.err = TX('OpenStreetMap ist gerade überlastet, ich versuche es weiter …', 'OpenStreetMap is overloaded right now, I’ll keep trying …'); vpStatus();
      if (fails >= (want ? 3 : 6)) { D.err = want ? TX('OpenStreetMap antwortet nicht. Ich versuche es beim nächsten Verschieben der Karte wieder.', 'OpenStreetMap is not responding. I’ll try again the next time you move the map.') : TX('OpenStreetMap antwortet nicht. „Weiter laden“ tippen oder später nochmal.', 'OpenStreetMap is not responding. Tap “Continue loading” or try again later.'); break; }
      await new Promise(r => { const t = setTimeout(r, 15000 * fails); D.ac.signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); }); g -= GROUP;
    }
  }
  D.running = false; if (ROUTE === rec && rec.pois) POIS = C.placePOIs(R, rec.pois.e); vpStatus(); if (SET.tab === 'vp') vpRender(); if (SET.tab === 'set') renderSettings();
  if (dl !== D) return; // inzwischen läuft schon ein neuer Download
  if (dlAgain) { dlAgain = false; vpWantLater = false; return vpStart(); }
  if (vpWantLater) { vpWantLater = false; vpNeedSoon(100); }
}
function dlStop() { if (dl && dl.running) { dl.stop = true; dl.ac.abort(); } }
function vpStatus() {
  const box = $('vpLoadBox'), set = $('poiStatus'); if (!ROUTE) return;
  const p = ROUTE.pois, NB = Math.ceil((R.N - 1) / BLK), d = dl && dl.route === ROUTE.id ? dl : null;
  const doneN = p ? p.done.length : 0, complete = p && doneN >= NB;
  let html = '';
  if (vpOnline()) {
    if (d && d.running) html = `<p class="hint"><b>${TX('Lade Orte für diesen Abschnitt …', 'Loading places for this section …')}</b>${d.err ? ' ' + esc(d.err) : ''}</p>`;
    else if (!navigator.onLine) html = `<p class="hint">${TX('Kein Netz: Du siehst nur Orte, die schon geladen sind.', 'No connection: you only see places that are already loaded.')}</p>`;
    else if (d && d.err) html = `<p class="hint">${esc(d.err)}</p>`;
  } else if (d && d.running) html = `<div class="box"><b>${TX('Lade Verpflegungsorte …', 'Loading refill places …')} ${Math.round(doneN / NB * 100)} %</b><div class="prog"><i style="width:${doneN / NB * 100}%"></i></div><p class="hint">${TX(`${C.kmi(doneN * 5)} von ${C.kmi(R.total)} ${C.DU()}. Die App kann dabei offen bleiben und benutzt werden.`, `${C.kmi(doneN * 5)} of ${C.kmi(R.total)} ${C.DU()}. You can keep the app open and use it meanwhile.`)}${d.err ? ' ' + esc(d.err) : ''}</p></div>`;
  else if (!complete) html = `<div class="box"><b>${doneN ? TX(`Verpflegungsorte für ${C.kmi(doneN * 5)} von ${C.kmi(R.total)} ${C.DU()} geladen`, `Refill places loaded for ${C.kmi(doneN * 5)} of ${C.kmi(R.total)} ${C.DU()}`) : TX('Verpflegungsorte noch nicht geladen', 'Refill places not loaded yet')}</b><p class="hint">${TX('Einmal mit Netz laden, danach gehen sie auch offline.', 'Load once with a connection, after that they also work offline.')} ${POIP() ? TX('Dauert meist nur Sekunden.', 'Usually takes just seconds.') : TX('Dauert je nach Strecke einige Minuten.', 'Takes a few minutes depending on the route.')}${d && d.err ? ' ' + esc(d.err) : ''}</p><div class="row"><button type="button" class="main" data-dl="1">${doneN ? TX('Weiter laden', 'Continue loading') : TX('Jetzt laden', 'Load now')}</button></div></div>`;
  if (p && doneN) html += `<p class="hint">${TX('Orte: © OpenStreetMap-Mitwirkende', 'Places: © OpenStreetMap contributors')}${PLP() ? ' · Powered by <a href="https://www.geoapify.com/" target="_blank" rel="noopener">Geoapify</a>' : ''} · ${TX('Refill-Stationen', 'Refill stations')}: <a href="${KVM_LINK}" target="_blank" rel="noopener">Karte von morgen</a> (ODbL)</p>`;
  box.innerHTML = html;
  const modeHtml = `<div class="chips seg" role="group" aria-label="${TX('Verpflegungsorte laden', 'Load refill places')}"><button type="button" data-vpmode="all" aria-pressed="${!vpOnline()}">${TX('Ganze Strecke vorab', 'Whole route in advance')}</button><button type="button" data-vpmode="view" aria-pressed="${vpOnline()}">${TX('Nur online im Ausschnitt', 'Online only, map view')}</button></div>` +
    `<p class="hint">${vpOnline() ? TX('Die App lädt Orte erst, wenn sie gebraucht werden: für den Kartenausschnitt und die Vorausschau. Ohne Netz siehst du nur, was schon geladen ist.', 'The app only loads places when they are needed: for the map view and the look-ahead. Without a connection you only see what is already loaded.') : TX('Die App lädt einmal alle Orte entlang der Strecke. Danach gehen sie auch ohne Netz.', 'The app loads all places along the route once. After that they also work offline.')}</p>`;
  const delBtn = `<button type="button" data-dl="del">${TX('Orte löschen', 'Delete places')}</button>`, more = doneN ? TX('Weiter laden', 'Continue loading') : TX('Jetzt laden', 'Load now');
  if (set && vpOnline()) { set.innerHTML = modeHtml + `<p class="hint">${TX(`Geladen: Orte für ${C.kmi(Math.min(R.total, doneN * 5))} von ${C.kmi(R.total)} ${C.DU()}`, `Loaded: places for ${C.kmi(Math.min(R.total, doneN * 5))} of ${C.kmi(R.total)} ${C.DU()}`)}${p && doneN ? `, ${C.kc(p.e.length)} ${TX('Orte', 'places')}` : ''}.</p>` +
    (p && doneN ? `<div class="row">${delBtn}</div>` : ''); return; }
  if (set) set.innerHTML = modeHtml + (complete ? TX(`Alle Orte geladen: ${C.kc(p.e.length)} Orte, Stand ${new Date(p.built).toLocaleDateString(LOC)}.`, `All places loaded: ${C.kc(p.e.length)} places, as of ${new Date(p.built).toLocaleDateString(LOC)}.`) : html ? '' : '') +
    `<div class="row">${complete ? `<button type="button" data-dl="new">${TX('Neu laden (aktualisieren)', 'Reload (update)')}</button>` : d && d.running ? '' : `<button type="button" class="main" data-dl="1">${more}</button>`}${p && doneN ? delBtn : ''}</div>` + (d && d.running ? `<div class="prog"><i style="width:${doneN / NB * 100}%"></i></div>` : '');
}
document.addEventListener('click', e => { const b = e.target.closest('[data-dl]'); if (!b) return;
  if (b.dataset.dl === 'new') { ROUTE.pois = null; POIS = null; }
  if (b.dataset.dl === 'del') { dlStop(); dlAgain = false; ROUTE.pois = null; POIS = null; saveRoute(); vpStatus(); renderSettings(); return; }
  vpDownload(); });
document.addEventListener('click', e => { const b = e.target.closest('[data-vpmode]'); if (!b || !ROUTE) return;
  const m = b.dataset.vpmode; if ((SET.vp.mode || 'all') === m) return;
  SET.vp.mode = m; saveSet();
  if (m === 'view') { if (dl && dl.running && !dl.part) dlStop(); vpNeedSoon(100); } else if (dl && dl.running && dl.part) { dlStop(); vpWantLater = false; setTimeout(vpStart, 300); } else vpStart();
  vpStatus(); });
// ---------- Offline-Pakete (ganze Regionen) ----------
// SET.vp.packs: { Region-ID: Stand des Index beim Laden }. Die Regionen der aktiven Strecke stehen oben und sind vorgewählt.
let packDl = null; // { ids, done, total, err }
const mb = b => !b ? TX('keine Orte', 'no places') : b < 1e5 ? TX('unter 0,1 MB', 'under 0.1 MB') : `${String((b / 1e6).toFixed(1)).replace('.', EN ? '.' : ',')} MB`;
function routeRegions(idx) {
  if (!R) return [];
  const NB = Math.ceil((R.N - 1) / BLK), keys = new Set();
  for (let b = 0; b < NB; b++) C.rectTiles(vpRect(b)).forEach(k => keys.add(k));
  return idx.regions.filter(r => r.keys.some(k => keys.has(k))).map(r => r.id);
}
async function renderPacks(msg) {
  const box = $('poiPacks'); if (!box) return;
  if (!POIP()) { box.innerHTML = ''; return; }
  let idx; try { idx = await poiIndex(); } catch (e) { box.innerHTML = ''; return; }
  if (!$('poiPacks')) return;
  const packs = SET.vp.packs || {}, mine = routeRegions(idx), sel = new Set(box.dataset.sel ? JSON.parse(box.dataset.sel) : mine.filter(id => packs[id] !== idx.built));
  const row = r => { const have = packs[r.id], old = have && have !== idx.built;
    return `<label class="pk"><input type="checkbox" data-pk="${esc(r.id)}"${sel.has(r.id) ? ' checked' : ''}${packDl ? ' disabled' : ''}> <span>${esc(r.name)} <small>${mb(r.bytes)}${have ? (old ? TX(' · geladen, neuer Stand da', ' · loaded, update available') : TX(' · ✓ geladen', ' · ✓ loaded')) : ''}</small></span></label>`; };
  const byId = new Map(idx.regions.map(r => [r.id, r])), mineR = mine.map(id => byId.get(id)), other = idx.regions.filter(r => !mine.includes(r.id));
  const selBytes = [...sel].reduce((a, id) => a + (byId.has(id) ? byId.get(id).bytes : 0), 0), haveIds = Object.keys(packs).filter(id => byId.has(id));
  box.innerHTML = `<details class="box"${packDl || box.dataset.open ? ' open' : ''}><summary>${TX('Offline-Pakete nach Region', 'Offline packs by region')}</summary>
    <p class="hint">${TX('Ganze Regionen aufs Handy laden. Dann findet die App Orte auch ohne Netz und für neue Strecken in diesen Regionen sofort. Stand der Daten:', 'Download whole regions to your phone. Then the app finds places without a connection and instantly for new routes in these regions. Data as of')} ${new Date(idx.built).toLocaleDateString(LOC)}.</p>
    ${mineR.length ? `<div class="fld"><span>${TX('Regionen dieser Strecke', 'Regions of this route')}</span></div>${mineR.map(row).join('')}` : `<p class="hint">${TX('Diese Strecke liegt außerhalb der Regionen mit Paketen.', 'This route is outside the regions with packs.')}</p>`}
    <details><summary>${TX('Weitere Regionen', 'More regions')} (${other.length})</summary>${other.map(row).join('')}</details>
    ${packDl ? `<p class="hint"><b>${TX('Lade Pakete …', 'Loading packs …')} ${Math.round(packDl.done / packDl.total * 100)} %</b></p><div class="prog"><i style="width:${packDl.done / packDl.total * 100}%"></i></div>` : ''}
    ${msg ? `<p class="hint">${esc(msg)}</p>` : ''}
    <div class="row">${packDl ? `<button type="button" data-pkgo="stop">${TX('Abbrechen', 'Cancel')}</button>` : `<button type="button" class="main" data-pkgo="load"${sel.size ? '' : ' disabled'}>${sel.size ? TX(`${sel.size} ${sel.size === 1 ? 'Paket' : 'Pakete'} laden (${mb(selBytes)})`, `Load ${sel.size} ${sel.size === 1 ? 'pack' : 'packs'} (${mb(selBytes)})`) : TX('Pakete wählen', 'Choose packs')}</button>`}${haveIds.length && !packDl ? `<button type="button" data-pkgo="del">${TX('Geladene löschen', 'Delete loaded')} (${haveIds.length})</button>` : ''}</div>
    <p class="hint">${TX('Orte: © OpenStreetMap-Mitwirkende (ODbL)', 'Places: © OpenStreetMap contributors (ODbL)')}</p></details>`;
}
document.addEventListener('toggle', e => { const b = $('poiPacks'); if (b && e.target.parentNode === b) { if (e.target.open) b.dataset.open = 1; else delete b.dataset.open; } }, true);
document.addEventListener('change', e => { const id = e.target.dataset && e.target.dataset.pk; if (!id) return; const box = $('poiPacks');
  const sel = new Set([...box.querySelectorAll('[data-pk]')].filter(x => x.checked).map(x => x.dataset.pk)); box.dataset.sel = JSON.stringify([...sel]); renderPacks(); });
document.addEventListener('click', async e => { const b = e.target.closest('[data-pkgo]'); if (!b) return; const box = $('poiPacks');
  if (b.dataset.pkgo === 'stop') { if (packDl) packDl.stop = true; return; }
  const idx = await poiIndex(true).catch(() => null); if (!idx) return renderPacks(TX('Der Orte-Server ist gerade nicht erreichbar.', 'The places server can’t be reached right now.'));
  const byId = new Map(idx.regions.map(r => [r.id, r]));
  if (b.dataset.pkgo === 'del') {
    const c = await caches.open(PCACHE), keys = await c.keys();
    await Promise.all(keys.filter(r => r.url.includes('/v1/poi/t/')).map(r => c.delete(r)));
    SET.vp.packs = {}; saveSet(); delete box.dataset.sel; return renderPacks(TX('Offline-Pakete gelöscht.', 'Offline packs deleted.'));
  }
  const ids = [...box.querySelectorAll('[data-pk]')].filter(x => x.checked).map(x => x.dataset.pk).filter(id => byId.has(id));
  if (!ids.length) return;
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  const keys = [...new Set(ids.flatMap(id => byId.get(id).keys))].filter(k => k in idx.size);
  packDl = { done: 0, total: keys.length || 1, stop: false }; renderPacks();
  let err = '';
  try { await pool(keys, 6, async k => { if (packDl.stop) return; await poiTile(k, idx, true); packDl.done++; if (packDl.done % 20 === 0) renderPacks(); }); }
  catch (x) { err = TX('Laden unterbrochen. Nochmal tippen, dann geht es dort weiter.', 'Loading interrupted. Tap again to continue where it stopped.'); }
  const stopped = packDl.stop; packDl = null;
  if (!err && !stopped) { SET.vp.packs = { ...(SET.vp.packs || {}) }; ids.forEach(id => SET.vp.packs[id] = idx.built); saveSet(); delete box.dataset.sel; }
  renderPacks(err || (stopped ? TX('Abgebrochen. Schon geladene Teile bleiben.', 'Cancelled. Parts already loaded are kept.') : TX('Geladen: ', 'Loaded: ') + `${ids.map(id => byId.get(id).name).join(', ')}.`));
});
// Nach dem Anlegen einer Strecke, beim Start der App und wenn das Netz zurückkommt
function vpStart() { if (vpOnline()) vpNeedSoon(100); else if (navigator.onLine) vpDownload(); }

const vpRacing = () => race().km != null && !notStarted();
const vpK0 = () => race().km ?? 0;
const vpEta = km => !R.timed ? null : vpRacing() ? now() + Math.max(0, R.planT(km) - R.planT(race().km)) : R.planT(km);
const vpName = p => p.name || VPC[p.c][1];
// Google-Maps-Ortskarte (Öffnungszeiten, Bewertungen) so genau wie möglich:
// - mit Namen: Name plus Adresse aus OSM (Straße, PLZ, Ort; fehlt der Ort, der nächste Ortsname).
//   Google sucht sonst rund um den eigenen GPS-Standort und zeigt bei Ketten (Netto, Coop) die falschen Märkte;
//   Koordinaten im Suchtext oder im Kartenausschnitt (@lat,lon) beachtet Google dabei nicht.
// - ohne Namen oder ohne jeden Ortsbezug: Stecknadel genau auf der Koordinate
// Android: geo-Link, die Maps-App sucht dann rund um den Ort statt um den eigenen Standort.
const IS_ANDROID = /Android/i.test(navigator.userAgent);
function vpPlaceUrl(p) {
  const ll = `${p.lat},${p.lon}`, nm = (p.name || '').replace(/^(Refill|Toilette mit Trinkwasser|Toilet with drinking water)(: |$)/, ''), q = nm && p.addr ? `${nm}, ${p.addr}` : '';
  if (IS_ANDROID) return q ? `geo:${ll}?z=18&q=${encodeURIComponent(q)}` : `geo:${ll}?q=${encodeURIComponent(`${ll}(${vpName(p)})`)}`;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q || ll)}`;
}
const vpOffTxt = p => p.off < 25 ? TX('direkt an der Strecke', 'right on the route') : TX(`${C.hmf(p.off)} ${C.EU()} neben der Strecke`, `${C.hmf(p.off)} ${C.EU()} off the route`);
function vpSt(p) {
  if (p.c === 0 || p.c === 8) return { open: null, txt: p.oh || '' };
  const t = vpEta(p.km); if (t == null) return { open: null, txt: p.oh ? TX('Zeiten: ', 'Hours: ') + p.oh : '' };
  const o = C.ohAt(p.oh, t), when = vpRacing() ? TX(`bei Ankunft ca. ${C.fmtClock(t)}`, `on arrival approx. ${C.fmtClock(t)}`) : TX(`laut Plan ${C.fmtT(t)}`, `per plan ${C.fmtT(t)}`);
  if (o.open == null) return { open: null, txt: o.txt ? `${when}; ${o.txt}` : TX('keine Öffnungszeiten eingetragen', 'no opening hours entered') };
  return { open: o.open, txt: `${when}: ${o.txt}` };
}
const ohCls = s => s.open === true ? 'oh-open' : s.open === false ? 'oh-closed' : '';
function vpFiltered() { if (!POIS) return []; const on = new Set(SET.vp.cats.map(c => VPI[c])); return POIS.filter(p => on.has(p.c) && p.off <= SET.vp.off); }
// Vorausschau in der Anzeige-Einheit (gespeichert in km)
const AHEAD = () => C.IMP ? [5, 15, 30, 60] : [10, 25, 50, 100];
function vpAheadList() { const k0 = vpK0() - 0.3, k1 = vpK0() + SET.vp.ahead; return vpFiltered().filter(p => p.km >= k0 && p.km <= k1); }
let vpShown = 40;
function vpRenderControls() {
  const cnt = VPC.map(() => 0), k0 = vpK0() - 0.3, k1 = vpK0() + SET.vp.ahead;
  (POIS || []).forEach(p => { if (p.off <= SET.vp.off && p.km >= k0 && p.km <= k1) cnt[p.c]++; });
  $('vpCats').innerHTML = VPC.map(([k, l, e], i) => `<button type="button" data-c="${k}" aria-pressed="${SET.vp.cats.includes(k)}"><i>${e}</i>${l}${POIS ? ` <small>${cnt[i]}</small>` : ''}</button>`).join('');
  $('vpOff').innerHTML = [[50, TX(`direkt (${C.hmf(50)} ${C.EU()})`, `on route (${C.hmf(50)} ${C.EU()})`)], [150, `${C.hmf(150)} ${C.EU()}`], [300, `${C.hmf(300)} ${C.EU()}`]].map(([v, l]) => `<button type="button" data-v="${v}" aria-pressed="${SET.vp.off === v}">${l}</button>`).join('');
  $('vpAhead').innerHTML = AHEAD().map(v => `<button type="button" data-v="${v}" aria-pressed="${Math.abs(SET.vp.ahead - C.fromDU(v)) < 0.1}">${v} ${C.DU()}</button>`).join('');
}
$('vpCats').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; const k = b.dataset.c; SET.vp.cats = SET.vp.cats.includes(k) ? SET.vp.cats.filter(x => x !== k) : [...SET.vp.cats, k]; saveSet(); vpShown = 40; vpRender(); });
$('vpOff').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; SET.vp.off = +b.dataset.v; saveSet(); vpRender(); });
$('vpAhead').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; SET.vp.ahead = C.fromDU(+b.dataset.v); saveSet(); vpShown = 40; vpRender(); vpFitAhead(); });
function vpRender() {
  if (!ROUTE) return;
  vpNeedSoon(1500);
  vpRenderControls(); vpStatus();
  const list = vpAheadList(), k0 = vpK0(), nx = list[0];
  $('vpNextT').textContent = race().km == null ? TX('Ab dem Start (GPS aus)', 'From the start (GPS off)') : TX(`Ab ${C.DU()} ${C.kmf(k0)}`, `From ${C.DU()} ${C.kmf(k0)}`);
  if (!POIS) { $('vpNextBig').textContent = '–'; $('vpNextL').textContent = TX('Erst die Orte laden (oben).', 'Load the places first (above).'); }
  else if (!SET.vp.cats.length) { $('vpNextBig').textContent = '–'; $('vpNextL').textContent = TX('Unten mindestens eine Art auswählen.', 'Select at least one kind below.'); }
  else if (!nx) { $('vpNextBig').textContent = TX(`nichts in ${C.kmi(SET.vp.ahead)} ${C.DU()}`, `nothing in ${C.kmi(SET.vp.ahead)} ${C.DU()}`); $('vpNextL').textContent = TX('Vorausschau erhöhen oder mehr Abstand zur Strecke erlauben.', 'Increase the look-ahead or allow more distance from the route.'); }
  else { const st = vpSt(nx); $('vpNextBig').textContent = `${VPC[nx.c][2]} ${TX('in', 'in')} ${C.kmf(Math.max(0, nx.km - k0))} ${C.DU()}`;
    $('vpNextL').innerHTML = `<b>${esc(vpName(nx))}</b> · ${VPC[nx.c][1]} · ${vpOffTxt(nx)}${st.txt ? `<br><span class="${ohCls(st)}">${esc(st.txt)}</span>` : ''}`; }
  $('vpListT').textContent = TX(`Vor dir: ${list.length} ${list.length === 1 ? 'Ort' : 'Orte'} in ${C.kmi(SET.vp.ahead)} ${C.DU()}`, `Ahead of you: ${list.length} ${list.length === 1 ? 'place' : 'places'} in ${C.kmi(SET.vp.ahead)} ${C.DU()}`);
  $('vpList').innerHTML = list.slice(0, vpShown).map(p => { const st = vpSt(p), c = VPC[p.c];
    return `<li><button type="button" data-id="${p.id}"><span class="e" style="background:${c[3]}22">${c[2]}</span><span><span class="n">${esc(vpName(p))}</span><span class="m">${p.name ? c[1] + ' · ' : ''}${C.DU()} ${C.kmf(p.km)} · ${vpOffTxt(p)}${st.txt ? `<br><span class="${ohCls(st)}">${esc(st.txt)}</span>` : ''}</span></span><span class="d">${C.kmf(Math.max(0, p.km - k0))}<small>km</small></span></button></li>`; }).join('') ||
    `<li class="hint" style="padding:10px 0">${POIS ? TX(`Keine passenden Orte in den nächsten ${C.kmi(SET.vp.ahead)} ${C.DU()}.`, `No matching places in the next ${C.kmi(SET.vp.ahead)} ${C.DU()}.`) : ''}</li>`;
  $('vpMore').innerHTML = list.length > vpShown ? `<button type="button" id="vpMoreB">${TX(`${Math.min(40, list.length - vpShown)} weitere zeigen`, `Show ${Math.min(40, list.length - vpShown)} more`)}</button>` : '';
  vpMapUpdate();
}
$('vpMore').addEventListener('click', () => { vpShown += 40; vpRender(); });
$('vpList').addEventListener('click', e => { const b = e.target.closest('button[data-id]'); if (!b || !POIS || !vpMap) return; const p = POIS[+b.dataset.id];
  $('vpMap').scrollIntoView({ block: 'center', behavior: 'smooth' }); vpMap.setView([p.lat, p.lon], Math.max(vpMap.getZoom(), 15));
  setTimeout(() => { vpMapUpdate(p.id); const m = vpMarkers[p.id]; if (m) m.openPopup(); }, 350); });
// Karte
let vpGoogle = false, gmapsP = null;
let vpMap = null, vpLayer = null, vpMeM = null, vpAcc = null, vpRouteAll = null, vpRouteAhead = null, vpMarkers = {}, leafletP = null;
function loadLeaflet() { if (window.L) return Promise.resolve(); if (leafletP) return leafletP;
  leafletP = new Promise((ok, bad) => { const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'lib/leaflet.css'; document.head.appendChild(css);
    const js = document.createElement('script'); js.src = 'lib/leaflet.js'; js.onload = ok; js.onerror = bad; document.head.appendChild(js); }); return leafletP; }
const routePts = (k0, k1) => { const a = [], i0 = Math.max(0, Math.floor(k0 / STEP)), i1 = Math.min(R.N - 1, Math.ceil(k1 / STEP)), st = Math.max(1, Math.round((i1 - i0) / 1500));
  for (let i = i0; i <= i1; i += st) a.push([R.T.lat[i], R.T.lon[i]]); return a; };
// Google-Karte: Schlüssel kommt vom Dienst-Server (nie aus dem Repo). Ohne Netz oder Schlüssel bleibt es bei Esri (mit Kartenbildern aus dem Speicher).
function loadGoogleMaps(key) {
  if (gmapsP) return gmapsP;
  gmapsP = new Promise((ok, bad) => {
    const to = setTimeout(() => bad(new Error('timeout')), 15000);
    window.__tonttuGm = () => { clearTimeout(to); const js = document.createElement('script'); js.src = 'lib/googlemutant.js?v=1'; js.onload = ok; js.onerror = bad; document.head.appendChild(js); };
    const s = document.createElement('script'); s.async = true; s.onerror = () => { clearTimeout(to); bad(new Error('Google Maps')); };
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&language=${EN ? 'en' : 'de'}&region=DE&callback=__tonttuGm`;
    document.head.appendChild(s);
  }).catch(e => { gmapsP = null; throw e; });
  return gmapsP;
}
// Eigene Grundkarte (Protomaps-Vektorkacheln aus OpenStreetMap über den Dienst-Server); ersetzt Esri, geht offline aus dem Speicher
const MAPP = () => PROXY() && PXCAP.basemap ? PROXY() : '';
let pmP = null;
function loadProtomaps() { if (window.protomapsL) return Promise.resolve(); if (pmP) return pmP;
  pmP = new Promise((ok, bad) => { const js = document.createElement('script'); js.src = 'lib/protomaps-leaflet.js?v=1'; js.onload = ok; js.onerror = e => { pmP = null; bad(e); }; document.head.appendChild(js); }); return pmP; }
async function mapInfoGet() {
  if (navigator.onLine) try { const j = await px('/v1/map/info'); if (j && j.file) { SET.mapInfo = { file: String(j.file), maxzoom: +j.maxzoom || 14 }; saveSet(); } } catch (e) { /* letzter bekannter Stand */ }
  return SET.mapInfo || null;
}
async function osmLayer(attr) {
  if (!MAPP()) return null;
  try { await loadProtomaps(); const info = await mapInfoGet(); if (!info) return null;
    const dark = window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches;
    return protomapsL.leafletLayer({ url: `${MAPP()}/v1/map/{z}/{x}/{y}.mvt?v=${encodeURIComponent(info.file)}`, flavor: dark ? 'dark' : 'light', lang: EN ? 'en' : 'de', maxDataZoom: info.maxzoom, maxZoom: 19,
      attribution: TX('Karte', 'Map') + ': <a href="https://protomaps.com">Protomaps</a> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>; ' + attr });
  } catch (e) { return null; }
}
function vpInitMap() {
  if (vpMap) { vpMap.invalidateSize(); return; }
  loadLeaflet().then(async () => {
    if (vpMap || !R) return;
    vpMap = L.map('vpMap', { zoomControl: true });
    if (POS) vpMap.setView([POS.lat, POS.lon], 14); else vpFitAhead(true);
    const osmAttr = TX('Orte', 'Places') + ' © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, Refill: <a href="https://kartevonmorgen.org/">Karte von morgen</a>';
    // Offline-Karte: eigene OSM-Karte, wenn der Dienst-Server sie hat, sonst Esri
    const osm = await osmLayer(osmAttr);
    if (!vpMap) return;
    const esri = osm || L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, crossOrigin: true, attribution: TX('Karte', 'Map') + ' © Esri, HERE, Garmin, © OpenStreetMap; ' + osmAttr });
    let goog = null;
    if (PXCAP.map && PXCAP.mapsKey && navigator.onLine && SET.mapBase !== 'esri') {
      try { await loadGoogleMaps(PXCAP.mapsKey); goog = L.gridLayer.googleMutant({ type: 'roadmap', maxZoom: 19, attribution: osmAttr }); } catch (e) { goog = null; }
    }
    if (!vpMap) return;
    (goog || esri).addTo(vpMap); vpGoogle = !!goog;
    if (goog) {
      L.control.layers({ 'Google': goog, [osm ? 'OpenStreetMap (offline)' : 'Esri (offline)']: esri }, null, { position: 'topright' }).addTo(vpMap);
      vpMap.on('baselayerchange', e => { vpGoogle = e.layer === goog; SET.mapBase = vpGoogle ? 'google' : 'esri'; saveSet(); vpMap.closePopup(); });
    }
    vpRouteAll = L.polyline(routePts(0, R.total), { color: '#d7193c', weight: 3, opacity: .55 }).addTo(vpMap);
    vpLayer = L.layerGroup().addTo(vpMap);
    vpMap.on('moveend', () => { setTimeout(() => vpMapUpdate(), 0); vpNeedSoon(); });
    vpShowMe(); vpMapUpdate();
  }).catch(() => { $('vpMapNote').textContent = TX('Karte konnte nicht geladen werden. Die Liste unten geht trotzdem.', 'The map could not be loaded. The list below still works.'); });
}
function vpFitAhead(quiet) { if (!vpMap) return; const k0 = vpK0(), pts = routePts(k0, k0 + SET.vp.ahead); if (POS) pts.push([POS.lat, POS.lon]); vpMap.fitBounds(L.latLngBounds(pts), { padding: [24, 24], maxZoom: 15, animate: !quiet }); }
function vpMapUpdate(force) {
  if (!vpMap || !vpMap._loaded) return;
  const k0 = vpK0(), ra = routePts(k0, k0 + SET.vp.ahead);
  if (vpRouteAhead) vpRouteAhead.setLatLngs(ra); else vpRouteAhead = L.polyline(ra, { color: '#d7193c', weight: 6, opacity: .9 }).addTo(vpMap);
  // Ein Ort mit offenem Popup bleibt stehen: Leaflet verschiebt die Karte beim Öffnen, damit das Popup
  // ganz zu sehen ist (moveend). Würde der Marker dabei neu gezeichnet, ginge das Popup gleich wieder zu.
  let keep = null; vpLayer.eachLayer(l => { if (!keep && l.isPopupOpen && l.isPopupOpen()) keep = l; });
  vpLayer.eachLayer(l => { if (l !== keep) vpLayer.removeLayer(l); }); vpMarkers = {}; if (keep) vpMarkers[keep._vpid] = keep;
  const z = vpMap.getZoom(), b = vpMap.getBounds().pad(0.1); let pts, note = '';
  if (z >= 12) { pts = vpFiltered().filter(p => b.contains([p.lat, p.lon])); if (pts.length > 400) { pts = pts.slice(0, 400); note = TX('Viele Orte hier, näher heranzoomen.', 'Lots of places here, zoom in closer.'); } }
  else { pts = vpAheadList(); note = TX('Herausgezoomt: nur die Orte der Vorausschau. Näher heranzoomen zeigt alle.', 'Zoomed out: only places in the look-ahead. Zoom in to see all.'); }
  if (force != null && POIS && !pts.some(p => p.id === force)) pts.push(POIS[force]);
  pts.forEach(p => { if (keep && keep._vpid === p.id) return; const c = VPC[p.c], st = vpSt(p);
    const ico = L.divIcon({ className: '', html: `<div class="vpi" style="background:${c[3]}">${c[2]}</div>`, iconSize: [30, 30], iconAnchor: [15, 15], popupAnchor: [0, -14] });
    vpMarkers[p.id] = L.marker([p.lat, p.lon], { icon: ico, title: vpName(p) }).bindPopup(`<b>${esc(vpName(p))}</b><br>${c[1]} · ${C.DU()} ${C.kmf(p.km)} · ${vpOffTxt(p)}` + (p.km >= k0 ? TX(`<br>noch ${C.kmf(p.km - k0)} ${C.DU()}`, `<br>${C.kmf(p.km - k0)} ${C.DU()} to go`) : '') +
      (st.txt ? `<br><span class="${ohCls(st)}">${esc(st.txt)}</span>` : '') + (p.oh && p.c !== 0 ? `<br><small>${esc(p.oh)}</small>` : '') +
      (vpHoursOk(p) ? `<div class="gh" data-ghout="${p.id}"><button type="button" class="ghb" data-gh="${p.id}">${TX('Öffnungszeiten von Google', 'Opening hours from Google')}</button></div>` : '') +
      `<br><a href="${vpPlaceUrl(p)}"${IS_ANDROID ? '' : ' target="_blank" rel="noopener"'}>${TX('Ort ansehen (Google Maps)', 'View place (Google Maps)')}</a>` +
      (p.c !== 0 && p.c !== 8 ? (vpFoodStopAt(p) ? `<div class="gh stopw"><small>${TX('✓ 🍴 als Essensstopp eingeplant', '✓ 🍴 planned as food stop')}</small></div>` : `<div class="gh stopw"><button type="button" class="ghb stop" data-addstop="${p.id}" aria-label="${TX('Als Essensstopp übernehmen', 'Add as food stop')}"><span class="plus" aria-hidden="true">+</span>${TX('Essensstopp', 'Food stop')}</button></div>`) : '')).addTo(vpLayer);
    vpMarkers[p.id]._vpid = p.id; });
  $('vpMapNote').textContent = (POS ? TX(`Du: blauer Punkt (${C.fmtClock(POS.t)}). `, `You: blue dot (${C.fmtClock(POS.t)}). `) : SET.gps ? TX('Warte auf GPS … ', 'Waiting for GPS … ') : TX('GPS ist aus: „Meine Position“ tippen. ', 'GPS is off: tap “My position”. ')) + note;
}
// Öffnungszeiten von Google nur auf der Google-Karte (Google-Bedingungen) und nicht für Wasserstellen und Friedhöfe.
// Ergebnisse bleiben nur bis zum Neuladen der App im Speicher, gespeichert wird nichts.
const vpHoursOk = p => vpGoogle && PXCAP.hours && PROXY() && p.c !== 0 && p.c !== 8;
const GH = new Map();
function ghHtml(p, g) {
  if (!g) return `<small>${TX('Bei Google nicht gefunden.', 'Not found on Google.')}</small>`;
  if (g.err) return `<small>${TX('Google gerade nicht erreichbar.', 'Google can’t be reached right now.')}</small>`;
  const t = vpEta(p.km), o = g.oh ? C.ohAt(g.oh, t ?? Date.now()) : { open: null, txt: '' };
  const when = t == null ? TX('jetzt', 'now') : vpRacing() ? TX(`bei Ankunft ca. ${C.fmtClock(t)}`, `on arrival approx. ${C.fmtClock(t)}`) : TX(`laut Plan ${C.fmtT(t)}`, `per plan ${C.fmtT(t)}`);
  const closed = /CLOSED_PERMANENTLY|CLOSED_TEMPORARILY/.test(g.status || '');
  return `<b>Google${g.name ? ': ' + esc(g.name) : ''}</b><br>` +
    (closed ? `<span class="oh-closed">${TX('laut Google geschlossen', 'closed according to Google')}</span>` : o.open != null ? `<span class="${ohCls(o)}">${esc(when)}: ${esc(o.txt)}</span>` : `<small>${TX('keine Öffnungszeiten bei Google', 'no opening hours on Google')}</small>`) +
    (g.week && g.week.length ? `<br><small>${g.week.map(esc).join('<br>')}</small>` : '') +
    (g.url ? `<br><small><a href="${esc(g.url)}" target="_blank" rel="noopener">${TX('Quelle', 'Source')}: Google Maps</a></small>` : `<br><small>${TX('Quelle', 'Source')}: Google Maps</small>`);
}
// Leaflet hält Klicks im Popup von document fern, darum in der Capture-Phase lauschen
document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('[data-gh]'); if (b && !b.disabled) ghClick(b); }, true);
document.addEventListener('click', e => { const b = e.target.closest && e.target.closest('[data-addstop]'); if (b && !b.disabled) vpAddFoodStop(b.dataset.addstop); }, true);
// Verpflegungsort als Essensstopp in die Strecke übernehmen (nach Rückfrage mit Dauer)
const vpFoodStopAt = p => (ROUTE.stops || []).some(s => s.type === 'food' && s.km != null && Math.abs(s.km - p.km) < 0.3 && (s.poi === p.id || s.lat == null || Math.hypot(s.lat - p.lat, s.lon - p.lon) < 0.002));
function vpAddFoodStop(id) {
  if (!POIS || !ROUTE) return;
  const p = POIS.find(x => String(x.id) === String(id)); if (!p) return;
  const nm = vpName(p), a = prompt(TX(`„${nm}“ (${C.DU()} ${C.kmf(p.km)}) als Essensstopp übernehmen?\n\nWie lange willst du dort bleiben? Minuten:`, `Add “${nm}” (${C.DU()} ${C.kmf(p.km)}) as a food stop?\n\nHow long do you want to stay there? Minutes:`), '30');
  if (a == null) return;
  const min = parseFloat(String(a).replace(',', '.'));
  if (!(min > 0 && min <= 600)) { alert(TX('Bitte die Dauer in Minuten angeben, z. B. 30.', 'Please enter the duration in minutes, e.g. 30.')); return; }
  ROUTE.stops = ROUTE.stops || [];
  ROUTE.stops.push({ type: 'food', name: nm, hours: Math.round(min / 60 * 100) / 100, km: p.km, off: p.off, lat: p.lat, lon: p.lon, label: nm, poi: p.id });
  saveRoute(); R = C.Route(ROUTE); render();
  if (vpMap) { vpMap.closePopup(); vpMapUpdate(); }
  alert(TX(`Essensstopp „${nm}“ mit ${C.dur(min * MIN)} eingeplant. Ändern oder löschen geht in den Einstellungen.`, `Food stop “${nm}” planned for ${C.dur(min * MIN)}. You can change or delete it in the settings.`));
}
async function ghClick(b) {
  if (!POIS) return;
  const p = POIS.find(x => String(x.id) === b.dataset.gh); if (!p) return;
  const box = b.closest('[data-ghout]'); b.disabled = true; b.textContent = TX('frage Google …', 'asking Google …');
  let g = GH.get(p.id);
  if (g === undefined) {
    try { const j = await px(`/v1/hours?q=${encodeURIComponent(p.name || VPC[p.c][1])}&lat=${p.lat.toFixed(5)}&lon=${p.lon.toFixed(5)}`); g = j.found ? j : null; GH.set(p.id, g); }
    catch (x) { g = { err: true }; }
  }
  if (!box.isConnected) return; box.innerHTML = ghHtml(p, g);
  // Größe des Popups anpassen, ohne den Inhalt neu zu setzen (update() würde ihn überschreiben)
  const pp = vpMap && vpMap._popup; if (pp && pp.isOpen() && pp._updateLayout) { pp._updateLayout(); pp._updatePosition(); }
}
function vpShowMe() { if (!vpMap || !POS) return; const ll = [POS.lat, POS.lon];
  if (!vpMeM) { vpAcc = L.circle(ll, { radius: POS.acc || 30, color: '#2f7fd8', weight: 1, fillOpacity: .12, interactive: false }).addTo(vpMap);
    vpMeM = L.marker(ll, { icon: L.divIcon({ className: '', html: '<div class="vpme"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), zIndexOffset: 1000, title: TX('Deine Position', 'Your position') }).addTo(vpMap); }
  else { vpMeM.setLatLng(ll); vpAcc.setLatLng(ll).setRadius(POS.acc || 30); } }
$('vpMe').addEventListener('click', () => { if (!SET.gps) gpsOn(true); if (!navigator.geolocation) return; $('vpMapNote').textContent = TX('suche Position …', 'finding position …');
  navigator.geolocation.getCurrentPosition(p => { POS = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() }; vpShowMe(); if (vpMap) vpMap.setView([POS.lat, POS.lon], Math.max(vpMap.getZoom(), 14)); vpMapUpdate(); },
    e => { $('vpMapNote').textContent = e.code === 1 ? TX('GPS nicht erlaubt (Einstellungen des Handys)', 'GPS not allowed (phone settings)') : TX('kein GPS-Empfang', 'no GPS signal'); }, { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 }); });
$('vpFit').addEventListener('click', () => vpFitAhead());
function vpCommand(text, force) {
  const t = text.toLowerCase();
  if (!force && !/n(ä|ae)chst|wo (ist|gibt)|wo kann|\bnext\b|nearest|where (is|can|are)/.test(t)) return false;
  const ci = VPC.findIndex(c => c[4].test(t));
  if (!force && ci < 0 && !/verpflegung|essen|was zu|refill|\bfood\b|something to eat/.test(t)) return false;
  if (!POIS || !POIS.length) { show({ title: TX('Verpflegung', 'Refill'), big: '–', lines: [TX('Die Verpflegungsorte sind noch nicht geladen (Reiter „Refill“).', 'The refill places are not loaded yet (“Refill” tab).')], speak: TX('Die Verpflegungsorte sind noch nicht geladen.', 'The refill places are not loaded yet.') }); return true; }
  const k0 = vpK0(), lab = ci < 0 ? TX('Verpflegung', 'Refill') : VPC[ci][1], tit = TX(`${lab} voraus`, `${lab} ahead`);
  const cand = POIS.filter(p => (ci < 0 ? SET.vp.cats.includes(VPC[p.c][0]) : p.c === ci) && p.off <= Math.max(SET.vp.off, 150) && p.km >= k0 - 0.2);
  if (!cand.length) { show({ title: tit, big: '–', lines: [TX('Bis ins Ziel nichts gefunden.', 'Nothing found up to the finish.')], speak: TX(`Keine ${lab} mehr gefunden.`, `No more ${lab.toLowerCase()} found.`) }); return true; }
  const p = cand[0], st = vpSt(p), d = Math.max(0, p.km - k0), lines = [`${vpName(p)}, ${VPC[p.c][1]}, ${C.DU()} ${C.kmf(p.km)}, ${vpOffTxt(p)}.`];
  if (st.txt) lines.push(st.txt);
  let sp = TX(`${VPC[p.c][1]} in ${C.kmf(d)} ${C.IMP ? 'Meilen' : 'Kilometern'}${p.name ? ': ' + p.name : ''}. ${st.open === false ? 'Bei Ankunft wohl geschlossen.' : st.open ? 'Bei Ankunft offen.' : ''}`,
    `${VPC[p.c][1]} in ${C.kmf(d)} ${C.IMP ? 'miles' : 'kilometres'}${p.name ? ': ' + p.name : ''}. ${st.open === false ? 'Probably closed when you get there.' : st.open ? 'Open when you get there.' : ''}`);
  if (st.open === false) { const q = cand.slice(1, 200).find(x => vpSt(x).open === true); if (q) { lines.push(TX(`Nächste offene: ${vpName(q)}, in ${C.kmf(q.km - k0)} ${C.DU()} (${C.DU()} ${C.kmf(q.km)}).`, `Next open one: ${vpName(q)}, in ${C.kmf(q.km - k0)} ${C.DU()} (${C.DU()} ${C.kmf(q.km)}).`)); sp += TX(` Die nächste offene in ${C.kmf(q.km - k0)} Kilometern.`, ` The next open one in ${C.kmf(q.km - k0)} kilometres.`); } }
  show({ title: tit, big: `in ${C.kmf(d)} ${C.DU()}`, lines, speak: sp }); return true;
}

// ---------- intervals.icu ----------
async function iv(r, path) {
  const res = await fetch('https://intervals.icu/api/v1' + path, { headers: { Authorization: 'Basic ' + btoa('API_KEY:' + r.ivKey.trim()) } });
  if (res.status === 401 || res.status === 403) throw new Error(TX('Schlüssel ungültig', 'Invalid key'));
  if (!res.ok) throw new Error(TX('intervals.icu antwortet mit Fehler ', 'intervals.icu responded with error ') + res.status);
  return res.json();
}
const isoDay = t => new Date(t).toISOString().slice(0, 10);
async function ivProfile(r) {
  const a = await iv(r, '/athlete/0');
  r.ivId = a.id; r.ivName = a.name || '';
  let w = a.icu_weight || a.weight || null;
  try { const wl = await iv(r, `/athlete/${a.id}/wellness?oldest=${isoDay(Date.now() - 120 * 864e5)}&newest=${isoDay(Date.now())}`);
    const last = (wl || []).filter(x => x.weight).pop(); if (last) w = last.weight; } catch (e) {}
  if (w) r.weight = Math.round(w * 10) / 10;
  if (a.height) r.height = a.height < 3 ? Math.round(a.height * 100) : Math.round(a.height);
  if (!r.name && a.name) r.name = a.name.split(' ')[0];
  return a;
}
async function ivCalibrate(r) {
  if (!r.ivId) await ivProfile(r);
  const acts = await iv(r, `/athlete/${r.ivId}/activities?oldest=${isoDay(Date.now() - 3 * 365 * 864e5)}&newest=${isoDay(Date.now())}`);
  const rides = (acts || []).filter(a => /Ride/.test(a.type || '') && !/Virtual/.test(a.type || '') && !a.trainer);
  const rows = rides.map(a => ({ km: (a.distance || 0) / 1000, hm: a.total_elevation_gain || 0, h: (a.moving_time || 0) / 3600,
    kj: a.icu_joules ? a.icu_joules / 1000 : a.kilojoules || (a.icu_average_watts && a.moving_time ? a.icu_average_watts * a.moving_time / 1000 : 0),
    T: a.average_temp ?? a.avg_temp ?? null }));
  const f = C.fitModel(rows, r.weight);
  return { f, rides: rides.length, long: rows.filter(x => x.h >= 3).length };
}

// ---------- Ortssuche (Geoapify über den Dienst-Server, sonst OpenStreetMap Nominatim) ----------
async function geocode(name, R0) {
  let bb = '';
  let s = 90, w = 180, n = -90, e = -180;
  if (R0) { for (let i = 0; i < R0.N; i += 20) { s = Math.min(s, R0.T.lat[i]); n = Math.max(n, R0.T.lat[i]); w = Math.min(w, R0.T.lon[i]); e = Math.max(e, R0.T.lon[i]); } bb = `&viewbox=${w - .3},${n + .3},${e + .3},${s - .3}`; }
  if (PLP()) return px(`/v1/geocode?q=${encodeURIComponent(name)}${R0 ? `&bbox=${[w - .3, s - .3, e + .3, n + .3].map(x => x.toFixed(4)).join(',')}` : ''}`);
  const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&accept-language=${EN ? 'en' : 'de'}&q=${encodeURIComponent(name)}${bb}`);
  if (!r.ok) throw new Error(TX('Ortssuche nicht erreichbar', 'Place search not reachable'));
  return (await r.json()).map(x => ({ label: x.display_name.split(',').slice(0, 3).join(','), lat: +x.lat, lon: +x.lon }));
}
// Ort für einen Stopp bei km k: nächster Ort, durch den die Strecke führt, höchstens 3 km davor oder danach
// (OpenStreetMap über Overpass, Regel in C.pickPlace). Kein Treffer -> null, dann bleibt nur die Kilometerangabe stehen.
async function placeNear(R0, k) {
  const [la, lo] = R0.posAt(k);
  const q = `[out:json][timeout:20];node(around:3700,${la.toFixed(5)},${lo.toFixed(5)})[place~"^(city|town|village|hamlet)$"][name];out body;`;
  let els = null;
  for (let j = 0; j < OVP.length && !els; j++) {
    const n = (ovpBest + j) % OVP.length, ac = new AbortController(), to = setTimeout(() => ac.abort(), 25000);
    try { const r = await fetch(OVP[n], { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ac.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status); els = (await r.json()).elements || []; ovpBest = n; } catch (e) {} finally { clearTimeout(to); }
  }
  if (els) return C.pickPlace(els, R0, k);
  // Overpass nicht erreichbar: Nominatim, Ortsteil oder Ort, in dem der Punkt selbst liegt
  const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=16&accept-language=${EN ? 'en' : 'de'}&lat=${la.toFixed(5)}&lon=${lo.toFixed(5)}`);
  if (!r.ok) return null;
  const a = (await r.json()).address || {}, nm = a.hamlet || a.village || a.town || a.city;
  return nm ? { name: nm, km: k, off: 0 } : null;
}
// „km 450“, „mi 280“, „450“ (Zahl allein in der eingestellten Einheit)
const KM_RE = /^(km|mi|miles?|meilen?)?\s*(\d+(?:[.,]\d+)?)\s*(km|mi|miles?|meilen?)?$/i;
const reKm = m => { const v = parseFloat(m[2].replace(',', '.')), u = (m[1] || m[3] || '').toLowerCase(); return u ? (u === 'km' ? v : v * C.MI) : C.fromDU(v); };
// Stopp auflösen: "km 450", "450" oder Ortsname -> {km, off, lat, lon, cands}
async function resolveStop(st, R0, minKm) {
  const m = st.name.trim().match(KM_RE);
  if (m) { const k = Math.min(R0.total, reKm(m)); const [la, lo] = R0.posAt(k);
    const pl = await placeNear(R0, k).catch(() => null);
    Object.assign(st, { km: k, off: 0, lat: la, lon: lo, label: pl ? (Math.abs(pl.km - k) >= 0.5 ? `${pl.name} (${C.DU()} ${C.kmf(pl.km)})` : pl.name) : '', place: pl ? pl.name : null, cands: null }); return st; }
  st.place = null;
  const c = await geocode(st.name, R0);
  if (!c.length) throw new Error(TX(`„${st.name}“ nicht gefunden`, `“${st.name}” not found`));
  const ranked = c.map(x => ({ ...x, ...R0.locate(x.lat, x.lon, minKm) })).sort((a, b) => a.off - b.off);
  const b = ranked[0]; Object.assign(st, { km: b.km, off: b.off, lat: b.lat, lon: b.lon, label: b.label, cands: ranked.slice(0, 5) });
  return st;
}
const stopInfo = s => s.km == null ? `<small class="warn">${TX('Ort noch nicht gesucht', 'Place not searched yet')}</small>` : `<small class="${s.off > 5000 ? 'warn' : ''}">${s.label ? esc(s.label) + ': ' : ''}${C.DU()} ${C.kmf(s.km)}${s.off > 300 ? TX(`, ${C.kmf(s.off / 1000)} ${C.DU()} abseits`, `, ${C.kmf(s.off / 1000)} ${C.DU()} off route`) : TX(', an der Strecke', ', on the route')}</small>`;

// Editor für Schlaf- und Essensstopps (Einführung und Einstellungen)
const FOOD_H = 0.5, SLEEP_H = 5;
function stopEditor(box, stops, R0, onChange) {
  const draw = () => {
    box.innerHTML = stops.map((s, i) => `<div class="stop${s.type === 'food' ? ' food' : ''}" data-i="${i}"><select data-f="type" aria-label="${TX('Art des Stopps', 'Type of stop')}"><option value="sleep"${s.type !== 'food' ? ' selected' : ''}>🛏 ${TX('Schlafstopp', 'Sleep stop')}</option><option value="food"${s.type === 'food' ? ' selected' : ''}>🍴 ${TX('Essensstopp', 'Food stop')}</option></select><div class="sh"><input data-f="name" value="${esc(s.name)}" placeholder="${TX('Ort, z. B. Cham oder km 450', 'Place, e.g. Cham or km 450')}" aria-label="${TX('Ort', 'Place')}"><input data-f="hours" type="number" inputmode="decimal" step="0.25" min="0" value="${s.hours ?? ''}" placeholder="${TX('Std.', 'hrs')}" aria-label="${TX('Standzeit in Stunden', 'Stop time in hours')}"><button type="button" data-x="${i}" aria-label="${TX('Stopp entfernen', 'Remove stop')}">×</button></div>
      ${stopInfo(s)}${s.cands && s.cands.length > 1 ? `<select data-f="cand" aria-label="${TX('Anderen Treffer wählen', 'Choose another match')}">${s.cands.map((c, j) => `<option value="${j}"${c.lat === s.lat && c.lon === s.lon ? ' selected' : ''}>${esc(c.label)} (${C.DU()} ${C.kmi(c.km)}, ${C.kmf(c.off / 1000)} ${C.DU() + TX(' abseits', ' off route')})</option>`).join('')}</select>` : ''}
      <button type="button" class="ssave" data-save="${i}">${s.km == null ? TX('Speichern und Ort suchen', 'Save and find place') : TX('Gespeichert ✓', 'Saved ✓')}</button></div>`).join('') +
      `<div class="row"><button type="button" data-add="sleep">+ ${TX('Schlafstopp', 'Sleep stop')}</button><button type="button" data-add="food">+ ${TX('Essensstopp', 'Food stop')}</button>${stops.length ? `<button type="button" data-find="1">${TX('Orte suchen', 'Find places')}</button>` : ''}</div><p class="err" data-err></p>`;
  };
  box.oninput = e => { const d = e.target.closest('.stop'); if (!d) return; const s = stops[+d.dataset.i], f = e.target.dataset.f;
    if (f === 'name') { s.name = e.target.value; s.km = null; s.cands = null; s.place = null; const b = d.querySelector('[data-save]'); if (b) b.textContent = TX('Speichern und Ort suchen', 'Save and find place'); } if (f === 'hours') s.hours = parseFloat(e.target.value.replace(',', '.')) || 0; if (f === 'note') s.note = e.target.value; onChange && onChange(false); };
  box.onchange = e => { const d = e.target.closest('.stop'); if (!d) return; const s = stops[+d.dataset.i];
    if (e.target.dataset.f === 'type') { const was = s.type === 'food' ? 'food' : 'sleep', t = e.target.value; s.type = t;
      if (t !== was && (s.hours == null || s.hours === (was === 'food' ? FOOD_H : SLEEP_H))) s.hours = t === 'food' ? FOOD_H : SLEEP_H; draw(); onChange && onChange(true); }
    if (e.target.dataset.f === 'cand') { const c = s.cands[+e.target.value]; Object.assign(s, { km: c.km, off: c.off, lat: c.lat, lon: c.lon, label: c.label }); draw(); onChange && onChange(true); }
    if (e.target.dataset.f === 'name') findAll(); if (e.target.dataset.f === 'hours') onChange && onChange(true); };
  box.onclick = async e => {
    if (e.target.dataset.add) { const t = e.target.dataset.add === 'food' ? 'food' : 'sleep'; stops.push({ type: t, name: '', hours: t === 'food' ? FOOD_H : SLEEP_H, km: null }); draw(); box.querySelectorAll('[data-f=name]')[stops.length - 1].focus(); }
    if (e.target.dataset.x != null) { stops.splice(+e.target.dataset.x, 1); draw(); onChange && onChange(true); }
    if (e.target.dataset.find) findAll();
    if (e.target.dataset.save != null) saveOne(+e.target.dataset.save);
  };
  // Speichern: diesen Stopp neu nachschlagen (auch wenn schon einmal gefunden) und übernehmen
  async function saveOne(i) {
    const s = stops[i], err = box.querySelector('[data-err]'); if (!s) return;
    if (!s.name.trim()) { err.textContent = TX('Bitte einen Ort oder Kilometer eintragen.', 'Please enter a place or kilometre.'); return; }
    const prev = stops.slice(0, i).reduce((a, x) => x.km != null ? x.km : a, 0);
    err.textContent = TX(`suche ${s.name} …`, `searching ${s.name} …`); let msg = '';
    try { s.km = null; s.cands = null; s.place = null; await resolveStop(s, R0, prev); } catch (x) { msg = x.message; }
    draw(); box.querySelector('[data-err]').textContent = msg; onChange && onChange(true);
  }
  async function findAll() {
    const err = box.querySelector('[data-err]'); err.textContent = ''; let prev = 0, bad = [];
    for (const s of stops) { if (!s.name.trim()) continue; if (s.km == null || (s.place === undefined && KM_RE.test(s.name.trim()))) { try { err.textContent = TX(`suche ${s.name} …`, `searching ${s.name} …`); await resolveStop(s, R0, prev); await new Promise(r => setTimeout(r, 1100)); } catch (x) { bad.push(x.message); } } if (s.km != null) prev = s.km; }
    draw(); box.querySelector('[data-err]').textContent = bad.join('. '); onChange && onChange(true);
    return !bad.length;
  }
  draw();
  return { findAll, draw };
}

// ---------- Einstellungen ----------
const tzList = () => { try { return Intl.supportedValuesOf('timeZone'); } catch (e) { return ['Europe/Berlin', 'Europe/London', 'Europe/Lisbon', 'Europe/Helsinki', 'America/New_York', 'America/Los_Angeles']; } };
const sizeOf = r => { try { return new Blob([JSON.stringify(r)]).size; } catch (e) { return 0; } };
const kb = b => b > 1e6 ? `${String((b / 1e6).toFixed(1)).replace('.', EN ? '.' : ',')} MB` : `${Math.round(b / 1e3)} KB`;
// ---------- Feature-Drop-Katalog (Daten in js/news.js) ----------
// „Neu“-Marke, solange der neueste Drop seit dem letzten Aufklappen nicht gesehen wurde.
function renderNews() {
  const N = Array.isArray(window.TONTTU_NEWS) ? window.TONTTU_NEWS : [], box = $('newsBox'); if (!box) return;
  const fmt = d => new Date(d + 'T12:00:00').toLocaleDateString(LOC, { day: 'numeric', month: 'long', year: 'numeric' });
  // Englisch: x.en = Überschrift, je Eintrag [Titel, Text, title, text]
  $('newsList').innerHTML = N.map(x => `<section class="fdrop"><h3>${esc(EN && x.en ? x.en : x.t)}</h3><time datetime="${esc(x.d)}">${esc(fmt(x.d))}</time><ul>${x.items.map(([a, b, ea, eb]) => `<li><b>${esc(EN && ea ? ea : a)}:</b> ${esc(EN && eb ? eb : b)}</li>`).join('')}</ul></section>`).join('');
  const key = N.length ? N[0].d + '|' + N[0].t : '';
  $('newsDot').hidden = !key || SET.newsSeen === key;
  box.ontoggle = () => { if (box.open && key && SET.newsSeen !== key) { SET.newsSeen = key; saveSet(); $('newsDot').hidden = true; } };
}
renderNews();

async function renderSettings() {
  ROUTES = await dbAll();
  $('routeList').innerHTML = ROUTES.sort((a, b) => a.created - b.created).map(r => `<li class="${ROUTE && r.id === ROUTE.id ? 'on' : ''}"><input type="radio" name="ract" value="${r.id}"${ROUTE && r.id === ROUTE.id ? ' checked' : ''} aria-label="${esc(r.name)} ${TX('aktiv', 'active')}"><span><b>${esc(r.name)}</b><small>${C.kmi(r.track.total)} ${C.DU()} · ${C.hmf(r.track.asc[r.track.N - 1])} ${C.HM()} · ${(r.stops || []).filter(s => s.type !== 'food').length} ${TX('Schlafstopps', 'sleep stops')}${(r.stops || []).some(s => s.type === 'food') ? ` · ${(r.stops || []).filter(s => s.type === 'food').length} ${TX('Essensstopps', 'food stops')}` : ''} · ${kb(sizeOf(r))}</small></span><span><button type="button" data-rexp="${r.id}" aria-label="${TX('Exportieren', 'Export')}">⤓</button> <button type="button" data-rdel="${r.id}" aria-label="${TX('Löschen', 'Delete')}">🗑</button></span></li>`).join('');
  // Höchstens MAX_ROUTES Strecken, damit Speicher und Liste übersichtlich bleiben
  const full = ROUTES.length >= MAX_ROUTES; $('routeNew').disabled = $('routeImport').disabled = full;
  $('routeMax').textContent = full ? TX(`Du hast ${MAX_ROUTES} Strecken, mehr gehen nicht. Lösch zuerst eine alte Strecke (🗑), dann kannst du eine neue anlegen.`, `You have ${MAX_ROUTES} routes, that’s the maximum. Delete an old route first (🗑), then you can add a new one.`)
    : TX(`Höchstens ${MAX_ROUTES} Strecken. Für eine neue Strecke lösch am besten eine alte, die du nicht mehr brauchst (🗑).`, `Up to ${MAX_ROUTES} routes. For a new route, best delete an old one you no longer need (🗑).`);
  $('routeMax').classList.toggle('warn', full);
  renderRouteSet(); renderRiderSet(); renderPackEdit();
  $('tts').checked = !!SET.tts; $('wake').checked = !!SET.wake; renderVoice();
  renderQSet(); renderProxy();
}
function renderQSet() {
  $('qSet').innerHTML = QS.map(([k, a]) => `<label><input type="checkbox" data-qk="${k}"${SET.qHide.includes(k) ? '' : ' checked'}> ${a}</label>`).join('');
}
$('qSet').addEventListener('change', e => { const k = e.target.dataset.qk; if (!k) return;
  SET.qHide = SET.qHide.filter(x => x !== k); if (!e.target.checked) SET.qHide.push(k); saveSet(); buildGrid(); });
function renderProxy(msg) {
  $('proxyIn').value = SET.proxy || '';
  $('proxyInfo').textContent = msg || (PROXY() ? TX(`Dienst-Server ${PROXY()}${SET.proxy ? '' : ' (fest eingestellt)'}. Wetter: ${PXCAP.weather ? 'Apple WeatherKit' : 'Open-Meteo'}. Orte und Ortssuche: ${PXCAP.places ? 'Geoapify' : 'Overpass und Nominatim'}${PXCAP.poi ? ', Verpflegungsorte in Europa aus eigenen Orte-Kacheln' : ''}. Karte: ${PXCAP.map ? 'Google' : PXCAP.basemap ? 'eigene OpenStreetMap-Karte' : 'Esri'}${PXCAP.map && PXCAP.basemap ? ', offline die eigene OpenStreetMap-Karte' : ''}${PXCAP.hours ? ', Öffnungszeiten von Google beim Antippen' : ''}.`,
    `Service server ${PROXY()}${SET.proxy ? '' : ' (built in)'}. Weather: ${PXCAP.weather ? 'Apple WeatherKit' : 'Open-Meteo'}. Places and place search: ${PXCAP.places ? 'Geoapify' : 'Overpass and Nominatim'}${PXCAP.poi ? ', refill places in Europe from our own place tiles' : ''}. Map: ${PXCAP.map ? 'Google' : PXCAP.basemap ? 'own OpenStreetMap map' : 'Esri'}${PXCAP.map && PXCAP.basemap ? ', offline our own OpenStreetMap map' : ''}${PXCAP.hours ? ', opening hours from Google on tap' : ''}.`)
    : TX('Kein Dienst-Server: Wetter von Open-Meteo, Orte von Overpass, Ortssuche von Nominatim (nur für private Nutzung).', 'No service server: weather from Open-Meteo, places from Overpass, place search from Nominatim (private use only).'));
}
$('proxySave').addEventListener('click', async () => {
  const v = $('proxyIn').value.trim().replace(/\/+$/, '');
  if (v && !/^https:\/\/[^\s/]+/.test(v)) return renderProxy(TX('Bitte eine Adresse mit https:// eingeben.', 'Please enter an address starting with https://.'));
  SET.proxy = v; saveSet(); WIND = null;
  if (!v) return renderProxy();
  renderProxy(TX('Prüfe …', 'Checking …'));
  try { const c = await pxPing();
    renderProxy(TX(`Verbunden. Wetter: ${c.weather ? (c.wsrc === 'met' ? 'MET Norway' : 'Apple WeatherKit') : 'weiter Open-Meteo'}. Orte und Ortssuche: ${c.places ? 'Geoapify' : 'weiter Overpass und Nominatim (kein Geoapify-Schlüssel)'}. Eigene Orte-Kacheln: ${c.poi ? 'ja' : 'nein'}. Karte: ${c.map ? 'Google' : c.basemap ? 'eigene OpenStreetMap-Karte' : 'Esri'}${c.map && c.basemap ? ', offline die eigene OpenStreetMap-Karte' : ''}. Öffnungszeiten von Google: ${c.hours ? 'ja' : 'nein'}.`,
      `Connected. Weather: ${c.weather ? (c.wsrc === 'met' ? 'MET Norway' : 'Apple WeatherKit') : 'still Open-Meteo'}. Places and place search: ${c.places ? 'Geoapify' : 'still Overpass and Nominatim (no Geoapify key)'}. Own place tiles: ${c.poi ? 'yes' : 'no'}. Map: ${c.map ? 'Google' : c.basemap ? 'own OpenStreetMap map' : 'Esri'}${c.map && c.basemap ? ', offline our own OpenStreetMap map' : ''}. Opening hours from Google: ${c.hours ? 'yes' : 'no'}.`)); vpReset();
    PIDX = null; if (dl && dl.running) { if (dl.part) vpWantLater = true; else dlAgain = true; dlStop(); } }
  catch (e) { PXCAP = { weather: false, places: false, map: false, hours: false, mapsKey: '' }; renderProxy(TX(`Nicht erreichbar (${e.message}). Bis das klappt, nutzt die App die freien Dienste.`, `Not reachable (${e.message}). Until it works, the app uses the free services.`)); }
});
$('proxyOff').addEventListener('click', () => { SET.proxy = ''; saveSet(); WIND = null; pxPing().catch(() => {}).then(() => renderProxy()); });
// Beim Start: zuletzt bekannte Fähigkeiten nehmen und mit Netz neu fragen
if (SET.pxCap && PROXY()) PXCAP = SET.pxCap;
// vpDownload wartet darauf, damit schon der erste Abruf weiß, ob es eigene Orte-Kacheln gibt
const pxStart = PROXY() && navigator.onLine ? pxPing().catch(() => {}) : null;
$('qAll').addEventListener('click', () => { SET.qHide = []; saveSet(); buildGrid(); renderQSet(); });
$('routeList').addEventListener('change', async e => { if (e.target.name !== 'ract') return; const r = await dbGet(e.target.value); if (r) { if (dl && dl.running) { dlStop(); dl.running = false; } useRoute(r); vpReset(); buildTabs(); renderAll(); renderSettings(); maybeDownload(); } });
$('routeList').addEventListener('click', async e => {
  const d = e.target.closest('[data-rdel]'), x = e.target.closest('[data-rexp]');
  if (x) { const r = await dbGet(x.dataset.rexp); const { race: _, ...rest } = r; const blob = new Blob([JSON.stringify({ ucbuddy: 1, route: rest })], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = (r.name || TX('strecke', 'route')).replace(/[^\wäöüÄÖÜß -]/g, '').trim() + '.ucbuddy.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }
  if (d) { if (!d.dataset.sure) { d.dataset.sure = 1; d.textContent = TX('Löschen?', 'Delete?'); setTimeout(() => { if (d.isConnected) { delete d.dataset.sure; d.textContent = '🗑'; } }, 3500); return; }
    await dbDel(d.dataset.rdel); ROUTES = await dbAll();
    if (ROUTE && ROUTE.id === d.dataset.rdel) { useRoute(ROUTES[0] || null); vpReset(); }
    if (!ROUTE) { startWizard(false); return; }
    buildTabs(); renderAll(); renderSettings(); }
});
const routesFull = () => ROUTES.length >= MAX_ROUTES && (alert(TX(`Es gehen höchstens ${MAX_ROUTES} Strecken. Lösch bitte zuerst eine alte Strecke.`, `You can have at most ${MAX_ROUTES} routes. Please delete an old route first.`)), true);
$('routeNew').addEventListener('click', () => { if (!routesFull()) startWizard(false); });
$('routeImport').addEventListener('click', () => { if (!routesFull()) $('importFile').click(); });
$('importFile').addEventListener('change', async e => { const f = e.target.files[0]; if (!f) return;
  try { const j = JSON.parse(await f.text()); if (!j.ucbuddy || !j.route || !j.route.track) throw new Error();
    const r = { ...j.route, id: uid(), created: Date.now(), race: null }; await dbPut(r); useRoute(r); vpReset(); buildTabs(); renderAll(); renderSettings(); alert(TX(`„${r.name}“ importiert und aktiviert.`, `“${r.name}” imported and activated.`)); }
  catch (x) { alert(TX('Die Datei ist kein Tonttu-Cycling-Export.', 'This file is not a Tonttu Cycling export.')); } e.target.value = ''; });
function renderRouteSet() {
  const box = $('routeSet'); if (!ROUTE) { box.innerHTML = ''; return; }
  const tz = ROUTE.tz || Intl.DateTimeFormat().resolvedOptions().timeZone;
  box.innerHTML = `<h2 class="sec">${TX('Aktive Strecke', 'Active route')}</h2><div class="box">
    <label class="fld"><span>${TX('Name des Vorhabens', 'Name of the ride')}</span><input id="rsName" value="${esc(ROUTE.name)}"></label>
    <div class="two"><label class="fld"><span>Start</span><input type="datetime-local" id="rsStart" value="${ROUTE.start ? C.msToZoned(ROUTE.start) : ''}"></label><label class="fld"><span>${TX('Geplante Ankunft', 'Planned arrival')}</span><input type="datetime-local" id="rsFin" value="${ROUTE.finish ? C.msToZoned(ROUTE.finish) : ''}"></label></div>
    <div class="two"><label class="fld"><span>${TX('Zeitzone', 'Time zone')}</span><select id="rsTz">${tzList().map(z => `<option${z === tz ? ' selected' : ''}>${z}</option>`).join('')}</select></label><label class="fld"><span>${TX('Zeitlimit (optional)', 'Time limit (optional)')}</span><input type="datetime-local" id="rsCut" value="${ROUTE.cutoff ? C.msToZoned(ROUTE.cutoff) : ''}"></label></div>
    <label class="fld" style="display:flex;gap:10px;align-items:center"><input type="checkbox" id="rsDraft"${ROUTE.draft ? ' checked' : ''}> ${TX('Im Windschatten fahren (Verbrauch −8 %)', 'Ride in the draft (energy −8 %)')}</label>
    <p class="hint" style="margin-top:-4px">${TX('Sinnvoll, wenn du als Pair oder im Team fährst und ihr euch vorne abwechselt.', 'Useful if you ride as a pair or team and take turns at the front.')}</p>
    <p class="hint">${R.timed ? TX(`Fahrzeit laut Plan: ${C.dur(R.ride)} für ${C.kmi(R.total)} ${C.DU()}, Standzeiten ${C.dur(R.allStops.reduce((a, s) => a + (+s.hours || 0), 0) * H)}.`, `Planned riding time: ${C.dur(R.ride)} for ${C.kmi(R.total)} ${C.DU()}, stop time ${C.dur(R.allStops.reduce((a, s) => a + (+s.hours || 0), 0) * H)}.`) : TX('Start und Ankunft eintragen, dann rechnet die App die Planzeiten.', 'Enter start and arrival, then the app calculates the planned times.')}</p>
    <div class="fld"><span>${TX('Schlaf- und Essensstopps (Art, Ort und Standzeit in Stunden, 0,5 = 30 min)', 'Sleep and food stops (type, place and stop time in hours, 0.5 = 30 min)')}</span></div><div id="rsStops"></div>
    ${R.timed && R.allStops.length ? `<p class="hint">${R.allStops.map(s => `${s.type === 'food' ? '🍴 ' : ''}${esc(s.name)}: ${TX('an', 'arr.')} ${C.fmtT(s.arr)}, ${TX('ab', 'dep.')} ${C.fmtT(s.dep)}`).join(' · ')}</p>` : ''}
    <div class="fld"><span>${TX('Verpflegungsorte', 'Refill places')}</span></div><div id="poiStatus"></div><div id="poiPacks"></div></div>`;
  const upd = () => { ROUTE.name = $('rsName').value.trim() || ROUTE.name; ROUTE.tz = $('rsTz').value; C.setTZ(ROUTE.tz);
    ROUTE.start = $('rsStart').value ? C.zonedToMs($('rsStart').value) : null; ROUTE.finish = $('rsFin').value ? C.zonedToMs($('rsFin').value) : null; ROUTE.cutoff = $('rsCut').value ? C.zonedToMs($('rsCut').value) : null;
    ROUTE.draft = $('rsDraft').checked; rebuildR(); };
  ['rsName', 'rsStart', 'rsFin', 'rsTz', 'rsCut', 'rsDraft'].forEach(id => $(id).addEventListener('change', () => { upd(); renderRouteSet(); }));
  renderPacks();
  ROUTE.stops = ROUTE.stops || [];
  stopEditor($('rsStops'), ROUTE.stops, R, full => { saveRoute(); if (full) { R = C.Route(ROUTE); render(); } });
  vpStatus();
}
function renderRiderSet() {
  $('riderSet').innerHTML = SET.riders.map(r => { const m = r.model || C.MODEL_DEFAULT;
    return `<div class="box rider" data-r="${r.id}"><h3>${esc(r.name || TX('Fahrer', 'Rider'))}</h3>
    <div class="two"><label class="fld"><span>Name</span><input data-f="name" value="${esc(r.name || '')}"></label><label class="fld"><span>${TX('Gewicht kg', 'Weight kg')}</span><input data-f="weight" type="number" inputmode="decimal" step="0.1" value="${r.weight ?? ''}"></label></div>
    <div class="two"><label class="fld"><span>${TX('Größe cm', 'Height cm')}</span><input data-f="height" type="number" inputmode="numeric" value="${r.height ?? ''}"></label><label class="fld"><span>${TX('Alter', 'Age')}</span><input data-f="age" type="number" inputmode="numeric" value="${r.age ?? ''}"></label></div>
    <div class="two"><label class="fld"><span>${TX('KH-Ziel von (g/h)', 'Carb target from (g/h)')}</span><input data-f="kh0" type="number" inputmode="numeric" value="${(r.khTarget || [60, 90])[0]}"></label><label class="fld"><span>${TX('bis (g/h)', 'to (g/h)')}</span><input data-f="kh1" type="number" inputmode="numeric" value="${(r.khTarget || [60, 90])[1]}"></label></div>
    <div class="fld"><span>intervals.icu</span>${r.ivKey ? `<span><span class="ivok">${TX('verbunden', 'connected')}</span>${r.ivName ? TX(' als ', ' as ') + esc(r.ivName) : ''} · ${TX('Schlüssel', 'key')} ••••${esc(r.ivKey.slice(-4))}</span>` : `<input data-f="ivKey" type="password" autocomplete="off" placeholder="${TX('API-Schlüssel (intervals.icu › Einstellungen › Developer Settings)', 'API key (intervals.icu › Settings › Developer Settings)')}">`}</div>
    <div class="row">${r.ivKey ? `<button type="button" data-act="ivtest">${TX('Daten holen', 'Fetch data')}</button><button type="button" data-act="ivcal">${TX('Verbrauch kalibrieren', 'Calibrate energy use')}</button><button type="button" data-act="ivdel">${TX('Schlüssel löschen', 'Delete key')}</button>` : `<button type="button" data-act="ivtest">${TX('Verbinden und testen', 'Connect and test')}</button>`}</div>
    <p class="hint" data-msg>${TX(`Verbrauch: ${m.src === 'intervals.icu' ? `kalibriert aus ${m.n} Fahrten (±${m.err} %)` : 'Standardwerte'}; je km ${String(m.a).replace('.', ',')} kJ, je hm ${String(m.b).replace('.', ',')} kJ.`, `Energy use: ${m.src === 'intervals.icu' ? `calibrated from ${m.n} rides (±${m.err} %)` : 'default values'}; ${m.a} kJ per km, ${m.b} kJ per metre climbed.`)}</p></div>`; }).join('');
}
$('riderSet').addEventListener('change', e => { const box = e.target.closest('[data-r]'); if (!box) return; const r = riderById(box.dataset.r), f = e.target.dataset.f, v = e.target.value.trim();
  if (f === 'name') { r.name = v || r.name; buildTabs(); }
  if (f === 'weight') r.weight = parseFloat(v.replace(',', '.')) || null;
  if (f === 'height') r.height = parseInt(v) || null; if (f === 'age') r.age = parseInt(v) || null;
  if (f === 'kh0' || f === 'kh1') { r.khTarget = r.khTarget || [60, 90]; r.khTarget[f === 'kh0' ? 0 : 1] = parseInt(v) || r.khTarget[f === 'kh0' ? 0 : 1]; }
  if (f === 'ivKey') r.ivKeyDraft = v;
  saveSet(); if (f !== 'ivKey') renderRiderSet(); });
$('riderSet').addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b) return; const box = b.closest('[data-r]'), r = riderById(box.dataset.r), msg = box.querySelector('[data-msg]');
  if (b.dataset.act === 'ivdel') { delete r.ivKey; delete r.ivId; delete r.ivName; saveSet(); renderRiderSet(); return; }
  if (b.dataset.act === 'ivtest') { const inp = box.querySelector('[data-f=ivKey]'); if (inp) r.ivKey = inp.value.trim(); if (!r.ivKey) { msg.textContent = TX('Bitte zuerst den API-Schlüssel eintragen.', 'Please enter the API key first.'); return; }
    b.disabled = true; msg.textContent = TX('frage intervals.icu …', 'asking intervals.icu …');
    try { const a = await ivProfile(r); saveSet(); renderRiderSet(); box.querySelector('[data-msg]') && (document.querySelector(`[data-r="${r.id}"] [data-msg]`).textContent = TX(`Verbunden: ${a.name || a.id}${r.weight ? `, ${String(r.weight).replace('.', ',')} kg` : ''}. Jetzt „Verbrauch kalibrieren“ tippen.`, `Connected: ${a.name || a.id}${r.weight ? `, ${r.weight} kg` : ''}. Now tap “Calibrate energy use”.`)); buildTabs(); }
    catch (x) { if (inp) delete r.ivKey; msg.textContent = x.message === 'Failed to fetch' ? TX('Keine Verbindung zu intervals.icu.', 'No connection to intervals.icu.') : x.message; b.disabled = false; } }
  if (b.dataset.act === 'ivcal') { b.disabled = true; msg.textContent = TX('lade Fahrten der letzten 3 Jahre …', 'loading rides from the last 3 years …');
    try { const { f, rides, long } = await ivCalibrate(r);
      if (f.ok) { r.model = f.model; saveSet(); msg.textContent = TX(`Kalibriert aus ${f.n} langen Fahrten (${rides} Ausfahrten geprüft). Je km ${String(f.model.a).replace('.', ',')} kJ bei 15 °C${f.model.withT ? `, pro Grad ${String(f.model.c).replace('.', ',')}` : ''}, je hm ${String(f.model.b).replace('.', ',')} kJ; Abweichung im Schnitt ${f.model.err} %.`,
        `Calibrated from ${f.n} long rides (${rides} rides checked). ${f.model.a} kJ per km at 15 °C${f.model.withT ? `, per degree ${f.model.c}` : ''}, ${f.model.b} kJ per metre climbed; average deviation ${f.model.err} %.`); render(); }
      else msg.textContent = TX(`Zu wenige passende Fahrten: ${long} Fahrten ab 3 h, davon ${f.n} mit Leistungswerten (mind. 6 nötig, mit Wattmesser). Es bleiben die Standardwerte.`, `Not enough suitable rides: ${long} rides of 3 h or more, ${f.n} of them with power data (at least 6 needed, with a power meter). The default values stay.`); }
    catch (x) { msg.textContent = x.message === 'Failed to fetch' ? TX('Keine Verbindung zu intervals.icu.', 'No connection to intervals.icu.') : x.message; }
    b.disabled = false; }
});
function renderPackEdit() {
  $('packEdit').innerHTML = SET.pack.map((p, i) => `<div class="pe"><input data-pe="${i}" data-f="name" value="${esc(p.name)}" aria-label="Name"><input data-pe="${i}" data-f="kh" type="number" inputmode="decimal" value="${p.kh}" aria-label="${TX('Kohlenhydrate', 'Carbohydrates')}"><input data-pe="${i}" data-f="kcal" type="number" inputmode="decimal" value="${p.kcal}" aria-label="${TX('Kalorien', 'Calories')}"><button type="button" data-pdel="${i}" aria-label="${TX('Eintrag entfernen', 'Remove entry')}">×</button></div>`).join('') || `<p class="hint">${TX('Liste ist leer.', 'The list is empty.')}</p>`;
}
$('packEdit').addEventListener('change', e => { const i = e.target.dataset.pe; if (i == null) return; const f = e.target.dataset.f; SET.pack[i][f] = f === 'name' ? e.target.value.trim() || SET.pack[i].name : (parseFloat(e.target.value) || 0); if (f === 'name') delete SET.pack[i].keys; saveSet(); });
$('packEdit').addEventListener('click', e => { const b = e.target.closest('[data-pdel]'); if (!b) return; SET.pack.splice(+b.dataset.pdel, 1); saveSet(); renderPackEdit(); });
$('packAdd').addEventListener('click', () => { SET.pack.push({ id: 'u-' + uid(), name: TX('Neuer Eintrag', 'New entry'), kh: 0, kcal: 0 }); saveSet(); renderPackEdit(); const ins = $('packEdit').querySelectorAll('[data-f=name]'); ins[ins.length - 1].select(); });
$('packRestore').addEventListener('click', () => { C.PACK_DEFAULT.forEach(d => { if (!SET.pack.some(p => p.id === d.id)) SET.pack.push({ ...d }); }); saveSet(); renderPackEdit(); });
$('tts').addEventListener('change', e => { SET.tts = e.target.checked; saveSet(); });
// Sprache: Deutsch oder Englisch, ohne Wahl wie das Handy (js/i18n.js); Umschalten lädt die App neu
function renderLang() { const cur = window.I18N ? I18N.lang : 'de';
  $('langSel').querySelectorAll('[data-lang]').forEach(b => b.setAttribute('aria-pressed', b.dataset.lang === cur)); }
$('langSel').addEventListener('click', e => { const b = e.target.closest('[data-lang]'); if (!b || !window.I18N) return;
  const l = b.dataset.lang; if (l === I18N.lang) return; saveSet(); I18N.set(l === I18N.device() ? '' : l); });
renderLang();
// Einheiten: metrisch (km, m, km/h, °C) oder imperial (mi, ft, mph, °F); Umschalten lädt die App neu
function renderUnits() { $('unitSel').querySelectorAll('[data-units]').forEach(b => b.setAttribute('aria-pressed', b.dataset.units === UNITS())); }
$('unitSel').addEventListener('click', e => { const b = e.target.closest('[data-units]'); if (!b) return;
  const u = b.dataset.units; if (u === UNITS()) return; SET.units = u === unitsDevice() ? '' : u;
  // Vorausschau der Verpflegung auf den nächsten Wert der neuen Einheit setzen
  const opts = u === 'imperial' ? [5, 15, 30, 60].map(v => v * C.MI) : [10, 25, 50, 100];
  SET.vp.ahead = opts.reduce((a, v) => Math.abs(v - SET.vp.ahead) < Math.abs(a - SET.vp.ahead) ? v : a, opts[0]);
  saveSet(); location.reload(); });
renderUnits();
// Feste Texte mit km in der Seite: bei imperial auf Meilen umstellen
if (C.IMP) {
  $('setKm').textContent = TX('mi übernehmen', 'Apply mi'); $('planKm').textContent = TX('Plan-mi', 'Plan mi');
  $('kmIn').setAttribute('aria-label', TX('Meile auf der Strecke', 'Mile on the route'));
  const h = $('kmHint'); if (h) h.textContent = TX('Meilen von Hand (ohne GPS oder zum Simulieren; per Sprache: „Meile 505“). „Plan-mi“ setzt dich genau dorthin, wo der Plan dich zur Testzeit sieht.', 'Miles by hand (without GPS or to simulate; by voice: “mile 505”). “Plan mi” puts you exactly where the plan has you at the test time.');
  const a = $('askHint'); if (a) a.textContent = a.textContent.replace(/km 812/g, TX('Meile 505', 'mile 505'));
  const v = $('vpHint'); if (v) v.textContent = v.textContent.replace(/300 m/g, `${C.hmf(300)} ft`);
}
const rateTxt = r => r === 1 ? 'normal' : (r < 1 ? TX('ruhiger', 'slower') : TX('schneller', 'faster')) + ` (${Math.round(r * 100)} %)`;
function renderVoice() { VOICE.fill($('voiceSel'), SET.voice); $('rate').value = SET.rate || 1; $('rateV').textContent = rateTxt(+(SET.rate || 1)); }
VOICE.onChange(() => VOICE.fill($('voiceSel'), SET.voice));
const probe = () => { const t = SET.tts; SET.tts = true; say(TX('Noch 42 Kilometer und 380 Höhenmeter bis zum Schlafstopp. Ankunft etwa 23:15. Ihr liegt gut im Plan, weiter so!', '42 kilometres and 380 metres of climbing to the sleep stop. Arriving around 23:15. You are well on plan, keep it up!')); SET.tts = t; };
$('voiceSel').addEventListener('change', e => { SET.voice = e.target.value; saveSet(); probe(); });
$('rate').addEventListener('input', e => { SET.rate = +e.target.value; $('rateV').textContent = rateTxt(SET.rate); saveSet(); });
$('rate').addEventListener('change', probe);
$('voiceTest').addEventListener('click', probe);
renderVoice();
let lock = null;
const wake = async on => { SET.wake = on; saveSet(); try { if (on && navigator.wakeLock) lock = await navigator.wakeLock.request('screen'); else if (lock) { await lock.release(); lock = null; } } catch (e) {} };
$('wake').addEventListener('change', e => wake(e.target.checked));
document.querySelectorAll('.kmrow [data-step]').forEach(b => b.addEventListener('click', () => { const v = parseFloat($('kmIn').value) || 0; $('kmIn').value = Math.max(0, Math.round((v + +b.dataset.step) * 10) / 10); }));
$('setKm').addEventListener('click', () => { setKm(C.fromDU(parseFloat($('kmIn').value))); });
$('testOn').addEventListener('change', e => { if (e.target.checked) SET.test = { on: true, base: C.zonedToMs($('testT').value || C.msToZoned(ROUTE.start || Date.now())), at: Date.now() }; else SET.test.on = false; saveSet(); render(); });
$('testApply').addEventListener('click', () => { if (!$('testT').value) return; SET.test = { on: true, base: C.zonedToMs($('testT').value), at: Date.now() }; $('testOn').checked = true; saveSet(); render(); say(TX(`Testzeit ${C.fmtT(now())}.`, `Test time ${C.fmtT(now())}.`)); });
document.querySelectorAll('[data-tjump]').forEach(b => b.addEventListener('click', () => {
  const t = (SET.test.on ? now() : C.zonedToMs($('testT').value || C.msToZoned(ROUTE.start || Date.now()))) + +b.dataset.tjump * MIN;
  SET.test = { on: true, base: t, at: Date.now() }; saveSet(); render(); }));
$('planKm').addEventListener('click', () => { if (!R.timed) return; const k = Math.max(0, Math.min(R.total, R.kmAtPlanTime(now()))); setKm(k); $('kmIn').value = Math.round(C.toDU(race().km) * 10) / 10; });
$('raceReset').addEventListener('click', e => { const b = e.target; if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = TX('Wirklich löschen?', 'Really delete?'); setTimeout(() => { delete b.dataset.sure; b.textContent = TX('Rennverlauf löschen', 'Clear race history'); }, 3500); return; }
  ROUTE.race = null; useRoute(ROUTE); saveRoute(); SET.test = { on: false, base: null, at: null }; saveSet(); $('testT').value = C.msToZoned(ROUTE.start || Date.now());
  delete b.dataset.sure; b.textContent = TX('Rennverlauf löschen', 'Clear race history'); $('kmIn').value = ''; renderAll(); say(TX('Rennverlauf gelöscht, Testmodus beendet.', 'Race history cleared, test mode ended.')); });

// ---------- Einführung / neue Strecke ----------
let W = null;
function startWizard(first) {
  W = { first, i: 0, steps: first ? ['welcome', 'rider', 'intervals', 'gpx', 'times', 'stops', 'done'] : ['gpx', 'times', 'stops', 'done'], d: { stops: [], tz: Intl.DateTimeFormat().resolvedOptions().timeZone } };
  if (first && !SET.riders.length) SET.riders.push({ id: uid(), name: licName(), weight: null, khTarget: [60, 90] });
  $('wiz').hidden = false; $('wizClose').hidden = first || !ROUTE; wizDraw();
}
const wizRider = () => SET.riders[0];
function wizDraw() {
  const st = W.steps[W.i], d = W.d, b = $('wizBody'); $('wizErr').textContent = '';
  $('wizStep').textContent = TX(`Schritt ${W.i + 1} von ${W.steps.length}`, `Step ${W.i + 1} of ${W.steps.length}`); $('wizBack').hidden = W.i === 0 || st === 'done'; $('wizSkip').hidden = true; $('wizNext').disabled = false; $('wizNext').textContent = TX('Weiter', 'Next');
  if (st === 'welcome') { $('wizT').textContent = TX('Willkommen bei Tonttu Cycling', 'Welcome to Tonttu Cycling');
    b.innerHTML = TX(`<p>Dein Begleiter für lange Rennen und Brevets: Er legt dein GPS auf die Strecke, sagt dir, wie du zum Plan liegst, wann du am Schlafstopp ankommst und wo die nächste Bäckerei ist, und führt deine Energie-Bilanz.</p>
    <p>In wenigen Schritten richtest du alles ein: Fahrer, optional intervals.icu, die Strecke als GPX-Datei, Start und Ziel sowie Schlafstopps.</p><p class="hint">Alles bleibt auf diesem Gerät. Es gibt kein Konto.</p>`,
    `<p>Your companion for long races and brevets: it puts your GPS on the route, tells you how you are doing against your plan, when you will reach the sleep stop and where the next bakery is, and keeps track of your energy balance.</p>
    <p>A few steps set everything up: rider, optionally intervals.icu, the route as a GPX file, start and finish, and sleep stops.</p><p class="hint">Everything stays on this device. There is no account.</p>`); $('wizNext').textContent = TX('Los geht’s', 'Let’s go'); }
  if (st === 'rider') { const r = wizRider(); $('wizT').textContent = TX('Wer fährt?', 'Who is riding?');
    b.innerHTML = `<label class="fld"><span>${TX('Dein Name', 'Your name')}</span><input id="wzName" value="${esc(r.name || '')}" autocomplete="given-name"></label><label class="fld"><span>${TX('Gewicht in kg (optional, kommt sonst aus intervals.icu)', 'Weight in kg (optional, otherwise taken from intervals.icu)')}</span><input id="wzW" type="number" inputmode="decimal" step="0.1" value="${r.weight ?? ''}"></label>`; }
  if (st === 'intervals') { const r = wizRider(); $('wizT').textContent = TX('intervals.icu verbinden', 'Connect intervals.icu');
    b.innerHTML = TX(`<p>Mit deinem intervals.icu-Konto holt die App Gewicht und Größe und rechnet aus deinen langen Fahrten aus, wie viel Energie du je Kilometer und Höhenmeter verbrauchst.</p>
    <p class="hint">Den API-Schlüssel findest du in intervals.icu unter Einstellungen › Developer Settings. Er bleibt nur auf diesem Gerät und geht nur an intervals.icu. Achtung: Der Schlüssel erlaubt Zugriff auf dein Konto; die App liest nur.</p>`,
    `<p>With your intervals.icu account the app fetches your weight and height and works out from your long rides how much energy you use per kilometre and metre of climbing.</p>
    <p class="hint">You find the API key in intervals.icu under Settings › Developer Settings. It stays on this device and only goes to intervals.icu. Note: the key gives access to your account; the app only reads.</p>`) + `
    <label class="fld"><span>${TX('API-Schlüssel', 'API key')}</span><input id="wzKey" type="password" autocomplete="off" value="${esc(r.ivKey || '')}"></label>
    <div class="row"><button type="button" id="wzTest">${TX('Verbinden und testen', 'Connect and test')}</button></div><div id="wzIv"></div>`;
    $('wizSkip').hidden = false;
    $('wzTest').onclick = async () => { const k = $('wzKey').value.trim(); if (!k) return; r.ivKey = k; $('wzIv').innerHTML = `<p class="hint">${TX('frage intervals.icu …', 'asking intervals.icu …')}</p>`;
      try { const a = await ivProfile(r); saveSet(); $('wzIv').innerHTML = `<div class="found"><span class="ivok">${TX('Verbunden', 'Connected')}</span>: ${esc(a.name || a.id)}${r.weight ? `, ${num(r.weight)} kg` : ''}${r.height ? `, ${r.height} cm` : ''}.<br><span class="hint" id="wzCal">${TX('Kalibriere den Verbrauch …', 'Calibrating energy use …')}</span></div>`;
        try { const { f, long } = await ivCalibrate(r); if (f.ok) { r.model = f.model; saveSet(); $('wzCal').textContent = TX(`Verbrauch aus ${f.n} langen Fahrten kalibriert (±${f.model.err} %).`, `Energy use calibrated from ${f.n} long rides (±${f.model.err} %).`); } else $('wzCal').textContent = TX(`Für eine Kalibrierung fehlen lange Fahrten mit Leistung (${long} ab 3 h gefunden). Es gelten Standardwerte.`, `Calibration needs more long rides with power data (${long} of 3 h or more found). Default values apply.`); }
        catch (x) { $('wzCal').textContent = TX('Kalibrierung ging nicht; später in den Einstellungen nochmal.', 'Calibration did not work; try again later in the settings.'); } }
      catch (x) { delete r.ivKey; $('wzIv').innerHTML = `<p class="err">${esc(x.message === 'Failed to fetch' ? TX('Keine Verbindung zu intervals.icu.', 'No connection to intervals.icu.') : x.message)}</p>`; } }; }
  if (st === 'gpx') { $('wizT').textContent = TX('Strecke laden', 'Load route');
    b.innerHTML = `<label class="drop">${TX('GPX-Datei wählen', 'Choose GPX file')}<input type="file" id="wzFile" accept=".gpx,application/gpx+xml,application/xml,text/xml"></label><div id="wzTr">${d.track ? trackSummary(d) : ''}</div>`;
    $('wzFile').onchange = async e => { const f = e.target.files[0]; if (!f) return; $('wizErr').textContent = ''; $('wzTr').innerHTML = `<p class="hint">${TX('lese Strecke …', 'reading route …')}</p>`;
      try { const g = C.parseGPX(await f.text()), tr = C.buildTrack(g.pts); tr.climbs = C.findClimbs(tr); d.track = tr; d.gpxName = f.name; d.name = d.name || g.name || f.name.replace(/\.gpx$/i, ''); d.R = C.Route({ track: tr, stops: [] }); $('wzTr').innerHTML = trackSummary(d); }
      catch (x) { $('wzTr').innerHTML = ''; $('wizErr').textContent = x.message; } }; }
  if (st === 'times') { $('wizT').textContent = TX('Start und Ziel', 'Start and finish');
    const s0 = d.start ? C.msToZoned(d.start) : '', f0 = d.finish ? C.msToZoned(d.finish) : '';
    b.innerHTML = `<p>${TX('Wann startest du, und wann willst du im Ziel sein? Daraus rechnet die App die Planzeiten für jeden Kilometer.', 'When do you start, and when do you want to finish? From this the app calculates the planned time for every kilometre.')}</p>
    <label class="fld"><span>Start</span><input type="datetime-local" id="wzS" value="${s0}"></label><label class="fld"><span>${TX('Geplante Ankunft', 'Planned arrival')}</span><input type="datetime-local" id="wzF" value="${f0}"></label>
    <label class="fld"><span>${TX('Zeitzone des Rennens', 'Time zone of the race')}</span><select id="wzTz">${tzList().map(z => `<option${z === d.tz ? ' selected' : ''}>${z}</option>`).join('')}</select></label>
    <label class="fld"><span>${TX('Zeitlimit des Rennens (optional)', 'Time limit of the race (optional)')}</span><input type="datetime-local" id="wzC" value="${d.cutoff ? C.msToZoned(d.cutoff) : ''}"></label>`; }
  if (st === 'stops') { $('wizT').textContent = TX('Schlaf- und Essensstopps', 'Sleep and food stops');
    b.innerHTML = `<p>${TX('Wo willst du schlafen, und wie lange bleibst du jeweils stehen? Ein Ortsname reicht, die App nimmt die Ortsmitte. Statt eines Orts geht auch „km 450“. Längere Essenspausen kannst du als Essensstopp mit eigener Dauer eintragen.', 'Where do you want to sleep, and how long do you stop each time? A place name is enough, the app takes the town centre. Instead of a place you can also enter “km 450”. Longer meal breaks can be added as a food stop with their own duration.')}</p><div id="wzStops"></div><p class="hint">${TX('Keine Stopps? Einfach weiter. Änderungen gehen jederzeit in den Einstellungen.', 'No stops? Just continue. You can change everything later in the settings.')}</p>`;
    if (!d.stops.length) d.stops.push({ type: 'sleep', name: '', hours: 5, km: null });
    W.se = stopEditor($('wzStops'), d.stops, d.R, () => {}); }
  if (st === 'done') { $('wizT').textContent = TX('Fertig!', 'Done!');
    const RR = C.Route({ track: d.track, start: d.start, finish: d.finish, stops: d.stops.filter(s => s.km != null) });
    b.innerHTML = `<p><b>${esc(d.name)}</b>: ${C.kmi(RR.total)} ${C.DU()}, ${C.hmf(RR.ascAt(RR.total))} ${C.IMP ? TX('ft', 'ft of climbing') : TX('hm', 'm of climbing')}${RR.timed ? TX(`, Fahrzeit laut Plan ${C.dur(RR.ride)}`, `, planned riding time ${C.dur(RR.ride)}`) : ''}.</p>
    ${RR.allStops.map(s => `<p>${s.type === 'food' ? '🍴 ' : ''}${esc(s.name)} (${C.DU()} ${C.kmi(s.km)}): ${RR.timed ? TX(`an ${C.fmtT(s.arr)}, ab ${C.fmtT(s.dep)}`, `arrive ${C.fmtT(s.arr)}, leave ${C.fmtT(s.dep)}`) : `${num(s.hours)} h`}</p>`).join('')}
    <p>${TX('Gleich lädt die App die Verpflegungsorte entlang der Strecke (Wasser, Bäckereien, Tankstellen …). Das dauert ein paar Minuten und läuft im Hintergrund, solange die App offen ist.', 'Next the app loads the refill places along the route (water, bakeries, petrol stations …). This takes a few minutes and runs in the background while the app is open.')}</p>`;
    $('wizNext').textContent = TX('Zur App', 'Open the app'); }
}
function trackSummary(d) {
  const t = d.track;
  return `<div class="found"><b>${C.kmi(t.total)} ${C.DU()}, ${C.hmf(t.asc[t.N - 1])} ${C.IMP ? TX('ft', 'ft of climbing') : TX('hm', 'm of climbing')}</b>${t.hasEle ? '' : ` <span class="hint">${TX('(ohne Höhendaten)', '(no elevation data)')}</span>`}<br><span class="hint">${TX(`${t.climbs.length} Anstiege erkannt`, `${t.climbs.length} climbs found`)}</span></div>
  <label class="fld"><span>${TX('Name des Vorhabens (erscheint oben in der App)', 'Name of the ride (shown at the top of the app)')}</span><input id="wzRN" value="${esc(d.name || '')}" placeholder="${TX('z. B. Race Through Poland 2027', 'e.g. Race Through Poland 2027')}"></label>`;
}
$('wizBack').addEventListener('click', () => { wizSave(); if (W.i > 0) { W.i--; wizDraw(); } });
$('wizSkip').addEventListener('click', () => { W.i++; wizDraw(); });
$('wizClose').addEventListener('click', () => { $('wiz').hidden = true; W = null; });
function wizSave() {
  const st = W.steps[W.i], d = W.d;
  if (st === 'rider') { const r = wizRider(); r.name = $('wzName').value.trim(); r.weight = parseFloat($('wzW').value.replace(',', '.')) || r.weight || null; saveSet(); }
  if (st === 'intervals') { const k = $('wzKey').value.trim(); if (k && !wizRider().ivKey) wizRider().ivKeyDraft = k; }
  if (st === 'gpx' && $('wzRN')) d.name = $('wzRN').value.trim();
  if (st === 'times') { d.tz = $('wzTz').value; C.setTZ(d.tz); d.start = $('wzS').value ? C.zonedToMs($('wzS').value) : null; d.finish = $('wzF').value ? C.zonedToMs($('wzF').value) : null; d.cutoff = $('wzC').value ? C.zonedToMs($('wzC').value) : null; }
}
$('wizNext').addEventListener('click', async () => {
  const st = W.steps[W.i], d = W.d, err = m => { $('wizErr').textContent = m; };
  wizSave();
  if (st === 'rider' && !wizRider().name) return err(TX('Bitte einen Namen eintragen.', 'Please enter a name.'));
  if (st === 'intervals') { const k = $('wzKey').value.trim(); if (k && !wizRider().ivKey) return err(TX('Bitte erst „Verbinden und testen“ tippen, oder überspringen.', 'Please tap “Connect and test” first, or skip.')); }
  if (st === 'gpx') { if (!d.track) return err(TX('Bitte eine GPX-Datei wählen.', 'Please choose a GPX file.')); if (!d.name) return err(TX('Bitte einen Namen für das Vorhaben eintragen.', 'Please enter a name for the ride.')); }
  if (st === 'times') { if (!d.start || !d.finish) return err(TX('Bitte Start und geplante Ankunft eintragen.', 'Please enter start and planned arrival.')); if (d.finish <= d.start) return err(TX('Die Ankunft muss nach dem Start liegen.', 'The arrival must be after the start.')); }
  if (st === 'stops') { for (let i = d.stops.length - 1; i >= 0; i--) if (!d.stops[i].name.trim()) d.stops.splice(i, 1); if (d.stops.some(s => s.km == null)) { $('wizNext').disabled = true; $('wizNext').textContent = TX('Suche Orte …', 'Finding places …'); const ok = await W.se.findAll(); $('wizNext').disabled = false; $('wizNext').textContent = TX('Weiter', 'Next'); if (!ok) return; if (d.stops.length) return err(TX('Orte gefunden. Bitte prüfen (anderer Treffer im Auswahlfeld) und nochmal „Weiter“ tippen.', 'Places found. Please check them (other matches in the drop-down) and tap “Next” again.')); }
    const standH = d.stops.reduce((a, s) => a + (+s.hours || 0), 0); if (d.finish - d.start <= standH * H) return err(TX('Die Standzeiten sind länger als die ganze Zeit von Start bis Ziel.', 'The stop times are longer than the whole time from start to finish.')); }
  if (st === 'done') {
    const rec = { id: uid(), created: Date.now(), name: d.name, gpxName: d.gpxName, track: d.track, start: d.start, finish: d.finish, cutoff: d.cutoff || null, tz: d.tz, draft: false,
      stops: d.stops.map(({ cands, ...s }) => s), finishNote: '', pois: null, race: null };
    await dbPut(rec); useRoute(rec); vpReset(); $('wiz').hidden = true; W = null; SET.tab = 'race'; saveSet(); buildTabs(); renderAll(); setTab('race'); vpStart(); return;
  }
  W.i++; wizDraw();
});
// Nach "err('Orte gefunden …')" soll der zweite Klick weitergehen: Stopps mit km gelten als geprüft
document.addEventListener('input', e => { if (e.target.closest && e.target.closest('#wzStops')) $('wizErr').textContent = ''; });

// ---------- Start ----------
function vpReset() { if (vpMap) { vpMap.remove(); vpMap = null; vpRouteAhead = null; vpMeM = null; vpAcc = null; vpGoogle = false; } }
function renderAll() { if (!ROUTE) return; render(); if (SET.tab === 'set') renderSettings(); }
// v2: Orte mit Adresse (für „Ort ansehen“). Ältere Daten bleiben sichtbar und werden im Hintergrund neu geladen.
const POIS_V = 3; // 3: Ortsname für Läden ohne Adresse
function maybeDownload() { if (ROUTE && ROUTE.pois && ROUTE.pois.v !== POIS_V) { ROUTE.pois.done = []; ROUTE.pois.v = POIS_V; } if (vpOnline()) return vpNeedSoon(100); if (ROUTE && navigator.onLine && ROUTE.pois && ROUTE.pois.done.length < ROUTE.pois.blocks && !(dl && dl.running)) vpDownload(); }
(async () => {
  if (SET.riders.length && !myName()) applyName(licName()); // Fahrer ohne Namen: Name aus der Freischaltung
  try { ROUTES = await dbAll(); } catch (e) { ROUTES = []; }
  const rec = ROUTES.find(r => r.id === SET.activeRoute) || ROUTES[0];
  if (!rec) { startWizard(!SET.riders.length || !SET.riders[0].name); return; }
  useRoute(rec); buildTabs(); setTab(SET.tab); render();
  if (SET.gps) gpsOn(true); if (SET.wake) wake(true);
  maybeDownload();
})();
setInterval(() => { if (ROUTE && document.visibilityState === 'visible') { render(); vpNeedSoon(); } }, 30000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { if (SET.wake) wake(true); render(); } });
window.addEventListener('online', maybeDownload);
window.addEventListener('resize', debounce(() => ROUTE && drawProfile(), 200));
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
window.__ub = { get SET() { return SET; }, get vpMap() { return vpMap; }, get ROUTE() { return ROUTE; }, get POIS() { return POIS; }, setKm, svc: { PROXY, WXP, PLP, WX_DAYS, WX_SRC, geocode, resolveStop, stopInfo, stopEditor, px, pxPing, renderProxy } };
})();

// Versionsnummer unten in ⚙ (zum Prüfen, ob ein Update angekommen ist): Stand der Seite und der offline gespeicherte Stand
(async () => {
  const el = document.getElementById('appVer'); if (!el) return;
  const page = (document.querySelector('meta[name=tonttu-version]') || {}).content || '?';
  let off = '';
  try { const k = (await caches.keys()).map(x => +(/^ucbuddy-v(\d+)$/.exec(x) || [])[1]).filter(Boolean); if (k.length) off = String(Math.max(...k)); } catch (e) {}
  el.textContent = TX('Version ', 'Version ') + page + (off && off !== page ? TX(' · offline gespeichert: ', ' · stored offline: ') + off : '');
})();

