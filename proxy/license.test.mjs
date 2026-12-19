// node --test proxy/license.test.mjs   Freischaltcodes mit nachgebildetem KV und echtem WebCrypto
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { newCode, normCode, signText, devId, codesText } from './worker.js';

const ORIGIN = 'https://christianmuck78.github.io';
function kv() {
  const m = new Map();
  return { m, async get(k) { return m.has(k) ? m.get(k).v : null; }, async put(k, v, o = {}) { m.set(k, { v, meta: o.metadata }); }, async delete(k) { m.delete(k); },
    async list({ prefix }) { return { keys: [...m].filter(([k]) => k.startsWith(prefix)).map(([name, x]) => ({ name, metadata: x.meta })), list_complete: true }; } };
}
const env = () => ({ ALLOWED_ORIGINS: ORIGIN, LICENSES: kv(), ADMIN_TOKEN: 'geheim', LICENSE_REQUIRED: '1' });
const call = async (e, path, body, headers = {}) => {
  const r = await worker.fetch(new Request('https://proxy.test' + path, { method: body === undefined ? 'GET' : 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }), e, {});
  return { status: r.status, j: await r.json() };
};
const adm = { Authorization: 'Bearer geheim' };
const b64u = b => Buffer.from(b).toString('base64url');
async function device() {
  const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', k.publicKey);
  const sign = async t => b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k.privateKey, new TextEncoder().encode(t)));
  return { pub: { kty, crv, x, y }, _key: async () => k.privateKey, async activate(e, code, ts = Date.now(), email = 'Max@Example.org', name) { return call(e, '/v1/license/activate', { code, email, name, pub: this.pub, ts, sig: await sign(signText('activate', code, ts)) }); },
    async check(e, code, ts = Date.now()) { return call(e, '/v1/license/check', { code, ts, sig: await sign(signText('check', code, ts)) }); },
    async moveStart(e, data, code, ts = Date.now()) { return call(e, '/v1/license/move/start', code ? { data, code, ts, sig: await sign(signText('move', code, ts)) } : { data }); },
    async moveClaim(e, move, ts = Date.now()) { return call(e, '/v1/license/move/claim', { move, pub: this.pub, ts, sig: await sign(signText('moveclaim', move, ts)) }); } };
}

