/**
 * Cartella dove la regia salva le registrazioni dei programmi.
 *
 * Di base è quella del programma (userData/registrazioni). Chi vuole può sceglierne un'altra (un disco più grande,
 * una cartella in Documenti). Se la cartella scelta non si raggiunge più (disco esterno staccato, cartella cancellata)
 * la registrazione non si perde: va nella cartella di base e si avvisa.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** Prova a creare la cartella e a scriverci un file: null = va bene, altrimenti il motivo in parole semplici. */
export function provaCartella(dir: string): string | null {
  try {
    mkdirSync(dir, { recursive: true })
    const prova = join(dir, `.prova-scrittura-${process.pid}-${Date.now()}`)
    writeFileSync(prova, 'ok')
    rmSync(prova, { force: true })
    return null
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return 'in questa cartella il computer non lascia scrivere'
    if (code === 'ENOSPC') return 'il disco è pieno'
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'la cartella non si raggiunge (disco staccato?)'
    return `la cartella non si può usare (${e instanceof Error ? e.message : String(e)})`
  }
}

export interface CartellaInUso {
  /** Dove va davvero la prossima registrazione. */
  dir: string
  /** Vero quando la cartella scelta non si poteva usare e si è ripiegato su quella di base. */
  ripiego: boolean
  /** Perché la cartella scelta non si è potuta usare. */
  motivo: string | null
}

/** Cartella da usare adesso: quella scelta se funziona, altrimenti quella di base. */
export function cartellaInUso(scelta: string, predefinita: string): CartellaInUso {
  const s = (scelta || '').trim()
  if (!s || resolve(s) === resolve(predefinita)) return { dir: predefinita, ripiego: false, motivo: null }
  const motivo = provaCartella(s)
  if (!motivo) return { dir: s, ripiego: false, motivo: null }
  return { dir: predefinita, ripiego: true, motivo }
}
