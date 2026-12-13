/**
 * Registro degli errori gravi della regia (cartella dati → logs → regia.log), da mandare a chi ci lavora
 * quando qualcosa si chiude da solo. Tiene solo l'ultimo mega circa: il vecchio diventa regia.old.log.
 */
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'

const MAX_BYTES = 1_000_000

export function registro(dir: string): (riga: string) => void {
  const file = join(dir, 'regia.log')
  return (riga) => {
    try {
      mkdirSync(dir, { recursive: true })
      try {
        if (statSync(file).size > MAX_BYTES) renameSync(file, join(dir, 'regia.old.log'))
      } catch {
        // il file non c'è ancora
      }
      appendFileSync(file, `${new Date().toISOString()} ${riga.trimEnd()}\n`)
    } catch {
      // il registro non deve mai fermare la regia
    }
  }
}

/**
 * Sentinella del processo principale: un controllo ogni secondo. Se arriva con più di `sogliaMs` di ritardo il
 * processo principale è rimasto fermo (disco lento, lavoro pesante) e con lui tutta la regia, messa in onda compresa:
 * resta scritto nel registro quanto è durato e cosa stava succedendo (es. una registrazione in corso).
 */
export function sentinella(log: (riga: string) => void, contesto: () => string = () => '', sogliaMs = 5000, now: () => number = Date.now): () => void {
  let prima = now()
  const t = setInterval(() => {
    const ora = now()
    const fermo = ora - prima - 1000
    prima = ora
    if (fermo < sogliaMs) return
    const c = contesto()
    log(`la regia è rimasta ferma per ${Math.round(fermo / 1000)} secondi${c ? ` (${c})` : ''} (o il PC era in sospensione)`)
  }, 1000)
  t.unref?.()
  return () => clearInterval(t)
}
