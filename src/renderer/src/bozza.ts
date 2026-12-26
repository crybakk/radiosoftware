/**
 * Impostazioni che cambiano mentre se ne stanno scrivendo altre (un evento cambia la rotazione, qualcuno passa da
 * automatico a manuale, un comando dal pannello): restano le modifiche non ancora salvate, il resto si aggiorna.
 * Prima si rileggeva tutto e quello che si stava scrivendo spariva.
 */
export function unisciBozza<T extends object>(bozza: T, prima: T, adesso: T): T {
  const uguale = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
  const out = { ...adesso }
  for (const k of Object.keys(bozza) as (keyof T)[]) if (!uguale(bozza[k], prima[k])) out[k] = bozza[k]
  return out
}
