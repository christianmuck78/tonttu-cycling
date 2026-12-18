// Tonttu Cycling – Rechenlogik ohne Oberfläche (läuft auch in Node für Tests)
'use strict';
const MIN = 60000, H = 3600000;
const STEP = 0.25;          // Streckenpunkte alle 250 m
const K_HM = 0.023;         // 1 hm zählt für die Planzeit wie 23 m flach
const SYS_EXTRA_KG = 13.5;  // Rad, Gepäck, Kleidung zum Körpergewicht

// ---------- Geometrie ----------
const RAD = Math.PI / 180;
function haversine(a1, o1, a2, o2) {
  const dA = (a2 - a1) * RAD, dO = (o2 - o1) * RAD;
  const s = Math.sin(dA / 2) ** 2 + Math.cos(a1 * RAD) * Math.cos(a2 * RAD) * Math.sin(dO / 2) ** 2;
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(s)));
}

// ---------- GPX einlesen ----------
// liefert {name, lat[], lon[], ele[]} (Rohpunkte)
function parseGPX(text, DOMParserImpl) {
  const P = DOMParserImpl || (typeof DOMParser !== 'undefined' ? DOMParser : null);
  let pts = [], name = '';
  if (P) {
    const doc = new P().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('Die Datei ist keine gültige GPX-Datei.');
    let nodes = doc.getElementsByTagName('trkpt');
    if (!nodes.length) nodes = doc.getElementsByTagName('rtept');
    for (const n of nodes) {
      const e = n.getElementsByTagName('ele')[0];
      pts.push([+n.getAttribute('lat'), +n.getAttribute('lon'), e ? parseFloat(e.textContent) : NaN]);
    }
    const nm = doc.querySelector ? doc.querySelector('trk > name, rte > name, metadata > name') : null;
    name = nm ? nm.textContent.trim() : '';
  } else { // einfacher Regex-Weg (Node-Tests)
    const re = /<(?:trkpt|rtept)\s+([^>]*?)\/?>([\s\S]*?)(?:<\/(?:trkpt|rtept)>|(?=<(?:trkpt|rtept)\s)|$)/g;
    let m;
    while ((m = re.exec(text))) {
      const la = m[1].match(/lat="([-\d.]+)"/), lo = m[1].match(/lon="([-\d.]+)"/), el = (m[2] || '').match(/<ele>([-\d.]+)<\/ele>/);
      if (la && lo) pts.push([+la[1], +lo[1], el ? +el[1] : NaN]);
    }
    const nm = text.match(/<name>([^<]*)<\/name>/); name = nm ? nm[1].trim() : '';
  }
  pts = pts.filter(p => isFinite(p[0]) && isFinite(p[1]));
  if (pts.length < 2) throw new Error('In der Datei ist keine Strecke (keine Trackpunkte).');
  return { name, pts };
}

// Rohpunkte -> gleichmäßige Strecke alle 250 m mit geglätteter Höhe und Höhenmetern
function buildTrack(pts) {
  const n = pts.length, cum = new Float64Array(n);
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + haversine(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]);
  const total = cum[n - 1] / 1000;
  if (total < 1) throw new Error('Die Strecke ist kürzer als 1 km.');
  // fehlende Höhen auffüllen
  const hasEle = pts.some(p => isFinite(p[2]));
  let lastE = null; const E = pts.map(p => (isFinite(p[2]) ? (lastE = p[2]) : lastE));
  let firstE = E.find(x => x != null) ?? 0; for (let i = 0; i < n && E[i] == null; i++) E[i] = firstE;
  const N = Math.floor(total / STEP) + 1;
  const lat = new Array(N), lon = new Array(N), ele0 = new Array(N);
  let j = 0;
  for (let k = 0; k < N; k++) {
    const d = Math.min(k * STEP * 1000, cum[n - 1]);
    while (j < n - 2 && cum[j + 1] < d) j++;
    const seg = cum[j + 1] - cum[j], f = seg > 0 ? (d - cum[j]) / seg : 0;
    lat[k] = pts[j][0] + f * (pts[j + 1][0] - pts[j][0]);
    lon[k] = pts[j][1] + f * (pts[j + 1][1] - pts[j][1]);
    ele0[k] = E[j] + f * (E[j + 1] - E[j]);
  }
  // leicht glätten (750 m gleitender Mittelwert) gegen GPS-Rauschen
  const ele = ele0.map((_, k) => { let s = 0, c = 0; for (let q = Math.max(0, k - 1); q <= Math.min(N - 1, k + 1); q++) { s += ele0[q]; c++; } return s / c; });
  const asc = new Array(N); asc[0] = 0;
  for (let k = 1; k < N; k++) asc[k] = asc[k - 1] + Math.max(0, ele[k] - ele[k - 1]);
  return { total: Math.round(total * 10) / 10, N, lat: lat.map(x => Math.round(x * 1e5) / 1e5), lon: lon.map(x => Math.round(x * 1e5) / 1e5),
    ele: ele.map(x => Math.round(x)), asc: asc.map(x => Math.round(x)), hasEle };
}

// Anstiege erkennen: Tal -> Gipfel, mind. 50 hm und 750 m mit im Schnitt mind. 3 %, oder lange flache Anstiege ab 150 hm mit mind. 1,5 %
function findClimbs(tr) {
  const { ele, N } = tr, out = [];
  let lo = 0, hi = 0;
  const close = () => {
    // flache Anlauf- und Auslaufstücke abschneiden: Start = tiefster, Ende = höchster Punkt des um 1 % geneigten Profils
    const t = i => ele[i] - 10 * i * STEP;
    let a = lo; for (let i = lo; i <= hi; i++) if (t(i) < t(a)) a = i;
    let b = a; for (let i = a; i <= hi; i++) if (t(i) > t(b)) b = i;
    const gain = ele[b] - ele[a], len = (b - a) * STEP, grad = len > 0 ? gain / (len * 10) : 0;
    if (len >= 0.75 && gain >= 50 && (grad >= 3 || (gain >= 150 && grad >= 1.5))) out.push({ km0: a * STEP, km1: b * STEP, hm: Math.round(gain), top: Math.round(ele[b]), grad: Math.round(grad * 10) / 10 });
  };
  for (let k = 1; k < N; k++) {
    if (ele[k] > ele[hi]) hi = k;
    if (ele[hi] - ele[k] > 40 || k === N - 1) { if (hi > lo) close(); lo = k; hi = k; }
    else if (ele[k] < ele[lo]) { lo = k; hi = k; } // tiefer als das Tal: kleiner Buckel davor zählt nicht, Anstieg beginnt hier neu
  }
  return out;
}

// ---------- Strecke als Objekt mit Hilfsfunktionen ----------
const isFood = s => s && s.type === 'food';
function Route(r) {
  const N = r.track.N, T = r.track, total = T.total;
  const clampI = x => Math.max(0, Math.min(N - 1, x));
  const interp = (arr, km) => { const x = clampI(km / STEP), i = Math.floor(x), f = x - i; return i >= N - 1 ? arr[N - 1] : arr[i] + f * (arr[i + 1] - arr[i]); };
  const ascAt = km => interp(T.asc, km), eleAt = km => interp(T.ele, km);
  const posAt = km => [interp(T.lat, km), interp(T.lon, km)];
  const eff = km => km + K_HM * ascAt(km);
  // Stopps: Schlaf (type fehlt oder 'sleep') und Essen ('food'). Beide zählen als Standzeit im Plan,
  // alles Schlaf-Spezifische (Extra-Schlaf, Etappen, Fragen zum Schlafstopp) nutzt nur die Schlafstopps.
  const stops = (r.stops || []).filter(s => s.km != null).slice().sort((a, b) => a.km - b.km);
  const start = r.start, finish = r.finish;
  // Planzeiten: Fahrzeit = Ziel − Start − Standzeiten, verteilt nach km + 0,023 × hm
  const standH = stops.reduce((a, s) => a + (+s.hours || 0), 0);
  const ride = finish && start ? finish - start - standH * H : null;
  const effTot = eff(total);
  const timed = ride != null && ride > 0;
  let acc = 0;
  const ALL = stops.map(s => { const arr = timed ? start + acc + ride * eff(s.km) / effTot : null; acc += (+s.hours || 0) * H; return { ...s, name: s.place || s.name, type: isFood(s) ? 'food' : 'sleep', arr, dep: arr != null ? arr + (+s.hours || 0) * H : null }; });
  const S = ALL.filter(s => s.type === 'sleep'), F = ALL.filter(s => s.type === 'food');
  const segs = [];
  { let k0 = 0, t0 = start; ALL.forEach(x => { segs.push({ k0, t0, k1: x.km, t1: x.arr, stop: x }); k0 = x.km; t0 = x.dep; }); segs.push({ k0, t0, k1: total, t1: finish, stop: null }); }
  const segOf = km => segs.find(s => km <= s.k1) || segs[segs.length - 1];
  // Etappen von Schlafstopp zu Schlafstopp (für Notizen)
  const legs = [];
  { let k0 = 0; S.forEach(x => { legs.push({ k0, k1: x.km, stop: x }); k0 = x.km; }); legs.push({ k0, k1: total, stop: null }); }
  const legOf = km => legs.find(s => km <= s.k1) || legs[legs.length - 1];
  function planT(km) {
    if (!timed) return null;
    const s = segOf(km), f = (eff(km) - eff(s.k0)) / ((eff(s.k1) - eff(s.k0)) || 1);
    return s.t0 + Math.max(0, Math.min(1, f)) * (s.t1 - s.t0);
  }
  function kmAtPlanTime(time) { let lo = 0, hi = total; for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (planT(m) < time) lo = m; else hi = m; } return lo; }
  function situation(now, km, arrivals = {}, kmT = null) {
    const i = S.findIndex(s => Math.abs(km - s.km) <= 2);
    if (i >= 0 && now >= S[i].arr - 6 * H && now <= S[i].dep + 6 * H) {
      const s = S[i], arr = arrivals[i] ?? now, lateArr = Math.max(0, arr - s.arr), depNew = s.dep + lateArr;
      if (now < depNew) return { atStop: i, delta: Math.max(0, now - s.dep), depNew, arrLate: lateArr, stop: s };
      return { atStop: i, delta: now - s.dep, depNew, arrLate: lateArr, stop: s, overdue: true };
    }
    // Essensstopp: während der geplanten Pause zählt die Lage bei der Ankunft, erst wer länger bleibt, verliert Zeit
    const fi = F.findIndex(s => Math.abs(km - s.km) <= 2);
    if (fi >= 0 && F[fi].arr != null) {
      const s = F[fi], a = arrivals['f' + fi];
      if (a != null && now >= a && now - a <= 6 * H) return { atStop: -1, atFood: fi, food: s, delta: Math.max(a - s.arr, now - s.dep) };
    }
    return { atStop: -1, delta: (kmT ?? now) - planT(km) };
  }
  // Vorsprung wird am Schlafstopp zu Extra-Schlaf, Rückstand bleibt
  function eta(fromKm, delta, K, trendPerH = 0, now = 0) {
    let d = delta;
    for (const s of S) if (s.km > fromKm + 0.5 && s.km < K - 0.01) d = Math.max(0, d);
    let e = planT(K) + d;
    if (trendPerH && now) e += trendPerH * Math.max(0, Math.min(e - now, 12 * H)) / H;
    return e;
  }
  const nextStopIndex = km => S.findIndex(s => s.km > km + 2);
  function trend(log, now) {
    const pts = log.filter(p => now - p.t <= 3 * H && now - p.t >= 0 && ALL.every(s => Math.abs(p.km - s.km) > 2));
    if (pts.length < 2) return null;
    const a = pts[0], b = pts[pts.length - 1];
    if (b.t - a.t < 45 * MIN) return null;
    return ((b.t - planT(b.km)) - (a.t - planT(a.km))) / ((b.t - a.t) / H);
  }
  // GPS auf die Strecke legen; bei Kreuzungen den Treffer nahe am letzten km
  function snap(la, lo, lastKm) {
    const cl = Math.cos(la * RAD), d = i => Math.hypot(T.lat[i] - la, (T.lon[i] - lo) * cl) * 111195;
    let best = -1, bd = 1e12; const near = [];
    for (let i = 0; i < N; i++) { const x = d(i); if (x < bd) { bd = x; best = i; } if (x < 400) near.push(i); }
    if (bd > 1500) return { off: bd };
    if (near.length) {
      const runs = [];
      near.forEach(i => { const r = runs[runs.length - 1]; if (r && i - r.last <= 4) { r.last = i; if (d(i) < d(r.best)) r.best = i; } else runs.push({ last: i, best: i }); });
      const ref = lastKm != null ? lastKm / STEP : 0;
      best = runs.reduce((a, b) => (Math.abs(b.best - ref) < Math.abs(a.best - ref) ? b : a)).best;
    }
    return { km: best * STEP, d: d(best) };
  }
  // Ort (lat/lon) -> km auf der Strecke (nächster Punkt, ab minKm bevorzugt)
  function locate(la, lo, minKm = 0) {
    const cl = Math.cos(la * RAD); let best = -1, bd = 1e12, bestAfter = -1, bdA = 1e12;
    for (let i = 0; i < N; i++) { const x = Math.hypot(T.lat[i] - la, (T.lon[i] - lo) * cl) * 111195; if (x < bd) { bd = x; best = i; } if (i * STEP >= minKm && x < bdA) { bdA = x; bestAfter = i; } }
    if (bestAfter >= 0 && bdA < bd + 3000) { best = bestAfter; bd = bdA; }
    return { km: Math.round(best * STEP * 10) / 10, off: Math.round(bd) };
  }
  return { r, N, T, total, interp, ascAt, eleAt, posAt, eff, stops: S, food: F, allStops: ALL, segs, segOf, legs, legOf, planT, kmAtPlanTime, situation, eta, nextStopIndex, trend, snap, locate, timed, ride, climbs: findClimbs(r.track) };
}

