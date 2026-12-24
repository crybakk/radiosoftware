# Regole per chi modifica questo repository

- **README.md va tenuto aggiornato.** Ogni PR che cambia qualcosa che il README descrive (programmi, funzioni
  principali, requisiti, installazione, nomi dei file delle release, comandi di sviluppo, cartelle, stato del progetto)
  aggiorna il README nella stessa PR. È una presentazione: poche righe per funzione, i dettagli stanno nella guida.
- **docs/GUIDA.md** si aggiorna in ogni PR che cambia ciò che vede chi usa i programmi, compresi "Ultimo aggiornamento",
  "In arrivo" e la tabella delle modifiche.
- **novita/**: ogni PR che cambia qualcosa per chi usa i programmi aggiunge un file (vedi `novita/LEGGIMI.md`).
- L'avviso sulla chiave di attivazione nel README resta com'è, in italiano e in inglese.
- Se una schermata mostrata nel README cambia aspetto, rifai l'immagine (`docs/immagini/readme-*.png`, dati di prova).
- `tests/guida.test.ts` controlla i link e le immagini di guida e README.
- Testi in italiano semplice: chi usa i programmi non è un tecnico.
