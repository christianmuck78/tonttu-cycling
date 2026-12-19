# Dienst-Server für Tonttu Cycling

Ein kleiner Cloudflare Worker. Er hält die API-Schlüssel aus dem Repo und vom Handy fern und liefert der App:
- Orte entlang der Strecke und die Ortssuche über **Geoapify** (Daten aus OpenStreetMap),
- die **eigene Grundkarte** (Protomaps-Vektorkarte aus OpenStreetMap für Europa) statt Esri, aus demselben R2-Bucket,
- die **eigenen Orte-Kacheln** (Verpflegungsorte in Europa, vorab aus OpenStreetMap gebaut) aus einem R2-Bucket,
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
   - Text `ALLOWED_ORIGINS` = `https://app.tonttu.cc,https://christianmuck78.github.io,capacitor://localhost,https://localhost`
4. Die Adresse des Workers (`https://tonttu-proxy.<name>.workers.dev`) in der App unter
   ⚙ › Dienste eintragen und „Übernehmen und prüfen“ tippen. Für alle Nutzer fest einstellen: in `js/config.js`.

Mit der Kommandozeile geht es auch: `npx wrangler deploy` und `npx wrangler secret put GEOAPIFY_KEY` in diesem Ordner.

## Automatisch bereitstellen (statt Code einfügen)

`.github/workflows/worker-deploy.yml` lädt `worker.js` bei jeder Änderung auf `main` selbst in den Worker `tonttu-proxy`
(auch von Hand: Actions › „Worker bereitstellen“ › Run workflow). Vorher laufen die Tests; schlagen sie fehl, wird nichts hochgeladen.
Ersetzt wird nur der Code. Variablen, Geheimnisse und Bindungen (R2, KV) aus dem Dashboard bleiben, wie sie sind.

Einmalig einrichten:
1. Cloudflare: Profil › API-Tokens › Token erstellen › Vorlage „Edit Cloudflare Workers“, bei Kontoressourcen das eigene Konto,
   bei Zonenressourcen „Alle Zonen“, Token erstellen und kopieren (wird nur einmal angezeigt).
2. Account-ID: Workers & Pages › rechts „Account ID“ (oder Kontostartseite › ⋯ neben dem Kontonamen › Konto-ID kopieren).
3. GitHub: Repo › Settings › Secrets and variables › Actions › New repository secret:
   `CLOUDFLARE_API_TOKEN` = Token, `CLOUDFLARE_ACCOUNT_ID` = Account-ID.

## Wetter: MET Norway (Standard)

Ohne weitere Einrichtung holt der Worker das Wetter vom norwegischen Wetterdienst (api.met.no, Locationforecast 2.0):
kostenlos, auch für Bezahl-Apps, Lizenz CC BY 4.0 mit Hinweis „MET Norway“ (steht in der App). Vorhersage 10 Tage, ganz Europa.
Böen liefert MET nur im Norden und für 60 Stunden; wo sie fehlen, erwähnt die App keine Böen.

MET verlangt einen Server dazwischen, einen User-Agent mit Kontakt und Zwischenspeichern. Das macht der Worker:
Koordinaten auf 2 Nachkommastellen (gut 1 km), Vorhersage je Punkt im Cloudflare-Cache bis zur „Expires“-Zeit von MET,
danach Nachfrage mit If-Modified-Since. Fahrer in derselben Gegend teilen sich so die Abrufe.

- Optional: Text-Variable `MET_CONTACT` = deine Support-E-Mail oder Website (sonst steht die GitHub-Adresse im User-Agent).
- Mit WeatherKit-Schlüsseln (unten) nimmt der Worker stattdessen Apple. `WEATHER` = `off` schaltet das Wetter über den Worker ab.

## Google-Karte und Öffnungszeiten einschalten

1. https://console.cloud.google.com: neues Projekt anlegen (z. B. „Tonttu“). Google verlangt ein Abrechnungskonto mit Kreditkarte,
   auch wenn alles im Gratis-Kontingent bleibt.
