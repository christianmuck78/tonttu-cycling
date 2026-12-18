# Umzug auf tonttu.cc

Die App läuft danach über Cloudflare Pages unter https://tonttu.cc, der Dienst-Server zusätzlich unter https://api.tonttu.cc.
Kosten: nur die Domain. Pages, Worker und R2 bleiben im Gratis-Tarif.

## Ein Token für alles

Cloudflare › Profil › API-Tokens › Token erstellen › Vorlage **„Cloudflare Workers bearbeiten“** (Edit Cloudflare Workers) › Verwenden.
Dort mit „Weitere hinzufügen“ ergänzen:

| Bereich | Recht | Stufe |
|---|---|---|
| Konto | Cloudflare Pages | Bearbeiten |
| Zone | Zone | Lesen |
| Zone | DNS | Bearbeiten |

Zonenressourcen: „Bestimmte Zone › tonttu.cc“ reicht, „Alle Zonen“ geht auch. Kontoressourcen: dein Konto.
Derselbe Token deckt auch das automatische Bereitstellen des Workers ab (worker-deploy.yml).

Im Repo unter Settings › Secrets and variables › Actions zwei Secrets anlegen:
- `CLOUDFLARE_API_TOKEN`: der Token
- `CLOUDFLARE_ACCOUNT_ID`: die Konto-ID (Cloudflare-Startseite › Konto › rechts unten „Konto-ID“)

## Ablauf

| # | Wer | Was |
|---|-----|-----|
| 1 | Christian | Token und Secrets wie oben |
| 2 | Claude, nach OK | Worker-Bereitstellung (PR 41) und diesen PR mergen. Der Worker erlaubt dann tonttu.cc von selbst, die App wird zu Cloudflare Pages hochgeladen. |
| 3 | Claude | Workflow „tonttu.cc einrichten“ starten: tonttu.cc und www an Pages, api.tonttu.cc an den Worker, DNS dazu |
| 4 | Christian | https://tonttu.cc auf dem Handy öffnen, installieren, Code eingeben, eine Strecke importieren |
| 5 | Christian | Tester informieren (Text unten). Wer die App noch unter github.io öffnet, sieht ab jetzt einen Umzugshinweis. |

## Was Tester tun müssen

Strecken, Einstellungen und Freischaltung hängen im Browser an der Adresse. Darum einmalig:
1. In der alten App unter ⚙ › Strecken jede Strecke exportieren
2. https://tonttu.cc öffnen und neu installieren (iPhone: Safari › Teilen › Zum Home-Bildschirm)
3. Code nochmal eingeben, Strecken importieren, alte App vom Home-Bildschirm löschen

Ist die Gerätebindung über den Worker schon eingeschaltet, gilt der Code als „anderes Gerät“. Dann den Code auf der
Verwaltungsseite einmal freigeben.

## Später: Repo privat

Erst wenn alle Tester umgezogen sind. GitHub Pages fällt dann weg (unter github.io gibt es die App nicht mehr),
und der Orte- und Kartenbau muss in ein eigenes öffentliches Repo (z. B. `tonttu-daten`), weil private Repos nur
2.000 Actions-Minuten im Monat frei haben und der Europa-Bau deutlich mehr braucht.

## Testkanal

Alles auf dem Branch `beta` landet unter `https://beta.tonttu.pages.dev` statt bei den Testern.
