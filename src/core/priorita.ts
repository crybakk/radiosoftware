import { constants, setPriority } from 'node:os'

/**
 * Lavoro in sottofondo (analisi dei brani) a priorità bassa: quando il PC è occupato la messa in onda passa prima.
 * Se non si riesce a cambiarla si va avanti lo stesso.
 */
export function bassaPriorita(pid: number | undefined): void {
  if (!pid) return
  try {
    setPriority(pid, constants.priority.PRIORITY_LOW)
  } catch {
    // processo già chiuso o permesso negato: niente di grave
  }
}
