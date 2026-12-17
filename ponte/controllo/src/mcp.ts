/**
 * Collegamento con Claude (scelta di cristian, 17/12/2026): un piccolo server MCP di SOLA LETTURA dentro il
 * controllo, così Claude può guardare stato, registro, programmi e brani suonati da remoto, senza entrare sul
 * server né passare dal PC. Nessuno strumento cambia niente sul server.
 *
 * Indirizzo: https://DOMINIO/mcp/<chiave>. La chiave (64 caratteri a caso) la crea il server, la vede solo chi
 * ha "Impostazioni del server" nel pannello (☰ → Impostazioni → Collegamento con Claude) e si può cambiare da lì:
 * l'indirizzo vecchio smette subito di funzionare. Con la chiave sbagliata si risponde 404 come per una pagina
 * che non c'è.
 *
 * Protocollo: MCP "Streamable HTTP" senza sessioni (JSON-RPC in POST, risposta JSON), come vuole la specifica
 * 2025-06-18; GET e DELETE rispondono 405 (niente flusso SSE dal server).
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { sameSecret } from './users.ts'

export const MCP_PROTOCOLLI = ['2025-06-18', '2025-03-26', '2024-11-05']
const MAX_CORPO = 256 * 1024

export interface StrumentoMcp {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  run: (args: Record<string, unknown>) => Promise<unknown> | unknown
}

/** Chiave dell'indirizzo, salvata nella cartella dei dati (sopravvive agli aggiornamenti). */
export class ChiaveMcp {
  private chiave: string | null = null
  private readonly file: string
  constructor(file: string) {
    this.file = file
  }

  /** La chiave attuale; la prima volta la crea. */
  get(): string {
    if (this.chiave) return this.chiave
    try {
      if (existsSync(this.file)) {
        const k = String((JSON.parse(readFileSync(this.file, 'utf8')) as { chiave?: unknown }).chiave ?? '')
        if (/^[0-9a-f]{64}$/.test(k)) return (this.chiave = k)
      }
    } catch {
      // file rovinato: se ne fa una nuova
    }
    return this.cambia()
  }

  /** Chiave nuova: l'indirizzo vecchio non funziona più. */
  cambia(): string {
    const k = randomBytes(32).toString('hex')
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify({ chiave: k, creata: new Date().toISOString() }), { mode: 0o600 })
    renameSync(tmp, this.file)
    this.chiave = k
    return k
  }

  /** La chiave scritta nell'indirizzo è quella giusta (confronto a tempo costante). */
  valida(k: string): boolean {
    return /^[0-9a-f]{64}$/.test(k) && sameSecret(k, this.get())
  }
}

interface Richiesta {
  jsonrpc?: unknown
  id?: unknown
  method?: unknown
  params?: unknown
}

type Risposta = { jsonrpc: '2.0'; id: unknown; result?: unknown; error?: { code: number; message: string } }

/** Una richiesta JSON-RPC; null per le notifiche (nessuna risposta). */
export async function rispondiMcp(msg: Richiesta, strumenti: StrumentoMcp[], versione: string): Promise<Risposta | null> {
  const id = msg.id ?? null
  const method = typeof msg.method === 'string' ? msg.method : ''
  // notifiche (initialized, cancelled…): nessuna risposta
  if (msg.id === undefined) return null
  const ok = (result: unknown): Risposta => ({ jsonrpc: '2.0', id, result })
  const errore = (code: number, message: string): Risposta => ({ jsonrpc: '2.0', id, error: { code, message } })
  if (msg.jsonrpc !== '2.0' || !method) return errore(-32600, 'richiesta non valida')
  const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>
  switch (method) {
    case 'initialize': {
      const chiesto = String(params.protocolVersion ?? '')
      return ok({
        protocolVersion: MCP_PROTOCOLLI.includes(chiesto) ? chiesto : MCP_PROTOCOLLI[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'radio-ponte', title: 'Server della radio (sola lettura)', version: versione || '0' },
        instructions:
          'Server della radio (ponte): solo letture. Orari in UTC (ISO); la radio è in Italia (Europe/Rome). ' +
          'Per capire un problema parti da stato_server, poi registro_server con "cerca" (es. "puntate", "esterna", "errore").'
      })
    }
    case 'ping':
      return ok({})
    case 'tools/list':
      return ok({ tools: strumenti.map(({ name, description, inputSchema }) => ({ name, description, inputSchema, annotations: { readOnlyHint: true } })) })
    case 'tools/call': {
      const s = strumenti.find((x) => x.name === params.name)
      if (!s) return errore(-32602, `strumento sconosciuto: ${String(params.name)}`)
      const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>
      try {
        const r = await s.run(args)
        return ok({ content: [{ type: 'text', text: typeof r === 'string' ? r : JSON.stringify(r, null, 1) }] })
      } catch (e) {
        return ok({ content: [{ type: 'text', text: `Errore: ${e instanceof Error ? e.message : String(e)}` }], isError: true })
      }
    }
    default:
      return errore(-32601, `metodo non disponibile: ${method}`)
  }
}

function leggiCorpo(req: IncomingMessage): Promise<string> {
  return new Promise((ok, ko) => {
    let n = 0
    const parti: Buffer[] = []
    req.on('data', (c: Buffer) => {
      n += c.length
      if (n > MAX_CORPO) {
        ko(new Error('richiesta troppo grande'))
        req.destroy()
        return
      }
      parti.push(c)
    })
    req.on('end', () => ok(Buffer.concat(parti).toString('utf8')))
    req.on('error', ko)
  })
}

function manda(res: ServerResponse, status: number, body?: unknown, extra: Record<string, string> = {}): void {
  res.writeHead(status, { 'Cache-Control': 'no-store', ...(body === undefined ? {} : { 'Content-Type': 'application/json; charset=utf-8' }), ...extra })
  res.end(body === undefined ? undefined : JSON.stringify(body))
}

/**
 * Gestisce /mcp/<chiave>. Restituisce false se l'indirizzo non è del collegamento con Claude (lo gestisce il
 * resto del server).
 */
export async function gestisciMcp(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  chiave: ChiaveMcp,
  strumenti: () => StrumentoMcp[],
  versione: () => string
): Promise<boolean> {
  const m = /^\/mcp\/([^/]+)\/?$/.exec(path)
  if (!m && path !== '/mcp' && path !== '/mcp/') return false
  if (!m || !chiave.valida(m[1])) {
    manda(res, 404, { error: 'non trovato' })
    return true
  }
  if (req.method !== 'POST') {
    manda(res, 405, { error: 'usa POST' }, { Allow: 'POST' })
    return true
  }
  let corpo: unknown
  try {
    corpo = JSON.parse(await leggiCorpo(req))
  } catch {
    manda(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON non valido' } })
    return true
  }
  const elenco = strumenti()
  if (Array.isArray(corpo)) {
    const r = (await Promise.all(corpo.map((x) => rispondiMcp(x as Richiesta, elenco, versione())))).filter((x) => x !== null)
    if (!r.length) manda(res, 202)
    else manda(res, 200, r)
    return true
  }
  const r = await rispondiMcp((corpo ?? {}) as Richiesta, elenco, versione())
  if (r === null) manda(res, 202)
  else manda(res, 200, r)
  return true
}
