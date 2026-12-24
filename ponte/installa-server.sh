#!/usr/bin/env bash
# Installa il server della radio su Ubuntu 24.04 (la VM creata con proxmox/crea-vm.sh):
# ponte di Radio Regia, Icecast principale e Caddy (HTTPS automatico con Let's Encrypt).
# Da eseguire nella cartella "ponte", come root:
#
#   sudo DOMINIO=radio.esempio.it bash installa-server.sh
#
# Si può rilanciare senza rischi: salta quello che è già installato e non tocca un .env esistente.
set -euo pipefail

CARTELLA_PONTE="/opt/radio-ponte"
QUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

errore() { echo "ERRORE: $*" >&2; exit 1; }
passo() { echo; echo "==> $*"; }

[[ $EUID -eq 0 ]] || errore "esegui con sudo"
[[ -f "$QUI/docker-compose.yml" && -f "$QUI/.env.esempio" ]] || errore "esegui lo script dalla cartella 'ponte' del progetto"

passo "Sistema: fuso orario, aggiornamenti, agente Proxmox"
timedatectl set-timezone Europe/Rome
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get upgrade -y -q
apt-get install -y -q qemu-guest-agent curl openssl rsync unzip unattended-upgrades
systemctl enable --now qemu-guest-agent || true

passo "Docker"
if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  apt-get install -y -q docker.io docker-compose-v2
fi
systemctl enable --now docker
docker compose version >/dev/null 2>&1 || errore "Docker Compose non risulta installato"

passo "Controllo delle porte 80 e 443 (servono a Caddy per l'HTTPS)"
if [[ -f /var/azuracast/docker-compose.yml ]]; then
  errore "su questo server c'è ancora AzuraCast, che usa le porte 80 e 443. Toglilo prima (cd /var/azuracast && ./docker.sh uninstall) oppure usa una VM nuova"
fi
if ss -ltn '( sport = :80 or sport = :443 )' | grep -q LISTEN && ! docker ps --format '{{.Names}}' | grep -q '^radio-ponte-caddy'; then
  errore "le porte 80 o 443 sono già usate da un altro programma: liberale prima di continuare"
fi

passo "Ponte: copio i file in $CARTELLA_PONTE"
mkdir -p "$CARTELLA_PONTE"
rsync -a --exclude .env --exclude proxmox --exclude musica --exclude jingle --exclude spot --exclude richieste --exclude stereotool "$QUI/" "$CARTELLA_PONTE/"
# guida d'uso con gli screenshot (si apre dal menu del pannello)
if [[ -f "$QUI/../docs/GUIDA.md" ]]; then
  mkdir -p "$CARTELLA_PONTE/guida/immagini"
  cp "$QUI/../docs/GUIDA.md" "$CARTELLA_PONTE/guida/"
  rsync -a --delete "$QUI/../docs/immagini/" "$CARTELLA_PONTE/guida/immagini/"
fi
cd "$CARTELLA_PONTE"

NUOVO_ENV=0
if [[ ! -f .env ]]; then
  NUOVO_ENV=1
  DOMINIO="${DOMINIO:-}"
  if [[ -z "$DOMINIO" ]]; then
    read -r -p "Nome di dominio della radio (es. radio.esempio.it): " DOMINIO
  fi
  [[ "$DOMINIO" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || errore "nome di dominio non valido: $DOMINIO"
  cp .env.esempio .env
  chmod 600 .env
  imposta() { sed -i "s|^$1=.*|$1=$2|" .env; }
  imposta DOMINIO "$DOMINIO"
  imposta SRT_PASSPHRASE "$(openssl rand -hex 16)"
  # anche l'ingresso video da OBS ha la sua frase segreta: senza, chiunque potrebbe mandare il video
  imposta VIDEO_OBS_PASSPHRASE "$(openssl rand -hex 16)"
  imposta CONTROLLO_TOKEN "$(openssl rand -hex 24)"
  imposta ESTERNA_PASSWORD "$(openssl rand -hex 8)"
  imposta ICECAST_PASSWORD_SORGENTE "$(openssl rand -hex 12)"
  imposta ICECAST_PASSWORD_ADMIN "$(openssl rand -hex 12)"
  imposta ICECAST_PASSWORD_RELAY "$(openssl rand -hex 12)"
  imposta APP_ESTERNA_PASSWORD_INTERNA "$(openssl rand -hex 16)"
  imposta PANNELLO_ADMIN_PASSWORD "$(openssl rand -base64 12 | tr -d '/+=' | cut -c1-12)"
  # il microfono remoto funziona anche dalla rete di casa
  imposta WEBRTC_INDIRIZZI "$(hostname -I | awk '{print $1}')"
  echo "Creato .env con dominio, frase segreta, token e password generati a caso."
else
  echo ".env esistente: non lo modifico."
  grep -q '^DOMINIO=' .env || errore "nel file .env manca DOMINIO=… (la versione nuova non usa più AzuraCast: vedi .env.esempio)"
fi

# versione installata (file VERSIONE dello ZIP della release): il pannello la usa per gli aggiornamenti
if [[ -f VERSIONE ]]; then
  versione=$(tr -dc '0-9.' < VERSIONE)
  if grep -q '^VERSIONE_SERVER=' .env; then
    sed -i "s|^VERSIONE_SERVER=.*|VERSIONE_SERVER=$versione|" .env
  else
    echo "VERSIONE_SERVER=$versione" >> .env
  fi
fi

passo "Avvio"
./riavvia.sh

passo "Servizio che applica le impostazioni salvate dal pannello"
chmod +x sistema/applica-impostazioni.sh
cp sistema/radio-ponte-impostazioni.path sistema/radio-ponte-impostazioni.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now radio-ponte-impostazioni.path

passo "Servizio che aggiorna il server quando lo chiedi dal pannello"
chmod +x sistema/aggiorna-server.sh
cp sistema/radio-ponte-aggiorna.path sistema/radio-ponte-aggiorna.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now radio-ponte-aggiorna.path

leggi() { grep -E "^$1=" .env | head -1 | cut -d= -f2-; }
IP_LOCALE="$(hostname -I | awk '{print $1}')"
DOM="$(leggi DOMINIO)"

# server standalone: c'è il motore musicale, niente PC della regia da collegare
if [[ -f docker-compose.motore.yml && ! -f regia-su-pc ]]; then
  cat <<FINE

============================================================
 Installazione completata: server standalone, musica 24 ore su 24
============================================================

1) Sul router, inoltra verso $IP_LOCALE:
     TCP 80 e 443              (HTTPS: pannello, ascolto, app Radio Esterna)
     TCP $(leggi ICECAST_PORTA)                  (ascolto senza https, facoltativo)
     TCP $(leggi ESTERNA_PORTA)                  (dirette esterne con BUTT o Larix)
     UDP $(leggi WEBRTC_PORTE)      (microfono remoto, ospiti e app Radio Esterna)
   Il nome $DOM deve puntare all'IP pubblico di casa.

2) Pannello: https://$DOM
     utente: admin   password: $(leggi PANNELLO_ADMIN_PASSWORD)
   Al primo accesso incolla la chiave di attivazione: la musica parte dopo.

