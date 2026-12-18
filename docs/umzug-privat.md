# Umzug: Repo privat, App über Cloudflare Pages, eigene Domain

Ziel: Der Code ist nicht mehr öffentlich, die App läuft kostenlos über Cloudflare Pages unter tonttu.cc,
der Dienst-Server unter api.tonttu.cc. Fixkosten: nur die Domain.

## Warum nicht einfach „privat“ schalten?

- **GitHub Pages** liefert private Repos im Gratis-Konto nicht aus. Die App wäre sofort offline.
- **GitHub Actions** hat für private Repos 2.000 Minuten im Monat frei. Der wöchentliche Orte-Bau für Europa
  läuft in 6 Teilen über mehrere Stunden und braucht allein deutlich mehr. Er zieht deshalb in ein eigenes,
  öffentliches Daten-Repo um (dort ist Actions unbegrenzt gratis). Darin liegt nur der Bau der Orte und der Karte,
  kein App-Code.
- **Jede neue Adresse** hat im Browser einen eigenen Speicher. Strecken, Einstellungen und Freischaltung bleiben
  auf der alten Adresse. Darum nur einmal umziehen, direkt auf die endgültige Domain.

## Schritte

| # | Wer | Was |
|---|-----|-----|
| 1 | Christian | Domain **tonttu.cc** sichern und bei Cloudflare als Website hinzufügen (Nameserver auf Cloudflare umstellen). |
| 2 | Christian | API-Token (Vorlage „Edit Cloudflare Workers“, siehe proxy/README.md) **zusätzlich** mit „Konto › Cloudflare Pages › Bearbeiten“ anlegen. Secrets `CLOUDFLARE_API_TOKEN` und `CLOUDFLARE_ACCOUNT_ID` im Repo eintragen. |
| 3 | Claude | Diesen PR mergen. Der Workflow legt das Pages-Projekt `tonttu` an und stellt die App unter `tonttu.pages.dev` bereit (bei belegtem Namen mit Zusatz). GitHub Pages läuft parallel weiter. |
| 4 | Christian | Neues **öffentliches** Repo `tonttu-daten` anlegen und dort die Secrets `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` eintragen (dieselben Werte wie hier). |
| 5 | Claude | Orte- und Kartenbau (`tools/poi/`, `poi-tiles.yml`, `basemap.yml`) nach `tonttu-daten` verschieben und hier entfernen. |
| 6 | Christian | In Cloudflare: Pages › tonttu › Benutzerdefinierte Domains › `tonttu.cc`. Worker › tonttu-proxy › Einstellungen › Domains › `api.tonttu.cc`. |
| 7 | Christian | Im Worker `ALLOWED_ORIGINS` ergänzen um `https://tonttu.cc,https://tonttu.pages.dev,https://beta.tonttu.pages.dev`. |
| 8 | Claude | `js/config.js` auf `https://api.tonttu.cc` umstellen, Links in Anleitung und Willkommensmail anpassen. |
| 9 | Christian | Tester informieren: Strecken vorher exportieren (⚙ › Strecken), neue Adresse öffnen, neu installieren, Code nochmal eingeben. |
| 10 | Claude, nach OK | Repo auf **privat** stellen. Ab dann ist christianmuck78.github.io/tonttu-cycling weg. |

Optional zu 10: Ein öffentliches Repo `christianmuck78.github.io` mit einer Weiterleitung unter `/tonttu-cycling/`
hält die alte Adresse am Leben und schickt Besucher zur neuen Domain.

## Testkanal

Alles, was auf den Branch `beta` geht, landet unter `https://beta.tonttu.pages.dev`, nicht bei den Testern auf main.