test('Codes: 12 Zeichen ohne 0/O/1/I, Eingabe tolerant', () => {
  const c = newCode(); assert.match(c, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.equal(normCode(' abcd efgh-jkLM '), 'ABCDEFGHJKLM');
});

test('ping meldet die Einstiegsseite nur mit KV und LICENSE_REQUIRED=1', async () => {
  const e = env(); assert.equal((await call(e, '/v1/ping')).j.license, true);
  e.LICENSE_REQUIRED = '0'; assert.equal((await call(e, '/v1/ping')).j.license, false);
  assert.equal((await call({ ALLOWED_ORIGINS: ORIGIN, LICENSE_REQUIRED: '1' }, '/v1/ping')).j.license, false);
});

test('Verwaltung nur mit Admin-Schlüssel', async () => {
  const e = env();
  assert.equal((await call(e, '/v1/admin/codes', { n: 1 })).status, 401);
  assert.equal((await call(e, '/v1/admin/codes', { n: 1 }, { Authorization: 'Bearer falsch' })).status, 401);
  const r = await call(e, '/v1/admin/codes', { n: 3, note: 'Test' }, adm);
  assert.equal(r.status, 200); assert.equal(r.j.codes.length, 3);
  const l = await call(e, '/v1/admin/codes', undefined, adm);
  assert.equal(l.j.codes.length, 3); assert.equal(l.j.codes[0].s, 'new'); assert.equal(l.j.codes[0].note, 'Test');
});

test('Code wird an das erste Gerät gebunden, zweites Gerät abgewiesen', async () => {
  const e = env(), [code] = (await call(e, '/v1/admin/codes', { n: 1 }, adm)).j.codes;
  const a = await device(), b = await device();
  const r1 = await a.activate(e, code.toLowerCase().replace(/-/g, ' '));
  assert.equal(r1.j.ok, true); assert.equal(r1.j.code, code); assert.equal(r1.j.dev, await devId(a.pub));
  assert.equal((await a.activate(e, code)).j.ok, true, 'dasselbe Gerät darf erneut freischalten');
  assert.deepEqual((await b.activate(e, code)).j, { ok: false, reason: 'other-device' });
  assert.equal((await a.check(e, code)).j.ok, true);
  assert.deepEqual((await b.check(e, code)).j, { ok: false, reason: 'other-device' });
  const l = await call(e, '/v1/admin/codes', undefined, adm); assert.equal(l.j.codes[0].s, 'bound'); assert.equal(l.j.codes[0].email, 'max@example.org');
});

test('Gerätewechsel: freigeben, dann neues Gerät; altes Gerät verliert die Freischaltung', async () => {
  const e = env(), [code] = (await call(e, '/v1/admin/codes', { n: 1 }, adm)).j.codes;
  const a = await device(), b = await device();
  await a.activate(e, code);
  assert.equal((await call(e, '/v1/admin/release', { code }, adm)).j.s, 'new');
  assert.deepEqual((await a.check(e, code)).j, { ok: false, reason: 'released' });
  assert.equal((await b.activate(e, code)).j.ok, true);
  assert.deepEqual((await a.check(e, code)).j, { ok: false, reason: 'other-device' });
  const l = await call(e, '/v1/admin/codes', undefined, adm); assert.equal(l.j.codes[0].moves, 1);
});

test('gesperrter Code, unbekannter Code, falsche Unterschrift, falsche Uhrzeit', async () => {
  const e = env(), [code] = (await call(e, '/v1/admin/codes', { n: 1 }, adm)).j.codes;
  const a = await device();
  assert.deepEqual((await a.activate(e, 'AAAA-BBBB-CCCC')).j, { ok: false, reason: 'unknown' });
  assert.deepEqual((await a.activate(e, code, Date.now() - 3600e3)).j, { ok: false, reason: 'clock' });
  const ts = Date.now(), b = await device();
  const forged = await call(e, '/v1/license/activate', { code, pub: a.pub, ts, sig: b64u(new Uint8Array(64)) });
  assert.deepEqual(forged.j, { ok: false, reason: 'signature' });
  await a.activate(e, code);
  await call(e, '/v1/admin/revoke', { code }, adm);
  assert.deepEqual((await a.check(e, code)).j, { ok: false, reason: 'revoked' });
  assert.deepEqual((await a.activate(e, code)).j, { ok: false, reason: 'revoked' });
});

test('Testcodes übernehmen: neue werden angelegt, doppelte und ungültige übersprungen', async () => {
  const e = env();
  const r = await call(e, '/v1/admin/import', { codes: ['d9vx-r9nm-7aww', 'D9VXR9NM7AWW', 'ABCD-EFGH-JK1M', 'zu kurz'], note: 'Testphase' }, adm);
  assert.deepEqual(r.j.added, ['D9VX-R9NM-7AWW']); assert.equal(r.j.skipped.length, 3);
  assert.equal((await call(e, '/v1/admin/import', { codes: ['X'] })).status, 401);
  const a = await device(); assert.equal((await a.activate(e, 'D9VX-R9NM-7AWW')).j.ok, true);
  const b = await device(); assert.equal((await b.activate(e, 'D9VX-R9NM-7AWW')).j.reason, 'other-device');
});

test('Testcode: 14 Tage ab der ersten Freischaltung, danach abgelaufen; Freigeben verlängert nicht', async () => {
  const e = env(), real = Date.now, at = d => { Date.now = () => real() + d * 864e5; };
  try {
    const [code] = (await call(e, '/v1/admin/codes', { n: 1, days: 14 }, adm)).j.codes;
    const [full] = (await call(e, '/v1/admin/codes', { n: 1 }, adm)).j.codes;
    await call(e, '/v1/admin/import', { codes: ['D9VX-R9NM-7AWW'], days: '14' }, adm);
    let l = (await call(e, '/v1/admin/codes', undefined, adm)).j.codes;
    assert.deepEqual(l.map(c => c.days).sort(), [0, 14, 14]); assert.ok(l.every(c => !c.exp), 'Laufzeit beginnt erst beim Freischalten');
    at(5); const a = await device(), r = await a.activate(e, code);
    assert.equal(r.j.ok, true); assert.ok(Math.abs(r.j.exp - (Date.now() + 14 * 864e5)) < 5000);
    assert.equal((await a.activate(e, full)).j.exp, 0, 'Vollversion ohne Ablauf');
    at(18); assert.equal((await a.check(e, code)).j.ok, true);
    at(19.1); assert.deepEqual((await a.check(e, code)).j, { ok: false, reason: 'expired' });
    assert.deepEqual((await a.activate(e, code)).j, { ok: false, reason: 'expired' });
    await call(e, '/v1/admin/release', { code }, adm);
    const b = await device(); assert.deepEqual((await b.activate(e, code)).j, { ok: false, reason: 'expired' });
    assert.deepEqual((await a.activate(e, 'D9VX-R9NM-7AWW')).j, { ok: false, reason: 'trial-used' }, 'kein zweiter Testcode auf demselben Gerät');
    assert.equal((await (await device()).activate(e, 'D9VX-R9NM-7AWW')).j.ok, true, 'auf einem anderen Gerät schon');
    assert.equal((await a.check(e, full)).j.ok, true);
    l = (await call(e, '/v1/admin/codes', undefined, adm)).j.codes; assert.ok(l.find(c => c.code === code).exp > 0);
    assert.equal((await call(e, '/v1/admin/codes', { n: 1, days: 9999 }, adm)).status, 200);
    l = (await call(e, '/v1/admin/codes', undefined, adm)).j.codes; assert.ok(l.every(c => c.days <= 365));
  } finally { Date.now = real; }
});

test('ohne KV: 501, privater Schlüssel im JWK wird abgelehnt', async () => {
  assert.equal((await call({ ALLOWED_ORIGINS: ORIGIN }, '/v1/license/check', { code: 'x' })).status, 501);
  const e = env(), [code] = (await call(e, '/v1/admin/codes', { n: 1 }, adm)).j.codes;
  const r = await call(e, '/v1/license/activate', { code, pub: { kty: 'EC', crv: 'P-256', x: 'a', y: 'b', d: 'c' }, ts: Date.now(), sig: 'x' });
  assert.equal(r.status, 400);
});

// ---------- Stripe und E-Mail ----------
import { createHmac } from 'node:crypto';
const WH = 'whsec_test';
const stripeReq = (e, ev, secret = WH, t = Math.floor(Date.now() / 1000)) => {
  const body = JSON.stringify(ev), sig = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return worker.fetch(new Request('https://proxy.test/v1/stripe/webhook', { method: 'POST', headers: { 'Stripe-Signature': `t=${t},v1=${sig}`, 'Content-Type': 'application/json' }, body }), e, {}).then(async r => ({ status: r.status, j: await r.json() }));
};
function mailMock() { const orig = globalThis.fetch, sent = []; globalThis.fetch = async (u, i) => { if (String(u).startsWith('https://api.resend.com/')) { sent.push(JSON.parse(i.body)); return new Response('{}', { status: 200 }); } return orig(u, i); }; return { sent, done: () => { globalThis.fetch = orig; } }; }
const envS = () => ({ ...env(), STRIPE_WEBHOOK_SECRET: WH, RESEND_KEY: 're_x', MAIL_FROM: 'Tonttu <codes@example.org>', NOTIFY_TO: '' });

test('Stripe: falsche Signatur wird abgewiesen', async () => {
  const e = envS();
  assert.equal((await stripeReq(e, { type: 'checkout.session.completed', data: { object: {} } }, 'whsec_falsch')).status, 400);
  assert.equal(e.LICENSES.m.size, 0);
});

test('Stripe: Zahlung erzeugt Code, schickt E-Mail, Gerät holt ihn ohne Eintippen', async () => {
  const e = envS(), m = mailMock();
  try {
    const a = await device(), dev = await devId(a.pub);
    const ev = { type: 'checkout.session.completed', data: { object: { id: 'cs_1', payment_status: 'paid', amount_total: 1499, currency: 'eur', payment_intent: 'pi_1', client_reference_id: dev, customer_details: { email: 'Max@Example.org', name: 'Max Mustermann' } } } };
    const r = await stripeReq(e, ev); assert.equal(r.status, 200); assert.equal(r.j.mailed, true);
    assert.equal((await stripeReq(e, ev)).j.dup, true, 'derselbe Kauf nur einmal');
    assert.equal(m.sent.length, 1); assert.deepEqual(m.sent[0].to, ['max@example.org']); assert.match(m.sent[0].text, /^Hallo Max,/, 'Anrede mit Vorname aus Stripe');
    const code = m.sent[0].text.match(/[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}/)[0];
    // App fragt nach: Code ist schon da und wird gebunden
    const ts = Date.now(), sig = b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, (await a._key()), new TextEncoder().encode(signText('claim', '', ts))));
    const c = await call(e, '/v1/license/claim', { pub: a.pub, ts, sig });
    assert.deepEqual(c.j, { ok: true, code, dev });
    assert.equal((await a.check(e, code)).j.ok, true);
    // anderes Gerät findet nichts
    const b = await device(), ts2 = Date.now(), sig2 = b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, (await b._key()), new TextEncoder().encode(signText('claim', '', ts2))));
    assert.deepEqual((await call(e, '/v1/license/claim', { pub: b.pub, ts: ts2, sig: sig2 })).j, { ok: false, reason: 'none' });
    // Erstattung sperrt
    await stripeReq(e, { type: 'charge.refunded', data: { object: { payment_intent: 'pi_1', refunded: true } } });
    assert.deepEqual((await a.check(e, code)).j, { ok: false, reason: 'revoked' });
  } finally { m.done(); }
});

