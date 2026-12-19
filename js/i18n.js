// Tonttu Cycling – Sprache (Deutsch/Englisch)
// Ohne eigene Wahl gilt die Sprache des Handys: Deutsch, wenn das Handy auf Deutsch steht, sonst Englisch.
// Umschalten in ⚙ Einstellungen › Allgemein › Sprache (lädt die App neu).
// Texte stehen direkt im Code als TX('Deutsch', 'English'); statische Texte in index.html über data-en (Text),
// data-en-html (Text mit Auszeichnung) und data-en-placeholder / data-en-aria-label / data-en-title.
(() => {
  'use strict';
  const KEY = 'tonttu-lang';
  const device = () => { try { const l = (navigator.languages && navigator.languages[0]) || navigator.language || ''; return /^de\b/i.test(l) ? 'de' : 'en'; } catch (e) { return 'de'; } };
  const saved = () => { try { const v = localStorage.getItem(KEY); return v === 'de' || v === 'en' ? v : ''; } catch (e) { return ''; } };
  const lang = saved() || device();
  const en = lang === 'en';
  const TX = (de, eng) => (en && eng != null ? eng : de);
  const I18N = {
    lang, en, device, saved,
    LOC: en ? 'en-GB' : 'de-DE', // Datum, Uhrzeit, Zahlen
    TX,
    // Sprache wählen ('' = wie Handy) und neu laden
    set(l) { try { l ? localStorage.setItem(KEY, l) : localStorage.removeItem(KEY); } catch (e) {} if ((l || device()) !== lang) location.reload(); },
    // Statische Texte in einem Bereich übersetzen
    apply(root) {
      if (!en || !root) return;
      root.querySelectorAll('[data-en]').forEach(el => {
        const t = el.dataset.en;
        // Nur den eigenen Text ersetzen, Kinder wie <input> bleiben (z. B. <label><input> Text</label>)
        const nodes = [...el.childNodes].filter(n => n.nodeType === 3 && n.nodeValue.trim());
        if (!el.children.length || !nodes.length) el.textContent = t;
        else { const n = nodes[nodes.length - 1], lead = /^\s/.test(n.nodeValue) ? ' ' : '', tail = /\s$/.test(n.nodeValue) ? ' ' : ''; n.nodeValue = lead + t + tail; }
      });
      root.querySelectorAll('[data-en-html]').forEach(el => { el.innerHTML = el.dataset.enHtml; });
      for (const a of ['placeholder', 'aria-label', 'title']) {
        const k = 'en' + a.replace(/(^|-)([a-z])/g, (m, d, c) => c.toUpperCase());
        root.querySelectorAll(`[data-en-${a}]`).forEach(el => el.setAttribute(a, el.dataset[k]));
      }
    }
  };
  window.I18N = I18N; window.TX = TX;
  document.documentElement.lang = lang;
  // Steht am Ende von <body> vor den anderen Skripten: die Seite ist schon da, also gleich übersetzen
  if (document.body) I18N.apply(document.body); else document.addEventListener('DOMContentLoaded', () => I18N.apply(document.body));
})();