3) Copia i file audio (partono da soli, senza riavviare niente):
     musica   $CARTELLA_PONTE/musica
     jingle   $CARTELLA_PONTE/jingle
     spot     $CARTELLA_PONTE/spot

4) Ascolto della radio: https://$DOM$(leggi ICECAST_MOUNT)

5) Dirette esterne con BUTT o Larix:
     server $DOM, porta $(leggi ESTERNA_PORTA), mount $(leggi ESTERNA_MOUNT), utente $(leggi ESTERNA_UTENTE), password $(leggi ESTERNA_PASSWORD)

Questi valori restano in $CARTELLA_PONTE/.env (sudo cat $CARTELLA_PONTE/.env).
FINE
  exit 0
fi

cat <<FINE

============================================================
 Installazione completata
============================================================

1) Sul router, inoltra verso $IP_LOCALE:
     TCP 80 e 443              (HTTPS: pannello, regia, ascolto)
     TCP $(leggi ICECAST_PORTA)                  (ascolto senza https, facoltativo)
     UDP $(leggi SRT_PORT)                  (audio dalla regia)
     TCP $(leggi ESTERNA_PORTA)                  (dirette esterne)
     UDP $(leggi WEBRTC_PORTE)      (microfono remoto e ospiti)
     UDP $(leggi VIDEO_OBS_PORTA)                  (video da OBS, solo se lo usi)
   Il nome $DOM deve puntare all'IP pubblico di casa. Caddy chiede il certificato
   da solo appena le porte 80 e 443 sono raggiungibili (controlla con: docker compose logs caddy).

2) Nella regia, scheda Collegamento:
     Indirizzo del server:   $DOM
     Porta SRT:              $(leggi SRT_PORT)
     Frase segreta:          $(leggi SRT_PASSPHRASE)
     Porta controllo:        443
     Token:                  $(leggi CONTROLLO_TOKEN)
     HTTPS:                  sì

3) Pannello remoto: https://$DOM
     utente: admin   password: $(leggi PANNELLO_ADMIN_PASSWORD)

4) Ascolto della radio: https://$DOM$(leggi ICECAST_MOUNT)
   Amministrazione di Icecast: https://$DOM/admin/  (utente admin, password ICECAST_PASSWORD_ADMIN nel .env;
   sulla porta $(leggi ICECAST_PORTA), in chiaro, è bloccata)

5) Dirette esterne: nell'app che usavi come DJ su AzuraCast metti
     server $DOM, porta $(leggi ESTERNA_PORTA), mount $(leggi ESTERNA_MOUNT), utente $(leggi ESTERNA_UTENTE), password $(leggi ESTERNA_PASSWORD)

6) Tutte le impostazioni (Icecast secondario, dirette esterne, allarmi, Telegram, email…)
   si cambiano dal pannello: menu ☰ → Impostazioni server. Il server si riavvia da solo
   nelle parti che servono.

7) Musica di riserva e diretta autonoma: copia la selezione della libreria in
   $CARTELLA_PONTE/musica (vedi la guida, "Libreria sul server").

Questi valori restano in $CARTELLA_PONTE/.env (sudo cat $CARTELLA_PONTE/.env).
FINE
[[ $NUOVO_ENV -eq 1 ]] && echo "Conserva frase segreta e token: servono per collegare la regia."
exit 0