test('SEPA: Code erst nach bestätigter Zahlung', async () => {
  const e = envS(), m = mailMock();
  try {
    await stripeReq(e, { type: 'checkout.session.completed', data: { object: { id: 'cs_2', payment_status: 'unpaid', customer_details: { email: 'a@b.de' } } } });
    assert.equal(m.sent.length, 0);
    await stripeReq(e, { type: 'checkout.session.async_payment_succeeded', data: { object: { id: 'cs_2', payment_status: 'paid', customer_details: { email: 'a@b.de' } } } });
    assert.equal(m.sent.length, 1);
  } finally { m.done(); }
});

test('Codes nochmal schicken: nur an bekannte Adressen, höchstens alle 10 Minuten', async () => {
  const e = envS(), m = mailMock();
  try {
    const r = await call(e, '/v1/admin/codes', { n: 2, email: 'kunde@example.org', note: 'Test' }, adm);
    assert.equal(r.j.mailed, true); assert.equal(m.sent.length, 1); assert.match(m.sent[0].subject, /Freischaltcodes/);
    assert.deepEqual((await call(e, '/v1/license/resend', { email: 'KUNDE@example.org ' })).j, { ok: true });
    assert.equal(m.sent.length, 2);
    await call(e, '/v1/license/resend', { email: 'kunde@example.org' }); assert.equal(m.sent.length, 2, 'Sperre 10 Minuten');
    assert.deepEqual((await call(e, '/v1/license/resend', { email: 'fremd@example.org' })).j, { ok: true }); assert.equal(m.sent.length, 2);
    assert.deepEqual((await call(e, '/v1/license/resend', { email: 'keine-adresse' })).j, { ok: false, reason: 'email' });
  } finally { m.done(); }
});

