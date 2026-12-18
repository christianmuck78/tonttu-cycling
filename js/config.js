// Adresse des eigenen Dienst-Servers (Cloudflare Worker aus dem Ordner proxy/), z. B. 'https://tonttu-proxy.name.workers.dev'.
// Leer lassen = freie Dienste wie bisher. Die Adresse ist kein Geheimnis; die Schlüssel liegen nur im Worker.
const TONTTU_PROXY = '';
// Freischaltcodes: Diese Adresse fragt die Einstiegsseite immer, auch wenn oben (noch) kein Dienst-Server eingetragen ist.
// Ohne sie würde ein neues Gerät nie erfahren, dass die Gerätebindung an ist, und bliebe in der Testphase ohne Bindung.
const TONTTU_LICENSE_SERVER = 'https://tonttu-proxy.christianmuck.workers.dev';
// Endgültige Adresse der App. Läuft die App woanders (z. B. noch auf github.io), zeigt js/moved.js einen Umzugshinweis.
const TONTTU_HOME = 'https://tonttu.cc';