2. Unter „APIs und Dienste › Bibliothek“ zwei APIs aktivieren: **Maps JavaScript API** und **Places API (New)**.
3. Unter „APIs und Dienste › Anmeldedaten“ zwei API-Schlüssel anlegen:
   - **Karten-Schlüssel:** Anwendungsbeschränkung „Websites“ mit `https://app.tonttu.cc/*` und (für die Umzugszeit) `https://christianmuck78.github.io/*`,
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

## Eigene Orte-Kacheln (Verpflegungsorte in Sekunden statt Minuten)

Statt Overpass live abzufragen, baut ein GitHub-Job einmal pro Woche aus den OpenStreetMap-Extrakten von Geofabrik
alle Verpflegungsorte Europas und legt sie als Kacheln (0,25° × 0,25°) in einen Cloudflare-R2-Bucket. Der Worker liefert sie
unter `/v1/poi/` aus; die App lädt nur die Kacheln entlang der Strecke, parallel. Ganze Regionen lassen sich in der App unter
⚙ › Aktive Strecke › Verpflegungsorte › Offline-Pakete aufs Handy laden. Außerhalb Europas nimmt die App weiter Geoapify bzw. Overpass.

Kosten: R2 ist bis 10 GB Speicher, 1 Mio. Schreib- und 10 Mio. Lesezugriffe im Monat frei, ausgehender Verkehr kostet nichts.
Die Kacheln für Europa sind einige hundert MB groß. Lizenz: ODbL, Hinweis „© OpenStreetMap-Mitwirkende“ steht in der App.

1. **R2-Bucket:** Cloudflare-Dashboard › R2 › Bucket erstellen, Name `tonttu-poi`.
2. **Schlüssel für GitHub:** R2 › API-Token verwalten › API-Token erstellen, Berechtigung „Objekt lesen und schreiben“,
   nur für den Bucket `tonttu-poi`. Access-Key-ID, Secret-Access-Key und die Konto-ID notieren.