test('E-Mail: beim Freischalten, später nachgetragen und in der Testphase ohne Bindung', async () => {
  const e = env(); await call(e, '/v1/admin/import', { codes: ['D9VX-R9NM-7AWW', 'YHPE-TAWU-5GLM'] }, adm);
  const mail = async c => (await call(e, '/v1/admin/codes', undefined, adm)).j.codes.find(x => x.code === c).email;
  const a = await device();
  assert.equal((await a.activate(e, 'D9VX-R9NM-7AWW', Date.now(), '')).j.ok, true); assert.equal(await mail('D9VX-R9NM-7AWW'), '');
  assert.equal((await a.activate(e, 'D9VX-R9NM-7AWW', Date.now(), 'Anna@Example.org')).j.ok, true, 'gleiches Gerät trägt E-Mail nach');
  assert.equal(await mail('D9VX-R9NM-7AWW'), 'anna@example.org');
  assert.deepEqual((await call(e, '/v1/license/mail', { code: 'yhpe tawu 5glm', email: 'Ben@Example.org' })).j, { ok: true });
  assert.equal(await mail('YHPE-TAWU-5GLM'), 'ben@example.org');
  assert.deepEqual((await call(e, '/v1/license/mail', { code: 'AAAA-BBBB-CCCC', email: 'x@example.org' })).j, { ok: false });
  assert.deepEqual((await call(e, '/v1/license/mail', { code: 'YHPE-TAWU-5GLM', email: 'kaputt' })).j, { ok: false });
});

