# Motore musicale del server standalone: la regia (Electron) senza finestra né scheda audio.
# "out" (programma già compilato) e "modelli" li mette accanto a questo file scripts/prepara-standalone.sh.

# 1) pacchetti di Node ed Electron (scaricato da GitHub e controllato con l'impronta scritta nel pacchetto npm)
FROM node:24-bookworm-slim AS pacchetti
WORKDIR /app
COPY package.json package-lock.json scarica-electron.mjs ./
RUN npm ci --omit=dev --ignore-scripts && node scarica-electron.mjs /electron.zip \
  && rm -rf node_modules/electron node_modules/onnxruntime-node/bin/napi-v*/darwin node_modules/onnxruntime-node/bin/napi-v*/win32

# 2) il motore: stesso Ubuntu della VM
FROM ubuntu:24.04
ENV TZ=Europe/Rome LANG=C.UTF-8 DEBIAN_FRONTEND=noninteractive
# schermo finto (Xvfb), librerie di Electron, ffmpeg (invio dell'audio e analisi dei brani)
RUN apt-get update && apt-get install -y --no-install-recommends \
    tzdata ca-certificates unzip bzip2 ffmpeg xvfb fonts-dejavu-core \
    libgtk-3-0t64 libnss3 libnspr4 libasound2t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 libcups2t64 libdrm2 libgbm1 \
    libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libxkbcommon0 libxss1 libxtst6 \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=pacchetti /electron.zip /tmp/electron.zip
RUN mkdir -p /opt/electron && unzip -q /tmp/electron.zip -d /opt/electron && rm /tmp/electron.zip
COPY --from=pacchetti /app/node_modules ./node_modules
COPY package.json ./
COPY modelli ./modelli
COPY out ./out
COPY avvia.sh /usr/local/bin/avvia-motore
# stesso utente del servizio di controllo (1000), che scrive nella cartella della musica
RUN chmod 755 /usr/local/bin/avvia-motore \
  && (id ubuntu >/dev/null 2>&1 && userdel -r ubuntu 2>/dev/null || true) \
  && useradd --uid 1000 --create-home motore \
  && mkdir -p /dati /musica /jingle /spot /tmp/.X11-unix && chmod 1777 /tmp/.X11-unix && chown motore:motore /dati /musica /jingle /spot
USER motore
ENV RADIO_MOTORE=si RADIO_DATA_DIR=/dati FFMPEG_BIN=/usr/bin/ffmpeg
CMD ["avvia-motore"]
