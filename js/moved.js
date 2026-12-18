// Umzugshinweis: Läuft die App noch unter der alten Adresse (github.io), zeigt sie einen Hinweis auf die neue (TONTTU_HOME).
// Erst wenn die neue Adresse wirklich antwortet, damit niemand ins Leere geschickt wird. Strecken und Freischaltung
// hängen im Browser an der Adresse, darum der Hinweis zum Exportieren.
(() => {
  'use strict';
  const home = typeof TONTTU_HOME === 'string' ? TONTTU_HOME.replace(/\/+$/, '') : '';
  if (!home || location.origin === home || !/\.github\.io$/.test(location.hostname)) return;
  const today = new Date().toDateString();
  if (sessionStorage.getItem('tonttu-moved') === today) return;
  fetch(home + '/manifest.webmanifest', { mode: 'no-cors', cache: 'no-store' }).then(() => {
    const b = document.createElement('div'); b.id = 'licNote'; b.setAttribute('role', 'status'); b.style.flexWrap = 'wrap';
    b.innerHTML = `<span>Tonttu ist umgezogen auf <a href="${home}/" style="color:inherit">${home.replace(/^https:\/\//, '')}</a>. Exportiere vorher deine Strecken (⚙ › Strecken), öffne die neue Adresse, installiere sie neu und gib deinen Code nochmal ein.</span><button type="button" aria-label="Schließen">×</button>`;
    b.querySelector('button').onclick = () => { b.remove(); try { sessionStorage.setItem('tonttu-moved', today); } catch (e) {} };
    document.body.appendChild(b);
  }).catch(() => {});
})();