test('Name: beim Freischalten, nachgetragen, in der Testphase und als Anrede in der E-Mail', async () => {
  const e = env(); await call(e, '/v1/admin/import', { codes: ['D9VX-R9NM-7AWW', 'YHPE-TAWU-5GLM'] }, adm);
  const rec = async c => (await call(e, '/v1/admin/codes', undefined, adm)).j.codes.find(x => x.code === c);
  const a = await device();
  assert.equal((await a.activate(e, 'D9VX-R9NM-7AWW', Date.now(), 'anna@example.org')).j.ok, true); assert.equal((await rec('D9VX-R9NM-7AWW')).name, '');
  assert.equal((await a.activate(e, 'D9VX-R9NM-7AWW', Date.now(), 'anna@example.org', '  Anna <b> ')).j.ok, true, 'gleiches Gerät trägt Namen nach');
  assert.equal((await rec('D9VX-R9NM-7AWW')).name, 'Anna b');
  assert.deepEqual((await call(e, '/v1/license/mail', { code: 'YHPE-TAWU-5GLM', email: 'ben@example.org', name: 'Ben' })).j, { ok: true });
  assert.equal((await rec('YHPE-TAWU-5GLM')).name, 'Ben');
  assert.match(codesText(['ABCD-EFGH-JKLM'], 'Ben', 'https://x'), /^Hallo Ben,\n/);
  assert.match(codesText(['ABCD-EFGH-JKLM'], '', 'https://x'), /^Hallo,\n/);
});

test('Willkommens-Mail: einmal pro Adresse nach der ersten Freischaltung, mit Anleitung als Anhang', async () => {
  const m = mailMock();
  try {
    const e = { ...envS(), APP_URL: 'https://app.example/tonttu', REPLY_TO: 'hilfe@example.org' }, [c1, c2] = (await call(e, '/v1/admin/codes', { n: 2 }, adm)).j.codes;
    const a = await device();
    assert.equal((await a.activate(e, c1, Date.now(), 'Ben@Example.org', 'Ben')).j.ok, true);
    assert.equal(m.sent.length, 1);
    const w = m.sent[0];
    assert.deepEqual(w.to, ['ben@example.org']); assert.equal(w.reply_to, 'hilfe@example.org');
    assert.match(w.subject, /^Willkommen bei Tonttu Cycling, Ben!/); assert.match(w.text, /^Hi Ben,\n/);
    assert.deepEqual(w.attachments, [{ filename: 'Tonttu-Cycling-Anleitung-DE-EN.pdf', path: 'https://app.example/tonttu/anleitung/Tonttu-Cycling-Anleitung-DE-EN.pdf' }]);
    await a.activate(e, c1, Date.now(), 'ben@example.org', 'Ben'); // erneut (z. B. Umstieg): keine zweite Mail
    const b = await device(); await b.activate(e, c2, Date.now(), 'ben@example.org', 'Ben'); // anderer Code, gleiche Adresse
    assert.equal(m.sent.length, 1);
    // Testphase ohne Bindung; auch mit Vor- und Nachname derselbe lockere Text
    const [c3] = (await call(e, '/v1/admin/codes', { n: 1 }, adm)).j.codes;
    await call(e, '/v1/license/mail', { code: c3, email: 'anna@example.org', name: 'Anna Berg' });
    assert.equal(m.sent.length, 2); assert.match(m.sent[1].text, /^Hi Anna Berg,\n/); assert.match(m.sent[1].subject, /^Willkommen bei Tonttu Cycling, Anna Berg!/);
    // abgeschaltet
    const [c4] = (await call(e, '/v1/admin/codes', { n: 1 }, adm)).j.codes;
    await call({ ...e, WELCOME: 'off' }, '/v1/license/mail', { code: c4, email: 'cora@example.org', name: 'Cora' });
    assert.equal(m.sent.length, 2);
  } finally { m.done(); }
});

test('Willkommens-Mail: Versandfehler stört die Freischaltung nicht, nächster Versuch klappt', async () => {
  const orig = globalThis.fetch; let fail = true, n = 0;
  globalThis.fetch = async u => { if (String(u).startsWith('https://api.resend.com/')) { n++; return new Response('{}', { status: fail ? 500 : 200 }); } return orig(u); };
  try {
    const e = envS(), [c] = (await call(e, '/v1/admin/codes', { n: 1 }, adm)).j.codes, a = await device();
    assert.equal((await a.activate(e, c, Date.now(), 'dora@example.org', 'Dora')).j.ok, true);
    fail = false; await a.activate(e, c, Date.now(), 'dora@example.org', 'Dora'); await a.activate(e, c, Date.now(), 'dora@example.org', 'Dora');
    assert.equal(n, 2);
  } finally { globalThis.fetch = orig; }
});