// ---------- Sonne (nach SunCalc, V. Agafonkin, BSD) ----------
function sunTimes(date, lat, lng) {
  const rad = RAD, J1970 = 2440588, J2000 = 2451545, e = rad * 23.4397, J0 = 0.0009;
  const toDays = d => d / 864e5 - 0.5 + J1970 - J2000, fromJ = j => (j + 0.5 - J1970) * 864e5;
  const lw = rad * -lng, phi = rad * lat, d = toDays(date);
  const n = Math.round(d - J0 - lw / (2 * Math.PI)), ds = J0 + lw / (2 * Math.PI) + n;
  const M = rad * (357.5291 + 0.98560028 * ds);
  const L = M + rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)) + rad * 102.9372 + Math.PI;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const Jnoon = J2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
  const at = h => { const w = Math.acos(Math.max(-1, Math.min(1, (Math.sin(h) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec)))));
    const Jset = J2000 + (J0 + (w + lw) / (2 * Math.PI) + n) + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
    return [fromJ(Jnoon - (Jset - Jnoon)), fromJ(Jset)]; };
  const [rise, set] = at(-0.833 * rad), [dawn, dusk] = at(-6 * rad);
  return { rise, set, dawn, dusk };
}

// ---------- Zeit und Zahlen ----------
let TZ = 'Europe/Berlin';
const setTZ = z => { TZ = z; FMT = mkFmt(); };
const mkFmt = () => ({
  T: new Intl.DateTimeFormat('de-DE', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: TZ }),
  C: new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: TZ }),
  D: new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: TZ }),
  P: new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: TZ }),
});
let FMT = mkFmt();
const fmtT = ms => FMT.T.format(ms).replace(',', '');
const fmtClock = ms => FMT.C.format(ms);
const fmtDate = ms => FMT.D.format(ms).replace(',', '');
function zParts(ms) { const o = {}; FMT.P.formatToParts(ms).forEach(p => { o[p.type] = /^\d+$/.test(p.value) ? +p.value : p.value; }); return o; }
// "2027-05-22T10:00" in Zeitzone TZ -> ms
function zonedToMs(str) {
  const [d, t] = str.split('T'), [Y, Mo, D] = d.split('-').map(Number), [h, mi] = (t || '00:00').split(':').map(Number);
  let guess = Date.UTC(Y, Mo - 1, D, h, mi);
  for (let i = 0; i < 2; i++) { const p = zParts(guess); const asUTC = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute); guess += Date.UTC(Y, Mo - 1, D, h, mi) - asUTC; }
  return guess;
}
function msToZoned(ms) { const p = zParts(ms), z = n => String(n).padStart(2, '0'); return `${p.year}-${z(p.month)}-${z(p.day)}T${z(p.hour % 24)}:${z(p.minute)}`; }
const hourOf = ms => zParts(ms).hour % 24, minOf = ms => zParts(ms).minute;
function dur(ms) { const m = Math.round(Math.abs(ms) / MIN), h = Math.floor(m / 60), r = m % 60; if (h === 0) return `${r} min`; return r ? `${h} h ${r} min` : `${h} h`; }
const hhmm = ms => { const m = Math.round(Math.abs(ms) / MIN); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
const kmf = k => (Math.round(k * 10) / 10).toLocaleString('de-DE');
const kmi = k => Math.round(k).toLocaleString('de-DE');
const hmf = h => Math.round(h / 10) * 10 > 0 ? (Math.round(h / 10) * 10).toLocaleString('de-DE') : '0';
const kc = n => Math.round(n).toLocaleString('de-DE');
const lateness = d => Math.abs(d) < 5 * MIN ? 'genau im Plan' : d > 0 ? `${dur(d)} hinter dem Plan` : `${dur(d)} vor dem Plan`;
function minutesPastMidnight(ms) { const h = hourOf(ms), m = minOf(ms); return h >= 12 ? (h - 24) * 60 + m : h * 60 + m; }

// ---------- Antworten {title, big, lines[], speak} ----------
function answer(R, q, st) {
  const { now, km, arrivals = {}, log = [], lastMeal, kmT = null, cutoff = null, team = false } = st;
  const wir = team ? { ihr: 'ihr', Ihr: 'Ihr', seid: 'seid', euer: 'euer', euren: 'euren', verliert: 'verliert', holt: 'holt', kommt: 'kommt' } : { ihr: 'du', Ihr: 'Du', seid: 'bist', euer: 'dein', euren: 'deinen', verliert: 'verlierst', holt: 'holst', kommt: 'kommst' };
  if (!R.timed && ['plan', 'puffer', 'cutoff', 'schlaf', 'verlegen'].includes(q)) { const l = 'Für diese Strecke fehlen Start- und Zielzeit. In den Einstellungen eintragen.'; return { title: 'Zeiten fehlen', big: '–', lines: [l], speak: l }; }
  const sit = R.timed ? R.situation(now, km, arrivals, kmT) : { atStop: -1, delta: 0 };
  const tr = R.timed ? R.trend(log, now) : null, d = sit.delta, ni = R.nextStopIndex(km), ns = R.stops[ni], total = R.total;
  const trTxt = tr == null || Math.abs(tr) < 5 * MIN ? '' : tr > 0 ? `Trend der letzten Stunden: ${wir.ihr} ${wir.verliert} etwa ${dur(tr)} pro Stunde.` : `Trend der letzten Stunden: ${wir.ihr} ${wir.holt} etwa ${dur(tr)} pro Stunde auf.`;
  const atStopTxt = sit.atStop >= 0 ? (sit.overdue ? `${wir.Ihr} ${wir.seid} am Schlafstopp ${sit.stop.name}, die Abfahrt um ${fmtClock(sit.depNew)} ist schon vorbei.` :
    `${wir.Ihr} ${wir.seid} am Schlafstopp ${sit.stop.name}. Abfahrt um ${fmtClock(sit.depNew)}${sit.arrLate > 5 * MIN ? `, wegen der späteren Ankunft ${dur(sit.arrLate)} nach Plan` : ''}.`) : '';
  if (q === 'plan') {
    if (sit.atStop >= 0 && !sit.overdue) return { title: 'Lage zum Plan', big: sit.arrLate > 5 * MIN ? `+${dur(sit.arrLate)}` : 'Im Plan', lines: [atStopTxt], speak: atStopTxt };
    const big = Math.abs(d) < 5 * MIN ? 'Im Plan' : (d > 0 ? '+' : '−') + dur(d);
    const l1 = `${wir.Ihr} ${wir.seid} ${lateness(d)}.`;
    if (sit.food) { const l2 = `Essensstopp bei km ${kmi(sit.food.km)}: geplante Pause bis ${fmtClock(sit.food.dep)}.`; return { title: 'Lage zum Plan', big, lines: [l1, l2], speak: [l1, l2].join(' ') }; }
    const l2 = `Plan für km ${kmi(km)}: ${fmtT(R.planT(km))}. Erreicht: ${fmtT(kmT ?? now)}.`;
    return { title: 'Lage zum Plan', big, lines: [l1, l2, trTxt].filter(Boolean), speak: [l1, trTxt].join(' ') };
  }
  if (q === 'puffer') {
    const fin = R.eta(km, d, total, 0, now), target = R.r.finish, buf = target - fin;
    const finTr = tr ? R.eta(km, d, total, tr, now) : null;
    const l1 = `Prognose Ziel: ${fmtT(fin)}. Geplante Ankunft: ${fmtT(target)}.`;
    const l2 = buf >= 0 ? `Puffer: ${dur(buf)}.` : `${wir.Ihr} ${wir.seid} ${dur(buf)} darüber.`;
    const l3 = d < -5 * MIN && ni >= 0 ? `${wir.euren[0].toUpperCase() + wir.euren.slice(1)} Vorsprung von ${dur(d)} gibt es am nächsten Schlafstopp als Extra-Schlaf, die Abfahrtszeit bleibt.` : '';
    const l4 = finTr && Math.abs(finTr - fin) > 15 * MIN ? `Wenn der Trend der letzten Stunden bis zum nächsten Stopp anhält: Ziel ${fmtT(finTr)}.` : '';
    return { title: 'Puffer zur Zielzeit', big: (buf >= 0 ? '' : '−') + dur(buf), lines: [l1, l2, l3, l4].filter(Boolean), speak: [l2, `Ankunft voraussichtlich ${fmtT(fin)}.`, l3].join(' ') };
  }
  // Puffer zum Cutoff (Zeitlimit des Rennens), getrennt vom Puffer zur geplanten Ankunft
  if (q === 'cutoff') {
    if (!cutoff) { const l = 'Für diese Strecke ist kein Zeitlimit eingetragen. In den Einstellungen bei der Strecke unter „Zeitlimit“ eintragen.'; return { title: 'Puffer zum Cutoff', big: '–', lines: [l], speak: 'Für diese Strecke ist kein Zeitlimit eingetragen.' }; }
    const fin = R.eta(km, d, total, 0, now), buf = cutoff - fin, finTr = tr ? R.eta(km, d, total, tr, now) : null;
    const l1 = `Prognose Ziel: ${fmtT(fin)}. Cutoff: ${fmtT(cutoff)}.`;
    const l2 = buf >= 0 ? `Puffer zum Cutoff: ${dur(buf)}.` : `Achtung: ${dur(buf)} über dem Cutoff.`;
    const l3 = finTr && Math.abs(finTr - fin) > 15 * MIN ? `Wenn der Trend der letzten Stunden anhält: Ziel ${fmtT(finTr)}, ${cutoff - finTr >= 0 ? `Puffer ${dur(cutoff - finTr)}` : `${dur(cutoff - finTr)} über dem Cutoff`}.` : '';
    return { title: 'Puffer zum Cutoff', big: (buf >= 0 ? '' : '−') + dur(buf), lines: [l1, l2, l3].filter(Boolean), speak: [l2, `Ankunft voraussichtlich ${fmtT(fin)}, Cutoff ${fmtT(cutoff)}.`].join(' ') };
  }
  if (q === 'schlaf') {
    if (sit.atStop >= 0 && !sit.overdue) return { title: 'Schlafstopp', big: fmtClock(sit.depNew), lines: [atStopTxt], speak: atStopTxt };
    if (ni < 0) { const e = R.eta(km, d, total, 0, now); const l = `Kein Schlafstopp mehr. Noch ${kmi(total - km)} km bis ins Ziel, Ankunft etwa ${fmtT(e)}.`; return { title: 'Schlafstopp', big: 'Ziel', lines: [l], speak: l }; }
    const e = R.eta(km, d, ns.km, 0, now), rem = ns.km - km, hm = R.ascAt(ns.km) - R.ascAt(km);
    const l1 = `Nächster Schlafstopp: ${ns.name}, km ${kmi(ns.km)}${ns.off > 1500 ? ` (${kmf(ns.off / 1000)} km abseits)` : ''}.`;
    const l2 = `Noch ${kmi(rem)} km und ${hmf(hm)} hm. Ankunft etwa ${fmtT(e)}, also in ${dur(e - now)}.`;
    const l3 = `Plan: Ankunft ${fmtClock(ns.arr)}, ${String(ns.hours).replace('.', ',')} h Stopp, Abfahrt ${fmtT(ns.dep)}.`;
    return { title: 'Bis zum Schlafstopp', big: dur(e - now), lines: [l1, l2, l3], speak: `${ns.name}: noch ${kmi(rem)} Kilometer und ${hmf(hm)} Höhenmeter. Ankunft etwa ${fmtClock(e)}, in ${dur(e - now)}.` };
  }
  // Nächster geplanter Essensstopp: Zeit, km und Höhenmeter bis dorthin
  if (q === 'essen') {
    const T = 'Bis zum Essensstopp';
    if (sit.food) { const l = `${wir.Ihr} ${wir.seid} am Essensstopp bei km ${kmi(sit.food.km)}. Geplante Pause bis ${fmtClock(sit.food.dep)}.`; return { title: T, big: fmtClock(sit.food.dep), lines: [l], speak: l }; }
    const f = (R.food || []).find(x => x.km > km + 0.5);
    if (!f) { const l = (R.food || []).length ? 'Kein Essensstopp mehr geplant.' : 'Keine Essensstopps geplant. Eintragen in den Einstellungen oder auf der Refill-Karte „Als Essensstopp übernehmen“.'; return { title: T, big: '–', lines: [l], speak: l }; }
    const rem = f.km - km, hm = R.ascAt(f.km) - R.ascAt(km), h = String(f.hours).replace('.', ',');
    const l1 = `Nächster Essensstopp bei km ${kmi(f.km)}: noch ${kmf(rem)} km und ${hmf(hm)} hm.`;
    if (!R.timed) return { title: T, big: `${kmi(rem)} km`, lines: [l1, `Geplante Pause: ${h} h.`], speak: l1 };
    const e = R.eta(km, d, f.km, 0, now);
    const l2 = `Ankunft etwa ${fmtT(e)}, also in ${dur(e - now)}.`, l3 = `Plan: Ankunft ${fmtClock(f.arr)}, ${dur((+f.hours || 0) * H)} Pause.`;
    return { title: T, big: dur(e - now), lines: [l1, l2, l3], speak: `Essensstopp: noch ${kmi(rem)} Kilometer und ${hmf(hm)} Höhenmeter. Ankunft etwa ${fmtClock(e)}, in ${dur(e - now)}.` };
  }
  if (q === 'verlegen') {
    if (ni < 0) { const l = 'Es kommt kein Schlafstopp mehr, nur noch das Ziel.'; return { title: 'Schlafstopp verlegen?', big: '–', lines: [l], speak: l }; }
    if (sit.atStop >= 0 && !sit.overdue) return { title: 'Schlafstopp verlegen?', big: '–', lines: [atStopTxt], speak: atStopTxt };
    const e = R.eta(km, d, ns.km, tr && tr > 0 ? tr : 0, now), late = minutesPastMidnight(e);
    const back = Math.max(km + 5, ns.km - 60), alt = [];
    // Ausweich-Möglichkeiten: Kilometer 20, 40 km vorher/nachher (Orte über die Karte/Verpflegung)
    [-40, -20, 20].forEach(dk => { const k = ns.km + dk; if (k > km + 3 && k < total - 3 && k >= back) alt.push({ name: `km ${kmi(k)}`, km: k }); });
    const opts = [{ name: ns.name, km: ns.km, plan: true }, ...(ns.alt || []), ...alt].filter(o => o.km > km + 1).sort((a, b) => a.km - b.km)
      .map(o => ({ ...o, e: o.km > ns.km + 0.5 ? e + (R.planT(o.km) - ns.dep) : R.eta(km, d, o.km, tr && tr > 0 ? tr : 0, now), rem: o.km - km, hm: R.ascAt(o.km) - R.ascAt(km) }));
    let verdict, rec;
    if (late > 30) {
      const before = opts.filter(o => o.km < ns.km && minutesPastMidnight(o.e) <= 0).pop();
      verdict = before ? 'Früher stoppen' : 'Spät, Schlaf nicht kürzen';
      rec = `${wir.Ihr} ${wir.kommt} erst gegen ${fmtClock(e)} in ${ns.name} an, also nach Mitternacht. ` + (before ? `Besser schon bei ${before.name} (Ankunft etwa ${fmtClock(before.e)}) eine Unterkunft suchen; der nächste Tag wird dafür ${kmi(ns.km - before.km)} km länger.` : 'Pausen kurz halten und die volle Schlafzeit nehmen, auch wenn die Abfahrt dadurch später wird.');
    } else if (late > -30) { verdict = 'Plan halten, knapp'; rec = `Ankunft in ${ns.name} etwa ${fmtClock(e)}, knapp um Mitternacht. Pausen kurz halten, aber den Schlaf nicht kürzen.`; }
    else { const early = ns.arr - e; verdict = 'Plan halten'; rec = `Ankunft in ${ns.name} etwa ${fmtClock(e)}.` + (early > 45 * MIN ? ` Das ist ${dur(early)} früher als geplant: Nach dem Plan wird das Extra-Schlaf, die Abfahrt bleibt ${fmtClock(ns.dep)}.` : ''); }
    const lines = [rec, ...opts.map(o => `${o.name}${o.plan ? ' (Plan)' : ''}: km ${kmi(o.km)}, noch ${kmi(o.rem)} km / ${hmf(o.hm)} hm, an ${fmtT(o.e)}`)];
    return { title: 'Schlafstopp früher oder später?', big: verdict, lines, speak: rec, opts };
  }
  if (q === 'anstieg') {
    const c = R.climbs.find(x => x.km1 > km);
    if (!c) { const l = 'Keine Anstiege mehr bis ins Ziel.'; return { title: 'Nächster Anstieg', big: '–', lines: [l], speak: l }; }
    const at = R.timed ? (k => ` etwa ${fmtT(R.eta(km, d, k, 0, now))}`) : (() => '');
    if (km >= c.km0) { const hm = R.ascAt(c.km1) - R.ascAt(km); const l = `${wir.Ihr} ${wir.seid} im Anstieg. Noch ${kmf(c.km1 - km)} km und etwa ${hmf(hm)} hm bis oben (${c.top} m)${R.timed ? `, oben${at(c.km1)}` : ''}.`; return { title: 'Nächster Anstieg', big: `${hmf(hm)} hm`, lines: [l], speak: l }; }
    const l1 = `Nächster Anstieg in ${kmf(c.km0 - km)} km (km ${kmi(c.km0)})${R.timed ? `,${at(c.km0)}` : ''}.`;
    const l2 = `${kmf(c.km1 - c.km0)} km mit ${hmf(c.hm)} hm, im Schnitt ${String(c.grad).replace('.', ',')} %, oben auf ${c.top} m.`;
    return { title: 'Nächster Anstieg', big: `${kmi(c.km0 - km)} km`, lines: [l1, l2], speak: `${l1} ${l2}` };
  }
  if (q === 'hm10') {
    const k1 = Math.min(total, km + 10), len = k1 - km;
    if (len < 0.5) { const l = 'Das Ziel ist weniger als einen Kilometer entfernt.'; return { title: 'Die nächsten 10 km', big: '–', lines: [l], speak: l }; }
    const up = R.ascAt(k1) - R.ascAt(km), dn = Math.max(0, up - (R.eleAt(k1) - R.eleAt(km)));
    let maxG = 0, at = km; for (let k = km; k + 0.5 <= k1 + 1e-9; k += 0.25) { const g = (R.eleAt(k + 0.5) - R.eleAt(k)) / 5; if (g > maxG) { maxG = g; at = k; } }
    const l1 = `Auf den nächsten ${kmf(len)} km: ${hmf(up)} hm bergauf und ${hmf(dn)} hm bergab.`;
    const l2 = maxG >= 3 ? `Steilstes Stück: etwa ${Math.round(maxG)} % bei km ${kmi(at)}, in ${kmf(at - km)} km.` : 'Kein steiles Stück dabei, höchstens 3 %.';
    const l3 = `Von ${Math.round(R.eleAt(km))} m auf ${Math.round(R.eleAt(k1))} m.`;
    return { title: 'Die nächsten 10 km', big: `${hmf(up)} hm`, lines: [l1, l2, l3], speak: `${l1} ${l2}` };
  }
  if (q === 'ziel') {
    const hm = R.ascAt(total) - R.ascAt(km);
    const l = `Noch ${kmi(total - km)} km und ${hmf(hm)} hm bis ins Ziel.` + (R.timed ? ` Ankunft etwa ${fmtT(R.eta(km, d, total, 0, now))}.` : '');
    const pct = `Geschafft: ${Math.round(km / total * 100)} % der Strecke, ${Math.round(R.ascAt(km) / (R.ascAt(total) || 1) * 100)} % der Höhenmeter.`;
    return { title: 'Bis ins Ziel', big: `${kmi(total - km)} km`, lines: [l, pct], speak: l };
  }
  if (q === 'licht') {
    const [lat, lon] = R.posAt(km), day = sunTimes(now, lat, lon), next = sunTimes(now + 864e5, lat, lon);
    let l1, big;
    if (now < day.dawn) { l1 = `Es ist dunkel. Hell wird es ab ${fmtClock(day.dawn)}, Sonnenaufgang ${fmtClock(day.rise)}, in ${dur(day.rise - now)}.`; big = fmtClock(day.rise); }
    else if (now < day.dusk) {
      let where = '';
      if (R.timed) { const kmDusk = km + (R.kmAtPlanTime(day.dusk - d) - R.kmAtPlanTime(now - d)); where = kmDusk >= total - 1 ? ' Bis dahin ist das Ziel erreicht.' : ` Dann etwa bei km ${kmi(kmDusk)}. Licht vorher prüfen.`; }
      l1 = `Sonnenuntergang ${fmtClock(day.set)}, richtig dunkel ab ${fmtClock(day.dusk)}, also in ${dur(day.dusk - now)}.${where}`; big = fmtClock(day.dusk);
    } else { l1 = `Es ist dunkel. Hell wird es ab ${fmtClock(next.dawn)}, Sonnenaufgang ${fmtClock(next.rise)}, in ${dur(next.rise - now)}.`; big = fmtClock(next.rise); }
    return { title: 'Hell und dunkel', big, lines: [l1], speak: l1 };
  }
  if (q === 'etappe') {
    const s = R.legOf(km), i = R.legs.indexOf(s);
    const l1 = `Etappe ${i + 1}: km ${kmi(s.k0)}–${kmi(s.k1)}${s.stop ? `, bis ${s.stop.name}` : ', bis ins Ziel'}, ${hmf(R.ascAt(s.k1) - R.ascAt(s.k0))} hm.`;
    const note = s.stop ? s.stop.note : R.r.finishNote;
    return { title: 'Hinweise zur Etappe', big: `Etappe ${i + 1}`, lines: note ? [l1, note] : [l1], speak: note || l1 };
  }
  return null;
}

// ---------- Wind entlang der Strecke ----------
// Abschnitte: nächste 10 km, km 10–50, km 50–100 (bis höchstens ins Ziel).
// windPlan liefert die Messpunkte (km, Ort, Ankunftszeit, Fahrtrichtung), windAnswer baut daraus die Antwort.
const WIND_SECTIONS = [10, 50, 100];
const COMPASS = ['Nord', 'Nordost', 'Ost', 'Südost', 'Süd', 'Südwest', 'West', 'Nordwest'];
const compass = deg => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
function bearing(a, b) {
  const r = Math.PI / 180, f1 = a[0] * r, f2 = b[0] * r, dl = (b[1] - a[1]) * r;
  return (Math.atan2(Math.sin(dl) * Math.cos(f2), Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl)) / r + 360) % 360;
}
function windPlan(R, st) {
  const { now, km, arrivals = {}, log = [], kmT = null } = st, total = R.total, end = Math.min(total, km + WIND_SECTIONS[WIND_SECTIONS.length - 1]);
  let etaAt;
  if (R.timed && now >= R.r.start - H) { const d = R.situation(now, km, arrivals, kmT).delta; etaAt = k => Math.max(now, R.eta(km, d, k, 0, now)); }
  else if (R.timed) etaAt = k => R.planT(k);
  else {
    // ohne Zeitplan: Tempo aus den letzten Stunden, sonst 25 km/h
    const pts = log.filter(p => now - p.t < 3 * H), a = pts[0], b = pts[pts.length - 1];
    let v = 25; if (a && b && b.t - a.t > 30 * MIN && b.km - a.km > 5) v = Math.max(10, Math.min(40, (b.km - a.km) / ((b.t - a.t) / H)));
    etaAt = k => now + (k - km) / v * H;
  }
  const ks = [];
  for (let k = km; k < Math.min(end, km + 10) - 0.01; k += 2.5) ks.push(k);
  for (let k = km + 10; k < end - 0.01; k += 5) ks.push(k);
  ks.push(end);
  const samples = ks.map(k => { const p = R.posAt(k); return { km: k, lat: p[0], lon: p[1], t: etaAt(k), hd: bearing(R.posAt(Math.max(0, k - 1)), R.posAt(Math.min(total, k + 1))) }; });
  const sections = []; let k0 = km;
  for (const s of WIND_SECTIONS) { const k1 = Math.min(total, km + s); if (k1 - k0 >= 0.5) sections.push({ k0, k1, n: s }); k0 = k1; if (k1 >= total) break; }
  return { samples, sections };
}
// Mehrleistung durch Wind bei gleichem Tempo in der Ebene (Anteil, 0,18 = 18 % mehr).
// Luftwiderstand mit CdA 0,45 m² (Langstrecke mit Taschen; passt zu ca. 18 kJ/km im Verbrauchsmodell) und 1,2 kg/m³, Rollwiderstand 0,005; head = Wind von vorne in km/h (negativ = von hinten).
const windP = (v, w, m) => { const va = (v + w) / 3.6; return (0.5 * 1.2 * 0.45 * va * Math.abs(va) + 0.005 * m * 9.81) * v / 3.6; };
function windPower(head, v = 25, m = 97) { return windP(v, head, m) / windP(v, 0, m) - 1; }
// Tempo bei gleicher Leistung wie ohne Wind (km/h)
function windSpeed(head, v = 25, m = 97) { const P0 = windP(v, 0, m); let lo = 1, hi = 80; for (let i = 0; i < 40; i++) { const x = (lo + hi) / 2; if (windP(x, head, m) < P0) lo = x; else hi = x; } return lo; }
// wx[i] = { v, dir, g } (km/h, Grad woher, Böen km/h) passend zu plan.samples[i]
function windAnswer(R, st, plan, wx, note = '') {
  const { km } = st, total = R.total;
  if (!plan.sections.length) { const l = 'Das Ziel ist weniger als einen Kilometer entfernt.'; return { title: 'Wind auf der Strecke', big: '–', lines: [l], speak: l }; }
  const lines = [], says = []; let big = '';
  plan.sections.forEach((sec, si) => {
    const idx = plan.samples.map((s, i) => i).filter(i => plan.samples[i].km >= sec.k0 - 0.01 && plan.samples[i].km <= sec.k1 + 0.01 && wx[i]);
    if (!idx.length) return;
    let head = 0, cross = 0, v = 0, g = 0, ux = 0, uy = 0;
    idx.forEach(i => { const w = wx[i], rel = (w.dir - plan.samples[i].hd) * Math.PI / 180;
      head += w.v * Math.cos(rel); cross += w.v * Math.sin(rel); v += w.v; g = Math.max(g, w.g || 0);
      ux += w.v * Math.sin(w.dir * Math.PI / 180); uy += w.v * Math.cos(w.dir * Math.PI / 180); });
    const n = idx.length; head /= n; cross /= n; v /= n;
    const from = compass(Math.atan2(ux, uy) * 180 / Math.PI), ang = Math.abs(Math.atan2(cross, head) * 180 / Math.PI), side = cross > 0 ? 'rechts' : 'links';
    let kind;
    if (v < 8) kind = 'Kaum Wind';
    else if (Math.hypot(head, cross) < 0.5 * v) kind = 'Wechselnder Wind, die Strecke dreht';
    else if (ang < 30) kind = 'Gegenwind';
    else if (ang < 75) kind = `Schräg von vorne ${side}`;
    else if (ang <= 105) kind = `Seitenwind von ${side}`;
    else if (ang <= 150) kind = `Schräg von hinten ${side}`;
    else kind = 'Rückenwind';
    const t0 = plan.samples[idx[0]].t, t1 = plan.samples[idx[n - 1]].t;
    // Tempo im Abschnitt aus dem Plan (ohne Schlafstopp dazwischen), sonst 25 km/h
    // Tempo in der Ebene: Plan rechnet mit km + 0,023 × hm, also Höhenmeter herausrechnen
    let spd = (R.eff(sec.k1) - R.eff(sec.k0)) / Math.max(1e-6, (t1 - t0) / H);
    if (!(spd >= 12 && spd <= 40) || R.allStops.some(x => x.km > sec.k0 + 0.5 && x.km < sec.k1 - 0.5)) spd = 25;
    const pw = Math.round(windPower(head, spd, st.mass || 97) * 100);
    const vs = Math.round(windSpeed(head, spd, st.mass || 97));
    const pTxt = pw >= 3 ? ` Für ${Math.round(spd)} km/h in der Ebene etwa ${pw} % mehr Leistung; mit gleicher Leistung etwa ${vs} km/h.` : pw <= -3 ? ` Für ${Math.round(spd)} km/h in der Ebene etwa ${-pw} % weniger Leistung; mit gleicher Leistung etwa ${vs} km/h.` : ' Kaum Einfluss auf die Leistung.';
    const pSay = pw >= 3 ? ` Etwa ${pw} Prozent mehr Leistung.` : pw <= -3 ? ` Etwa ${-pw} Prozent weniger Leistung.` : '';
    const label = si === 0 ? `Nächste ${kmi(sec.k1 - sec.k0)} km` : `km ${kmi(sec.k0)}–${kmi(sec.k1)}`;
    const vTxt = `${Math.round(v)} km/h aus ${from}${g >= v + 10 ? `, Böen bis ${Math.round(g)} km/h` : ''}`;
    const hTxt = v >= 8 && Math.abs(head) >= 5 && !/^(Gegen|Rücken)/.test(kind) ? (head > 0 ? `, davon etwa ${Math.round(head)} km/h von vorne` : `, davon etwa ${Math.round(-head)} km/h von hinten`) : '';
    lines.push(`${label} (bis km ${kmi(sec.k1)}, ${fmtClock(t0)}–${fmtClock(t1)}): ${kind}, ${vTxt}${hTxt}.${pTxt}`);
    says.push(`${si === 0 ? `Die nächsten ${kmi(sec.k1 - sec.k0)} Kilometer` : `Bis Kilometer ${kmi(sec.k1)}`}: ${kind}, ${Math.round(v)} km/h aus ${from}${g >= v + 10 ? `, Böen bis ${Math.round(g)}` : ''}.${pSay}`);
    if (!big) big = (v < 8 ? 'Kaum Wind' : `${kind.split(',')[0].replace('Wechselnder Wind', 'Wechselnd')} ${Math.round(v)} km/h`) + (Math.abs(pw) >= 3 ? ` · ${pw > 0 ? '+' : '−'}${Math.abs(pw)} %` : '');
  });
  if (!lines.length) { const l = 'Für diese Zeit gibt es keine Vorhersage.'; return { title: 'Wind auf der Strecke', big: '–', lines: [l], speak: l }; }
  if (plan.sections[plan.sections.length - 1].k1 >= total - 0.01 && total - km < WIND_SECTIONS[WIND_SECTIONS.length - 1]) lines.push('Danach ist das Ziel erreicht.');
  lines.push('Leistung: in der Ebene gerechnet, Tempo nach Plan (Luft- und Rollwiderstand, typische Langstrecken-Haltung). Bergauf ist der Anteil kleiner.');
  if (note) lines.push(note);
  return { title: 'Wind auf der Strecke', big, lines, speak: says.join(' ') };
}
// Stündliche Open-Meteo-Werte (timeformat=unixtime) zur Zeit t interpolieren
function windAt(h, t) {
  const ts = h.time.map(x => x * 1000); if (!ts.length || t < ts[0] - H || t > ts[ts.length - 1] + H) return null;
  let i = ts.findIndex(x => x >= t); if (i < 0) i = ts.length - 1; const j = Math.max(0, i - 1), f = ts[i] === ts[j] ? 0 : Math.max(0, Math.min(1, (t - ts[j]) / (ts[i] - ts[j])));
  const r = Math.PI / 180, vec = k => [h.wind_speed_10m[k] * Math.sin(h.wind_direction_10m[k] * r), h.wind_speed_10m[k] * Math.cos(h.wind_direction_10m[k] * r)];
  const a = vec(j), b = vec(i), x = a[0] + f * (b[0] - a[0]), y = a[1] + f * (b[1] - a[1]);
  const lerp = arr => arr[j] + f * (arr[i] - arr[j]);
  return { v: lerp(h.wind_speed_10m), dir: (Math.atan2(x, y) / r + 360) % 360, g: lerp(h.wind_gusts_10m) };
}

