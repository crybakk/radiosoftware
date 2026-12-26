/**
 * Utenti DJ delle dirette esterne (scelta di cristian, 30/11/2026, come gli "streamer" di AzuraCast): ognuno ha il suo
 * nome e la sua password e si collega con l'app che usava su AzuraCast (BUTT, Larix, Luci Live…). Li crea un
 * amministratore dal pannello; la password la sceglie il server e si vede una volta sola (poi "Nuova password").
 *
 * Liquidsoap chiede qui se un collegamento va accettato (POST /internal/esterna-accesso). Come AzuraCast, le app senza
 * campo "utente" (utente "source" o vuoto) possono scrivere "nome:password" nel campo password. Vale anche il vecchio
 * utente unico ESTERNA_UTENTE/ESTERNA_PASSWORD, se compilato. Troppi tentativi sbagliati da un indirizzo: si
 * blocca per qualche minuto.
 */
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { indirizzoLimite } from './limiti.ts'
import { setAsideBroken } from './statoFile.ts'
import { sameSecret } from './users.ts'

const scryptAsync = promisify(scrypt) as (password: string, salt: string, keylen: number) => Promise<Buffer>

interface Dj {
  name: string
  salt: string
  hash: string
  createdAt: number
  lastSeen?: number
}

export interface PublicDj {
  name: string
  createdAt: number
  lastSeen: number | null
}

export const MAX_TENTATIVI = 10
const BLOCCO_MS = 5 * 60_000

/** Nome del DJ: lettere, numeri, punto, trattino e trattino basso (le app Icecast non amano spazi e due punti). */
export function validDjName(name: string): boolean {
  return /^[A-Za-z0-9._-]{2,40}$/.test(name)
}

/** Password facile da dettare al telefono: 12 caratteri senza lettere che si confondono. */
export function newDjPassword(): string {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789'
  return [...randomBytes(12)].map((b) => chars[b % chars.length]).join('')
}

/** Utente e password come li manda l'app, sistemati come fa AzuraCast. */
export function splitLogin(user: string, password: string): { user: string; password: string } {
  const u = user.trim()
  if ((u === '' || u === 'source') && password.includes(':')) {
    const i = password.indexOf(':')
    return { user: password.slice(0, i), password: password.slice(i + 1) }
  }
  return { user: u, password }
}

export class DjUsers {
  private djs: Dj[] = []
  private readonly fails = new Map<string, { count: number; since: number }>()
  /** Ultimo DJ entrato (per dire chi è in onda quando Liquidsoap segnala il collegamento). */
  lastLogin: string | null = null

  private readonly file: string
  private readonly legacy: { user: string; password: string }
  private readonly now: () => number

  constructor(file: string, legacy: { user: string; password: string } = { user: '', password: '' }, now: () => number = () => Date.now()) {
    this.file = file
    this.legacy = legacy
    this.now = now
    try {
      const d = JSON.parse(readFileSync(file, 'utf8')) as { djs?: Dj[] }
      if (Array.isArray(d.djs)) this.djs = d.djs.filter((x) => x && validDjName(x.name) && x.salt && x.hash)
    } catch (e) {
      // file rovinato: una copia resta da parte (il prossimo salvataggio cancellerebbe tutti i DJ); se non c'è ancora, niente
      if (existsSync(file)) setAsideBroken(file, e)
    }
  }

  private save(): void {
    writeFileSync(`${this.file}.tmp`, JSON.stringify({ djs: this.djs }, null, 1), { mode: 0o600 })
    renameSync(`${this.file}.tmp`, this.file)
  }

  list(): PublicDj[] {
    return this.djs.map((d) => ({ name: d.name, createdAt: d.createdAt, lastSeen: d.lastSeen ?? null })).sort((a, b) => a.name.localeCompare(b.name))
  }

  private find(name: string): Dj | undefined {
    return this.djs.find((d) => d.name.toLowerCase() === name.toLowerCase())
  }

  /** Nuovo DJ: restituisce la password (si vede solo adesso). */
  async add(name: string): Promise<string> {
    const n = name.trim()
    if (!validDjName(n)) throw new Error('nome del DJ: da 2 a 40 caratteri, solo lettere, numeri, punto, "-" e "_" (niente spazi)')
    const controlla = (): void => {
      if (this.find(n) || (this.legacy.password && this.legacy.user.toLowerCase() === n.toLowerCase())) throw new Error('c\'è già un DJ con questo nome')
      if (this.djs.length >= 200) throw new Error('troppi DJ')
    }
    controlla()
    const password = newDjPassword()
    const salt = randomBytes(16).toString('hex')
    const hash = (await scryptAsync(password, salt, 32)).toString('hex')
    // intanto l'elenco può essere cambiato (due richieste insieme)
    controlla()
    this.djs.push({ name: n, salt, hash, createdAt: this.now() })
    this.save()
    return password
  }

  /** Nuova password per un DJ (la vecchia smette di funzionare). */
  async resetPassword(name: string): Promise<string> {
    const d = this.find(name)
    if (!d) throw new Error('DJ non trovato')
    const password = newDjPassword()
    const salt = randomBytes(16).toString('hex')
    const hash = (await scryptAsync(password, salt, 32)).toString('hex')
    if (!this.djs.includes(d)) throw new Error('DJ non trovato')
    d.salt = salt
    d.hash = hash
    this.save()
    return password
  }

  remove(name: string): void {
    const before = this.djs.length
    this.djs = this.djs.filter((d) => d.name.toLowerCase() !== name.toLowerCase())
    if (this.djs.length === before) throw new Error('DJ non trovato')
    this.save()
  }

  /** Collegamento dall'app: nome del DJ se va bene (stringa vuota per il vecchio utente unico), altrimenti null. */
  async check(user: string, password: string, indirizzo = ''): Promise<string | null> {
    // IPv6: la rete /64 intera (audit del 07/12/2026), se no basterebbe cambiare indirizzo a ogni tentativo
    const address = indirizzoLimite(indirizzo)
    const t = this.now()
    const f = this.fails.get(address)
    if (f && f.count >= MAX_TENTATIVI && t - f.since < BLOCCO_MS) return null
    const login = splitLogin(user, password)
    let ok: string | null = null
    const d = this.find(login.user)
    if (d) {
      const got = await scryptAsync(login.password, d.salt, 32)
      const want = Buffer.from(d.hash, 'hex')
      if (got.length === want.length && timingSafeEqual(got, want) && this.djs.includes(d)) {
        ok = d.name
        d.lastSeen = t
        this.save()
      }
    } else if (this.legacy.password && login.user === this.legacy.user && sameSecret(login.password, this.legacy.password)) {
      ok = ''
    }
    if (ok === null) {
      const cur = f && t - f.since < BLOCCO_MS ? f : { count: 0, since: t }
      cur.count++
      this.fails.set(address, cur)
      // elenco troppo lungo: si tolgono i blocchi scaduti (non tutti, se no chi tenta da tanti indirizzi ripartirebbe da zero)
      if (this.fails.size > 5000) for (const [k, v] of this.fails) if (t - v.since >= BLOCCO_MS) this.fails.delete(k)
      return null
    }
    this.fails.delete(address)
    this.lastLogin = ok
    return ok
  }
}