test('Anrede der Willkommens-Mail: immer locker', async () => {
  const { welcomeText } = await import('./worker.js');
  assert.match(welcomeText('', 'https://x/a.pdf').text, /^Hi,\n/); assert.equal(welcomeText('', 'x').subject, 'Willkommen bei Tonttu Cycling! 🚴 / Welcome!');
  assert.match(welcomeText('Anna Berg', 'https://x/a.pdf').text, /\n---\n\nHi Anna Berg,\n\ngreat to have/);
});

test('Willkommens-Mail in der Sprache der App', async () => {
  const { welcomeText } = await import('./worker.js');
  const de = welcomeText('Anna', 'https://x/a.pdf', 'de'), en = welcomeText('Anna', 'https://x/a.pdf', 'en');
  assert.equal(de.subject, 'Willkommen bei Tonttu Cycling, Anna! 🚴'); assert.match(de.text, /^Hi Anna,\n\nschön/); assert.doesNotMatch(de.text, /great to have|---|Seite 13/);
  assert.equal(en.subject, 'Welcome to Tonttu Cycling, Anna! 🚴'); assert.match(en.text, /^Hi Anna,\n\ngreat to have/); assert.doesNotMatch(en.text, /schön|Testmodus/); assert.match(en.text, /“Clear race history”/);
  assert.match(welcomeText('Anna', 'x', 'fr').text, /---/); // unbekannt: beide Teile
});

test('Sprache aus der App: landet beim Code und bestimmt die Willkommens-Mail', async () => {
  const m = mailMock();
  try {
    const e = envS(), [c1, c2] = (await call(e, '/v1/admin/codes', { n: 2 }, adm)).j.codes;
    await call(e, '/v1/license/mail', { code: c1, email: 'en@example.org', name: 'Tom', lang: 'en' });
    assert.equal(m.sent[0].subject, 'Welcome to Tonttu Cycling, Tom! 🚴');
    const list = (await call(e, '/v1/admin/codes', undefined, adm)).j.codes;
    assert.equal(list.find(c => c.code === c1).lang, 'en');
    await call(e, '/v1/license/mail', { code: c2, email: 'de@example.org', name: 'Uwe', lang: 'xx' });
    assert.match(m.sent[1].subject, /Welcome!$/); // unbekannte Sprache: beide Teile
  } finally { m.done(); }
});

test('Willkommens-Mail als Test über die Verwaltung, markiert die Adresse nicht', async () => {
  const m = mailMock();
  try {
    const e = envS();
    assert.equal((await call(e, '/v1/admin/welcome', { email: 'x@example.org', name: 'Christian' })).status, 401);
    assert.equal((await call(e, '/v1/admin/welcome', { email: 'x@example.org', name: 'Christian' }, adm)).j.ok, true);
    assert.match(m.sent[0].text, /^Hi Christian,\n/); assert.equal(await e.LICENSES.get('w:x@example.org'), null);
  } finally { m.done(); }
});

test('Hinweis an den Betreiber: einmal pro Code bei der ersten Anmeldung', async () => {
  const m = mailMock();
  try {
    const e = { ...envS(), NOTIFY_TO: 'chef@example.org', WELCOME: 'off' }, [c1, c2] = (await call(e, '/v1/admin/codes', { n: 2, note: 'Messe', days: 14 }, adm)).j.codes;
    const a = await device();
    await a.activate(e, c1, Date.now(), 'ben@example.org', 'Ben'); await a.activate(e, c1, Date.now(), 'ben@example.org', 'Ben');
    assert.equal(m.sent.length, 1);
    assert.deepEqual(m.sent[0].to, ['chef@example.org']); assert.equal(m.sent[0].reply_to, 'ben@example.org');
    assert.equal(m.sent[0].subject, 'Neue Anmeldung: Ben');
    assert.match(m.sent[0].text, new RegExp(`Code:   ${c1}`)); assert.match(m.sent[0].text, /Testcode, 14 Tage \(bis \d{4}-\d\d-\d\d\)/); assert.match(m.sent[0].text, /Notiz:  Messe/);
    await call(e, '/v1/license/mail', { code: c2, email: 'anna@example.org', name: 'Anna' });
    assert.equal(m.sent.length, 2); assert.equal(m.sent[1].subject, 'Neue Anmeldung: Anna');
    const [c3] = (await call(e, '/v1/admin/codes', { n: 1 }, adm)).j.codes;
    await (await device()).activate({ ...e, NOTIFY_TO: 'off' }, c3); assert.equal(m.sent.length, 2, 'NOTIFY_TO=off: kein Hinweis');
    const e2 = { ...e }; delete e2.NOTIFY_TO; const [c4] = (await call(e2, '/v1/admin/codes', { n: 1 }, adm)).j.codes;
    await (await device()).activate(e2, c4); assert.deepEqual(m.sent[2].to, ['christianmuck@gmail.com'], 'Standardadresse');
  } finally { m.done(); }
});

