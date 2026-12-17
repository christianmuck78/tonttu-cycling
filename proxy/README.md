# Dienst-Server für Tonttu Cycling

Ein kleiner Cloudflare Worker. Er hält die API-Schlüssel aus dem Repo und vom Handy fern und liefert der App:
- Orte entlang der Strecke und die Ortssuche über **Geoapify** (Daten aus OpenStreetMap),
- den Schlüssel für die **Google-Karte** und **Öffnungszeiten von Google**, wenn man einen Ort auf der Karte antippt,
- später das Wetter über **Apple WeatherKit**.

Jeder Teil schaltet sich nur ein, wenn sein Schlüssel hinterlegt ist. Ohne Schlüssel nutzt die App den bisherigen Dienst
(Overpass, Nominatim, Esri-Karte, Open-Meteo).

Im Repo stehen keine Schlüssel. Sie liegen nur als Secrets im Worker.

## Kosten

- Cloudflare Workers, Gratis-Tarif: 100.000 Anfragen am Tag.
- Geoapify, Gratis-Tarif: 3.000 Credits am Tag, kommerziell erlaubt, mit Hinweis „Powered by Geoapify“.
  Eine Ortssuche kostet 1 Credit, ein Abruf von Orten 1 Credit je angefangene 20 Orte.
- Google Maps Platform: Karte im Web 10.000 Aufrufe im Monat frei (in einer nativen Store-App unbegrenzt frei).
  Öffnungszeiten: Die Suche nach der Ort-ID ist kostenlos, die Details mit Öffnungszeiten sind 1.000-mal im Monat frei, danach 20 $ je 1.000.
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

## Google-Karte und Öffnungszeiten einschalten

1. https://console.cloud.google.com: neues Projekt anlegen (z. B. „Tonttu“). Google verlangt ein Abrechnungskonto mit Kreditkarte,
   auch wenn alles im Gratis-Kontingent bleibt.
2. Unter „APIs und Dienste › Bibliothek“ zwei APIs aktivieren: **Maps JavaScript API** und **Places API (New)**.
3. Unter „APIs und Dienste › Anmeldedaten“ zwei API-Schlüssel anlegen:
   - **Karten-Schlüssel:** Anwendungsbeschränkung „Websites“ mit `https://christianmuck78.github.io/*`,
     API-Beschränkung nur „Maps JavaScript API“. Im Worker als Geheimnis `GOOGLE_MAPS_BROWSER_KEY`.
     Dieser Schlüssel landet zwangsläufig im Browser; die Beschränkung auf die Adresse schützt ihn.
   - **Orte-Schlüssel:** keine Anwendungsbeschränkung, API-Beschränkung nur „Places API (New)“.
     Im Worker als Geheimnis `GOOGLE_PLACES_KEY`. Er verlässt den Worker nie.
4. Damit es sicher kostenlos bleibt: unter „APIs und Dienste › Places API (New) › Kontingente“ die Place-Details-Anfragen
   pro Tag auf 30 begrenzen, und unter „Abrechnung › Budgets und Benachrichtigungen“ ein Budget von 1 € mit E-Mail anlegen.
5. In der App unter ⚙ › Dienste „Übernehmen und prüfen“ tippen. Die Karte unter „Verpflegung“ ist dann von Google;
   oben rechts lässt sich auf Esri umschalten, das auch offline geht. Öffnungszeiten von Google gibt es nur auf der Google-Karte,
   weil Google seine Ortsdaten nur dort erlaubt.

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
| `GET /v1/hours?q=Name&lat=…&lon=…` | Öffnungszeiten von Google für einen Ort (±200 m), nichts wird gespeichert |

Test: `node --test proxy/worker.test.mjs`
