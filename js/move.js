// Tonttu Cycling – Umzug mit Umzugscode
//
// Auf eine neue Adresse (github.io -> app.tonttu.cc) oder ein neues Gerät: Das alte Gerät legt Einstellungen,
// Strecken und die Freischaltung beim Dienst-Server unter einem kurzen Code ab (7 Tage, einmal einlösbar).
// Das neue Gerät holt sie mit dem Code ab. Ein an das alte Gerät gebundener Code zieht dabei mit um.
// Der Geräteschlüssel selbst verlässt das Gerät nie; das neue Gerät hat seinen eigenen.
(() => {
  'use strict';
  const TX = window.TX || (d => d);
  const NEW_URL = 'https://app.tonttu.cc/';
  const OLD = /\.github\.io$/i.test(location.hostname); // alte Adresse: Hinweis auf den Umzug
  const LIC = 'tonttu-license', SKIP = ['tonttu-license-note', 'tonttu-license-req', 'tonttu-move-later'];
  const proxy = () => { let p = ''; try { p = JSON.parse(localStorage.getItem('ucbuddy-settings-v1') || '{}').proxy || ''; } catch (e) {}
    return String(p || (typeof TONTTU_PROXY === 'string' && TONTTU_PROXY) || (typeof TONTTU_LICENSE_SERVER === 'string' ? TONTTU_LICENSE_SERVER : '')).trim().replace(/\/+$/, ''); };
  const norm = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const fmt = s => norm(s).replace(/(.{4})(?=.)/g, '$1-');
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const isAndroid = /Android/i.test(navigator.userAgent);

  // ---------- Daten ----------
  function routesDb() {
    return new Promise((ok, bad) => { const r = indexedDB.open('ucbuddy', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('routes', { keyPath: 'id' });
      r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error); });
  }
  async function routes(mode, f) {
    const d = await routesDb();
    return new Promise((ok, bad) => { const t = d.transaction('routes', mode), q = f(t.objectStore('routes')); t.oncomplete = () => { d.close(); ok(q && q.result); }; t.onerror = () => { d.close(); bad(t.error); }; });
  }
  const keys = () => { const out = []; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (/^(ucbuddy|tonttu)-/.test(k) && !SKIP.includes(k)) out.push(k); } return out; };
  async function pack() {
    const ls = {}; keys().forEach(k => { ls[k] = localStorage.getItem(k); });
    const list = await routes('readonly', s => s.getAll()).catch(() => []);
    return JSON.stringify({ v: 1, from: location.origin, at: Date.now(), ls, routes: list || [] });
  }
  const licNow = () => { try { return JSON.parse(localStorage.getItem(LIC) || 'null'); } catch (e) { return null; } };
  const hasData = async () => !!licNow() || (await routes('readonly', s => s.count()).catch(() => 0)) > 0;

  async function post(path, body, ms = 60000) {
    const ac = new AbortController(), to = setTimeout(() => ac.abort(), ms);
    try { const r = await fetch(proxy() + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal });
      const j = await r.json().catch(() => ({})); if (!r.ok && !('ok' in j)) throw new Error(j.error || 'HTTP ' + r.status); return j; }
    finally { clearTimeout(to); }
  }
  const L = () => window.TonttuLicense;
  async function signed(kind, code) { // Unterschrift mit dem Geräteschlüssel aus js/license.js
    const k = await L().deviceKey(), ts = Date.now();
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k.priv, new TextEncoder().encode(`tonttu:${kind}:${norm(code)}:${ts}`));
    return { k, ts, sig: btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') };
  }
  const WHY = {
    data: TX('Es gibt nichts zum Mitnehmen.', 'There is nothing to take along.'),
    limit: TX('Gerade wurden zu viele Umzugscodes angefragt. Bitte versuch es in einer Stunde nochmal.', 'Too many move codes were requested just now. Please try again in an hour.'),
    clock: TX('Die Uhrzeit auf deinem Gerät weicht stark ab. Stell sie bitte auf automatisch und versuch es nochmal.', 'The time on your device is far off. Please set it to automatic and try again.'),
    'other-device': TX('Deine Freischaltung gehört nicht zu diesem Gerät. Bitte melde dich bei hello@tonttu.cc.', 'Your activation does not belong to this device. Please contact hello@tonttu.cc.'),
    unknown: TX('Diesen Umzugscode gibt es nicht oder er wurde schon benutzt. Er gilt 7 Tage und nur einmal. Gerade erst erstellt? Dann versuch es in einer Minute nochmal.', 'This move code does not exist or has already been used. It is valid for 7 days and only once. Just created it? Then try again in a minute.'),
    signature: TX('Das hat nicht geklappt. Bitte versuch es nochmal.', 'That did not work. Please try again.'),
  };
  const netErr = () => navigator.onLine ? TX('Der Server antwortet gerade nicht. Bitte versuch es gleich nochmal.', 'The server is not responding right now. Please try again in a moment.') : TX('Keine Internetverbindung. Für den Umzug brauchst du einmal Internet.', 'No internet connection. You need internet once for the move.');

  // Altes Gerät: Umzugscode erstellen
  async function start() {
    if (!proxy()) throw new Error(TX('Für den Umzug braucht die App ihren Dienst-Server.', 'The app needs its service server for the move.'));
    const data = await pack(), l = licNow();
    const body = { data };
    if (l && l.dev && l.code) Object.assign(body, { code: l.code }, await signed('move', l.code).then(({ ts, sig }) => ({ ts, sig })));
    const j = await post('/v1/license/move/start', body);
    if (!j.ok) throw new Error(WHY[j.reason] || WHY.signature);
    return j.move;
  }
  // Neues Gerät: mit dem Umzugscode abholen und übernehmen
  async function claim(move) {
    if (!proxy()) throw new Error(TX('Für den Umzug braucht die App ihren Dienst-Server.', 'The app needs its service server for the move.'));
    const { k, ts, sig } = await signed('moveclaim', move);
    const j = await post('/v1/license/move/claim', { move: norm(move), pub: k.pub, ts, sig });
    if (!j.ok) throw new Error(WHY[j.reason] || WHY.signature);
    const box = JSON.parse(j.data);
    const ls = box.ls || {};
    // Freischaltung: gebundene nur mit der neuen Bindung vom Server, Testcodes ohne Bindung so wie sie waren
    let lic = null; try { lic = JSON.parse(ls[LIC] || 'null'); } catch (e) {}
    if (j.license) lic = { ...(lic || {}), code: j.license.code, dev: j.license.dev, exp: j.license.exp || 0, checked: Date.now() };
    else if (lic && lic.dev) lic = null;
    keys().forEach(x => localStorage.removeItem(x));
    Object.entries(ls).forEach(([x, v]) => { if (x !== LIC && /^(ucbuddy|tonttu)-/.test(x) && !SKIP.includes(x)) try { localStorage.setItem(x, v); } catch (e) {} });
    if (lic) localStorage.setItem(LIC, JSON.stringify(lic));
    const list = Array.isArray(box.routes) ? box.routes : [];
    await routes('readwrite', s => { s.clear(); list.forEach(r => s.put(r)); });
    return { routes: list.length, license: !!lic };
  }

  // ---------- Oberfläche ----------
  let dlg = null;
  function open(mode, pre) {
    close();
    dlg = document.createElement('div'); dlg.id = 'mv'; dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true'); dlg.setAttribute('aria-labelledby', 'mvT');
    dlg.innerHTML = `<div class="wrap"><div class="mvHead"><button type="button" id="mvX" aria-label="${TX('Schließen', 'Close')}">×</button></div>${mode === 'claim' ? claimHtml() : startHtml()}</div>`;
    document.body.appendChild(dlg); document.documentElement.style.overflow = 'hidden';
    dlg.querySelector('#mvX').onclick = close;
    dlg.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
    (mode === 'claim' ? wireClaim : wireStart)();
    if (mode === 'claim' && pre) { const i = dlg.querySelector('#mvIn'); i.value = fmt(pre).slice(0, 9); dlg.querySelector('#mvF').requestSubmit(); return; }
    setTimeout(() => { const f = dlg && dlg.querySelector('input, .main'); if (f) f.focus(); }, 50);
  }
  function close() { if (dlg) { dlg.remove(); dlg = null; if (!document.getElementById('lic') || document.getElementById('lic').hidden) document.documentElement.style.overflow = ''; } }

  function startHtml() {
    return `<h2 id="mvT">${OLD ? TX('Tonttu ist umgezogen', 'Tonttu has moved') : TX('Auf ein anderes Gerät mitnehmen', 'Take to another device')}</h2>
      <p>${OLD ? TX('Tonttu wohnt jetzt unter <b>app.tonttu.cc</b>. Mit einem Umzugscode nimmst du deine Freischaltung, Einstellungen und Strecken in einem Schritt mit.', 'Tonttu now lives at <b>app.tonttu.cc</b>. With a move code you take your activation, settings and routes along in one step.')
        : TX('Mit einem Umzugscode nimmst du deine Freischaltung, Einstellungen und Strecken auf ein anderes Gerät mit. Hier ist Tonttu danach nicht mehr freigeschaltet.', 'With a move code you take your activation, settings and routes to another device. Tonttu will then no longer be activated here.')}</p>
      <div class="row"><button type="button" class="main" id="mvGo">${TX('Umzugscode erstellen', 'Create move code')}</button></div>
      <p id="mvErr" class="err" role="alert"></p>
      <section id="mvOut" hidden>
        <p class="mvCode" id="mvCode" aria-live="polite"></p>
        <p class="hint">${TX('Gilt 7 Tage und nur einmal. Schreib ihn dir auf oder mach ein Bildschirmfoto.', 'Valid for 7 days and only once. Write it down or take a screenshot.')}</p>
        <div class="row"><button type="button" id="mvCopy">${TX('Code kopieren', 'Copy code')}</button></div>
        <h3 class="sec">${TX('So geht es weiter', 'What to do next')}</h3>
        <ol class="licSteps">${OLD ? `
          <li>${TX(`Öffne <a href="${NEW_URL}" target="_blank" rel="noopener">app.tonttu.cc</a> in ${isAndroid ? '<b>Chrome</b>' : '<b>Safari</b>'}.`, `Open <a href="${NEW_URL}" target="_blank" rel="noopener">app.tonttu.cc</a> in ${isAndroid ? '<b>Chrome</b>' : '<b>Safari</b>'}.`)}</li>
          <li>${isAndroid ? TX('Tippe auf ⋮ und „App installieren“.', 'Tap ⋮ and “Install app”.') : TX('Tippe auf das Teilen-Symbol und „Zum Home-Bildschirm“.', 'Tap the Share icon and “Add to Home Screen”.')}</li>
          <li>${TX('Öffne Tonttu über das neue Symbol, tippe auf „Ich habe einen Umzugscode“ und gib den Code ein.', 'Open Tonttu from the new icon, tap “I have a move code” and enter the code.')}</li>
          <li>${TX('Klappt alles, kannst du das alte Tonttu-Symbol löschen.', 'Once everything works, you can delete the old Tonttu icon.')}</li>` : `
          <li>${TX('Öffne Tonttu auf dem neuen Gerät.', 'Open Tonttu on the new device.')}</li>
          <li>${TX('Tippe auf „Ich habe einen Umzugscode“ oder unter ⚙ › Weiteres › Umzug auf „Umzugscode eingeben“.', 'Tap “I have a move code”, or under ⚙ › More › Move tap “Enter move code”.')}</li>`}
        </ol>
      </section>`;
  }
  function wireStart() {
    const go = dlg.querySelector('#mvGo'), errEl = dlg.querySelector('#mvErr');
    go.onclick = async () => {
      go.disabled = true; go.textContent = TX('Packe ein …', 'Packing …'); errEl.textContent = '';
      try { const m = await start(); dlg.querySelector('#mvCode').textContent = fmt(m); dlg.querySelector('#mvOut').hidden = false; go.closest('.row').hidden = true;
        dlg.querySelector('#mvCopy').onclick = () => { const t = OLD ? `${fmt(m)} – ${NEW_URL}` : fmt(m); (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => { dlg.querySelector('#mvCopy').textContent = TX('Kopiert', 'Copied'); }).catch(() => {}); };
      } catch (e) { errEl.textContent = e && e.name !== 'AbortError' && e.message && !/fetch|network|HTTP/i.test(e.message) ? e.message : netErr(); go.disabled = false; go.textContent = TX('Umzugscode erstellen', 'Create move code'); }
    };
  }
  function claimHtml() {
    return `<h2 id="mvT">${TX('Umzugscode eingeben', 'Enter move code')}</h2>
      <p>${TX('Den Umzugscode zeigt dir dein altes Tonttu unter „Umzugscode erstellen“. Danach sind Freischaltung, Einstellungen und Strecken hier.', 'Your old Tonttu shows the move code under “Create move code”. After that your activation, settings and routes are here.')}</p>
      <form id="mvF" autocomplete="off">
        <label for="mvIn" class="licLab">${TX('Umzugscode', 'Move code')}</label>
        <input id="mvIn" type="text" autocapitalize="characters" autocorrect="off" spellcheck="false" placeholder="XXXX-XXXX" maxlength="12" aria-describedby="mvErr">
        <p id="mvErr" class="err" role="alert"></p>
        <div class="row"><button type="submit" class="main" id="mvGo">${TX('Übernehmen', 'Take over')}</button></div>
      </form>`;
  }
  function wireClaim() {
    const f = dlg.querySelector('#mvF'), inp = dlg.querySelector('#mvIn'), go = dlg.querySelector('#mvGo'), errEl = dlg.querySelector('#mvErr');
    inp.addEventListener('input', () => { errEl.textContent = ''; const v = fmt(inp.value).slice(0, 9); if (v !== inp.value) inp.value = v; });
    f.addEventListener('submit', async e => {
      e.preventDefault();
      if (norm(inp.value).length !== 8) { errEl.textContent = TX('Der Umzugscode hat 8 Zeichen, zum Beispiel ABCD-EFGH.', 'The move code has 8 characters, for example ABCD-EFGH.'); return; }
      if (await hasData() && !confirm(TX('Auf diesem Gerät gibt es schon Strecken oder eine Freischaltung. Sie werden durch die mitgebrachten ersetzt. Weiter?', 'This device already has routes or an activation. They will be replaced by the ones you bring along. Continue?'))) return;
      go.disabled = true; go.textContent = TX('Übernehme …', 'Taking over …'); errEl.textContent = '';
      try { await claim(inp.value); go.textContent = TX('Fertig, Tonttu startet neu …', 'Done, Tonttu is restarting …'); setTimeout(() => location.reload(), 800); }
      catch (e2) { errEl.textContent = e2 && e2.name !== 'AbortError' && e2.message && !/fetch|network|HTTP/i.test(e2.message) ? e2.message : netErr(); go.disabled = false; go.textContent = TX('Übernehmen', 'Take over'); }
    });
  }

  // Hinweisleiste auf der alten Adresse
  function banner() {
    if (!OLD || document.getElementById('mvBar') || localStorage.getItem('tonttu-move-later') === new Date().toDateString()) return;
    const b = document.createElement('div'); b.id = 'mvBar'; b.setAttribute('role', 'status');
    b.innerHTML = `<span>${TX('Tonttu ist umgezogen nach app.tonttu.cc', 'Tonttu has moved to app.tonttu.cc')}</span><button type="button" class="main" id="mvBarGo">${TX('Umziehen', 'Move')}</button><button type="button" id="mvBarX" aria-label="${TX('Heute nicht mehr zeigen', 'Hide for today')}">×</button>`;
    document.body.appendChild(b);
    b.querySelector('#mvBarGo').onclick = () => open('start');
    b.querySelector('#mvBarX').onclick = () => { try { localStorage.setItem('tonttu-move-later', new Date().toDateString()); } catch (e) {} b.remove(); };
  }

  // Einstellungen › Weiteres › Umzug
  const sGo = document.getElementById('moveStart'), sIn = document.getElementById('moveClaim');
  if (sGo) sGo.onclick = () => open('start');
  if (sIn) sIn.onclick = () => open('claim');

  window.TonttuMove = { old: OLD, url: NEW_URL, open, pack, start, claim };

  // Alte Adresse im Browser ohne Freischaltung und ohne Strecken: gleich zur neuen Adresse
  if (OLD) hasData().then(has => { if (!has && !standalone()) location.replace(NEW_URL + location.search + location.hash); else banner(); }).catch(banner);
})();
