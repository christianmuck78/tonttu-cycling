# Tonttu Cycling

Begleiter für lange Radrennen und Brevets, als installierbare Web-App: https://christianmuck78.github.io/tonttu-cycling/

- Strecken als GPX laden, je Strecke Name, Start, geplante Ankunft, Zeitzone, optional Zeitlimit sowie Schlaf- und Essensstopps (Art wählbar, Ortsname oder „km 450“, Standzeit in Stunden). Beide zählen als Standzeit im Plan; im Höhenprofil stehen Schlafstopps mit Ortsnamen, Essensstopps nur mit Besteck-Symbol. Vorsprung wird nur am Schlafstopp zu Extra-Schlaf. Frage „Bis zum Essensstopp“ auf der Overview: Zeit, km und Höhenmeter bis zum nächsten geplanten Essensstopp. Mehrere Strecken, aktive wählbar, löschbar, als Datei exportier- und importierbar.
- Overview: GPS auf die Strecke legen, Lage zum Plan, Puffer, Schlafstopp, Anstiege, Höhenmeter, Licht, Wind auf den nächsten 10, 50 und 100 km (Open-Meteo, Gegen-/Rücken-/Seitenwind zur Fahrtrichtung), Button „Motivier mich!“ (Ansage mit dem, was gerade gut läuft: geschaffte km und Höhenmeter, Rückenwind oder nachlassender Wind, flacher oder bergab, Vorsprung, nahe Schlafstopp, bald hell); Spracheingabe und Vorlesen. Welche Fragen als Button auf der Hauptseite stehen, wählt man in den Einstellungen.
- Teilen (Symbol oben rechts): Standort als Schnappschuss per WhatsApp, E-Mail usw. Text mit km, Rest-km und -hm, Lage zum Plan, nächstem Schlafstopp, Ankunft und Google-Maps-Link; dazu ein Bild der Gesamtstrecke mit eigener Position und Höhenprofil, optional die Strecke als GPX. Ohne Server, kein Live-Tracking.
- Burn it! (Fahrer): Energie-Bilanz mit Verpflegungs-Buttons (eigene Liste, neue Dinge als Button merken, lange drücken zum Entfernen), freie Eingabe.
- intervals.icu (optional): Gewicht/Größe holen und den Verbrauch aus den eigenen langen Fahrten kalibrieren.
- Refill: Wasser (auch Trinkbrunnen, Toiletten mit Trinkwasser und Refill-Stationen, diese auch von der Karte von morgen), Bäckereien, Metzgereien, Imbisse, Restaurants, Tankstellen u. a. bis 300 m neben der Strecke aus OpenStreetMap, einmal geladen und offline verfügbar, mit Karte und Öffnungszeit bei Ankunft.

Alle Daten bleiben auf dem Gerät (IndexedDB/localStorage), auch der intervals.icu-Schlüssel. Kein Server, kein Konto.

Aufbau: `index.html`, `css/app.css`, `js/core.js` (Rechenlogik, auch in Node testbar), `js/app.js` (Oberfläche), `js/share.js` (Teilen-Bild und -Dialog), `sw.js` (offline; bei Änderungen den Cache-Namen hochzählen), `lib/` Leaflet, `fonts/` Barlow.
Dienste: OpenStreetMap Nominatim (Ortssuche), Overpass (Verpflegungsorte; mit Dienst-Server stattdessen eigene, wöchentlich gebaute Orte-Kacheln für Europa, siehe `tools/poi/` und `proxy/README.md`), Esri World Street Map (Karte; mit Dienst-Server stattdessen eine eigene Protomaps-Karte aus OpenStreetMap), Open-Meteo (Temperatur, Wind), intervals.icu.

Dienst-Server (optional, Ordner `proxy/`): ein Cloudflare Worker, der die API-Schlüssel hält. Mit ihm kommen Verpflegungsorte und Ortssuche von Geoapify, die Karte von Google mit Öffnungszeiten von Google beim Antippen eines Orts und, sobald WeatherKit-Schlüssel hinterlegt sind, Wind und Temperatur von Apple WeatherKit. Die Adresse steht in `js/config.js` oder zum Testen in ⚙ › Dienste. Ohne Adresse nutzt die App die freien Dienste wie oben. Einrichtung: `proxy/README.md`.