// ---------- Motivation ----------
// Mittlerer Gegen-/Rückenwind je Wind-Abschnitt (head > 0 = von vorne, km/h), für die Motivation
function windHeads(plan, wx) {
  return plan.sections.map(sec => {
    const idx = plan.samples.map((s, i) => i).filter(i => plan.samples[i].km >= sec.k0 - 0.01 && plan.samples[i].km <= sec.k1 + 0.01 && wx[i]);
    if (!idx.length) return null;
    let head = 0, v = 0;
    idx.forEach(i => { head += wx[i].v * Math.cos((wx[i].dir - plan.samples[i].hd) * Math.PI / 180); v += wx[i].v; });
    return { k0: sec.k0, k1: sec.k1, head: head / idx.length, v: v / idx.length };
  }).filter(Boolean);
}
// Sammelt, was gerade für einen spricht (Strecke, Höhenmeter, Wind, Plan, Schlafstopp, Licht), und nimmt die stärksten drei Punkte.
// c = { total, km, ascAt, eleAt, climbs, delta, trend, stop: {name, km}, atStop, now, dawn, wind: windHeads(...), team, names, rnd }
function motivation(c) {
  const rnd = c.rnd || Math.random, pick = a => a[Math.floor(rnd() * a.length)];
  const w = c.team ? { Du: 'Ihr', dich: 'euch', dir: 'euch', hastdu: 'habt ihr', hast: 'habt', bist: 'seid', holst: 'holt', schaffst: 'schafft', kannst: 'könnt' }
    : { Du: 'Du', dich: 'dich', dir: 'dir', hastdu: 'hast du', hast: 'hast', bist: 'bist', holst: 'holst', schaffst: 'schaffst', kannst: 'kannst' };
  const F = [], add = (score, big, text) => F.push({ score: score + rnd() * 10, big, text });
  const { total, km, ascAt, eleAt } = c, rest = Math.max(0, total - km), pct = km / total;
  // Strecke
  if (rest < 1) add(200, 'Ziel!', `${w.Du} ${w.bist} so gut wie im Ziel. Die letzten Meter genießen!`);
  else if (rest <= 30) add(100, `Nur noch ${kmi(rest)} km`, `Nur noch ${kmi(rest)} km bis ins Ziel. Das ${w.hastdu} gleich!`);
  else if (rest <= 100) add(78, `Nur noch ${kmi(rest)} km`, `Nur noch ${kmi(rest)} km bis ins Ziel. Das ist die Zielgerade.`);
  if (pct >= 0.5 && rest > 30) {
    const frac = pct >= 0.9 ? 'Über 90 %' : pct >= 0.75 ? 'Drei Viertel' : pct >= 2 / 3 ? 'Zwei Drittel' : 'Mehr als die Hälfte';
    add(55 + pct * 25, `${frac} geschafft`, `${frac} der Strecke ${w.hastdu} geschafft: ${kmi(km)} von ${kmi(total)} km. Ab jetzt ist der Rest kürzer als das, was hinter ${w.dir} liegt.`);
  }
  if (km >= 20) {
    const b = [1200, 1000, 600, 400, 300, 200].find(x => km >= x);
    add(b ? 52 : 40, `${kmi(km)} km geschafft`, `Schon ${kmi(km)} km in den Beinen${b ? `, mehr als ein ganzer ${b}er-Brevet` : ''}. Die nimmt ${w.dir} keiner mehr.`);
  }
  // Höhenmeter
  const hmTot = ascAt(total), hmDone = ascAt(km), hmRest = hmTot - hmDone;
  if (hmTot > 300) {
    const hp = hmDone / hmTot;
    if (hp >= 0.55 && hmRest > 50) add(55 + hp * 30, `${Math.round(hp * 100)} % der Höhenmeter`, `Die meisten Höhenmeter ${w.hastdu} hinter ${w.dir}: ${hmf(hmDone)} von ${hmf(hmTot)} hm sind geschafft, es bleiben ${hmf(hmRest)}.`);
    const rb = hmDone / Math.max(1, km) * 10, ra = hmRest / Math.max(1, rest) * 10;
    if (km > 30 && rest > 30 && rb > 30 && ra < rb * 0.7) add(66, 'Ab hier flacher', `Ab hier wird es flacher: im Schnitt noch ${Math.round(ra)} hm je 10 km, bisher waren es ${Math.round(rb)}.`);
    const nc = (c.climbs || []).find(x => x.km1 > km);
    if (nc && km >= nc.km0) { const left = Math.max(0, ascAt(nc.km1) - hmDone);
      add(90, `Noch ${hmf(left)} hm bis oben`, `Nur noch ${kmf(nc.km1 - km)} km und ${hmf(left)} hm bis oben${nc.name ? ` (${nc.name})` : ''}. Danach geht es wieder runter.`); }
    else if (!nc && rest > 10) add(82, 'Kein Berg mehr', 'Kein großer Anstieg mehr bis ins Ziel. Die Berge sind erledigt.');
    else if (nc && nc.km0 - km > 40) add(48, 'Erst mal kein Berg', `Der nächste Anstieg kommt erst in ${kmi(nc.km0 - km)} km.`);
  }
  const k1 = Math.min(total, km + 20), up = ascAt(k1) - hmDone, down = Math.max(0, up - (eleAt(k1) - eleAt(km)));
  if (k1 - km >= 5 && down > up + 50 && up < 150) add(76, 'Es rollt bergab', `Die nächsten ${kmi(k1 - km)} km gehen eher bergab: ${hmf(down)} hm runter, nur ${hmf(up)} hm hoch.`);
  else if (k1 - km >= 10 && up < 40) add(56, 'Flach voraus', `Die nächsten ${kmi(k1 - km)} km sind flach, nur ${hmf(up)} hm. Rollen lassen.`);
  // Wind
  const ws = c.wind || [];
  if (ws.length) {
    const s0 = ws[0], tail = ws.slice(1).find(s => s.v >= 8 && s.head <= -6);
    if (s0.v >= 8 && s0.head <= -6) add(92, 'Rückenwind!', `Ab jetzt Rückenwind: Etwa ${Math.round(-s0.head)} km/h schieben ${w.dich} auf den nächsten ${kmi(s0.k1 - s0.k0)} km.`);
    else if (tail) add(84, 'Bald Rückenwind', `Ab km ${kmi(tail.k0)} dreht der Wind, dann geht es in den Rückenwind.`);
    else if (s0.head >= 8) { const less = ws.slice(1).find(s => s.head < s0.head - 6);
      if (less) add(80, 'Der Wind lässt nach', `Der Gegenwind lässt nach: Ab km ${kmi(less.k0)} kommen nur noch etwa ${Math.max(0, Math.round(less.head))} km/h von vorne.`); }
    else if (s0.v < 8) add(50, 'Kaum Wind', 'Kaum Wind auf den nächsten Kilometern. Gute Bedingungen.');
  }
  // Plan
  if (c.delta != null && !c.atStop) {
    if (c.delta < -10 * MIN) add(72, `${dur(c.delta)} Vorsprung`, `${w.Du} ${w.bist} ${dur(c.delta)} vor dem Plan. Stark!`);
    else if (c.trend != null && c.trend < -5 * MIN) add(68, `${w.Du} ${w.holst} auf`, `${w.Du} ${w.holst} gerade etwa ${dur(c.trend)} pro Stunde auf den Plan auf. Weiter so!`);
    else if (Math.abs(c.delta) <= 10 * MIN) add(50, 'Voll im Plan', `${w.Du} ${w.bist} genau im Plan.`);
  }
  // Schlafstopp
  if (c.stop && !c.atStop) { const r = c.stop.km - km; if (r > 0 && r <= 60) add(74, `${kmi(r)} km bis ${c.stop.name}`, `Nur noch ${kmi(r)} km bis zum Schlafstopp in ${c.stop.name}. Dann gibt es ein Bett.`); }
  // Licht
  if (c.dawn && c.dawn > c.now && c.dawn - c.now < 2.5 * H) add(70, 'Bald wird es hell', `In ${dur(c.dawn - c.now)} wird es hell. Die Nacht ist fast geschafft.`);
  if (!F.length) add(1, 'Weiter!', `Jeder Tritt bringt ${w.dich} näher: noch ${kmi(rest)} km.`);
  F.sort((a, b) => b.score - a.score);
  const top = F.slice(0, 3);
  // Namen aus den Einstellungen: einmal pro Ansage, im Schlusssatz („Du schaffst das, Christian!“)
  const nm = (c.names || []).filter(Boolean), who = nm.length > 1 ? nm.slice(0, -1).join(', ') + ' und ' + nm[nm.length - 1] : nm[0] || '', n = who ? ', ' + who : '';
  const end = pick(c.team ? [`Ihr schafft das${n}!`, `Weiter so${n}, ihr seid stark!`, `Kurbel rund, trinken, essen. Weiter${n}!`, `Kopf hoch${n}, ihr seid auf einem guten Weg!`, `Genau dafür habt ihr trainiert${n}.`]
    : [`Du schaffst das${n}!`, `Weiter so${n}, du bist stark!`, `Kurbel rund, trinken, essen. Weiter${n}!`, `Kopf hoch${n}, du bist auf einem guten Weg!`, `Genau dafür hast du trainiert${n}.`]);
  const lines = [...top.map(f => f.text), end];
  return { title: 'Motivation', big: top[0].big, lines, speak: lines.join(' ') };
}

