#!/bin/sh
# Schermo finto e poi il motore. Se il motore si chiude si chiude il contenitore e Docker lo riavvia.
rm -f /tmp/.X99-lock /tmp/.X11-unix/X99
Xvfb :99 -screen 0 1280x800x24 -nolisten tcp >/dev/null 2>&1 &
export DISPLAY=:99
i=0
while [ ! -S /tmp/.X11-unix/X99 ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done
# un contenitore ucciso di colpo lascia il blocco "già aperto" di Electron con il nome del contenitore vecchio
rm -f /dati/SingletonLock /dati/SingletonCookie /dati/SingletonSocket
exec /opt/electron/electron /app --no-sandbox --disable-gpu
