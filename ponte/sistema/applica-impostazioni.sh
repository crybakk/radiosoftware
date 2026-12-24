#!/usr/bin/env bash
# Applica le impostazioni salvate dal pannello: "docker compose up -d" riavvia solo le parti
# del server con valori cambiati. Lo lancia il servizio radio-ponte-impostazioni quando il pannello
# lascia la richiesta richieste/applica. Scrive l'esito in richieste/esito.json per il pannello.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
rm -f richieste/applica
# server standalone: aggiungere una regia su PC o tornare al motore del server. Dalla richiesta si legge solo una parola;
# la scelta si tiene in un file di root, che il servizio di controllo non può toccare
modalita=$(head -c 20 richieste/modalita 2>/dev/null | tr -dc 'a-z')
rm -f richieste/modalita
if [[ -f docker-compose.motore.yml && -f docker-compose.regia.yml ]]; then
  case "$modalita" in
    regia) touch regia-su-pc ;;
    standalone) rm -f regia-su-pc ;;
  esac
fi
# .env e richieste/ sono scrivibili dal servizio di controllo: qui (come root) non ci fidiamo di loro.
# Il file di compose è sempre quello del progetto e nel .env non devono comparire variabili COMPOSE_*,
# che cambierebbero i file o il progetto usati da docker compose.
if grep -qE '^[[:space:]]*(export[[:space:]]+)?(COMPOSE_|DOCKER_)' .env 2>/dev/null; then
  uscita="il file .env contiene variabili COMPOSE_ o DOCKER_ non permesse"
  codice=1
else
  # stessa impronta dello script dell'audio di riavvia.sh: senza, ogni impostazione salvata riavvierebbe l'audio
  LIQUIDSOAP_SCRIPT=$(cat liquidsoap/*.liq liquidsoap/*.sdp 2>/dev/null | sha256sum | cut -c1-16)
  export LIQUIDSOAP_SCRIPT
  # server standalone: anche il motore musicale (come in riavvia.sh, senza si spegnerebbe la musica)
  compose=(-f docker-compose.yml)
  if [[ -f regia-su-pc && -f docker-compose.regia.yml ]]; then
    compose+=(-f docker-compose.regia.yml)
  elif [[ -f docker-compose.motore.yml ]]; then
    compose+=(-f docker-compose.motore.yml)
  fi
  # il motore può essere rimasto fermo per mesi: si rifà con la versione di adesso (se non si riesce, parte quello di prima)
  if [[ "$modalita" == standalone && -f docker-compose.motore.yml ]]; then
    docker compose "${compose[@]}" build motore || echo "Attenzione: motore non aggiornato, uso quello che c'è."
  fi
  uscita=$(docker compose "${compose[@]}" up -d --remove-orphans 2>&1)
  codice=$?
fi
echo "$uscita"
# l'esito si scrive in un file temporaneo di root fuori da richieste/ e poi si sposta al suo posto
# (mv sostituisce un eventuale collegamento simbolico invece di seguirlo)
nuovo=$(mktemp -p .)
python3 - "$codice" "$uscita" > "$nuovo" <<'PY'
import json, sys
from datetime import datetime, timezone
ok = sys.argv[1] == '0'
righe = [r for r in sys.argv[2].splitlines() if r.strip()]
messaggio = 'Impostazioni applicate' if ok else ('Errore: ' + ' / '.join(righe[-3:]))[:500]
print(json.dumps({'quando': datetime.now(timezone.utc).isoformat(), 'ok': ok, 'messaggio': messaggio}))
PY
chmod 644 "$nuovo"
chown 1000:1000 "$nuovo" 2>/dev/null || true
mv -fT "$nuovo" richieste/esito.json
exit "$codice"
