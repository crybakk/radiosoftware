#!/usr/bin/env bash
# Prova dell'immagine del motore musicale: senza chiave resta fermo; con una chiave di prova parte da solo e manda
# musica vera (non silenzio) a un finto mixer SRT.
#   standalone/prove/prova-motore.sh <immagine>
set -euo pipefail
immagine="$1"
qui="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
lavoro=$(mktemp -d)
chmod 777 "$lavoro"
rete="prova-motore-$$"
pulisci() { docker rm -f "$rete-chiave" "$rete-mixer" "$rete-motore" >/dev/null 2>&1 || true; docker network rm "$rete" >/dev/null 2>&1 || true; }
trap pulisci EXIT
docker network create "$rete" >/dev/null

docker run -d --name "$rete-chiave" "$immagine" >/dev/null
# quattro brani di prova da 2 minuti e mezzo, con il titolo nei tag
docker run --rm -v "$lavoro:/m" "$immagine" sh -c 'mkdir -p /m/musica && for n in 1 2 3 4; do
  ffmpeg -loglevel error -f lavfi -i "sine=frequency=$((n * 110)):duration=150" -b:a 192k -metadata title="Brano $n" -metadata artist="Artista $n" "/m/musica/$n.mp3"; done'

docker run -d --name "$rete-mixer" --network "$rete" --network-alias liquidsoap -v "$lavoro:/m" "$immagine" \
  ffmpeg -loglevel error -y -i 'srt://0.0.0.0:9000?mode=listener&passphrase=frase-di-prova-1234' -t 45 /m/uscita.wav >/dev/null
docker run -d --name "$rete-motore" --network "$rete" --init --shm-size 512m -v "$lavoro/musica:/musica" \
  -v "$qui/chiave-prove.cjs:/prove/chiave.cjs:ro" -e NODE_OPTIONS=--require=/prove/chiave.cjs \
  -e CONTROLLO_TOKEN=token-di-prova -e SRT_PASSPHRASE=frase-di-prova-1234 "$immagine" >/dev/null

for _ in $(seq 1 90); do
  [[ "$(docker inspect -f '{{.State.Running}}' "$rete-mixer")" == true ]] || break
  sleep 1
done
registro=$(docker logs "$rete-chiave" 2>&1)
[[ "$registro" == *'fermo: chiave di attivazione'* ]] || { echo "senza chiave il motore non si è fermato"; echo "$registro"; exit 1; }
if [[ ! -s "$lavoro/uscita.wav" ]] || [[ "$(docker inspect -f '{{.State.Running}}' "$rete-mixer")" == true ]]; then
  echo "il motore non ha mandato audio"; docker logs "$rete-motore" 2>&1 | tail -40; exit 1
fi
volume=$(docker run --rm -v "$lavoro:/m" "$immagine" ffmpeg -hide_banner -i /m/uscita.wav -af volumedetect -f null - 2>&1 | sed -n 's/.*mean_volume: \(-\{0,1\}[0-9.]*\) dB/\1/p')
echo "audio ricevuto: volume medio $volume dB"
awk -v v="$volume" 'BEGIN { exit !(v != "" && v > -45) }' || { echo "è arrivato solo silenzio"; exit 1; }
