// Vorlese-Stimme: wählt die natürlichste deutsche Stimme des Geräts (oder die eingestellte), mit Tempo
const VOICE = (() => {
  const ok = typeof speechSynthesis !== 'undefined';
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  let list = [];
  const load = () => { try { list = ok ? speechSynthesis.getVoices().filter(v => /^de([-_]|$)/i.test(v.lang)) : []; } catch (e) { list = []; } return list; };
  // Höher = natürlicher. Premium/Erweitert (Apple), Natural/Neural (Microsoft), Google klingen flüssig; Spaß- und Kompaktstimmen abgehackt.
  const score = v => {
    const n = (v.name + ' ' + v.voiceURI).toLowerCase(); let s = 0;
    if (/premium/.test(n)) s += 60; else if (/enhanced|erweitert|verbessert/.test(n)) s += 50;
    if (/natural|neural/.test(n)) s += 45;
    if (/google/.test(n)) s += 30;
    if (/compact|kompakt|eloquence|espeak|\b(eddy|flo|grandma|grandpa|oma|opa|reed|rocko|sandy|shelley|albert|bahh|bells|boing|bubbles|cellos|jester|organ|trinoids|whisper|wobble|zarvox|bad news|good news)\b/.test(n)) s -= 60;
    if (/de[-_]de/i.test(v.lang)) s += 5;
    if (v.localService) s += 10; // geht auch ohne Netz
    return s;
  };
  const sorted = () => load().slice().sort((a, b) => score(b) - score(a));
  const best = localOnly => sorted().filter(v => !localOnly || v.localService)[0] || null;
  const pick = uri => (uri && load().find(v => v.voiceURI === uri)) || best();
  function speak(text, o = {}) {
    if (!ok || !text) return;
    try {
      speechSynthesis.cancel();
      const go = (v, retry) => {
        const u = new SpeechSynthesisUtterance(text);
        u.lang = v ? v.lang : 'de-DE'; if (v) u.voice = v;
        u.rate = o.rate || 1; u.pitch = 1;
        // Online-Stimme ohne Netz: mit der besten Stimme auf dem Gerät nochmal
        u.onerror = e => { if (retry && v && !v.localService && !/interrupted|canceled/.test(e.error || '')) { const l = best(true); if (l) go(l, false); } };
        speechSynthesis.speak(u);
      };
      go(pick(o.voice), true);
    } catch (e) {}
  }
  function fill(sel, cur) {
    const b = best(), vs = sorted();
    sel.innerHTML = `<option value="">Automatisch${b ? ` (${esc(b.name)})` : ''}</option>` +
      vs.map(v => `<option value="${esc(v.voiceURI)}"${v.voiceURI === cur ? ' selected' : ''}>${esc(v.name)}${v.localService ? '' : ' · braucht Netz'}</option>`).join('');
    if (cur && !vs.some(v => v.voiceURI === cur)) sel.value = '';
  }
  const onChange = fn => { if (!ok) return; try { speechSynthesis.addEventListener('voiceschanged', fn); } catch (e) { speechSynthesis.onvoiceschanged = fn; } };
  return { speak, fill, onChange, best, ok };
})();
if (typeof window !== 'undefined') window.VOICE = VOICE;
