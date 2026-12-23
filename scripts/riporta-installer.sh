#!/usr/bin/env bash
# Porta nella release nuova (in bozza) i file di un programma che non è cambiato, presi dalla release precedente.
# Uso: riporta-installer.sh <tag precedente> <tag nuovo> regia|esterna
#
# I file restano identici, con il loro numero di versione (es. RadioRegia-Setup-0.1.98.exe nella release 0.1.99).
# Servono in OGNI release perché i programmi già installati cercano latest.yml/esterna.yml nell'ultima, e chi
# scarica a mano apre l'ultima pagina. Dentro latest.yml c'è la versione vera: chi ha già quella non si aggiorna,
# chi ne ha una più vecchia la trova.
set -euo pipefail
da="$1" a="$2" programma="$3"
case "$programma" in
  regia) indice=latest.yml; modelli=('RadioRegia-Setup-*.exe' 'RadioRegia-Setup-*.exe.blockmap') ;;
  esterna) indice=esterna.yml; modelli=('RadioEsterna-Setup-*.exe' 'RadioEsterna-Setup-*.exe.blockmap' 'RadioEsterna-*-mac-*.dmg') ;;
  *) echo "programma sconosciuto: $programma" >&2; exit 1 ;;
esac
cartella=$(mktemp -d)
trap 'rm -rf "$cartella"' EXIT
opzioni=(-p "$indice")
for m in "${modelli[@]}"; do opzioni+=(-p "$m"); done
gh release download "$da" -D "$cartella" "${opzioni[@]}" --repo "$GITHUB_REPOSITORY"
cd "$cartella"
ls -l
# l'installer deve essere proprio quello descritto dall'indice (nome e impronta)
exe=$(sed -n 's/^path: *//p' "$indice" | tr -d "\r'\"")
impronta=$(sed -n 's/^sha512: *//p' "$indice" | tr -d "\r'\"")
[[ -n "$exe" && -f "$exe" ]] || { echo "::error::$indice indica '$exe', che nella release $da non c'è"; exit 1; }
[[ "$(openssl dgst -sha512 -binary "$exe" | base64 -w0)" == "$impronta" ]] || { echo "::error::impronta di $exe diversa da $indice"; exit 1; }
# l'indice per ultimo: finché non c'è, il programma non risulta pronto
file=()
for f in *; do [[ "$f" == "$indice" ]] || file+=("$f"); done
gh release upload "$a" "${file[@]}" --clobber --repo "$GITHUB_REPOSITORY"
gh release upload "$a" "$indice" --clobber --repo "$GITHUB_REPOSITORY"
