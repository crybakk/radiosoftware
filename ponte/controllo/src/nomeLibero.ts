import { stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'

/**
 * Dove salvare un file caricato senza cancellarne un altro: se il nome è già preso da un file diverso si aggiunge
 * " (2)", " (3)"… Stessa grandezza = lo stesso file caricato di nuovo, che si sostituisce.
 */
export async function nomeLibero(file: string, byte: number): Promise<string> {
  const ext = extname(file)
  const base = basename(file, ext)
  for (let n = 1; ; n++) {
    const f = n === 1 ? file : join(dirname(file), `${base} (${n})${ext}`)
    const st = await stat(f).catch(() => null)
    if (!st || st.size === byte) return f
  }
}