test('Mail-Standardwerte: Absender tonttu.cc, Antworten an Christian', async () => {
  const m = mailMock();
  try {
    const e = { ...envS() }; delete e.MAIL_FROM;
    assert.equal((await call(e, '/v1/admin/welcome', { email: 'x@example.org', name: 'Ben' }, adm)).j.ok, true);
    assert.equal(m.sent[0].from, 'Tonttu Cycling <hello@tonttu.cc>'); assert.equal(m.sent[0].reply_to, 'christianmuck@gmail.com');
    await call({ ...e, REPLY_TO: 'off' }, '/v1/admin/welcome', { email: 'x@example.org' }, adm); assert.equal(m.sent[1].reply_to, undefined);
  } finally { m.done(); }
});

test('Testcode von der Landingpage: einer je Adresse, gleicher Code nochmal, Tageslimit, Bot-Feld', async () => {
  const e = { ...envS(), TRIAL_PER_DAY: '2' }, m = mailMock();
  const site = (b) => worker.fetch(new Request('https://proxy.test/v1/license/trial', { method: 'POST', headers: { Origin: 'https://tonttu.cc', 'Content-Type': 'application/json' }, body: JSON.stringify(b) }), e, {}).then(r => r.json());
  try {
    assert.deepEqual(await site({ first: 'Malte', last: 'Muster', email: 'Malte@Example.org' }), { ok: true });
    assert.equal(m.sent.length, 1); assert.equal(m.sent[0].to[0], 'malte@example.org'); assert.match(m.sent[0].text, /Hallo Malte/); assert.match(m.sent[0].subject, /Testcode/); assert.match(m.sent[0].text, /Probe fahren/);
    const code = (await call(e, '/v1/admin/codes', undefined, adm)).j.codes[0];
    assert.equal(code.days, 14); assert.equal(code.src, 'web'); assert.equal(code.name, 'Malte Muster');
    assert.deepEqual(await site({ first: 'Malte', last: 'Muster', email: 'malte@example.org' }), { ok: true });
    assert.equal(m.sent.length, 1, 'Sperre 10 Minuten');
    e.LICENSES.m.delete('r:malte@example.org');
    assert.deepEqual(await site({ first: 'Malte', last: 'Muster', email: 'malte@example.org' }), { ok: true });
    assert.equal(m.sent.length, 2); assert.ok(m.sent[1].text.includes(code.code), 'derselbe Code');
    assert.equal((await call(e, '/v1/admin/codes', undefined, adm)).j.codes.length, 1);
    assert.deepEqual(await site({ first: 'A', last: 'B', email: 'keine' }), { ok: false, reason: 'email' });
    assert.deepEqual(await site({ first: '', last: 'B', email: 'a@example.org' }), { ok: false, reason: 'name' });
    assert.deepEqual(await site({ first: 'Bot', last: 'Bot', email: 'bot@example.org', web: 'x' }), { ok: true }); assert.equal(m.sent.length, 2);
    assert.deepEqual(await site({ first: 'Zwei', last: 'Z', email: 'zwei@example.org' }), { ok: true });
    assert.deepEqual(await site({ first: 'Drei', last: 'D', email: 'drei@example.org' }), { ok: false, reason: 'limit' });
    const d = await device(); assert.equal((await d.activate(e, code.code)).j.ok, true, 'Code lässt sich freischalten');
  } finally { m.done(); }
});

