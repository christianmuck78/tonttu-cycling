#!/usr/bin/env bash
# Legt die ausgelieferte App in einen eigenen Ordner (Standard: dist/), ohne Dienst-Server, Werkzeuge und Repo-Dateien.
# Genutzt von .github/workflows/pages-deploy.yml (Cloudflare Pages). GitHub Pages braucht das nicht.
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT="${1:-dist}"
rm -rf "$OUT"; mkdir -p "$OUT"
cp -R index.html admin.html sw.js manifest.webmanifest css js lib fonts icons "$OUT"/
cp tools/site/_headers "$OUT"/_headers
# Prüfen, dass alles da ist, was der Service Worker vorab lädt (sonst schlägt die Installation offline fehl)
node -e '
const fs = require("fs"), out = process.argv[1];
const src = fs.readFileSync(out + "/sw.js", "utf8"), m = src.match(/const SHELL = (\[[\s\S]*?\]);/);
const shell = JSON.parse(m[1].replace(/,\s*\]/, "]"));
const miss = shell.filter(p => p !== "./" && !fs.existsSync(out + "/" + p));
if (miss.length) { console.error("Fehlt im Paket: " + miss.join(", ")); process.exit(1); }
console.log("Paket ok: " + shell.length + " Dateien aus sw.js vorhanden.");
' "$OUT"
