# Dienst-Server für Tonttu Cycling

Ein kleiner Cloudflare Worker. Er hält die API-Schlüssel vom Handy fern und liefert der App
Orte entlang der Strecke und die Ortssuche über **Geoapify**, später auch das Wetter über **Apple WeatherKit**.
Ohne WeatherKit-Schlüssel bleibt das Wetter in der App bei Open-Meteo.

Im Repo stehen keine Schlüssel. Sie liegen nur als Secrets im Worker.

## Kosten

- Cloudflare Workers, Gratis-Tarif: 100.000 Anfragen am Tag.
- Geoapify, Gratis-Tarif: 3.000 Credits am Tag, kommerziell erlaubt, mit Hinweis „Powered by Geoapify“.
  Eine Ortssuche kostet 1 Credit, ein Abruf von Orten 1 Credit je angefangene 20 Orte.
- Apple WeatherKit: 500.000 Abrufe im Monat im Apple Developer Program (99 €/Jahr) enthalten.

## Einrichten (einmalig, im Browser)

1. **Geoapify:** Konto auf https://myprojects.geoapify.com anlegen, ein Projekt erstellen, den API-Schlüssel kopieren.
2. **Cloudflare:** Konto auf https://dash.cloudflare.com anlegen.
   Workers & Pages › Erstellen › Worker erstellen, Name `tonttu-proxy`, bereitstellen.
   Danach „Code bearbeiten“, den Inhalt von `worker.js` einfügen, bereitstellen.
3. Im Worker unter Einstellungen › Variablen und Geheimnisse:
   - Geheimnis `GEOAPIFY_KEY` = Schlüssel aus Schritt 1
   - Text `ALLOWED_ORIGINS` = `https://christianmuck78.github.io,capacitor://localhost,https://localhost`
4. Die Adresse des Workers (`https://tonttu-proxy.<name>.workers.dev`) in der App unter
   ⚙ › Dienste eintragen und „Übernehmen und prüfen“ tippen. Für alle Nutzer fest einstellen: in `js/config.js`.

Mit der Kommandozeile geht es auch: `npx wrangler deploy` und `npx wrangler secret put GEOAPIFY_KEY` in diesem Ordner.

## WeatherKit später einschalten

Im Apple Developer Account unter Certificates, Identifiers & Profiles:
1. Identifiers › Services IDs: neue Service-ID anlegen (z. B. `de.tonttu.weather`), WeatherKit aktivieren.
2. Keys: neuen Schlüssel mit WeatherKit anlegen, die `.p8`-Datei laden und die Key-ID notieren.
3. Die Team-ID steht oben rechts unter Membership.
4. Im Worker vier Geheimnisse setzen: `WK_TEAM_ID`, `WK_SERVICE_ID`, `WK_KEY_ID`, `WK_PRIVATE_KEY` (Inhalt der `.p8`-Datei).

Danach meldet `/v1/ping` `"weather": true`, und die App holt Wind und Temperatur über Apple.
Die App zeigt dann unter der Windantwort den Hinweis „ Weather“ mit Link zu den Datenquellen, wie Apple es verlangt.

## Wege

| Weg | Zweck |
|---|---|
| `GET /v1/ping` | Was eingerichtet ist: `{ ok, weather, places }` |
| `GET /v1/wind?lat=…&lon=…&start=…&end=…` | Stündlicher Wind je Punkt, Antwort wie Open-Meteo |
| `GET /v1/temp?latitude=…&longitude=…` | Aktuelle Temperatur, Antwort wie Open-Meteo |
| `POST /v1/places` mit `{ boxes: [[S, W, N, O], …] }` | Verpflegungsorte, Antwort wie Overpass |
| `GET /v1/geocode?q=…&bbox=W,S,O,N` | Ortssuche für Schlafstopps |

Test: `node --test proxy/worker.test.mjs`