3. **GitHub:** im Repo unter Settings › Secrets and variables › Actions
   - Secrets: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`
   - Variable: `R2_BUCKET` = `tonttu-poi`
4. **Erster Bau:** Actions › „Orte-Kacheln bauen“ › Run workflow. Mit einer Region im Feld (z. B. `bayern`) landet ein Test unter
   `poi-test/`; leer baut ganz Europa nach `poi/` (6 Teile parallel, dann Zusammenführen; zusammen etwa 2 bis 3 Stunden). Danach läuft er jeden Dienstag von selbst.
5. **Worker:** Einstellungen › Bindungen › Bindung hinzufügen › R2-Bucket, Variablenname `POI`, Bucket `tonttu-poi`.
   Den neuen `worker.js` einfügen und bereitstellen (oder `npx wrangler deploy`, die Bindung steht in `wrangler.toml`).
   Zum Testen mit dem Teil-Lauf: Text-Variable `POI_PREFIX` = `poi-test`, später wieder löschen.
6. In der App ⚙ › Dienste „Übernehmen und prüfen“: dort steht dann „Eigene Orte-Kacheln: ja“.

Bauen lässt es sich auch lokal (Linux oder Mac mit `osmium-tool` und Node 22): `POI_ONLY=bayern tools/poi/build.sh`, Ergebnis in `out/`.

## Eigene Grundkarte (statt Esri)

Die Kartenbilder des OpenStreetMap-Servers sind für eine Bezahl-App nicht erlaubt, Esri kostet bei vielen Nutzern Geld.
Deshalb lädt ein zweiter GitHub-Job (`.github/workflows/basemap.yml`) am 3. jedes Monats die aktuelle Protomaps-Basemap
(Vektorkacheln aus OpenStreetMap, ODbL) für Europa bis Zoomstufe 14 als eine PMTiles-Datei in denselben Bucket (`map/`).
Der Worker liest daraus einzelne Kacheln (`/v1/map/z/x/y.mvt`), die App zeichnet sie mit `lib/protomaps-leaflet.js`
und speichert gesehene Kacheln für offline. Auch das Teilen-Bild nutzt diese Karte. Ohne Bindung bleibt alles bei Esri.

Kosten: Die Europa-Datei ist geschätzt 15 bis 25 GB groß (die genaue Größe steht nach dem ersten Lauf in dessen Zusammenfassung).
R2 kostet über den freien 10 GB 0,015 $ je GB und Monat, also etwa 0,10 bis 0,25 $ im Monat. Abrufe sind frei.
Jede Kachel ist eine Anfrage an den Worker; der Gratis-Tarif hat 100.000 am Tag. Bei vielen Nutzern reicht Workers Paid (5 $ im Monat, 10 Mio. Anfragen).

1. Voraussetzung: R2-Bucket, API-Token und GitHub-Secrets wie bei den Orte-Kacheln (Schritte 1 bis 3 oben).
2. Actions › „Grundkarte laden“ › Run workflow (dauert etwa 30 bis 90 Minuten). Danach läuft er monatlich von selbst.
3. Worker: zweite Bindung › R2-Bucket, Variablenname `MAP`, Bucket `tonttu-poi`; neuen `worker.js` bereitstellen.
4. In der App ⚙ › Dienste „Übernehmen und prüfen“: „Karte: eigene OpenStreetMap-Karte“.

## Freischaltcodes (Einstiegsseite)

### Testphase: feste Codeliste, ohne Server

Solange `js/test-codes.js` Einträge hat, prüft die App Codes nur gegen diese Liste. Kein Cloudflare, kein Stripe, keine Bindung ans Gerät.
Im Repo stehen nur Prüfsummen, die Codes selbst nicht (das Repo ist öffentlich).

- Neue Codes: `node tools/codes/make-test-codes.mjs 10` (Testcodes, 14 Tage) oder `… 10 --voll` (Vollversion) oder `… 10 --tage 30`.
  Das Skript gibt die Codes aus und trägt ihre Prüfsummen ein. Die Ausgabe aufheben.
- Testcodes laufen 14 Tage ab der Eingabe auf dem Gerät. Danach zeigt die App „Testzeitraum abgelaufen“; derselbe Code noch einmal
  eingegeben gibt weitere 14 Tage. Ohne Server ist das nicht ans Gerät gebunden, eine Neuinstallation setzt es zurück.
- Code sperren: seine Zeile in `js/test-codes.js` löschen. Die App fragt beim nächsten Start wieder nach einem Code.
- Testphase beenden: die Liste leeren. Dann gilt der Weg über den Dienst-Server unten.

### Verkauf: Codes über den Dienst-Server

Wer Tonttu ohne Store verkauft, gibt jedem Käufer einen Freischaltcode. Beim ersten Start erzeugt die App im Browser einen
eigenen Geräteschlüssel (ECDSA, der private Teil ist nicht auslesbar). Der Worker bindet den Code beim Freischalten an diesen
Schlüssel; derselbe Code funktioniert danach auf keinem anderen Gerät. Alle drei Tage gleicht die App das ab, wenn sie Netz hat.
Ohne Netz startet eine freigeschaltete App immer.

Die Einstiegsseite zeigt zuerst die Installationsanleitung (iPhone oder Android), dann die Codeeingabe. Auf dem iPhone erst in
der installierten App freischalten: Safari und das Symbol auf dem Home-Bildschirm haben getrennte Speicher.

Kosten: Cloudflare KV ist im Gratis-Tarif bis 100.000 Lese- und 1.000 Schreibzugriffe am Tag frei. Jede Freischaltung ist ein Schreibzugriff.

Testcodes über den Server: In `admin.html` beim Erzeugen oder Übernehmen „Testcode, 14 Tage“ wählen. Die Laufzeit beginnt mit
der ersten Freischaltung; danach gilt der Code nicht mehr (auch nicht nach „Freigeben“), ein neuer Code ist nötig.

1. **KV-Namespace:** Cloudflare-Dashboard › Storage & Databases › KV › Namespace erstellen, Name `tonttu-licenses`.
2. **Worker:** Einstellungen › Bindungen › Bindung hinzufügen › KV-Namespace, Variablenname `LICENSES`, Namespace `tonttu-licenses`.
   (Mit Kommandozeile: die drei Zeilen am Ende von `wrangler.toml` einkommentieren und die ID eintragen.)
3. **Admin-Schlüssel:** Geheimnis `ADMIN_TOKEN` = ein langes zufälliges Passwort (z. B. aus dem Passwort-Manager). Nur du kennst es.
4. Den neuen `worker.js` einfügen und bereitstellen. Bis hierhin ändert sich für Nutzer nichts.
5. **Codes anlegen:** `https://app.tonttu.cc/admin.html` öffnen, Worker-Adresse und Admin-Schlüssel eingeben.
   Dort Codes erzeugen, ansehen, für einen Gerätewechsel freigeben oder sperren.
