#!/usr/bin/env bash
# Prepara la cartella del server standalone: il server di sempre (ponte/) più il motore musicale (standalone/).
# Prima serve il programma compilato: npm ci && npx electron-vite build
#
#   scripts/prepara-standalone.sh <versione> <cartella di arrivo>
#
# Nella cartella di arrivo crea radio-standalone-<versione>/, da comprimere o da installare così com'è.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
versione="$1"
arrivo="$2/radio-standalone-$1"
[[ -f out/main/index.js ]] || { echo "Manca out/: lancia prima npx electron-vite build" >&2; exit 1; }
mkdir -p "$arrivo/docs"
cp -r ponte "$arrivo/"
rm -rf "$arrivo/ponte/controllo/node_modules" "$arrivo/ponte/.env"
echo "$versione" > "$arrivo/ponte/VERSIONE"
cp standalone/docker-compose.motore.yml standalone/docker-compose.regia.yml "$arrivo/ponte/"
cp -r standalone/motore "$arrivo/ponte/motore"
cp -r out modelli "$arrivo/ponte/motore/"
# pagina Musica del pannello: libreria, playlist, jingle, SIAE e backup senza regia (le schermate della regia per il browser)
npx vite build --config src/renderer/vite.pannello.config.ts --outDir "$(realpath "$arrivo")/ponte/controllo/pannello/musica" --logLevel warn
mv "$arrivo/ponte/controllo/pannello/musica/pannello.html" "$arrivo/ponte/controllo/pannello/musica/index.html"
cp docs/GUIDA.md "$arrivo/docs/"
cp -r docs/immagini "$arrivo/docs/"