function speakable(x) {
  return x.replace(/(\d)\.(\d{3})/g, '$1$2').replace(/km\/h\b/g, 'Kilometer pro Stunde').replace(/\b1 h\b/g, '1 Stunde').replace(/(\d+) h\b/g, '$1 Stunden').replace(/\b1 min\b/g, '1 Minute').replace(/(\d+) min\b/g, '$1 Minuten')
    .replace(/(\d) hm\b/g, '$1 Höhenmeter').replace(/\bkm (\d)/g, 'Kilometer $1').replace(/(\d) km\b/g, '$1 Kilometer').replace(/(\d) W\b/g, '$1 Watt')
    .replace(/\bMo\. /g, 'Montag ').replace(/\bDi\. /g, 'Dienstag ').replace(/\bMi\. /g, 'Mittwoch ').replace(/\bDo\. /g, 'Donnerstag ').replace(/\bFr\. /g, 'Freitag ').replace(/\bSa\. /g, 'Samstag ').replace(/\bSo\. /g, 'Sonntag ')
    .replace(/(\d)\s?–\s?(\d)/g, '$1 bis $2').replace(/(\d) m\b/g, '$1 Meter').replace(/ · /g, ', ')
    .replace(/(\d{1,2}):(\d{2})(?: Uhr)?/g, (m, h, mi) => `${+h} Uhr${+mi ? ' ' + +mi : ''}`).replace(/−/g, 'minus ').replace(/~/g, 'etwa ')
    .replace(/\s*\(([^()]*)\)/g, ', $1,').replace(/,\s*([,.:;!?])/g, '$1')
    // Zahl am Satzende („… 25.“) nicht als Ordinalzahl vorlesen: Punkt wird zur Pause (Datum wie „22.05.“ bleibt)
    .replace(/(\d+)\.(?=\s|$)/g, (m, n, off, s) => (/\d\.$/.test(s.slice(Math.max(0, off - 3), off)) ? m : n + ','))
    .replace(/,\s*$/, '').replace(/\s{2,}/g, ' ');
}

