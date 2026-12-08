/**
 * Limiti per le parti pubbliche del server (audit di sicurezza del 07/12/2026).
 *
 * Chi ascolta non ha un accesso: lo si riconosce dall'indirizzo e dal nome del lettore (User-Agent), che però
 * chiunque può cambiare a ogni richiesta. Qui ci sono i pezzi che impediscono a una persona sola di riempire
 * memoria e disco o di falsare i numeri cambiando il nome del lettore a raffica.
 */
import { isIP } from 'node:net'

/**
 * Indirizzo usato per i limiti (tentativi di accesso, connessioni): IPv4 intero; IPv6 ridotto alla rete /64,
 * perché una sola casa con IPv6 ne ha miliardi e potrebbe cambiarlo a ogni tentativo.
 */
export function indirizzoLimite(ip: string): string {
  let s = ip.trim().toLowerCase()
  if (s.startsWith('::ffff:') && isIP(s.slice(7)) === 4) s = s.slice(7)
  if (isIP(s) !== 6) return s
  const [head, tail = ''] = s.split('::')
  const h = head ? head.split(':') : []
  const t = s.includes('::') ? (tail ? tail.split(':') : []) : []
  const full = s.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h
  return `${full
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`
}

/**
 * Conta quante voci aperte ha ogni indirizzo (per esempio ascolti con nomi di lettore diversi): oltre il massimo
 * le nuove voci di quell'indirizzo non si aprono. Chi le apre deve chiamare `togli` quando le chiude.
 */
export class PerIndirizzo {
  private readonly n = new Map<string, number>()
  private readonly max: number

  constructor(max: number) {
    this.max = max
  }

  /** true se l'indirizzo può aprire un'altra voce (e la conta). */
  prendi(ip: string): boolean {
    const c = this.n.get(ip) ?? 0
    if (c >= this.max) return false
    this.n.set(ip, c + 1)
    return true
  }

  togli(ip: string): void {
    const c = (this.n.get(ip) ?? 1) - 1
    if (c > 0) this.n.set(ip, c)
    else this.n.delete(ip)
  }

  quante(ip: string): number {
    return this.n.get(ip) ?? 0
  }
}

/** Al massimo `max` volte ogni `ms` (per le righe del registro che chiunque può far scrivere). */
export class Frequenza {
  private finestra = 0
  private usate = 0
  private readonly max: number
  private readonly ms: number
  private readonly now: () => number

  constructor(max: number, ms: number, now: () => number = Date.now) {
    this.max = max
    this.ms = ms
    this.now = now
  }

  /** true se si può ancora (e la conta). */
  ok(): boolean {
    const t = this.now()
    if (t - this.finestra >= this.ms) {
      this.finestra = t
      this.usate = 0
    }
    if (this.usate >= this.max) return false
    this.usate++
    return true
  }
}