test('Ein Testcode je Gerät, Vollversion geht immer', async () => {
  const e = env(), d = await device(), d2 = await device();
  const mk = async days => (await call(e, '/v1/admin/codes', { n: 1, ...(days ? { days } : {}) }, adm)).j.codes[0];
  const t1 = await mk(14), t2 = await mk(14), full = await mk(0);
  assert.equal((await d.activate(e, t1)).j.ok, true);
  assert.equal((await d.activate(e, t1)).j.ok, true, 'gleicher Code nochmal geht');
  assert.deepEqual((await d.activate(e, t2)).j, { ok: false, reason: 'trial-used' });
  assert.equal((await d2.activate(e, t2)).j.ok, true, 'anderes Gerät darf testen');
  assert.equal((await d.activate(e, full)).j.ok, true, 'Vollversion geht auf dem Testgerät');
});

test('Umzug: Daten und gebundener Code ziehen einmal auf das neue Gerät', async () => {
  const e = env();
  const [code] = (await call(e, '/v1/admin/codes', { n: 1 }, adm)).j.codes;
  const alt = await device(), neu = await device(), fremd = await device();
  assert.equal((await alt.activate(e, code)).j.ok, true);
  assert.equal((await neu.activate(e, code)).j.reason, 'other-device');
  // fremdes Gerät kann den Code nicht mitnehmen
  assert.equal((await fremd.moveStart(e, '{"x":1}', code)).j.reason, 'other-device');
  const s = await alt.moveStart(e, '{"routes":[1,2]}', code);
  assert.equal(s.j.ok, true); assert.match(s.j.move, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  const c = await neu.moveClaim(e, s.j.move.toLowerCase());
  assert.equal(c.j.ok, true); assert.equal(c.j.data, '{"routes":[1,2]}'); assert.equal(c.j.license.code, code);
  assert.equal((await neu.check(e, code)).j.ok, true);
  assert.equal((await alt.check(e, code)).j.reason, 'other-device');
  // nur einmal einlösbar
  assert.equal((await fremd.moveClaim(e, s.j.move)).j.reason, 'unknown');
  const list = (await call(e, '/v1/admin/codes', undefined, adm)).j.codes;
  assert.equal(list[0].moves, 1);
});

test('Umzug ohne gebundenen Code nimmt nur die Daten mit', async () => {
  const e = env(), a = await device(), b = await device();
  const s = await a.moveStart(e, '{"ls":{}}');
  const c = await b.moveClaim(e, s.j.move);
  assert.equal(c.j.ok, true); assert.equal(c.j.license, null);
  assert.equal((await a.moveStart(e, '')).j.reason, 'data');
  assert.equal((await b.moveClaim(e, 'ABCD')).j.reason, 'unknown');
});

test('Umzugsmail: je Adresse einmal, nur gültige Codes, zweiter Versand überspringt', async () => {
  const e = env(); e.RESEND_KEY = 'k'; const sentBodies = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (u, o) => { sentBodies.push({ u: String(u), b: JSON.parse(o.body) }); return new Response('{}', { status: 200 }); };
  try {
    await call(e, '/v1/admin/codes', { n: 2, email: 'a@example.org', name: 'Anna' }, adm);
    await call(e, '/v1/admin/codes', { n: 1, email: 'b@example.org' }, adm);
    const [off] = (await call(e, '/v1/admin/codes', { n: 1, email: 'c@example.org' }, adm)).j.codes;
    await call(e, '/v1/admin/revoke', { code: off }, adm);
    sentBodies.length = 0;
    const dry = (await call(e, '/v1/admin/move-mail', {}, adm)).j;
    assert.equal(dry.count, 2); assert.deepEqual(dry.to.map(x => x.email), ['a@example.org', 'b@example.org']);
    assert.equal(sentBodies.length, 0);
    const r = (await call(e, '/v1/admin/move-mail', { send: true }, adm)).j;
    assert.deepEqual(r, { sent: 2, skipped: 0, failed: 0 });
    assert.match(sentBodies[0].u, /batch$/); assert.equal(sentBodies[0].b.length, 2);
    assert.match(sentBodies[0].b[0].text, /Hallo Anna,[\s\S]*app\.tonttu\.cc[\s\S]*Umzugscode/);
    assert.deepEqual((await call(e, '/v1/admin/move-mail', { send: true }, adm)).j, { sent: 0, skipped: 2, failed: 0 });
    assert.equal((await call(e, '/v1/admin/move-mail', { send: true }, {})).status, 401);
  } finally { globalThis.fetch = orig; }
});
