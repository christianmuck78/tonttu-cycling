// node --test proxy/license.test.mjs   Freischaltcodes mit nachgebildetem KV und echtem WebCrypto
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { newCode, normCode, signText, devId } from './worker.js';

const ORIGIN = 'https://christianmuck78.github.io';
function kv() {
  const m = new Map();
  return { m, async get(k) { return m.has(k) ? m.get(k).v : null; }, async put(k, v, o = {}) { m.set(k, { v, meta: o.metadata }); },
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
  return { pub: { kty, crv, x, y }, async activate(e, code, ts = Date.now()) { return call(e, '/v1/license/activate', { code, pub: this.pub, ts, sig: await sign(signText('activate', code, ts)) }); },
    async check(e, code, ts = Date.now()) { return call(e, '/v1/license/check', { code, ts, sig: await sign(signText('check', code, ts)) }); } };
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
  const l = await call(e, '/v1/admin/codes', undefined, adm); assert.equal(l.j.codes[0].s, 'bound');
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

test('ohne KV: 501, privater Schlüssel im JWK wird abgelehnt', async () => {
  assert.equal((await call({ ALLOWED_ORIGINS: ORIGIN }, '/v1/license/check', { code: 'x' })).status, 501);
  const e = env(), [code] = (await call(e, '/v1/admin/codes', { n: 1 }, adm)).j.codes;
  const r = await call(e, '/v1/license/activate', { code, pub: { kty: 'EC', crv: 'P-256', x: 'a', y: 'b', d: 'c' }, ts: Date.now(), sig: 'x' });
  assert.equal(r.status, 400);
});
