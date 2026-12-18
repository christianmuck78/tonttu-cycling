// Richtet tonttu.cc bei Cloudflare ein, ohne Klicks im Dashboard. Mehrfach ausführbar: Vorhandenes bleibt, wie es ist.
// 1. Pages-Projekt „tonttu“ (falls nicht vorhanden)       -> App
// 2. tonttu.cc und www.tonttu.cc am Pages-Projekt, DNS dazu -> App unter der eigenen Domain
// 3. api.tonttu.cc als eigene Domain des Workers            -> Dienst-Server
// Braucht CLOUDFLARE_API_TOKEN und CLOUDFLARE_ACCOUNT_ID (Rechte: docs/umzug-tonttu-cc.md).
const TOKEN = process.env.CLOUDFLARE_API_TOKEN, ACC = process.env.CLOUDFLARE_ACCOUNT_ID;
const DOMAIN = process.env.DOMAIN || 'tonttu.cc', PROJECT = process.env.PROJECT || 'tonttu', WORKER = process.env.WORKER || 'tonttu-proxy';
if (!TOKEN || !ACC) { console.error('CLOUDFLARE_API_TOKEN und CLOUDFLARE_ACCOUNT_ID fehlen.'); process.exit(1); }

async function cf(method, path, body) {
  const r = await fetch('https://api.cloudflare.com/client/v4' + path, { method, headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok && j.success !== false, status: r.status, result: j.result, errors: j.errors || [] };
}
const die = (what, r) => { console.error(`FEHLER bei ${what} (HTTP ${r.status}): ${JSON.stringify(r.errors)}`); process.exit(1); };
const step = s => console.log('\n== ' + s);

step('Zone ' + DOMAIN);
let r = await cf('GET', '/zones?name=' + DOMAIN);
if (!r.ok || !r.result.length) die('Zone suchen (Token braucht Zone › Zone › Lesen für ' + DOMAIN + ')', r);
const zone = r.result[0]; console.log('Zone gefunden, Status:', zone.status);

step('Pages-Projekt ' + PROJECT);
r = await cf('GET', `/accounts/${ACC}/pages/projects/${PROJECT}`);
if (!r.ok) { r = await cf('POST', `/accounts/${ACC}/pages/projects`, { name: PROJECT, production_branch: 'main' }); if (!r.ok) die('Pages-Projekt anlegen', r); console.log('angelegt'); }
else console.log('gibt es schon');
const pagesHost = r.result.subdomain; console.log('Pages-Adresse:', pagesHost);

async function dnsCname(name, target, proxied) {
  const ex = await cf('GET', `/zones/${zone.id}/dns_records?name=${name}`);
  if (!ex.ok) die('DNS lesen', ex);
  const same = ex.result.find(x => x.type === 'CNAME' && x.content === target);
  if (same) return console.log(`DNS ${name} -> ${target} gibt es schon`);
  const other = ex.result.filter(x => ['A', 'AAAA', 'CNAME'].includes(x.type));
  if (other.length) { console.log(`DNS ${name} hat schon andere Einträge (${other.map(x => x.type + ' ' + x.content).join(', ')}), lasse sie unverändert.`); return; }
  const c = await cf('POST', `/zones/${zone.id}/dns_records`, { type: 'CNAME', name, content: target, proxied, ttl: 1, comment: 'Tonttu Cycling (tools/site/cf-setup.mjs)' });
  if (!c.ok) die('DNS ' + name + ' anlegen (Token braucht Zone › DNS › Bearbeiten)', c);
  console.log(`DNS ${name} -> ${target} angelegt`);
}

for (const host of [DOMAIN, 'www.' + DOMAIN]) {
  step('Domain ' + host + ' an Pages');
  const d = await cf('GET', `/accounts/${ACC}/pages/projects/${PROJECT}/domains/${host}`);
  if (d.ok) console.log('hängt schon am Projekt, Status:', d.result.status);
  else { const a = await cf('POST', `/accounts/${ACC}/pages/projects/${PROJECT}/domains`, { name: host }); if (!a.ok) die('Domain an Pages hängen', a); console.log('verbunden, Status:', a.result.status); }
  await dnsCname(host, pagesHost, true);
}

step('api.' + DOMAIN + ' für den Worker ' + WORKER);
r = await cf('PUT', `/accounts/${ACC}/workers/domains`, { environment: 'production', hostname: 'api.' + DOMAIN, service: WORKER, zone_id: zone.id });
if (!r.ok) die('Worker-Domain (Token braucht Workers-Skripte und Workers-Routen › Bearbeiten)', r);
console.log('api.' + DOMAIN + ' zeigt auf', WORKER);

console.log(`\nFertig. App: https://${DOMAIN} (Zertifikat kann ein paar Minuten brauchen), Pages: https://${pagesHost}, Worker: https://api.${DOMAIN}/v1/ping`);
