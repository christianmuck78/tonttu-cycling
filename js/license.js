// Tonttu Cycling – Einstiegsseite mit Freischaltcode, gebunden an dieses Gerät
//
// Beim ersten Start entsteht ein Schlüsselpaar (ECDSA P-256) im Browser. Der private Teil ist nicht auslesbar
// und bleibt in diesem Browser. Der Dienst-Server bindet den Code an den öffentlichen Teil (siehe proxy/worker.js).
// Prüfung über den Dienst-Server, wenn er „license: true“ meldet. Sonst Testphase mit js/test-codes.js (ohne Gerätebindung),
// und ist auch die Liste leer, bleibt die App frei.
(() => {
  'use strict';
  const TX = window.TX || (d => d);
  const LS = 'tonttu-license', REQ = 'tonttu-license-req', RECHECK = 3 * 864e5;
  const proxy = () => { let p = ''; try { p = JSON.parse(localStorage.getItem('ucbuddy-settings-v1') || '{}').proxy || ''; } catch (e) {}
    return String(p || (typeof TONTTU_PROXY === 'string' && TONTTU_PROXY) || (typeof TONTTU_LICENSE_SERVER === 'string' ? TONTTU_LICENSE_SERVER : '')).trim().replace(/\/+$/, ''); };
  const BUY = typeof TONTTU_BUY_URL === 'string' ? TONTTU_BUY_URL : ''; // Kauf-Link (Stripe), optional in js/config.js
  const CONTACT = typeof TONTTU_CONTACT === 'string' ? TONTTU_CONTACT : ''; // E-Mail oder Link für Gerätewechsel, optional in js/config.js
  // Testphase: Prüfsummen gültiger Codes aus js/test-codes.js. Ist die Liste nicht leer, prüft die App nur dagegen (ohne Server, ohne Gerätebindung).
  // Eintrag 'prüfsumme' = Vollversion, 'prüfsumme:14' = Testcode, 14 Tage ab der Eingabe auf diesem Gerät
  const TEST = typeof TONTTU_TEST_CODES !== 'undefined' && Array.isArray(TONTTU_TEST_CODES) ? TONTTU_TEST_CODES : [];
  const testEntry = h => { const e = TEST.find(x => String(x).split(':')[0] === h); return e ? { days: parseInt(String(e).split(':')[1], 10) || 0 } : null; };

  const testHash = async c => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('tonttu-test:' + norm(c))))].map(x => x.toString(16).padStart(2, '0')).join('');
  // Prüfung über den Dienst-Server, sobald er „license: true“ gemeldet hat; sonst Testphase, wenn die Liste Einträge hat
  const srv = () => localStorage.getItem(REQ) === '1', testMode = () => !srv() && TEST.length > 0;
  const norm = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const fmt = s => norm(s).replace(/(.{4})(?=.)/g, '$1-');
  const b64u = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const isOver = l => !!(l && l.exp) && Date.now() > l.exp;
  let lastMail = '', lastCode = '', lastName = ''; // E-Mail und Name aus einer früheren Freischaltung vorbelegen
  const cleanName = s => String(s || '').replace(/[<>"]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  // Name, mit dem die App dich anspricht: aus der Freischaltung, sonst aus den Fahrer-Einstellungen
  const riderName = () => { try { const r = (JSON.parse(localStorage.getItem('ucbuddy-settings-v1') || '{}').riders || [])[0]; return cleanName(r && r.name); } catch (e) { return ''; } };
  // App (js/app.js) übernimmt den Namen für Fahrer und Sprachansagen
  const tellName = n => { if (n) try { window.dispatchEvent(new CustomEvent('tonttu-name', { detail: n })); } catch (e) {} };
  const get = () => { try { return JSON.parse(localStorage.getItem(LS) || 'null'); } catch (e) { return null; } };
  const put = v => { try { v ? localStorage.setItem(LS, JSON.stringify(v)) : localStorage.removeItem(LS); } catch (e) {} };
  const LANG = () => (window.I18N && I18N.lang) || 'de'; // Sprache der Willkommens-Mail
  const isAndroid = /Android/i.test(navigator.userAgent);
  // Android-Chrome bietet die Installation per Knopf an; iPhone nur über Teilen › Zum Home-Bildschirm
  let installEv = null, showInstall = () => {};
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEv = e; showInstall(); });
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

  // ---------- Geräteschlüssel (IndexedDB, privater Teil nicht exportierbar) ----------
  let keyP = null;
  function idb(mode, f) {
    return new Promise((ok, bad) => { const r = indexedDB.open('tonttu-device', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('k');
      r.onerror = () => bad(r.error);
      r.onsuccess = () => { const t = r.result.transaction('k', mode), q = f(t.objectStore('k')); t.oncomplete = () => ok(q && q.result); t.onerror = () => bad(t.error); }; });
  }
  function deviceKey() {
    return keyP = keyP || (async () => {
      let k = await idb('readonly', s => s.get('main')).catch(() => null);
      if (!k) {
        const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
        const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey);
        const raw = new Uint8Array([...unb64u(x), ...unb64u(y)]);
        k = { priv: pair.privateKey, pub: { kty, crv, x, y }, dev: b64u(await crypto.subtle.digest('SHA-256', raw)).slice(0, 22), made: Date.now() };
        await idb('readwrite', s => s.put(k, 'main'));
        if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
      }
      return k;
    })().catch(e => { keyP = null; throw e; });
  }
  async function sign(kind, code) {
    const k = await deviceKey(), ts = Date.now();
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k.priv, new TextEncoder().encode(`tonttu:${kind}:${norm(code)}:${ts}`));
    return { k, ts, sig: b64u(sig) };
  }
  async function post(path, body) {
    const ac = new AbortController(), to = setTimeout(() => ac.abort(), 15000);
    try { const r = await fetch(proxy() + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal });
      const j = await r.json().catch(() => ({})); if (!r.ok && !('ok' in j)) throw new Error(j.error || 'HTTP ' + r.status); return j; }
    finally { clearTimeout(to); }
  }

  const WHY = {
    unknown: TX('Diesen Code gibt es nicht. Bitte prüf die Schreibweise.', 'This code does not exist. Please check the spelling.'),
    'other-device': TX('Dieser Code ist schon auf einem anderen Gerät freigeschaltet. Für ein neues Gerät melde dich bitte bei uns.', 'This code is already activated on another device. For a new device, please get in touch with us.'),
    revoked: TX('Dieser Code ist gesperrt.', 'This code has been blocked.'),
    'trial-used': TX('Auf diesem Gerät lief schon ein Test. Mit der Vollversion geht es weiter.', 'A trial has already run on this device. Continue with the full version.'),
    released: TX('Dein Code wurde für ein neues Gerät freigegeben. Ist das hier dein neues Gerät, gib den Code einfach nochmal ein.', 'Your code has been released for a new device. If this is your new device, just enter the code again.'),
    clock: TX('Die Uhrzeit auf deinem Gerät weicht stark ab. Stell sie bitte auf automatisch und versuch es nochmal.', 'The time on your device is far off. Please set it to automatic and try again.'),
    signature: TX('Die Freischaltung hat nicht geklappt. Bitte versuch es nochmal.', 'Activation did not work. Please try again.'),
    expired: TX('Dein Testzeitraum ist abgelaufen. Gib einen neuen Testcode oder deinen Freischaltcode ein.', 'Your trial has ended. Enter a new trial code or your activation code.'),
  };

  // ---------- Einstiegsseite ----------
  let gate = null;
  function show(msg) {
    if (!gate) {
      gate = document.createElement('div');
      gate.id = 'lic'; gate.setAttribute('role', 'dialog'); gate.setAttribute('aria-modal', 'true'); gate.setAttribute('aria-labelledby', 'licT');
      const contact = CONTACT ? (/@/.test(CONTACT) && !/^https?:/.test(CONTACT) ? `<a href="mailto:${CONTACT}">${CONTACT}</a>` : `<a href="${CONTACT}" target="_blank" rel="noopener">${TX('hier', 'here')}</a>`) : TX('beim Verkäufer', 'with the seller');
      const inApp = standalone();
      gate.innerHTML = `<div class="wrap">
        <img src="icons/icon-192.png" alt="" width="72" height="72" class="licLogo">
        ${/\.github\.io$/i.test(location.hostname) ? `<p class="licNote">${TX('<b>Tonttu ist umgezogen</b> nach <a href="https://app.tonttu.cc/">app.tonttu.cc</a>. Installiere die App bitte von dort.', '<b>Tonttu has moved</b> to <a href="https://app.tonttu.cc/">app.tonttu.cc</a>. Please install the app from there.')}</p>` : ''}
        <h2 id="licT">${inApp ? TX('Tonttu Cycling freischalten', 'Activate Tonttu Cycling') : TX('Willkommen bei Tonttu Cycling', 'Welcome to Tonttu Cycling')}</h2>
        <section id="licInst"${inApp ? ' hidden' : ''}>
          <p>${TX('Tonttu gibt es nicht im App Store oder bei Google Play. Du installierst die App direkt von dieser Seite, das dauert eine Minute.', 'Tonttu is not in the App Store or on Google Play. You install the app straight from this page, it takes a minute.')}</p>
          <div class="licSeg" role="group" aria-label="${TX('Dein Handy', 'Your phone')}"><button type="button" data-os="ios">iPhone</button><button type="button" data-os="android">Android</button></div>
          <div data-for="ios">
            <ol class="licSteps">
${TX(`
              <li>Öffne diese Seite in <b>Safari</b>. Kommst du aus WhatsApp, Instagram oder Mail, tippe dort zuerst auf „In Safari öffnen“.</li>
              <li>Tippe unten auf das <b>Teilen-Symbol</b> (Quadrat mit Pfeil nach oben). Siehst du es nicht, tippe zuerst auf <b>•••</b>.</li>
              <li>Wähle <b>„Zum Home-Bildschirm“</b>. Eventuell musst du dafür in der Liste nach unten scrollen.</li>
              <li>Tippe oben rechts auf <b>„Hinzufügen“</b>.</li>
              <li>Öffne Tonttu über das neue Symbol auf deinem Home-Bildschirm und gib dort deinen Code ein.</li>`, `
              <li>Open this page in <b>Safari</b>. If you come from WhatsApp, Instagram or Mail, first tap “Open in Safari” there.</li>
              <li>Tap the <b>Share icon</b> at the bottom (square with an arrow pointing up). If you can’t see it, tap <b>•••</b> first.</li>
              <li>Choose <b>“Add to Home Screen”</b>. You may have to scroll down the list.</li>
              <li>Tap <b>“Add”</b> at the top right.</li>
              <li>Open Tonttu from the new icon on your home screen and enter your code there.</li>`)}
            </ol>
            <p class="licNote">${TX('<b>Wichtig:</b> Schalte Tonttu erst in der installierten App frei, nicht hier in Safari. Das iPhone trennt beide, eine Freischaltung in Safari gilt nicht für das Symbol.', '<b>Important:</b> Activate Tonttu in the installed app, not here in Safari. The iPhone keeps the two apart, an activation in Safari does not count for the icon.')}</p>
          </div>
          <div data-for="android" hidden>
            <div class="row" id="licInstRow" hidden><button type="button" class="main" id="licInstBtn">${TX('Jetzt installieren', 'Install now')}</button></div>
            <ol class="licSteps">
${TX(`
              <li>Öffne diese Seite in <b>Chrome</b>. Kommst du aus WhatsApp oder Instagram, tippe dort auf ⋮ und „In Chrome öffnen“.</li>
              <li>Tippe oben rechts auf <b>⋮</b> (drei Punkte).</li>
              <li>Wähle <b>„App installieren“</b> oder <b>„Zum Startbildschirm hinzufügen“</b>.</li>
              <li>Bestätige mit <b>„Installieren“</b>.</li>
              <li>Öffne Tonttu über das neue Symbol und gib deinen Code ein. Du kannst ihn auch gleich hier unten eingeben, die App übernimmt ihn.</li>`, `
              <li>Open this page in <b>Chrome</b>. If you come from WhatsApp or Instagram, tap ⋮ there and “Open in Chrome”.</li>
              <li>Tap <b>⋮</b> (three dots) at the top right.</li>
              <li>Choose <b>“Install app”</b> or <b>“Add to Home screen”</b>.</li>
              <li>Confirm with <b>“Install”</b>.</li>
              <li>Open Tonttu from the new icon and enter your code. You can also enter it right here below, the app will take it over.</li>`)}
            </ol>
          </div>
          <p class="licDone" role="status" hidden>${TX('Installiert. Öffne Tonttu jetzt über das neue Symbol.', 'Installed. Now open Tonttu from the new icon.')}</p>
          <div class="row" id="licSkipRow"><button type="button" id="licSkip">${TX('Ohne Installation hier freischalten', 'Activate here without installing')}</button></div>
        </section>
        <section id="licCode">
          <h3 class="sec">${TX('Freischalten', 'Activate')}</h3>
          <div class="licSeg" id="licKind" role="group" aria-label="Version"><button type="button" data-k="t">${TX('14-Tage-Test', '14-day trial')}</button><button type="button" data-k="v">${TX('Vollversion', 'Full version')}</button></div>
          <p id="licIntro"></p>
          <form id="licF" autocomplete="off">
            <label for="licName" class="licLab">${TX('Wie darf ich dich nennen?', 'What should I call you?')}</label>
            <input id="licName" type="text" autocomplete="given-name" autocapitalize="words" maxlength="40" placeholder="${TX('z. B. Christian', 'e.g. Chris')}">
            <label for="licMail" class="licLab" id="licMailLab">${TX('Deine E-Mail-Adresse', 'Your email address')}</label>
            <input id="licMail" type="email" inputmode="email" autocomplete="email" autocapitalize="off" spellcheck="false" maxlength="120" placeholder="${TX('name@beispiel.de', 'name@example.com')}">
            <label for="licIn" class="licLab">${TX('Freischaltcode', 'Activation code')}</label>
            <input id="licIn" type="text" inputmode="text" autocapitalize="characters" autocorrect="off" spellcheck="false" placeholder="XXXX-XXXX-XXXX" maxlength="20" aria-describedby="licErr">
            <p id="licErr" class="err" role="alert"></p>
            <div class="row"><button type="submit" class="main" id="licGo">${TX('Freischalten', 'Activate')}</button>${BUY ? `<a class="licBuy" href="${BUY}" target="_blank" rel="noopener">${TX('Code kaufen', 'Buy a code')}</a>` : ''}</div>
          </form>
          <div class="row"><button type="button" id="licMove">${TX('Ich habe einen Umzugscode', 'I have a move code')}</button></div>
          <p class="hint">${TX(`Neues Handy? Erstelle auf dem alten unter ⚙ › Weiteres › Umzug einen Umzugscode, oder melde dich ${contact}, dann geben wir deinen Code für das neue Gerät frei. Ohne Internet startet Tonttu nach der Freischaltung trotzdem.`, `New phone? Create a move code on the old one under ⚙ › More › Move, or get in touch ${contact} and we will release your code for the new device. Once activated, Tonttu also starts without internet.`)}</p>
        </section>
      </div>`;
      document.body.appendChild(gate);
      const f = gate.querySelector('#licF'), inp = gate.querySelector('#licIn'), code = gate.querySelector('#licCode');
      const setOs = os => { gate.querySelectorAll('[data-os]').forEach(x => x.setAttribute('aria-pressed', x.dataset.os === os));
        gate.querySelectorAll('[data-for]').forEach(x => { x.hidden = x.dataset.for !== os; });
        // iPhone im Browser: Code erst in der installierten App eingeben; Android teilt den Speicher mit Chrome
        const later = !inApp && os === 'ios'; code.hidden = later; gate.querySelector('#licSkipRow').hidden = !later; };
      gate.querySelector('#licKind').addEventListener('click', e => { const x = e.target.closest('[data-k]'); if (x) { kind = x.dataset.k; applyMode(); } });
      gate.querySelector('.licSeg').addEventListener('click', e => { const x = e.target.closest('[data-os]'); if (x) setOs(x.dataset.os); });
      gate.querySelector('#licSkip').onclick = () => { code.hidden = false; gate.querySelector('#licSkipRow').hidden = true; const nm = gate.querySelector('#licName'); (nm.value ? inp : nm).focus(); };
      gate.querySelector('#licInstBtn').onclick = async () => { if (!installEv) return; installEv.prompt(); const r = await installEv.userChoice.catch(() => ({})); if (r.outcome === 'accepted') gate.querySelector('.licDone').hidden = false; installEv = null; gate.querySelector('#licInstRow').hidden = true; };
      showInstall = () => { if (gate && installEv) gate.querySelector('#licInstRow').hidden = false; };
      showInstall();
      setOs(isAndroid ? 'android' : 'ios');
      gate.querySelector('#licMove').onclick = () => { if (window.TonttuMove) TonttuMove.open('claim'); };
      f.addEventListener('input', () => err(''));
      inp.addEventListener('input', () => { const p = inp.selectionStart === inp.value.length; const v = fmt(inp.value).slice(0, 14); if (v !== inp.value) { inp.value = v; if (p) inp.setSelectionRange(v.length, v.length); } });
      f.addEventListener('submit', e => { e.preventDefault(); activate(inp.value, gate.querySelector('#licMail').value, gate.querySelector('#licName').value); });
    }
    [...document.body.children].forEach(el => { if (el !== gate && el.tagName !== 'SCRIPT') el.inert = true; });
    applyMode(); const m = gate.querySelector('#licMail'), nmIn = gate.querySelector('#licName'); if (lastMail && !m.value) m.value = lastMail;
    if (!nmIn.value) nmIn.value = lastName || riderName();
    if (lastCode) { gate.querySelector('#licIn').value = fmt(lastCode); if (testMode()) kind = 't'; applyMode();
      // Schon freigeschaltet, nur etwas nachtragen: gleich zur Eingabe, ohne Installationsschritte
      gate.querySelector('#licInst').hidden = true; gate.querySelector('#licCode').hidden = false; }
    gate.hidden = false; document.documentElement.style.overflow = 'hidden'; err(msg || '');
    if (!gate.querySelector('#licCode').hidden) setTimeout(() => (!nmIn.value ? nmIn : !m.value ? m : gate.querySelector('#licIn')).focus(), 50);
  }
  // E-Mail immer abfragen: sie landet beim Code in der Verwaltung (admin.html), damit klar ist, wer welchen Code hat
  // Auswahl 14-Tage-Test / Vollversion: ändert nur die Texte, welche Art gilt, steckt im Code selbst
  let kind = BUY ? 'v' : 't';
  function applyMode() {
    if (!gate) return; const t = testMode();
    gate.querySelectorAll('[data-k]').forEach(x => x.setAttribute('aria-pressed', x.dataset.k === kind));
    const word = kind === 't' ? TX('Testcode', 'trial code') : TX('Freischaltcode', 'activation code');
    gate.querySelector('#licIntro').textContent = (kind === 't' ? TX('Mit einem Testcode nutzt du Tonttu 14 Tage lang mit allen Funktionen. ', 'With a trial code you can use Tonttu for 14 days with all features. ') : TX('Mit der Vollversion nutzt du Tonttu ohne Ablauf. ', 'With the full version you can use Tonttu with no time limit. '))
      + TX(`Gib deinen Namen, deine E-Mail-Adresse und deinen ${word} ein.${t ? '' : ' Der Code gilt danach für dieses Gerät.'}`, `Enter your name, your email address and your ${word}.${t ? '' : ' The code will then be tied to this device.'}`);
    gate.querySelector('#licIn').previousElementSibling.textContent = kind === 't' ? TX('Testcode', 'Trial code') : TX('Freischaltcode', 'Activation code');
  }
  // Hinweis in den letzten 3 Tagen eines Testcodes, einmal am Tag
  function note() {
    const l = get(); if (!l || !l.exp || isOver(l)) return;
    const d = Math.ceil((l.exp - Date.now()) / 864e5), today = new Date().toDateString();
    if (d > 3 || localStorage.getItem('tonttu-license-note') === today) return;
    try { localStorage.setItem('tonttu-license-note', today); } catch (e) {}
    const b = document.createElement('div'); b.id = 'licNote'; b.setAttribute('role', 'status');
    b.innerHTML = `<span>${TX(`Dein Testzeitraum endet ${d <= 1 ? 'morgen' : `in ${d} Tagen`}.`, `Your trial ends ${d <= 1 ? 'tomorrow' : `in ${d} days`}.`)}</span><button type="button" aria-label="${TX('Schließen', 'Close')}">×</button>`;
    b.querySelector('button').onclick = () => b.remove(); document.body.appendChild(b); setTimeout(() => b.remove(), 12000);
  }
  // Ablauf auch bei laufender App erkennen (App bleibt oft tagelang offen)
  setInterval(() => { if (isOver(get())) decide(); }, 36e5);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && isOver(get())) decide(); });
  function hide() { if (gate) gate.hidden = true; document.documentElement.style.overflow = ''; [...document.body.children].forEach(el => { el.inert = false; }); }
  const err = m => { if (gate) gate.querySelector('#licErr').textContent = m; };

  async function activate(input, mailIn, nameIn) {
    const code = norm(input), email = String(mailIn || '').trim().toLowerCase(), name = cleanName(nameIn), btn = gate.querySelector('#licGo');
    // Umzugscode (8 Zeichen) im Feld für den Freischaltcode: gleich als Umzug übernehmen
    if (code.length === 8 && window.TonttuMove) return TonttuMove.open('claim', code);
    if (!name) { gate.querySelector('#licName').focus(); return err(TX('Bitte sag mir, wie ich dich nennen darf.', 'Please tell me what to call you.')); }
    // Testphase: ohne Server käme die Adresse nirgends an, darum dort ohne E-Mail
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) { gate.querySelector('#licMail').focus(); return err(TX('Bitte gib deine E-Mail-Adresse ein.', 'Please enter your email address.')); }
    if (code.length !== 12) return err(TX('Der Code hat 12 Zeichen, zum Beispiel ABCD-EFGH-JKLM.', 'The code has 12 characters, for example ABCD-EFGH-JKLM.'));
    btn.disabled = true; btn.textContent = TX('Prüfe …', 'Checking …'); err('');
    try {
      const t = testMode() ? testEntry(await testHash(code)) : null;
      if (testMode() && !t && !proxy()) return err(WHY.unknown);
      if (t) { // Testphase: Code aus der Liste; andere Codes (z. B. von der Landingpage) prüft unten der Dienst-Server
        // Testphase: jede Eingabe gibt wieder die volle Laufzeit, auch mit demselben Code
        // Nur E-Mail nachgetragen (gleicher Code, noch nicht abgelaufen): Laufzeit bleibt
        const old = get(), keep = old && norm(old.code) === code && old.exp > Date.now() ? old.exp : 0;
        const exp = t.days ? keep || Date.now() + t.days * 864e5 : 0;
        put({ code: fmt(code), email, name, test: true, at: Date.now(), exp }); hide(); tellName(name); note();
        // E-Mail beim Code im Lizenzspeicher ablegen, wenn der Dienst-Server ihn hat (sonst egal)
        if (proxy()) post('/v1/license/mail', { code, email, name, lang: LANG() }).catch(() => {});
        return;
      }
      const { k, ts, sig } = await sign('activate', code);
      const j = await post('/v1/license/activate', { code, email, name, lang: LANG(), pub: k.pub, ts, sig });
      if (!j.ok) return err(WHY[j.reason] || TX('Die Freischaltung hat nicht geklappt.', 'Activation did not work.'));
      put({ code: fmt(code), email, name, dev: k.dev, at: Date.now(), checked: Date.now(), exp: j.exp || 0 }); hide(); tellName(name); note();
    } catch (e) { err(navigator.onLine ? TX('Der Server antwortet gerade nicht. Bitte versuch es gleich nochmal.', 'The server is not responding right now. Please try again in a moment.') : TX('Keine Internetverbindung. Zum Freischalten brauchst du einmal Internet.', 'No internet connection. You need internet once to activate.')); }
    finally { btn.disabled = false; btn.textContent = TX('Freischalten', 'Activate'); }
  }

  async function recheck(l) {
    try { const { k, ts, sig } = await sign('check', l.code);
      if (k.dev !== l.dev) { put(null); return show(WHY['other-device']); } // Speicher kopiert oder Schlüssel verloren
      const j = await post('/v1/license/check', { code: l.code, ts, sig });
      if (j.ok) put({ ...l, checked: Date.now(), exp: j.exp || 0 });
      else if (j.reason !== 'clock') { lastMail = l.email || ''; lastName = l.name || ''; put(null); show(WHY[j.reason] || WHY.unknown); }
    } catch (e) { /* offline oder Server weg: Freischaltung bleibt */ }
  }

  // Testcode aus der Testphase beim Umstieg auf den Server still an dieses Gerät binden (Codes vorher in admin.html übernehmen)
  async function migrate(l) {
    if (!navigator.onLine) return;
    try { const { k, ts, sig } = await sign('activate', l.code);
      const j = await post('/v1/license/activate', { code: norm(l.code), email: l.email || '', name: l.name || '', pub: k.pub, ts, sig });
      if (j.ok) { put({ code: l.code, email: l.email || '', name: l.name || '', dev: k.dev, at: l.at, checked: Date.now(), exp: j.exp || 0 }); note(); }
      else if (j.reason !== 'clock') { lastMail = l.email || ''; lastName = l.name || ''; put(null); show(WHY[j.reason] || WHY.unknown); }
    } catch (e) { /* Server gerade weg: beim nächsten Start nochmal */ }
  }

  const MAILMSG = TX('Bitte hinterlege einmal deine E-Mail-Adresse. Dein Code ist schon eingetragen, tippe danach auf „Freischalten“.', 'Please add your email address once. Your code is already filled in, then tap “Activate”.');
  const NAMEMSG = TX('Neu: Sag mir, wie ich dich nennen darf. Dann spreche ich dich in den Ansagen mit deinem Namen an. Dein Code ist schon eingetragen, tippe danach auf „Freischalten“.', 'New: tell me what to call you. Then I will use your name in the announcements. Your code is already filled in, then tap “Activate”.');
  // Bisher ohne E-Mail oder Namen freigeschaltet: Einstiegsseite einmal zeigen, Code und E-Mail sind vorbelegt
  const missing = l => !l.email ? MAILMSG : !l.name ? NAMEMSG : '';
  const askAgain = (l, msg) => { lastCode = l.code; lastMail = l.email || ''; return show(msg); };
  async function decide() {
    const l = get();
    if (srv()) {
      if (!l) return show();
      if (isOver(l)) { lastMail = l.email || ''; lastName = l.name || ''; put(null); return show(WHY.expired); }
      if (missing(l)) return askAgain(l, missing(l)); // bisher ohne E-Mail oder Namen freigeschaltet: einmal nachtragen
      hide();
      if (l.test) return migrate(l);
      // Testcodes täglich abgleichen, sonst alle 3 Tage
      if (navigator.onLine && Date.now() - (l.checked || 0) > (l.exp ? 864e5 : RECHECK)) recheck(l);
      note();
      return;
    }
    if (TEST.length) { // Testphase: gültig, solange der Code in der Liste steht (eine Server-Freischaltung bleibt gültig)
      if (l && isOver(l)) { lastCode = l.code; lastMail = l.email || ''; lastName = l.name || ''; put(null); return show(TX('Dein Testzeitraum ist abgelaufen. Gib deinen Testcode noch einmal ein, dann geht es 14 Tage weiter.', 'Your trial has ended. Enter your trial code once more to continue for another 14 days.')); }
      const t = l && l.test ? testEntry(await testHash(l.code)) : null;
      // Code ist inzwischen ein 14-Tage-Testcode: einmal neu eingeben, dann läuft die Zeit
      if (t && t.days && !l.exp) { lastCode = l.code; lastMail = l.email || ''; lastName = l.name || ''; put(null); return show(TX('Neu: Tonttu gibt es jetzt als 14-Tage-Test und als Vollversion. Gib deinen Code bitte noch einmal ein.', 'New: Tonttu now comes as a 14-day trial and as a full version. Please enter your code once more.')); }
      if (l && (!l.test || t) && missing(l)) return askAgain(l, missing(l));
      if (l && (!l.test || t)) { hide(); return note(); }
      if (l) put(null);
      return show(l && l.test ? TX('Dieser Testcode gilt nicht mehr.', 'This trial code is no longer valid.') : '');
    }
    hide();
  }

  async function start() {
    await decide();
    if (!proxy() || !navigator.onLine) return;
    let on;
    try { const r = await fetch(proxy() + '/v1/ping'); if (!r.ok) return; on = !!(await r.json()).license; } catch (e) { return; }
    const was = srv();
    try { localStorage.setItem(REQ, on ? '1' : '0'); } catch (e) {}
    if (on !== was) await decide();
  }
  window.TonttuLicense = { get state() { return { license: get(), required: localStorage.getItem(REQ) === '1' }; }, deviceKey, start };
  if (window.crypto && crypto.subtle && window.indexedDB) start();
})();