function parseCommand(text) {
  const s = text.toLowerCase().replace(/[„“"!?.]/g, ' ').trim();
  const m = s.match(/(?:km|kilometer)\s*(\d{1,4}(?:[.,]\d+)?)/) || s.match(/^(\d{1,4}(?:[.,]\d+)?)\s*(?:km|kilometer)?$/);
  if (m) return { type: 'km', km: parseFloat(m[1].replace(',', '.')) };
  if (/\b(fragen|menü|menu|optionen|auswahl|hilfe)\b/.test(s)) return { type: 'menu' };
  const map = [
    ['motiv', /(motiv|aufmunter|ermutig|durchhalten|schaff ich|kann nicht mehr|keine lust)/],
    ['verlegen', /(früher|später|verleg|verschieb|ausweich|woanders)/], ['schlaf', /(schlaf|hotel|unterkunft|übernacht|pension)/], ['essen', /(essensstop|essenspause|mittagspause|mittagessen|abendessen|essensstopp)/],
    ['wind', /(wind|böe|boe|sturm)/], ['cutoff', /(cut ?off|zeitlimit|kontrollschluss|karenz)/], ['puffer', /(puffer|zielzeit|zeitziel|reserve|luft)/], ['plan', /(plan|vorsprung|rückstand|hinterher|liegen wir|wie stehen)/],
    ['hm10', /(nächsten? (10|zehn)|höhenmeter|\bhm\b|wie steil|steigung|wie hügelig|profil)/], ['anstieg', /(anstieg|berg|klettern|steig|pass\b)/],
    ['licht', /(dunkel|hell|sonne|licht|nacht)/], ['ziel', /(ziel|rest|wie weit|noch weit|insgesamt)/], ['etappe', /(etappe|hinweis|notiz)/],
  ];
  for (const [q, re] of map) if (re.test(s)) return { type: 'q', q };
  return { type: 'free', text };
}

// ---------- Ernährung ----------
const PACK_DEFAULT = [
  { id: 'd-n90h', name: 'Nrgy Drink 90, ½ Flasche', kh: 67, kcal: 270, def: true, keys: 'flasche|nrgy ?drink|drink 90' },
  { id: 'd-n90p', name: 'Nrgy Drink 90, 1 Portion', kh: 90, kcal: 360, def: true },
  { id: 'd-d21', name: '2:1 Drink', kh: 30, kcal: 120, def: true, keys: '2:1 ?drink|elektrolyt' },
  { id: 'd-gel', name: 'Nrgy Gel 45', kh: 45, kcal: 180, def: true, keys: 'nrgy ?gel|gel 45|\\bgels?\\b' },
  { id: 'd-bar', name: '2:1 Bar', kh: 30, kcal: 175, def: true, keys: '2:1 ?bar|\\bbars?\\b|riegel' },
  { id: 'd-jel', name: '2:1 Jelly', kh: 20, kcal: 80, def: true, keys: 'jelly|jellies' },
];
const FOOD_DB = [
  [/snickers/, 'Snickers', 'st', 245, 30], [/\bmars\b/, 'Mars', 'st', 230, 35], [/twix/, 'Twix', 'st', 250, 32], [/bounty/, 'Bounty', 'st', 270, 33],
  [/kitkat|kit kat/, 'KitKat', 'st', 210, 27], [/duplo|hanuta|kinder ?riegel/, 'Schokoriegel klein', 'st', 120, 13], [/müsliriegel|muesliriegel|getreideriegel/, 'Müsliriegel', 'st', 120, 18],
  [/haribo|gummibär|fruchtgummi/, 'Fruchtgummi', { g: 100 }, 343, 77], [/schokolade|schoki/, 'Schokolade', { g: 100 }, 540, 57], [/chips/, 'Chips', { g: 100 }, 530, 50],
  [/salzstangen|salzbrezel/, 'Salzstangen', { g: 100 }, 380, 77], [/erdnüsse|erdnuss|nüsse|nuss/, 'Nüsse', { g: 100 }, 600, 12], [/kekse|keks|cookies/, 'Kekse', { g: 100 }, 480, 65],
  [/cola zero|coke zero|cola light|wasser|mineralwasser/, 'ohne Kalorien', { ml: 500 }, 0, 0], [/kofola/, 'Kofola', { ml: 500 }, 170, 42], [/cola|coke|pepsi/, 'Cola', { ml: 500 }, 210, 53],
  [/fanta|sprite|limo|limonade/, 'Limo', { ml: 500 }, 200, 50], [/red ?bull|energy ?drink|monster/, 'Energydrink', { ml: 250 }, 112, 27], [/apfelschorle|saftschorle|schorle/, 'Apfelschorle', { ml: 500 }, 120, 28],
  [/radler/, 'Radler', { ml: 500 }, 200, 40], [/bier/, 'Bier alkoholfrei', { ml: 500 }, 110, 24], [/eistee|ice ?tea/, 'Eistee', { ml: 500 }, 140, 34],
  [/\bsaft\b|orangensaft|apfelsaft/, 'Saft', { ml: 500 }, 230, 52], [/kakao|schokomilch|kakaomilch/, 'Kakao', { ml: 500 }, 330, 50], [/trinkjoghurt|joghurtdrink|actimel/, 'Trinkjoghurt', { ml: 250 }, 180, 30],
  [/milchreis/, 'Milchreis', 'st', 230, 36], [/cappuccino|latte|milchkaffee/, 'Milchkaffee', 'st', 110, 10], [/kaffee|espresso/, 'Kaffee mit Zucker', 'st', 40, 8],
  [/dürüm|durum|yufka/, 'Dürüm', 'st', 750, 75], [/döner|doner|kebab|kebap/, 'Döner', 'st', 700, 70], [/pizzastück|pizza ?stück|stück pizza/, 'Pizzastück', 'st', 280, 33], [/pizza/, 'Pizza', 'st', 900, 110],
  [/big ?mac/, 'Big Mac', 'st', 500, 42], [/cheeseburger/, 'Cheeseburger', 'st', 300, 32], [/burger/, 'Burger', 'st', 550, 45], [/schnitzel/, 'Schnitzel mit Beilage', 'st', 1000, 85],
  [/currywurst/, 'Currywurst mit Pommes', 'st', 850, 70], [/bratwurst|wurstsemmel|würstchen/, 'Bratwurst im Brötchen', 'st', 450, 35], [/leberkäs|leberkas|fleischkäse/, 'Leberkässemmel', 'st', 450, 35],
  [/pierogi|piroggen/, 'Pierogi (Portion)', 'st', 550, 75], [/pommes|fritten/, 'Pommes', 'st', 450, 55], [/nudeln|pasta|spaghetti/, 'Nudeln mit Soße', 'st', 700, 100],
  [/reis(gericht)?\b/, 'Reisgericht', 'st', 650, 95], [/gulasch/, 'Gulasch mit Knödel', 'st', 750, 70], [/knödel/, 'Knödel (Portion)', 'st', 300, 55], [/kaiserschmarrn/, 'Kaiserschmarrn', 'st', 700, 90],
  [/strudel/, 'Apfelstrudel', 'st', 300, 40], [/kuchen|torte/, 'Kuchen (Stück)', 'st', 350, 45], [/berliner|krapfen|donut|kreppel/, 'Berliner', 'st', 300, 40],
  [/schokocroissant|pain au chocolat/, 'Schokocroissant', 'st', 300, 33], [/croissant|hörnchen/, 'Croissant', 'st', 230, 26], [/butterbrezel|butterbreze/, 'Butterbrezel', 'st', 320, 45],
  [/brezel|breze/, 'Brezel', 'st', 220, 45], [/franzbrötchen|zimtschnecke|plunder/, 'Plunderteilchen', 'st', 400, 50], [/brötchen|semmel|sandwich|baguette/, 'Belegtes Brötchen', 'st', 330, 40],
  [/toast|brot(scheibe)?\b/, 'Brot mit Belag', 'st', 200, 25], [/banane/, 'Banane', 'st', 105, 27], [/apfel/, 'Apfel', 'st', 80, 20], [/rosinen|datteln|trockenobst/, 'Trockenobst', { g: 100 }, 300, 70],
  [/magnum|eis am stiel|\beis\b/, 'Eis', 'st', 260, 25], [/joghurt/, 'Joghurt', 'st', 150, 20], [/kartoffelsalat/, 'Kartoffelsalat', 'st', 400, 35],
  [/frühstück|fruhstuck|buffet/, 'Frühstück', 'st', 800, 90], [/abendessen|dinner/, 'Großes Abendessen', 'st', 1500, 160], [/\bgels?\b/, 'Gel', 'st', 100, 25], [/riegel/, 'Energieriegel', 'st', 200, 36],
];
const NUMW = { ein: 1, eine: 1, einen: 1, einem: 1, einer: 1, eins: 1, zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, halbe: 0.5, halber: 0.5, halbes: 0.5, halb: 0.5, viertel: 0.25, doppelte: 2, doppelt: 2 };
function parseAmount(s) {
  let m = s.match(/^(\d+(?:[.,]\d+)?)\s*(l|liter|ml|g|gramm)\b\s*(.*)$/);
  if (m) { const v = parseFloat(m[1].replace(',', '.')), u = m[2]; return { ml: u === 'l' || u === 'liter' ? v * 1000 : u === 'ml' ? v : null, g: u === 'g' || u === 'gramm' ? v : null, rest: m[3] }; }
  m = s.match(/^(\d+(?:[.,]\d+)?)\s*(?:x|×|stück|stk\.?|mal)?\s*(.*)$/);
  if (m) return { n: parseFloat(m[1].replace(',', '.')), rest: m[2] };
  m = s.match(/^(\S+)\s+(.*)$/);
  if (m && NUMW[m[1]] != null) { const r = parseAmount(m[2]); return r.n != null ? { ...r, n: r.n * NUMW[m[1]] } : { ...r, n: NUMW[m[1]] * (r.n ?? 1) }; }
  return { rest: s };
}
const norm = s => s.toLowerCase().replace(/[„“"!?.]/g, ' ').replace(/\s+/g, ' ').trim();
function matchPack(rest, pack) {
  const r = norm(rest);
  for (const p of pack) if (r === norm(p.name) || (norm(p.name).length > 3 && r.includes(norm(p.name)))) return p;
  // Kurzformen ("2 Gels", "Flasche") nur, wenn höchstens zwei Wörter dastehen, sonst ist es wohl ein anderes Produkt
  if (r.split(' ').length <= 2) for (const p of pack) if (p.keys && new RegExp(p.keys).test(r)) return p;
  return null;
}
function parseFoodPart(text, pack) {
  const s = norm(text); if (!s) return null;
  const a = parseAmount(s), qty = a.n ?? 1, rest = a.rest || s;
  const p = matchPack(rest, pack);
  if (p) { const half = /(^|\s)(halbe?|½)(\s|$)/, q = /½/.test(p.name) && half.test(s) && !half.test(rest) ? qty * 2 : qty; return { name: p.name, qty: q, kh: p.kh * q, kcal: p.kcal * q, known: true, pack: p.id }; }
  for (const [re, name, per, kcal, kh] of FOOD_DB) {
    if (!re.test(rest)) continue;
    let f = qty;
    if (per !== 'st' && per.g && a.g != null) f = a.g / per.g; else if (per !== 'st' && per.ml && a.ml != null) f = a.ml / per.ml;
    const own = rest.split(' ').length > name.split(' ').length + 1 || /^(gel|energieriegel)$/i.test(name) && rest.split(' ').length > 1;
    const nm = own ? rest.charAt(0).toUpperCase() + rest.slice(1) : name;
    return { name: nm, qty: f, kh: Math.round(kh * f), kcal: Math.round(kcal * f), known: true, guess: own };
  }
  return { name: text.trim().replace(/^\d+(?:[.,]\d+)?\s*(x|×)?\s*/, '') || text.trim(), qty, kh: null, kcal: null, known: false };
}
const parseFood = (text, pack) => text.split(/,(?!\d)|\bund\b|\+|;/).map(x => parseFoodPart(x, pack)).filter(Boolean);

// Verbrauchsmodell je Fahrer: mechanische Arbeit kJ = (a + c·(T−15)) je km + b je hm (bei Systemgewicht ref)
const MODEL_DEFAULT = { a: 18.4, c: -0.12, b: 0.595, ref: 97, src: 'Standardwerte' };
const KCAL_PER_KJ = 1.087, T_DEFAULT = 12;
function tempAt(km, temps) { let T = T_DEFAULT; for (const s of temps || []) { if (s.km <= km) T = s.T; else break; } return T; }
function mechKJ(R, km, rider, temps, draft) {
  const m = rider.model || MODEL_DEFAULT, ts = (temps || []).slice().sort((x, y) => x.km - y.km), w = rider.weight || 75;
  const scale = (w + SYS_EXTRA_KG) / (m.ref || 97);
  let flat = 0;
  for (let k = 0; k < km; k += 1) flat += Math.min(1, km - k) * (m.a + m.c * (tempAt(k, ts) - 15));
  // km-Anteil hängt nur schwach vom Gewicht ab (Luftwiderstand), Höhenmeter direkt
  return flat * (0.85 + 0.15 * scale) * (draft ? 0.92 : 1) + m.b * R.ascAt(km) * scale;
}
function burned(R, km, rider, now, arrivals = {}, temps = [], draft = false) {
  if (km == null || !rider.weight) return 0;
  let kcal = KCAL_PER_KJ * mechKJ(R, km, rider, temps, draft);
  R.stops.forEach((s, i) => {
    if (s.arr == null) return;
    if (km > s.km + 2) kcal += rider.weight * (s.dep - s.arr) / H;
    else if (Math.abs(km - s.km) <= 2 && arrivals[i] && now > arrivals[i]) kcal += rider.weight * Math.min(now - arrivals[i], 10 * H) / H;
  });
  (R.food || []).forEach(s => { if (s.arr != null && km > s.km + 2) kcal += rider.weight * (s.dep - s.arr) / H; });
  return kcal;
}
function rideHours(R, km) { // Fahrzeit laut Plan bis km
  if (!R.timed) return km / 22;
  return R.ride / H * R.eff(km) / R.eff(R.total);
}
function nutrition(R, rider, km, now, arrivals, temps, draft, log) {
  log = log || [];
  const ate = log.reduce((a, e) => a + (e.kcal || 0), 0), kh = log.reduce((a, e) => a + (e.kh || 0), 0);
  const hour = log.filter(e => now - e.t <= H && now >= e.t).reduce((a, e) => a + (e.kh || 0), 0);
  const used = burned(R, km, rider, now, arrivals, temps, draft), rh = km == null ? 0 : rideHours(R, km);
  const tgt = rider.khTarget || [60, 90];
  return { ate, kh, hour, used, deficit: used - ate, rh, khTarget: [tgt[0] * rh, tgt[1] * rh], khHour: tgt, unknown: log.filter(e => e.kcal == null).length };
}

// Kalibrierung aus intervals.icu-Aktivitäten: Kleinste Quadrate für kJ = a·km + c·km·(T−15) + b·hm
function fitModel(acts, weightKg) {
  const rows = acts.filter(x => x.km >= 60 && x.kj > 300 && x.h >= 3);
  if (rows.length < 6) return { ok: false, n: rows.length };
  const withT = rows.filter(x => x.T != null).length >= Math.max(6, rows.length * 0.6);
  const X = rows.map(x => withT ? [x.km, x.km * ((x.T ?? 15) - 15), x.hm] : [x.km, x.hm]), y = rows.map(x => x.kj);
  const p = X[0].length, A = Array.from({ length: p }, () => new Array(p).fill(0)), v = new Array(p).fill(0);
  X.forEach((r, i) => { for (let a = 0; a < p; a++) { v[a] += r[a] * y[i]; for (let b = 0; b < p; b++) A[a][b] += r[a] * r[b]; } });
  // Gauß
  for (let i = 0; i < p; i++) { let mx = i; for (let k = i + 1; k < p; k++) if (Math.abs(A[k][i]) > Math.abs(A[mx][i])) mx = k; [A[i], A[mx]] = [A[mx], A[i]]; [v[i], v[mx]] = [v[mx], v[i]];
    for (let k = i + 1; k < p; k++) { const f = A[k][i] / A[i][i]; for (let j = i; j < p; j++) A[k][j] -= f * A[i][j]; v[k] -= f * v[i]; } }
  const s = new Array(p); for (let i = p - 1; i >= 0; i--) { let t = v[i]; for (let j = i + 1; j < p; j++) t -= A[i][j] * s[j]; s[i] = t / A[i][i]; }
  let a, c, b; if (withT) [a, c, b] = s; else { [a, b] = s; c = MODEL_DEFAULT.c; }
  if (!(a > 5 && a < 40) || !(b > 0.1 && b < 1.5)) return { ok: false, n: rows.length, reason: 'unplausibel' };
  if (!(c > -0.6 && c < 0.2)) c = MODEL_DEFAULT.c;
  const pred = rows.map(x => a * x.km + c * x.km * ((x.T ?? 15) - 15) + b * x.hm), err = rows.map((x, i) => Math.abs(pred[i] - x.kj) / x.kj);
  const mape = err.reduce((q, e) => q + e, 0) / err.length;
  return { ok: true, n: rows.length, model: { a: +a.toFixed(2), c: +c.toFixed(3), b: +b.toFixed(3), ref: Math.round((weightKg || 75) + SYS_EXTRA_KG), src: 'intervals.icu', n: rows.length, err: Math.round(mape * 100), withT } };
}

// ---------- Öffnungszeiten (OSM opening_hours, übliche Formen) ----------
const WD = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'], WDDE = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'], MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ohCache = new Map();
function ohParse(s) { if (ohCache.has(s)) return ohCache.get(s); let r = null; try { r = ohParse1(s); } catch (e) { r = null; } ohCache.set(s, r); return r; }
function ohParse1(s) {
  s = (s || '').trim(); if (!s) return null;
  if (/^24\/7$/.test(s) || /^Mo-Su 00:00-24:00$/.test(s)) return { all: true };
  const week = [[], [], [], [], [], [], []].map(() => null), mon = {};
  const rules = s.split(/\s*;\s*|(?<=\d)\s*,\s*(?=(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)\b)/).filter(Boolean);
  for (let r of rules) {
    r = r.replace(/"[^"]*"/g, '').trim();
    let months = null;
    const mm = r.match(/^((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)(?:-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec))?(?:,(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)(?:-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec))?)*)\s*:?\s*/);
    if (mm) { months = new Set(); mm[1].split(',').forEach(x => { const [a, b] = x.split('-').map(m => MON.indexOf(m)); if (b == null) months.add(a); else for (let q = a; ; q = (q + 1) % 12) { months.add(q); if (q === b) break; } }); r = r.slice(mm[0].length); }
    const m = r.match(/^((?:(?:Mo|Tu|We|Th|Fr|Sa|Su|PH|SH)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?)(?:\s*,\s*(?:(?:Mo|Tu|We|Th|Fr|Sa|Su|PH|SH)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?))*)?\s*(.*)$/);
    if (!m) return null;
    let days = [];
    if (m[1]) { m[1].split(/\s*,\s*/).forEach(x => { if (x === 'PH' || x === 'SH') return; const [a, b] = x.split('-').map(d => WD.indexOf(d)); if (b == null || b < 0) days.push(a); else for (let d = a; ; d = (d + 1) % 7) { days.push(d); if (d === b) break; } }); if (!days.length) continue; }
    else days = [0, 1, 2, 3, 4, 5, 6];
    const rest = m[2].trim(); let iv;
    if (/^(off|closed)$/i.test(rest)) iv = [];
    else if (/^(open)?$/i.test(rest) && m[1]) iv = [[0, 1440]];
    else { iv = []; for (const p of rest.split(/\s*,\s*/)) { const t = p.match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\+?$/); if (!t) return null; let a = +t[1] * 60 + +t[2], b = +t[3] * 60 + +t[4]; if (b <= a) b += 1440; iv.push([a, b]); } }
    days.forEach(d => { (months ? (mon[[...months].join()] = mon[[...months].join()] || { months, week: [null, null, null, null, null, null, null] }).week : week)[d] = iv; });
  }
  return { week: week.map(x => x || []), mon: Object.values(mon) };
}
const hmS = m => m === 1440 ? '24:00' : `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
function ohAt(s, t) {
  const o = ohParse(s);
  if (!o) return { open: null, txt: s ? 'Zeiten: ' + s : '' };
  if (o.all) return { open: true, txt: '24 h offen' };
  const p = zParts(t), wd = (new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay() + 6) % 7, min = (p.hour % 24) * 60 + p.minute, mo = p.month - 1;
  const W = o.week.slice(); (o.mon || []).forEach(x => { if (x.months.has(mo)) x.week.forEach((iv, d) => { if (iv) W[d] = iv; }); });
  const prev = (wd + 6) % 7;
  for (const [a, b] of W[wd]) if (min >= a && min < b) return { open: true, txt: `offen bis ${hmS(b)}` };
  for (const [a, b] of W[prev]) if (b > 1440 && min < b - 1440) return { open: true, txt: `offen bis ${hmS(b)}` };
  for (let k = 0; k < 7; k++) { const d = (wd + k) % 7; const nx = W[d].filter(([a]) => k > 0 || a > min).sort((x, y) => x[0] - y[0])[0];
    if (nx) return { open: false, txt: `zu, öffnet ${k === 0 ? '' : k === 1 ? 'morgen ' : WDDE[d] + ' '}${hmS(nx[0])}` }; }
  return { open: false, txt: 'zu' };
}

// Verpflegungs-Kategorien (OSM)
const VPC = [
  ['wasser', 'Wasserstelle', '💧', '#2f7fd8', /wasser|trinkwasser|brunnen/],
  ['baeckerei', 'Bäckerei', '🥐', '#c98a2b', /b(ä|ae)cker|backwaren|brötchen/],
  ['metzgerei', 'Metzgerei', '🥩', '#b23a3a', /metzger|fleischer|schlachter/],
  ['imbiss', 'Imbiss', '🌭', '#e07b20', /imbiss|imbiß|döner|kebab|fast ?food|pommes|pizza/],
  ['restaurant', 'Restaurant', '🍽️', '#7a4fb5', /restaurant|gasthaus|gasthof|wirtshaus|kneipe|abendessen/],
  ['tankstelle', 'Tankstelle', '⛽', '#3a7d44', /tankstelle|tanke/],
  ['supermarkt', 'Supermarkt / Laden', '🛒', '#1f8f8f', /supermarkt|laden|einkaufen|lebensmittel/],
  ['cafe', 'Café', '☕', '#8a6a4a', /caf(é|e)|kaffee|kuchen/],
  ['friedhof', 'Friedhof (Wasser)', '🪦', '#6b7280', /friedhof/],
];
function osmCat(t) {
  const a = t.amenity, s = t.shop;
  if (a === 'drinking_water' || a === 'water_point') return 0;
  if (t.man_made === 'water_tap' && t.drinking_water !== 'no') return 0;
  if (t.natural === 'spring' && t.drinking_water === 'yes') return 0;
  // weitere Wasserquellen: Trinkbrunnen, Brunnen und Toiletten mit Trinkwasser, Refill-Stationen (Cafés und Läden füllen Flaschen gratis auf)
  if ((a === 'fountain' || a === 'toilets' || t.man_made === 'water_well') && t.drinking_water === 'yes') return 0;
  if (t['drinking_water:refill'] === 'yes' || t.refill === 'yes') return 0;
  if (s === 'bakery' || s === 'pastry') return 1;
  if (s === 'butcher') return 2;
  if (a === 'fast_food') return 3;
  if (['restaurant', 'pub', 'biergarten', 'food_court'].includes(a)) return 4;
  if (a === 'fuel') return 5;
  if (['supermarket', 'convenience', 'general'].includes(s)) return 6;
  if (a === 'cafe') return 7;
  if (a === 'grave_yard' || t.landuse === 'cemetery') return 8;
  return -1;
}
// Refill-Stationen der „Karte von morgen“ (Refill Deutschland) -> Orte in derselben Form wie die aus OSM.
// Stationen, die schon als Wasserstelle aus OSM da sind (bis 40 m), werden übersprungen.
const KVM_SRC = 'Refill-Station laut Karte von morgen';
function kvmEls(list, have = []) {
  const water = have.filter(e => e[3] === 0), out = [];
  const near = (la, lo, arr) => arr.some(e => Math.hypot(e[1] - la, (e[2] - lo) * Math.cos(la * RAD)) * 111195 < 40);
  (list || []).forEach(x => {
    if (!x || x.lat == null || x.lng == null || /^(archived|rejected)$/.test(x.status || '')) return;
    const tags = x.tags || [];
    if (tags.length && !tags.some(t => /^refill(-station|-trinkbrunnen)?$/.test(t))) return;
    const la = +(+x.lat).toFixed(5), lo = +(+x.lng).toFixed(5);
    if (near(la, lo, water) || near(la, lo, out)) return;
    const nm = String(x.title || '').trim().slice(0, 80);
    out.push(['k' + x.id, la, lo, 0, `Refill${nm ? ': ' + nm : ''}`, KVM_SRC]);
  });
  return out;
}
// Adresse aus OSM-Tags: „Straße 12, 12345 Ort“ (so viel, wie da ist).
// Fehlt der Ort, kommt der nächstgelegene Ortsname dazu (near), damit Google den Laden im richtigen Dorf findet.
function osmAddr(t, near = '') {
  const st = [t['addr:street'] || t['addr:place'] || '', t['addr:housenumber'] || ''].join(' ').trim();
  const town = [t['addr:postcode'] || '', t['addr:city'] || (t['addr:street'] ? t['addr:place'] || '' : '') || near].join(' ').trim();
  return [st, town].filter(Boolean).join(', ');
}
// Ortsnamen aus OSM (place=city/town/village/hamlet) -> [Name, lat, lon, Gewicht]; Weiler zählen dreifach so weit weg
const PLACE_W = { city: 1, town: 1, village: 1, hamlet: 3 };
const osmPlace = (t, la, lo) => t && t.name && PLACE_W[t.place] ? [t.name, la, lo, PLACE_W[t.place]] : null;
function nearTown(places, la, lo, max = 5000) {
  let best = '', bd = Infinity; const cl = Math.cos(la * RAD);
  (places || []).forEach(([nm, pa, po, w]) => { const d = Math.hypot(pa - la, (po - lo) * cl) * 111195; if (d <= max && d * w < bd) { bd = d * w; best = nm; } });
  return best;
}
// Ort für einen Stopp nach Kilometer: nur Orte direkt an der Strecke (Ortspunkt höchstens 500 m daneben), und davon
// der, dessen Stelle an der Strecke am nächsten am Stopp liegt, höchstens span km davor oder danach. Keine Bevorzugung
// nach Größe. R = Route (T, N), k = km des Stopps. -> { name, km, off } oder null
const ON_ROUTE = 500, PLACES = /^(city|town|village|hamlet)$/;
function pickPlace(els, R, k, span = 3) {
  const T = R.T, i0 = Math.max(0, Math.floor((k - span - 1) / STEP)), i1 = Math.min(R.N - 1, Math.ceil((k + span + 1) / STEP));
  let best = null;
  (els || []).forEach(e => { const t = e.tags || {}, nm = t['name:de'] || t.name; if (!PLACES.test(t.place || '') || !nm || e.lat == null) return;
    const cl = Math.cos(e.lat * RAD); let bi = -1, bd = Infinity;
    for (let i = i0; i <= i1; i++) { const d = Math.hypot(T.lat[i] - e.lat, (T.lon[i] - e.lon) * cl) * 111195; if (d < bd) { bd = d; bi = i; } }
    const km = bi * STEP, dk = Math.abs(km - k);
    if (bi < 0 || bd > ON_ROUTE || dk > span) return;
    if (!best || dk < best.dk || (dk === best.dk && bd < best.off)) best = { name: nm, km: Math.round(km * 10) / 10, off: Math.round(bd), dk }; });
  return best && { name: best.name, km: best.km, off: best.off };
}
// OSM-Element in Overpass-Form ({type, id, lat, lon | center, tags}) -> Ort [id, lat, lon, cat, name, oh, addr] oder null.
// Dieselbe Umwandlung für Overpass, Geoapify und die eigenen Orte-Kacheln (tools/poi). places: Ortsnamen (osmPlace) für Läden ohne Adresse.
function osmEl(e, places) {
  const t = e.tags || {}, c = osmCat(t); if (c < 0) return null;
  const la = e.lat ?? (e.center && e.center.lat), lo = e.lon ?? (e.center && e.center.lon); if (la == null || lo == null) return null;
  const nm = t.name || t.brand || t.operator || '', refill = c === 0 && (t['drinking_water:refill'] === 'yes' || t.refill === 'yes') && !/^(drinking_water|water_point)$/.test(t.amenity || ''),
    wc = c === 0 && t.amenity === 'toilets';
  return [String(e.type)[0] + e.id, +(+la).toFixed(5), +(+lo).toFixed(5), c, refill ? `Refill${nm ? ': ' + nm : ''}` : wc ? `Toilette mit Trinkwasser${nm ? ': ' + nm : ''}` : nm,
    c === 0 && t.seasonal ? 'saisonal: ' + t.seasonal : (t.opening_hours || ''), osmAddr(t, places ? nearTown(places, +la, +lo) : '')];
}
// Orte-Kacheln: Raster von 0,25° (etwa 28 × 18 km in Mitteleuropa), Schlüssel „Zeile_Spalte“ aus floor(Grad × 4)
const TILE = 0.25;
const tileKey = (lat, lon) => `${Math.floor(lat / TILE)}_${Math.floor(lon / TILE)}`;
// alle Kacheln, die ein Rechteck [Süd, West, Nord, Ost] berühren
function rectTiles([s, w, n, e]) {
  const out = [];
  for (let y = Math.floor(s / TILE); y <= Math.floor(n / TILE); y++) for (let x = Math.floor(w / TILE); x <= Math.floor(e / TILE); x++) out.push(`${y}_${x}`);
  return out;
}
const inRect = (el, [s, w, n, e]) => el[1] >= s && el[1] <= n && el[2] >= w && el[2] <= e;
// Orte (Elemente [id, lat, lon, cat, name, oh, addr]) -> Einträge je Vorbeifahrt mit km und Abstand
function placePOIs(R, els, max = 300) {
  const T = R.T, N = R.N, out = [];
  els.forEach(([id, la, lo, c, name, oh, addr]) => {
    const cl = Math.cos(la * RAD), d = i => Math.hypot(T.lat[i] - la, (T.lon[i] - lo) * cl) * 111195, lim = max * 1.5 / 111195;
    let cur = null; const runs = [];
    for (let i = 0; i < N; i++) {
      if (Math.abs(T.lat[i] - la) > lim || Math.abs(T.lon[i] - lo) * cl > lim) { if (cur) { runs.push(cur); cur = null; } continue; }
      const di = d(i);
      if (di <= max * 1.2) { if (cur && i - cur.last <= 4) { cur.last = i; if (di < cur.d) { cur.d = di; cur.i = i; } } else { if (cur) runs.push(cur); cur = { i, d: di, last: i }; } }
    }
    if (cur) runs.push(cur);
    runs.forEach(r => {
      let best = r.d;
      for (const j of [r.i - 1, r.i]) { if (j < 0 || j >= N - 1) continue;
        const ay = T.lat[j], ax = T.lon[j] * cl, vy = T.lat[j + 1] - ay, vx = T.lon[j + 1] * cl - ax, L2 = vy * vy + vx * vx || 1e-12;
        const f = Math.max(0, Math.min(1, ((la - ay) * vy + (lo * cl - ax) * vx) / L2));
        best = Math.min(best, Math.hypot(ay + f * vy - la, ax + f * vx - lo * cl) * 111195); }
      if (best <= max) out.push({ km: Math.round(r.i * STEP * 10) / 10, off: Math.round(best), c, lat: la, lon: lo, name, oh, addr: addr || '' });
    });
  });
  out.sort((a, b) => a.km - b.km || a.off - b.off);
  out.forEach((p, i) => p.id = i);
  return out;
}

const CORE = { MIN, H, STEP, K_HM, haversine, parseGPX, buildTrack, findClimbs, Route, sunTimes, setTZ, fmtT, fmtClock, fmtDate, zonedToMs, msToZoned, dur, hhmm, kmf, kmi, hmf, kc, answer, speakable, parseCommand, windPlan, windAnswer, windAt, windHeads, motivation, windPower, windSpeed, bearing, compass,
  PACK_DEFAULT, FOOD_DB, parseFood, parseFoodPart, MODEL_DEFAULT, mechKJ, burned, nutrition, fitModel, ohAt, VPC, osmCat, osmAddr, osmPlace, nearTown, pickPlace, osmEl, TILE, tileKey, rectTiles, inRect, kvmEls, KVM_SRC, placePOIs, norm, get TZ() { return TZ; } };
if (typeof module !== 'undefined') module.exports = CORE; else window.CORE = CORE;