6. **Einschalten:** Text-Variable `LICENSE_REQUIRED` = `1`. Ab dann zeigt die App allen ohne Freischaltung die Einstiegsseite.
   Zum Ausschalten die Variable löschen oder auf `0` setzen.

Optional in `js/config.js`: `const TONTTU_BUY_URL = 'https://buy.stripe.com/…';` (Knopf „Code kaufen“) und
`const TONTTU_CONTACT = 'support@…';` (Kontakt für einen Gerätewechsel).

Gerätewechsel: In `admin.html` beim Code „Freigeben“ tippen, der Käufer gibt denselben Code auf dem neuen Gerät ein.
Das alte Gerät fragt beim nächsten Abgleich wieder nach einem Code. Dasselbe gilt, wenn Safari die Daten der App gelöscht hat.
Später kann der Stripe-Kauf die Codes automatisch erzeugen und per E-Mail schicken; dafür kommt ein Webhook dazu.

### Willkommens-Mail mit Anleitung

Nach der ersten Freischaltung (oder wenn die App in der Testphase E-Mail und Name meldet) schickt der Worker einmal pro
E-Mail-Adresse eine Willkommens-Mail auf Deutsch und Englisch, mit der Anleitung `anleitung/Tonttu-Cycling-Anleitung-DE-EN.pdf`
als Anhang und als Link. Es ist immer derselbe lockere Text, angesprochen mit dem Namen aus „Wie darf ich dich nennen?“ („Hi Ben“). Ein zweiter Code, ein Gerätewechsel oder
eine erneute Freischaltung mit derselben Adresse schicken keine zweite Mail.

- Braucht dieselben Secrets wie die Code-Mails: `RESEND_KEY` und `MAIL_FROM` (Absender auf einer bei Resend bestätigten Domain).
- Optional: `REPLY_TO` = Adresse für Antworten (die Mail sagt „antworte einfach“), `GUIDE_URL` = andere Adresse für das PDF,
  `WELCOME` = `off` schaltet die Mail ab.
- Neue Fassung der Anleitung: PDF unter demselben Namen in `anleitung/` ersetzen. Resend holt die Datei beim Versand selbst ab.
- Testmail: `curl -X POST <Worker-Adresse>/v1/admin/welcome -H "Authorization: Bearer <ADMIN_TOKEN>" -H "Content-Type: application/json" -d '{"email":"du@example.org","name":"Christian"}'`
  (zählt nicht als „bekommen“, die echte Mail nach der Freischaltung kommt trotzdem).

### Hinweis bei neuer Anmeldung

Der Worker schickt bei jeder neuen Anmeldung
mit einem Code eine kurze Mail: Name, E-Mail, Code, Art (Test oder Vollversion) und Notiz. Einmal pro Code; eine erneute
Freischaltung auf demselben Gerät meldet nichts. „Antworten“ geht direkt an die angemeldete Person.
Empfänger ist christianmuck@gmail.com (Standard im Code, weil die automatische Bereitstellung nur den Code hochlädt).
Andere Adresse: Text-Variable `NOTIFY_TO` im Cloudflare-Dashboard setzen; `off` schaltet die Hinweise ab.

### Mailversand einrichten (Resend)

1. Bei Resend die Domain `tonttu.cc` hinzufügen und bestätigen (DNS-Einträge in Cloudflare).
2. In Resend einen API-Schlüssel anlegen und im GitHub-Repo als Secret `RESEND_KEY` speichern
   (Settings › Secrets and variables › Actions › New repository secret).
3. Actions › „Worker bereitstellen“ › Run workflow. Der Lauf setzt den Schlüssel als Secret im Worker.

Absender ist `Tonttu Cycling <hello@tonttu.cc>`, Antworten gehen an christianmuck@gmail.com (Standard im Code).
Im Cloudflare-Dashboard lassen sich beide mit den Text-Variablen `MAIL_FROM` und `REPLY_TO` überschreiben.
