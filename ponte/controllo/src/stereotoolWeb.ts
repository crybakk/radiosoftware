/**
 * Pagina di Stereo Tool aperta dal pannello (richiesta di cristian del 18/12/2026: "dammi l'interfaccia di Stereo
 * Tool"). La libreria di Stereo Tool dentro Liquidsoap ha una sua pagina web (porta 8080, solo nella rete interna di
 * Docker, mai aperta su internet): qui il controllo la passa al browser su https://DOMINIO/stereotool/, solo a chi
 * è entrato nel pannello con la funzione Impostazioni del server.
 *
 * Provato con la libreria vera (Stereo Tool 11.08 in Liquidsoap 2.3.3): la pagina sa di stare dietro un indirizzo che
 * contiene "stereotool" e chiede tutto sotto /stereotool/ (anche il websocket /stereotool/websocket/); la libreria
 * accetta questi indirizzi così come sono, quindi si passano senza cambiarli.
 */
import { request, type IncomingMessage, type ServerResponse } from 'node:http'
import { connect } from 'node:net'
import type { Duplex } from 'node:stream'

export const PREFISSO = '/stereotool'

export function eStereoTool(pathname: string): boolean {
  return pathname === PREFISSO || pathname.startsWith(`${PREFISSO}/`)
}

/** Intestazioni da non passare a Stereo Tool: il cookie della sessione del pannello resta al pannello. */
function intestazioni(req: IncomingMessage, host: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue
    if (['cookie', 'authorization', 'host', 'x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'x-real-ip'].includes(k)) continue
    out[k] = v
  }
  out.host = host
  return out
}

function destinazione(base: string): { host: string; port: number } {
  const u = new URL(base)
  return { host: u.hostname, port: Number(u.port) || 80 }
}

/** Pagina, file e comandi (HTTP). */
export function passaHttp(base: string, req: IncomingMessage, res: ServerResponse, path: string): void {
  // /stereotool senza la barra: la pagina calcola i suoi indirizzi dalla barra finale
  if (path === PREFISSO) {
    res.writeHead(302, { Location: `${PREFISSO}/`, 'Cache-Control': 'no-cache' })
    return void res.end()
  }
  const { host, port } = destinazione(base)
  const su = request({ host, port, path, method: req.method, headers: intestazioni(req, `${host}:${port}`), timeout: 15_000 }, (r) => {
    const h = { ...r.headers }
    // la pagina di Stereo Tool non deve finire dentro altri siti
    h['x-frame-options'] = 'SAMEORIGIN'
    h['cache-control'] = 'no-store'
    res.writeHead(r.statusCode ?? 502, h)
    r.pipe(res)
  })
  const errore = (): void => {
    if (res.headersSent) return void res.destroy()
    res.writeHead(502, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(PAGINA_SPENTA)
  }
  su.on('timeout', () => su.destroy(new Error('timeout')))
  su.on('error', errore)
  req.pipe(su)
}

/** Websocket della pagina (valori e indicatori in diretta). */
export function passaWebsocket(base: string, req: IncomingMessage, socket: Duplex, head: Buffer, path: string): void {
  const { host, port } = destinazione(base)
  const su = connect(port, host, () => {
    const h = intestazioni(req, `${host}:${port}`)
    let testa = `${req.method ?? 'GET'} ${path} HTTP/1.1\r\n`
    for (const [k, v] of Object.entries(h)) for (const x of Array.isArray(v) ? v : [v]) testa += `${k}: ${x}\r\n`
    su.write(`${testa}\r\n`)
    if (head.length) su.write(head)
    su.pipe(socket)
    socket.pipe(su)
  })
  su.setTimeout(0)
  su.on('error', () => socket.destroy())
  socket.on('error', () => su.destroy())
  socket.on('close', () => su.destroy())
  su.on('close', () => socket.destroy())
}

const PAGINA_SPENTA = `<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Stereo Tool</title>
<style>body{font-family:system-ui,sans-serif;background:#111;color:#eee;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}div{max-width:32em;padding:1.5em;text-align:center}a{color:#8cf}</style></head>
<body><div><h1>Stereo Tool non è acceso</h1><p>La pagina di Stereo Tool si apre solo quando in onda c'è Stereo Tool.</p>
<p>Nel pannello: ☰ → Impostazioni server → Processore audio: scegli <b>stereotool</b> e carica un preset. Se l'hai appena acceso, aspetta qualche secondo e ricarica questa pagina.</p>
<p><a href="/dashboard">Torna al pannello</a></p></div></body></html>`
