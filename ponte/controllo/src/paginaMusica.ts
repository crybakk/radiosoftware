/**
 * Server standalone: la pagina Musica del pannello (libreria, playlist, jingle, SIAE, notiziari, voce, backup).
 * I file della pagina stanno in pannello/musica (li prepara scripts/prepara-standalone.sh dalle schermate della regia);
 * le sue richieste vanno al motore musicale sulla rete interna, qui si controlla solo chi le fa.
 */
import { request, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8'
}

/** Dal percorso pubblico (/api/motore/...) a quello del motore, o null se non è previsto. */
export function percorsoMotore(metodo: string, pathname: string): string | null {
  const p = pathname.slice('/api/motore'.length)
  if (metodo === 'POST' && /^\/api\/[A-Za-z]+$/.test(p)) return p
  if (metodo === 'GET' && /^\/media\/(track\/\d+|file\/[^/]+)$/.test(p)) return p
  if (metodo === 'PUT' && p === '/carica') return p
  return null
}

/** Passa la richiesta al motore e la risposta al browser, senza tenere in memoria né l'una né l'altra. */
export function passaAlMotore(req: IncomingMessage, res: ServerResponse, d: { base: string; token: string; percorso: string }): Promise<void> {
  return new Promise((fine) => {
    const errore = (status: number, testo: string): void => {
      if (res.headersSent) res.destroy()
      else {
        const dati = Buffer.from(JSON.stringify({ error: testo }))
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': dati.length })
        res.end(dati)
      }
      req.resume()
      fine()
    }
    const headers: Record<string, string> = { authorization: `Bearer ${d.token}` }
    for (const h of ['content-length', 'content-type', 'transfer-encoding', 'range']) {
      const v = req.headers[h]
      if (typeof v === 'string') headers[h] = v
    }
    const su = request(d.base + d.percorso, { method: req.method, headers }, (r) => {
      const out: Record<string, string> = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
      for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
        const v = r.headers[h]
        if (typeof v === 'string') out[h] = v
      }
      res.writeHead(r.statusCode ?? 502, out)
      r.pipe(res)
      r.on('error', () => res.destroy())
      res.on('close', () => {
        r.destroy()
        fine()
      })
    })
    su.on('error', () => errore(503, 'Il motore della musica si sta avviando: riprova tra un minuto.'))
    // chi carica chiude la pagina a metà: anche il motore butta via il pezzo arrivato
    req.on('close', () => {
      if (!req.complete) su.destroy()
    })
    req.pipe(su)
  })
}

/** File della pagina (/musica/...): null = non c'è (server normale, o nome non previsto). */
export async function filePagina(cartella: string, pathname: string): Promise<{ dati: Buffer; tipo: string; fisso: boolean } | null> {
  const nome = pathname === '/musica/' ? 'index.html' : pathname.slice('/musica/'.length)
  if (!/^(assets\/)?[\w-][\w.-]*$/.test(nome)) return null
  const dati = await readFile(join(cartella, nome)).catch(() => null)
  // i file in assets hanno un nome che cambia a ogni versione
  return dati && { dati, tipo: MIME[extname(nome)] ?? 'application/octet-stream', fisso: nome.startsWith('assets/') }
}
