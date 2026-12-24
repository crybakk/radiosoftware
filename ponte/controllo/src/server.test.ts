// Prove del servizio di controllo completo: si avvia il vero server.ts in un processo separato.
import { afterEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { connect } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { mkdirSync, writeFileSync } from 'node:fs'
import { coverKey } from './copertine.ts'

const TOKEN = 'abcdefghijklmnopqrstuvwxyz0123'
const SERVER = join(dirname(fileURLToPath(import.meta.url)), 'server.ts')
// chiave di attivazione di prova (coppia di chiavi creata al momento)
const CHIAVE_PROVE = join(dirname(fileURLToPath(import.meta.url)), '..', 'prove', 'chiave-prove.mjs')
let procs: ChildProcess[] = []
// sotto 32768: da lì in su Linux dà le porte ai collegamenti in uscita, che potrebbero occupare quella scelta
let portBase = 21000 + Math.floor(Math.random() * 10000)

async function startServer(
  extra: Record<string, string> = {}
): Promise<{ port: number; internal: number; music: string; proc: ChildProcess; exited: Promise<number | null> }> {
  const port = portBase++
  const internal = portBase++
  const music = mkdtempSync(join(tmpdir(), 'ponte-musica-'))
  const proc = spawn(process.execPath, ['--import', CHIAVE_PROVE, SERVER], {
    env: {
      ...process.env,
      CONTROLLO_TOKEN: TOKEN,
      CARTELLA_DATI: mkdtempSync(join(tmpdir(), 'ponte-')),
      CONTROLLO_PORTA: String(port),
      CONTROLLO_PORTA_INTERNA: String(internal),
      LIQUIDSOAP_INTERNO: 'http://127.0.0.1:1',
      PANNELLO_ADMIN_PASSWORD: 'adminadmin',
      CARTELLA_MUSICA: music,
      ...extra
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  procs.push(proc)
  const exited = new Promise<number | null>((r) => proc.on('exit', (c) => r(c)))
  await new Promise<void>((res, rej) => {
    proc.stdout!.on('data', (d) => String(d).includes('in ascolto sulla porta') && res())
    proc.on('exit', () => rej(new Error('il server si è fermato alla partenza')))
  })
  return { port, internal, music, proc, exited }
}

afterEach(() => {
  for (const p of procs) p.kill('SIGKILL')
  procs = []
})

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const died = (exited: Promise<number | null>, ms = 1500) =>
  Promise.race([exited.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))])

/** Richiesta scritta a mano; restituisce la prima riga della risposta ('' se la connessione si chiude senza risposta). */
function rawRequest(port: number, text: string): Promise<string> {
  return new Promise((res) => {
    let out = ''
    const s = connect(port, '127.0.0.1', () => s.write(text))
    s.on('error', () => res(out.split('\r\n')[0]))
    s.on('data', (d) => {
      out += d
      s.destroy()
      res(out.split('\r\n')[0])
    })
    s.on('close', () => res(out.split('\r\n')[0]))
  })
}

async function login(port: number, name: string, password: string): Promise<{ status: number; cookie?: string }> {
  const r = await fetch(`http://127.0.0.1:${port}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, password })
  })
  const sc = r.headers.get('set-cookie') ?? undefined
  return { status: r.status, cookie: sc?.split(';')[0] }
}

function openWs(url: string, headers: Record<string, string> = {}): Promise<WebSocket> {
  return new Promise((res, rej) => {
    const ws = new WebSocket(url, { headers })
    ws.on('open', () => res(ws))
    ws.on('error', rej)
  })
}

const closed = (ws: WebSocket, ms = 1000): Promise<number | null> =>
  new Promise((r) => {
    if (ws.readyState === WebSocket.CLOSED) return r(-1)
    const t = setTimeout(() => r(null), ms)
    ws.on('close', (code) => {
      clearTimeout(t)
      r(code)
    })
  })

async function regia(port: number): Promise<{ ws: WebSocket; cmds: any[] }> {
  const ws = await openWs(`ws://127.0.0.1:${port}/ws/regia`)
  const cmds: any[] = []
  const ok = new Promise((r) =>
    ws.on('message', (d) => {
      const m = JSON.parse(String(d))
      if (m.t === 'cmd') cmds.push(m)
      if (m.t === 'auth-ok') r(null)
    })
  )
  ws.send(JSON.stringify({ t: 'auth', token: TOKEN }))
  await ok
  return { ws, cmds }
}

const HANDSHAKE =
  'GET /ws/pannello HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
  'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n'

describe('server senza chiave di attivazione', () => {
  it('mostra solo la pagina di attivazione e rifiuta le API', async () => {
    const { port } = await startServer({ CHIAVE_ATTIVAZIONE: '' })
    const pagina = await fetch(`http://127.0.0.1:${port}/dashboard`)
    expect(pagina.status).toBe(200)
    expect(await pagina.text()).toContain('Attiva il server')
    const api = await fetch(`http://127.0.0.1:${port}/api/nowplaying`)
    expect(api.status).toBe(403)
    const login = await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', body: JSON.stringify({ name: 'admin', password: 'adminadmin' }) })
    expect(login.status).toBe(403)
    const sbagliata = await fetch(`http://127.0.0.1:${port}/api/attivazione`, { method: 'POST', body: JSON.stringify({ chiave: 'RADIO1.abc.def' }) })
    expect(sbagliata.status).toBe(400)
    expect((await sbagliata.json()).error).toMatch(/non valida/)
    expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200)
  })
})

describe('il ponte non cade per richieste anonime malformate', () => {
  it('GET "//" riceve una risposta e il processo resta vivo', async () => {
    const { port, exited } = await startServer()
    expect(await rawRequest(port, 'GET // HTTP/1.1\r\nHost: x\r\n\r\n')).toMatch(/^HTTP\/1\.1 \d+/)
    expect(await died(exited)).toBe(false)
  })

  it('WS /ws/regia: messaggi "null", numeri e liste senza autenticazione', async () => {
    const { port, exited } = await startServer()
    const ws = await openWs(`ws://127.0.0.1:${port}/ws/regia`)
    ws.on('error', () => {})
    for (const m of ['null', '3', '[]', '"x"']) ws.send(m)
    expect(await died(exited)).toBe(false)
  })

  it('WS /ws/pannello: messaggio "null" da un pannello collegato', async () => {
    const { port, exited } = await startServer()
    const admin = await login(port, 'admin', 'adminadmin')
    const ws = await openWs(`ws://127.0.0.1:${port}/ws/pannello`, { Cookie: admin.cookie! })
    for (const m of ['null', '3', '{"t":"cmd","id":"a","cmd":null}']) ws.send(m)
    expect(await died(exited)).toBe(false)
    expect(ws.readyState).toBe(WebSocket.OPEN)
  })

  it('cookie di sessione con codifica non valida (%E0): rifiutato, processo vivo', async () => {
    const { port, exited } = await startServer()
    expect(await rawRequest(port, HANDSHAKE + 'Cookie: sessione=%E0\r\n\r\n')).toBe('HTTP/1.1 401 Unauthorized')
    expect(await died(exited)).toBe(false)
  })

  it('cookie sessione=constructor / __proto__: rifiutato, processo vivo', async () => {
    const { port, exited } = await startServer()
    for (const t of ['constructor', '__proto__', 'toString']) {
      expect(await rawRequest(port, HANDSHAKE + `Cookie: sessione=${t}\r\n\r\n`)).toBe('HTTP/1.1 401 Unauthorized')
      const io = await fetch(`http://127.0.0.1:${port}/api/io`, { headers: { Cookie: `sessione=${t}` } })
      expect(io.status).toBe(401)
    }
    expect(await died(exited)).toBe(false)
  })
})

describe('pagine: player pubblico su / e pannello su /dashboard', () => {
  it('serve le pagine giuste e porta i vecchi indirizzi a quelle nuove', async () => {
    const { port } = await startServer()
    const base = `http://127.0.0.1:${port}`
    const home = await fetch(`${base}/`)
    expect(home.status).toBe(200)
    const homeHtml = await home.text()
    expect(homeHtml).toContain('/player.js')
    expect(homeHtml).not.toContain('login-form')
    // niente numero di ascoltatori sul player pubblico (scelta di cristian)
    expect(homeHtml).not.toContain('listeners')
    expect(await (await fetch(`${base}/player.js`)).text()).not.toContain('listeners')
    for (const p of ['/dashboard', '/dashboard/']) {
      const r = await fetch(base + p)
      expect(r.status).toBe(200)
      const html = await r.text()
      expect(html).toContain('login-form')
      expect(html).toContain('/navigazione.js')
    }
    // HEAD (anteprime dei link, monitor di disponibilità): 200 senza corpo, non 404
    for (const p of ['/', '/dashboard']) {
      const h = await fetch(base + p, { method: 'HEAD' })
      expect(h.status).toBe(200)
      expect(h.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    }
    // vecchi indirizzi pubblici di AzuraCast (nome breve predefinito "radio", oppure 1)
    for (const [from, to] of [['/public/radio', '/'], ['/public/1/', '/'], ['/public/radio/history', '/'], ['/public/radio/podcasts', '/podcast.html']]) {
      const r = await fetch(base + from, { redirect: 'manual' })
      expect(r.status).toBe(302)
      expect(r.headers.get('location')).toBe(to)
    }
    const emb = await fetch(`${base}/public/radio/embed`)
    expect(emb.status).toBe(200)
    expect(emb.headers.get('content-security-policy')).toContain('frame-ancestors *')
    expect(await emb.text()).toContain('/player.js')
    const pls = await fetch(`${base}/public/radio/playlist.pls`)
    expect(pls.headers.get('content-type')).toBe('audio/x-scpls')
    expect(await pls.text()).toContain('[playlist]')
    expect(await (await fetch(`${base}/public/1/playlist.m3u`)).text()).toContain('#EXTM3U')
    expect((await fetch(`${base}/public/altra`, { redirect: 'manual' })).status).toBe(404)
    for (const [from, to] of [['/index.html', '/dashboard'], ['/ascolta.html', '/'], ['/player.html', '/']]) {
      const r = await fetch(base + from, { redirect: 'manual' })
      expect(r.status).toBe(302)
      expect(r.headers.get('location')).toBe(to)
    }
    // la guida senza accesso rimanda al pannello
    const g = await fetch(`${base}/guida`, { redirect: 'manual' })
    expect(g.headers.get('location')).toBe('/dashboard')
    for (const f of ['/player.js', '/pubblico.css', '/podcast.html', '/pannello.css', '/ospite.html']) expect((await fetch(base + f)).status).toBe(200)
    expect((await fetch(`${base}/dashboard/altro`)).status).toBe(404)
  })
})

describe('player installabile come app', () => {
  it('manifest con il nome della radio, icone, service worker e pulsante Installa', async () => {
    const { port } = await startServer({ NOME_RADIO: 'Radio Attiva Informazione' })
    const base = `http://127.0.0.1:${port}`
    const html = await (await fetch(`${base}/`)).text()
    expect(html).toContain('rel="manifest" href="/manifest.webmanifest"')
    expect(html).toContain('/installa.js')
    expect(html).toContain('apple-touch-icon')
    const r = await fetch(`${base}/manifest.webmanifest`)
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toContain('application/manifest+json')
    const m = await r.json()
    expect(m.name).toBe('Radio Attiva Informazione')
    expect(m.short_name.length).toBeLessThanOrEqual(12)
    expect(m.display).toBe('standalone')
    expect(m.start_url.startsWith('/')).toBe(true)
    // senza logo: icone di base, PNG veri delle misure dichiarate
    for (const i of m.icons) {
      const png = Buffer.from(await (await fetch(base + i.src)).arrayBuffer())
      expect(png.subarray(1, 4).toString()).toBe('PNG')
      expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(i.sizes)
    }
    expect((await fetch(`${base}/apple-touch-icon.png`)).headers.get('content-type')).toBe('image/png')
    const sw = await fetch(`${base}/sw.js`)
    expect(sw.status).toBe(200)
    expect(sw.headers.get('content-type')).toContain('javascript')
    expect((await fetch(`${base}/installa.js`)).status).toBe(200)
  })
})

describe('copertine dei brani in onda', () => {
  it('copertina già trovata: nel titolo in onda e servita da /api/copertina', async () => {
    const dati = mkdtempSync(join(tmpdir(), 'ponte-'))
    const key = coverKey('Vasco Rossi', 'Albachiara')
    mkdirSync(join(dati, 'copertine'))
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(50)])
    writeFileSync(join(dati, 'copertine', `${key}.jpg`), jpeg)
    const { port } = await startServer({ CARTELLA_DATI: dati })
    const base = `http://127.0.0.1:${port}`
    await fetch(`${base}/api/metadata`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ artist: 'Vasco Rossi', title: 'Albachiara' }) })
    const np = (await (await fetch(`${base}/api/nowplaying`)).json()) as { now_playing: { song: { art: string } } }[]
    expect(np[0].now_playing.song.art).toBe(`${base}/api/copertina/${key}.jpg`)
    const img = await fetch(`${base}/api/copertina/${key}.jpg`)
    expect(img.status).toBe(200)
    expect(img.headers.get('content-type')).toBe('image/jpeg')
    expect(Buffer.from(await img.arrayBuffer()).equals(jpeg)).toBe(true)
    expect((await fetch(`${base}/api/copertina/${'0'.repeat(32)}.jpg`)).status).toBe(404)
    expect((await fetch(`${base}/api/copertina/abc.jpg`)).status).not.toBe(200)
  })
})

describe('ruoli e sessioni del pannello', () => {
  async function setup() {
    const { port } = await startServer()
    const base = `http://127.0.0.1:${port}`
    const studio = await regia(port)
    const admin = await login(port, 'admin', 'adminadmin')
    const post = (body: unknown) =>
      fetch(`${base}/api/utenti`, {
        method: 'POST',
        headers: { Cookie: admin.cookie!, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      })
    expect((await post({ name: 'mario', role: 'conduttore', password: 'password1' })).status).toBe(200)
    const mario = await login(port, 'mario', 'password1')
    const panel = await openWs(`ws://127.0.0.1:${port}/ws/pannello`, { Cookie: mario.cookie! })
    return { port, base, studio, admin, post, mario, panel }
  }

  it('cambiando ruolo (senza cambiare password) il pannello aperto viene chiuso e non comanda più', async () => {
    const { port, base, studio, post, mario, panel } = await setup()
    const code = closed(panel)
    expect((await post({ name: 'mario', role: 'ospite' })).status).toBe(200)
    expect(await code).toBe(4002) // non 4003: la sessione resta valida e il pannello si ricollega
    const io = await (await fetch(`${base}/api/io`, { headers: { Cookie: mario.cookie! } })).json()
    expect(io.user.role).toBe('ospite')
    // ricollegato, ha il ruolo nuovo
    const again = await openWs(`ws://127.0.0.1:${port}/ws/pannello`, { Cookie: mario.cookie! })
    const replies: any[] = []
    again.on('message', (d) => replies.push(JSON.parse(String(d))))
    again.send(JSON.stringify({ t: 'cmd', id: 'x', cmd: { type: 'stop' } }))
    await wait(200)
    expect(studio.cmds).toEqual([])
    expect(replies.find((m) => m.t === 'reply')).toMatchObject({ id: 'x', ok: false })
  })

  it("un amministratore non può cambiare il proprio ruolo (la password sì)", async () => {
    const { base, admin, post } = await setup()
    expect((await post({ name: 'mario', role: 'amministratore' })).status).toBe(200)
    const r = await post({ name: 'admin', role: 'conduttore' })
    expect(r.status).toBe(400)
    expect((await r.json()).error).toMatch(/tuo ruolo/)
    const list = await (await fetch(`${base}/api/utenti`, { headers: { Cookie: admin.cookie! } })).json()
    expect(list.users.find((u: any) => u.name === 'admin').role).toBe('amministratore')
    expect((await post({ name: 'admin', role: 'amministratore', password: 'adminadmin2' })).status).toBe(200)
  })

  it("funzioni per utente: l'amministratore le cambia, il pannello si ricollega e il server le rispetta", async () => {
    const { base, admin, mario, panel } = await setup()
    const funz = (name: string, funzioni: string[]) =>
      fetch(`${base}/api/utenti/funzioni`, {
        method: 'POST',
        headers: { Cookie: admin.cookie!, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, funzioni })
      })
    const list = await (await fetch(`${base}/api/utenti`, { headers: { Cookie: admin.cookie! } })).json()
    expect(list.funzioni.map((f: any) => f.id)).toContain('regia')
    expect(list.users.find((u: any) => u.name === 'mario').funzioni).toContain('ascoltatori')
    const code = closed(panel)
    const r = await funz('mario', ['regia', 'impostazioni'])
    expect(r.status).toBe(200)
    expect((await r.json()).user).toMatchObject({ funzioni: ['regia', 'impostazioni'], personalizzato: true })
    expect(await code).toBe(4002)
    // senza Ascoltatori: niente statistiche; con Impostazioni: le vede
    expect((await fetch(`${base}/api/ascoltatori`, { headers: { Cookie: mario.cookie! } })).status).toBe(403)
    expect((await fetch(`${base}/api/impostazioni`, { headers: { Cookie: mario.cookie! } })).status).not.toBe(403)
    // ma non gestisce gli utenti, né le proprie funzioni
    expect((await fetch(`${base}/api/utenti`, { headers: { Cookie: mario.cookie! } })).status).toBe(403)
    expect((await funz('admin', ['regia'])).status).toBe(400)
    expect((await funz('nessuno', ['regia'])).status).toBe(404)
  })

  it('eliminando un utente il suo pannello viene chiuso', async () => {
    const { base, admin, panel } = await setup()
    const code = closed(panel)
    const r = await fetch(`${base}/api/utenti/mario`, { method: 'DELETE', headers: { Cookie: admin.cookie! } })
    expect(r.status).toBe(200)
    expect(await code).toBe(4003)
  })

  it("l'uscita chiude i WebSocket aperti con quella sessione (e solo quelli)", async () => {
    const { port, base, mario, panel } = await setup()
    const other = await login(port, 'mario', 'password1')
    const otherWs = await openWs(`ws://127.0.0.1:${port}/ws/pannello`, { Cookie: other.cookie! })
    const code = closed(panel)
    await fetch(`${base}/api/logout`, { method: 'POST', headers: { Cookie: mario.cookie! } })
    expect(await code).toBe(4003)
    await wait(100)
    expect(otherWs.readyState).toBe(WebSocket.OPEN)
  })
})

describe('invito di un nuovo utente con un link', () => {
  it("l'amministratore crea il link, l'invitato sceglie la password ed entra; il link non vale una seconda volta", async () => {
    const { port } = await startServer()
    const base = `http://127.0.0.1:${port}`
    const admin = await login(port, 'admin', 'adminadmin')
    const headers = { 'Content-Type': 'application/json', Cookie: admin.cookie! }
    const r = await fetch(`${base}/api/utenti/inviti`, { method: 'POST', headers, body: JSON.stringify({ name: 'giulia', role: 'conduttore' }) })
    expect(r.status).toBe(200)
    const { invite } = await r.json()
    const list = await (await fetch(`${base}/api/utenti`, { headers })).json()
    expect(list.invites.map((i: any) => i.name)).toEqual(['giulia'])

    // senza accesso non si creano inviti
    expect((await fetch(`${base}/api/utenti/inviti`, { method: 'POST', body: JSON.stringify({ name: 'x1', role: 'amministratore' }) })).status).toBe(401)

    const info = await fetch(`${base}/api/invito?t=${invite.token}`)
    expect(info.status).toBe(200)
    expect(await info.json()).toMatchObject({ name: 'giulia', role: 'conduttore' })
    expect((await fetch(`${base}/invito.html`)).status).toBe(200)

    const ok = await fetch(`${base}/api/invito`, { method: 'POST', body: JSON.stringify({ t: invite.token, password: 'password-giulia' }) })
    expect(ok.status).toBe(200)
    const cookie = ok.headers.get('set-cookie')!.split(';')[0]
    const io = await (await fetch(`${base}/api/io`, { headers: { Cookie: cookie } })).json()
    expect(io.user).toMatchObject({ name: 'giulia', role: 'conduttore' })
    // primo accesso: benvenuto; visto, non torna più
    expect(io.benvenuto).toBe(true)
    expect((await fetch(`${base}/api/io/benvenuto`, { method: 'POST', headers: { Cookie: cookie } })).status).toBe(200)
    expect((await (await fetch(`${base}/api/io`, { headers: { Cookie: cookie } })).json()).benvenuto).toBe(false)
    expect((await fetch(`${base}/api/io/benvenuto`, { method: 'POST' })).status).toBe(401)
    expect((await login(port, 'giulia', 'password-giulia')).status).toBe(200)

    const again = await fetch(`${base}/api/invito`, { method: 'POST', body: JSON.stringify({ t: invite.token, password: 'altra-password' }) })
    expect(again.status).toBe(404)
    expect((await login(port, 'giulia', 'altra-password')).status).toBe(401)
  })

  it('un conduttore non può invitare', async () => {
    const { port } = await startServer()
    const base = `http://127.0.0.1:${port}`
    const admin = await login(port, 'admin', 'adminadmin')
    await fetch(`${base}/api/utenti`, { method: 'POST', headers: { Cookie: admin.cookie! }, body: JSON.stringify({ name: 'mario', role: 'conduttore', password: 'password1' }) })
    const mario = await login(port, 'mario', 'password1')
    const r = await fetch(`${base}/api/utenti/inviti`, { method: 'POST', headers: { Cookie: mario.cookie! }, body: JSON.stringify({ name: 'nuovo', role: 'amministratore' }) })
    expect(r.status).toBe(403)
  })

  it('link inventati: dopo 5 tentativi al minuto si aspetta', async () => {
    const { port } = await startServer()
    const codes: number[] = []
    for (let i = 0; i < 6; i++) codes.push((await fetch(`http://127.0.0.1:${port}/api/invito?t=inventato${i}`)).status)
    expect(codes).toEqual([404, 404, 404, 404, 404, 429])
  })
})

describe('accesso al pannello', () => {
  it('il limite di 5 tentativi al minuto per indirizzo regge anche a richieste in parallelo', async () => {
    const { port } = await startServer()
    // intestazioni subito e corpo dopo: prima tutte le richieste passavano il controllo
    const body = JSON.stringify({ name: 'admin', password: 'password-sbagliata' })
    const one = () =>
      new Promise<number>((res) => {
        const s = connect(port, '127.0.0.1', () => {
          s.write(`POST /api/login HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`)
          setTimeout(() => s.write(body), 300)
        })
        let out = ''
        s.on('data', (d) => (out += d))
        s.on('end', () => res(Number(out.split(' ')[1])))
        s.on('error', () => res(0))
      })
    const results = await Promise.all(Array.from({ length: 30 }, one))
    expect(results.filter((r) => r === 401).length).toBeLessThanOrEqual(5)
    expect(results.filter((r) => r === 429).length).toBeGreaterThanOrEqual(25)
  }, 20_000)

  it('gli accessi riusciti non consumano tentativi', async () => {
    const { port } = await startServer()
    for (let i = 0; i < 4; i++) expect((await login(port, 'admin', 'sbagliata!')).status).toBe(401)
    for (let i = 0; i < 6; i++) expect((await login(port, 'admin', 'adminadmin')).status).toBe(200)
    expect((await login(port, 'admin', 'sbagliata!')).status).toBe(401)
    expect((await login(port, 'admin', 'adminadmin')).status).toBe(429)
  }, 20_000)
})

describe('backup', () => {
  it('due invii nello stesso istante non si mescolano e il download funziona', async () => {
    const { port } = await startServer()
    const base = `http://127.0.0.1:${port}`
    const auth = { Authorization: `Bearer ${TOKEN}` }
    const a = Buffer.alloc(200_000, 1)
    const b = Buffer.alloc(200_000, 2)
    const put = (data: Buffer) => fetch(`${base}/api/backup`, { method: 'PUT', headers: auth, body: new Uint8Array(data) }).then((r) => r.json())
    const [ra, rb] = await Promise.all([put(a), put(b)])
    expect(ra.ok && rb.ok).toBe(true)
    const list = await (await fetch(`${base}/api/backup`, { headers: auth })).json()
    for (const { name } of list) {
      const got = Buffer.from(await (await fetch(`${base}/api/backup/${name}`, { headers: auth })).arrayBuffer())
      expect(got.length).toBe(200_000)
      // ogni copia è tutta di un invio, non un miscuglio dei due
      expect(got.equals(a) || got.equals(b)).toBe(true)
    }
  })

  it('token sbagliato o di lunghezza diversa: 401', async () => {
    const { port } = await startServer()
    for (const t of ['x', TOKEN.slice(0, -1) + 'X', TOKEN + 'X']) {
      const r = await fetch(`http://127.0.0.1:${port}/api/backup`, { headers: { Authorization: `Bearer ${t}` } })
      expect(r.status).toBe(401)
    }
  })
})

describe('disco quasi pieno', () => {
  it('caricamenti, libreria della regia e backup rifiutati con 507 e il motivo; allarme aperto', async () => {
    const { port, exited } = await startServer({ SPAZIO_MINIMO_MB: '999999999' })
    const base = `http://127.0.0.1:${port}`
    const auth = { Authorization: `Bearer ${TOKEN}` }
    const admin = await login(port, 'admin', 'adminadmin')
    const up = await fetch(`${base}/api/autonoma/carica?nome=prova.mp3`, { method: 'PUT', headers: { Cookie: admin.cookie! }, body: new Uint8Array(1000) })
    expect(up.status).toBe(507)
    expect((await up.json()).error).toMatch(/spazio sul disco/)
    const lib = await fetch(`${base}/api/libreria?id=regia/Rock/a.mp3`, { method: 'PUT', headers: auth, body: new Uint8Array(1000) })
    expect(lib.status).toBe(507)
    const bk = await fetch(`${base}/api/backup`, { method: 'PUT', headers: auth, body: new Uint8Array(1000) })
    expect(bk.status).toBe(507)
    const st = await (await fetch(`${base}/api/stato`, { headers: auth })).json()
    expect(st.alarms.map((a: { key: string }) => a.key)).toContain('disco_pieno')
    expect(await died(exited)).toBe(false)
  }, 20_000)
})

describe('prova degli annunci', () => {
  it('testo troppo lungo: 400; più di una prova ogni 5 secondi: 429', async () => {
    const { port } = await startServer()
    const admin = await login(port, 'admin', 'adminadmin')
    const prova = (text: string) =>
      fetch(`http://127.0.0.1:${port}/api/annunci/prova`, { method: 'POST', headers: { Cookie: admin.cookie!, 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) })
    const long = await prova('x'.repeat(3001))
    expect(long.status).toBe(400)
    expect((await long.json()).error).toMatch(/troppo lungo/)
    // testo vuoto: risposta 400 senza usare la voce, ma la prova conta
    expect((await prova(' ')).status).toBe(400)
    const again = await prova('Ciao')
    expect(again.status).toBe(429)
  }, 20_000)
})

describe('brani caricati dal pannello', () => {
  it('due caricamenti dello stesso file insieme: tutti e due riescono e il file non è un miscuglio', async () => {
    const { port, music } = await startServer()
    const admin = await login(port, 'admin', 'adminadmin')
    const a = Buffer.alloc(3_000_000, 1)
    const b = Buffer.alloc(3_000_000, 2)
    const put = (data: Buffer) =>
      fetch(`http://127.0.0.1:${port}/api/autonoma/carica?nome=prova.mp3`, { method: 'PUT', headers: { Cookie: admin.cookie! }, body: new Uint8Array(data) })
    const [ra, rb] = await Promise.all([put(a), put(b)])
    expect([ra.status, rb.status]).toEqual([200, 200])
    const got = readFileSync(join(music, 'caricati', 'prova.mp3'))
    expect(got.equals(a) || got.equals(b)).toBe(true)
  }, 20_000)
})

describe('titolo in onda (/api/nowplaying)', () => {
  it('durante la diretta esterna i titoli della regia (che non si sente) non vanno in onda', async () => {
    const { port, internal } = await startServer({ RICONOSCIMENTO: 'no' })
    const base = `http://127.0.0.1:${port}`
    const meta = (title: string) =>
      fetch(`${base}/api/metadata`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ artist: 'Regia', title })
      })
    await meta('Prima')
    const ev = await fetch(`http://127.0.0.1:${internal}/internal/event`, { method: 'POST', body: JSON.stringify({ kind: 'esterna_collegata' }) })
    expect(ev.status).toBe(200)
    await meta('Seconda')
    const np = await (await fetch(`${base}/api/nowplaying/1`)).json()
    expect(np.live.is_live).toBe(true)
    expect(np.now_playing.song.title).toBe('Prima')
  }, 20_000)
})

describe('altri indirizzi pubblici di AzuraCast (per le app)', () => {
  it('stazioni, stazione, palinsesto, stato, ora, vecchio ascolto e titolo in diretta (SSE)', async () => {
    const { port } = await startServer({ RICONOSCIMENTO: 'no', DOMINIO: 'radio.test', ICECAST_MOUNT: '/listen/radio/radio.mp3' })
    const base = `http://127.0.0.1:${port}`
    const list = await (await fetch(`${base}/api/stations`)).json()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id: 1, shortcode: 'radio', listen_url: 'https://radio.test/listen/radio/radio.mp3' })
    expect(await (await fetch(`${base}/api/station/1`)).json()).toMatchObject({ shortcode: 'radio' })
    expect((await fetch(`${base}/api/station/altra`)).status).toBe(404)
    expect(await (await fetch(`${base}/api/station/radio/schedule`)).json()).toEqual([])
    expect((await (await fetch(`${base}/api/status`)).json()).online).toBe(true)
    expect(typeof (await (await fetch(`${base}/api/time`)).json()).timestamp).toBe('number')
    const old = await fetch(`${base}/radio/8000/radio.mp3`, { redirect: 'manual' })
    expect(old.status).toBe(302)
    expect(old.headers.get('location')).toBe('https://radio.test/listen/radio/radio.mp3')
    // SSE: il primo messaggio porta il titolo in onda
    const ac = new AbortController()
    const sse = await fetch(`${base}/api/live/nowplaying/sse?cf_connect=${encodeURIComponent('{"subs":{"station:radio":{"recover":true}}}')}`, { signal: ac.signal })
    expect(sse.headers.get('content-type')).toBe('text/event-stream')
    const reader = sse.body!.getReader()
    const { value } = await reader.read()
    const msg = JSON.parse(new TextDecoder().decode(value).replace(/^data: /, ''))
    expect(msg.connect.subs['station:radio'].publications[0].data.np.station.shortcode).toBe('radio')
    ac.abort()
    expect((await fetch(`${base}/api/live/nowplaying/sse?cf_connect=${encodeURIComponent('{"subs":{"station:altra":{}}}')}`)).status).toBe(404)
  }, 20_000)
})

describe('utenti DJ delle dirette esterne', () => {
  it('l\'amministratore crea il DJ, Liquidsoap chiede l\'accesso e in onda c\'è il suo nome', async () => {
    const { port, internal } = await startServer({ RICONOSCIMENTO: 'no', ESTERNA_PORTA: '8005', DOMINIO: 'radio.test' })
    const base = `http://127.0.0.1:${port}`
    const admin = await login(port, 'admin', 'adminadmin')
    const headers = { Cookie: admin.cookie!, 'Content-Type': 'application/json' }
    const r = await (await fetch(`${base}/api/dj`, { method: 'POST', headers, body: JSON.stringify({ azione: 'nuovo', nome: 'marco' }) })).json()
    expect(r).toMatchObject({ server: 'radio.test', porta: 8005, mount: '/', djs: [{ name: 'marco' }] })
    const accesso = (user: string, password: string) =>
      fetch(`http://127.0.0.1:${internal}/internal/esterna-accesso`, { method: 'POST', body: JSON.stringify({ user, password, address: '1.2.3.4' }) })
    expect((await accesso('marco', 'sbagliata')).status).toBe(403)
    expect((await accesso('source', `marco:${r.nuovo.password}`)).status).toBe(200)
    await fetch(`http://127.0.0.1:${internal}/internal/event`, { method: 'POST', body: JSON.stringify({ kind: 'esterna_collegata', detail: '' }) })
    const np = await (await fetch(`${base}/api/nowplaying/1`)).json()
    expect(np.live).toMatchObject({ is_live: true, streamer_name: 'marco' })
    // chi non è amministratore non vede i DJ
    expect((await fetch(`${base}/api/dj`)).status).toBe(401)
    const del = await (await fetch(`${base}/api/dj`, { method: 'POST', headers, body: JSON.stringify({ azione: 'elimina', nome: 'marco' }) })).json()
    expect(del.djs).toEqual([])
  }, 20_000)
})

describe('titolo parlato (quando non suona nessun brano)', () => {
  it('la regia dice "nessun brano": va nome e slogan della radio, con il testo libero dal pannello; mai nel registro', async () => {
    const { port, internal } = await startServer({ RICONOSCIMENTO: 'no', NOME_RADIO: 'Radio Prova', DESCRIZIONE_RADIO: 'La radio di prova' })
    const base = `http://127.0.0.1:${port}`
    const auth = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }
    await fetch(`http://127.0.0.1:${internal}/internal/event`, { method: 'POST', body: JSON.stringify({ kind: 'studio_connesso' }) })
    await fetch(`${base}/api/metadata`, { method: 'POST', headers: auth, body: JSON.stringify({ artist: 'Lucio Dalla', title: 'Caruso', duration: 200 }) })
    let np = await (await fetch(`${base}/api/nowplaying/1`)).json()
    expect(np.now_playing.song.title).toBe('Caruso')
    const r = await fetch(`${base}/api/metadata`, { method: 'POST', headers: auth, body: JSON.stringify({ parlato: true }) })
    expect(await r.json()).toMatchObject({ artist: 'Radio Prova', title: 'La radio di prova' })
    np = await (await fetch(`${base}/api/nowplaying/1`)).json()
    expect(np.now_playing.song).toMatchObject({ artist: 'Radio Prova', title: 'La radio di prova' })
    expect(np.now_playing.playlist).toBe('parlato')

    // testo libero dal pannello (conduttore o amministratore): va subito in onda
    const { cookie } = await login(port, 'admin', 'adminadmin')
    const set = await fetch(`${base}/api/titolo-parlato`, {
      method: 'POST',
      headers: { Cookie: cookie!, 'Content-Type': 'application/json' },
      body: JSON.stringify({ testo: 'Speciale elezioni' })
    })
    expect(await set.json()).toMatchObject({ testo: 'Speciale elezioni', title: 'Speciale elezioni', inOnda: true, programma: null })
    np = await (await fetch(`${base}/api/nowplaying/1`)).json()
    expect(np.now_playing.song.title).toBe('Speciale elezioni')
    // la regia lo legge con il suo token
    const g = await fetch(`${base}/api/titolo-parlato`, { headers: { Authorization: `Bearer ${TOKEN}` } })
    expect((await g.json()).testo).toBe('Speciale elezioni')
    // senza accesso no
    expect((await fetch(`${base}/api/titolo-parlato`)).status).toBe(401)

    // parte un brano: torna il suo titolo
    await fetch(`${base}/api/metadata`, { method: 'POST', headers: auth, body: JSON.stringify({ artist: 'Mina', title: 'Se telefonando', duration: 180 }) })
    const st = await (await fetch(`${base}/api/titolo-parlato`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json()
    expect(st.inOnda).toBe(false)
    np = await (await fetch(`${base}/api/nowplaying/1`)).json()
    expect(np.now_playing.song.title).toBe('Se telefonando')
  }, 20_000)
})

describe('limiti e percorsi dei caricamenti', () => {
  it('file oltre i 300 MB dichiarati: risposta 413 col motivo, non connessione chiusa', async () => {
    const { port, exited } = await startServer()
    const admin = await login(port, 'admin', 'adminadmin')
    const first = await rawRequest(
      port,
      `PUT /api/autonoma/carica?nome=grande.mp3 HTTP/1.1\r\nHost: x\r\nCookie: ${admin.cookie}\r\nContent-Length: 400000000\r\n\r\nabc`
    )
    expect(first).toBe('HTTP/1.1 413 Payload Too Large')
    const backup = await rawRequest(port, `PUT /api/backup HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${TOKEN}\r\nContent-Length: 2000000000\r\n\r\nabc`)
    expect(backup).toBe('HTTP/1.1 413 Payload Too Large')
    expect(await died(exited)).toBe(false)
  })

  it('"sposta" non sovrascrive un brano diverso della regia; se è lo stesso toglie solo la copia caricata', async () => {
    const { port, music } = await startServer()
    const base = `http://127.0.0.1:${port}`
    const admin = await login(port, 'admin', 'adminadmin')
    const auth = { Authorization: `Bearer ${TOKEN}` }
    const up = (nome: string, data: Buffer) =>
      fetch(`${base}/api/autonoma/carica?nome=${nome}`, { method: 'PUT', headers: { Cookie: admin.cookie! }, body: new Uint8Array(data) })
    const putRegia = (id: string, data: Buffer) => fetch(`${base}/api/libreria?id=${encodeURIComponent(id)}`, { method: 'PUT', headers: auth, body: new Uint8Array(data) })
    const sposta = (da: string, a: string) =>
      fetch(`${base}/api/caricati/sposta`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ da, a }) })
    expect((await up('uno.mp3', Buffer.alloc(5000, 1))).status).toBe(200)
    expect((await putRegia('regia/A/uno.mp3', Buffer.alloc(9000, 2))).status).toBe(200)
    expect((await sposta('caricati/uno.mp3', 'regia/A/uno.mp3')).status).toBe(409)
    expect(readFileSync(join(music, 'regia', 'A', 'uno.mp3')).length).toBe(9000)
    expect((await up('due.mp3', Buffer.alloc(5000, 3))).status).toBe(200)
    expect((await putRegia('regia/A/due.mp3', Buffer.alloc(5000, 3))).status).toBe(200)
    const r = await sposta('caricati/due.mp3', 'regia/A/due.mp3')
    expect(r.status).toBe(200)
    expect(await r.json()).toMatchObject({ id: 'regia/A/due.mp3', size: 5000 })
    const left = await (await fetch(`${base}/api/caricati`, { headers: auth })).json()
    expect(left.map((t: { id: string }) => t.id)).toEqual(['caricati/uno.mp3'])
  })
})

describe('ospiti', () => {
  it('con un link non si aprono connessioni senza limite dallo stesso indirizzo', async () => {
    const { port } = await startServer()
    const admin = await login(port, 'admin', 'adminadmin')
    const panel = await openWs(`ws://127.0.0.1:${port}/ws/pannello`, { Cookie: admin.cookie! })
    const invite = new Promise<any>((res) =>
      panel.on('message', (d) => {
        const m = JSON.parse(String(d))
        if (m.t === 'reply' && m.id === 'i') res(m)
      })
    )
    panel.send(JSON.stringify({ t: 'guest', id: 'i', cmd: { type: 'invite', label: 'Prova' } }))
    const { ok, data } = await invite
    expect(ok).toBe(true)
    const url = `ws://127.0.0.1:${port}/ws/ospite?t=${data.token}`
    const results = await Promise.allSettled(Array.from({ length: 15 }, () => openWs(url)))
    const open = results.filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<WebSocket>[]
    expect(open).toHaveLength(10)
    // chiudendone una se ne può aprire un'altra
    open[0].value.close()
    await closed(open[0].value)
    await wait(100)
    const again = await openWs(url)
    expect(again.readyState).toBe(WebSocket.OPEN)
  })
})

describe('codice di collegamento per la regia', () => {
  it('solo gli amministratori lo vedono, e contiene token, porta SRT e frase segreta', async () => {
    const { port } = await startServer({ SRT_PORT: '9100', SRT_PASSPHRASE: 'frase-segreta-prova' })
    const base = `http://127.0.0.1:${port}`
    const admin = await login(port, 'admin', 'adminadmin')
    const url = `${base}/api/impostazioni/collegamento-regia?host=player.radio.it&porta=9443&https=1`
    expect((await fetch(url)).status).toBe(401)
    const r = await fetch(url, { headers: { Cookie: admin.cookie! } })
    expect(r.status).toBe(200)
    const j = (await r.json()) as { codice: string; locale: boolean }
    expect(j.locale).toBe(false)
    const { leggiCodice } = await import('./codiceCollegamento.ts')
    expect(leggiCodice(j.codice)).toEqual({
      ok: true,
      host: 'player.radio.it',
      controlPort: 9443,
      controlHttps: true,
      srtPort: 9100,
      passphrase: 'frase-segreta-prova',
      controlToken: TOKEN
    })
    const casa = await fetch(`${base}/api/impostazioni/collegamento-regia?host=192.168.1.51&porta=443`, { headers: { Cookie: admin.cookie! } })
    expect(((await casa.json()) as { locale: boolean }).locale).toBe(true)
  })
})

describe('parti pubbliche con i limiti (audit 07/12/2026)', () => {
  it('il ritardo HLS lo manda solo chi ascolta in HLS; il titolo in diretta (SSE) ha un massimo per indirizzo', async () => {
    const hlsDir = mkdtempSync(join(tmpdir(), 'ponte-hls-'))
    writeFileSync(join(hlsDir, 'aac_lofi.m3u8'), '#EXTM3U\n#EXT-X-TARGETDURATION:6\n')
    const { port } = await startServer({ HLS_CARTELLA: hlsDir })
    const manda = async (ua: string): Promise<boolean> =>
      ((await (await fetch(`http://127.0.0.1:${port}/api/player/ritardo`, { method: 'POST', headers: { 'User-Agent': ua }, body: JSON.stringify({ secondi: 25 }) })).json()) as { ok: boolean }).ok
    // senza aver chiesto la playlist: la misura non vale
    expect(await manda('Prova/1')).toBe(false)
    const st = (await (await fetch(`http://127.0.0.1:${port}/api/station/1`)).json()) as { shortcode: string }
    const pl = await fetch(`http://127.0.0.1:${port}/hls/${st.shortcode}/aac_lofi.m3u8`, { headers: { 'User-Agent': 'Prova/1' } })
    expect(pl.status).toBe(200)
    expect(await manda('Prova/1')).toBe(true)
    // un voto per indirizzo: un altro nome del lettore dallo stesso indirizzo non vota di nuovo
    await fetch(`http://127.0.0.1:${port}/hls/${st.shortcode}/aac_lofi.m3u8`, { headers: { 'User-Agent': 'Prova/2' } })
    expect(await manda('Prova/2')).toBe(false)

    const aperti: AbortController[] = []
    const stati: number[] = []
    for (let i = 0; i < 21; i++) {
      const c = new AbortController()
      aperti.push(c)
      stati.push((await fetch(`http://127.0.0.1:${port}/api/live/nowplaying/sse`, { signal: c.signal })).status)
    }
    expect(stati.slice(0, 20).every((s) => s === 200)).toBe(true)
    expect(stati[20]).toBe(503)
    for (const c of aperti) c.abort()
  })
})

describe('collegamento con Claude (MCP) e registro del server', () => {
  it('indirizzo dal pannello, strumenti di sola lettura, chiave sbagliata = 404, cambio indirizzo', async () => {
    const { port, internal } = await startServer({ RICONOSCIMENTO: 'no', DOMINIO: 'radio.test' })
    const base = `http://127.0.0.1:${port}`
    expect((await fetch(`${base}/api/impostazioni/claude`)).status).toBe(401)
    const admin = await login(port, 'admin', 'adminadmin')
    const h = { Cookie: admin.cookie!, 'Content-Type': 'application/json' }
    const r = await (await fetch(`${base}/api/impostazioni/claude`, { headers: h })).json()
    expect(r.dominio).toBe('radio.test')
    expect(r.percorso).toMatch(/^\/mcp\/[0-9a-f]{64}$/)
    const mcp = (path: string, body: unknown) =>
      fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) })
    expect((await mcp(`/mcp/${'0'.repeat(64)}`, { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(404)
    expect((await mcp('/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(404)
    expect((await fetch(`${base}${r.percorso}`)).status).toBe(405)
    const init = await mcp(r.percorso, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'prova', version: '1' } } })
    expect(init.status).toBe(200)
    expect((await init.json()).result.serverInfo.name).toBe('radio-ponte')
    expect((await mcp(r.percorso, { jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202)
    const tools = (await (await mcp(r.percorso, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json()).result.tools.map((t: { name: string }) => t.name)
    expect(tools).toEqual(['stato_server', 'registro_server', 'programmi_e_puntate', 'brani_suonati'])
    // un evento di Liquidsoap finisce nel registro, leggibile da remoto
    await fetch(`http://127.0.0.1:${internal}/internal/event`, { method: 'POST', body: JSON.stringify({ kind: 'esterna_collegata', detail: 'LindoDJ' }) })
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const j = await (await mcp(r.percorso, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args } })).json()
      expect(j.result.isError).toBeFalsy()
      return j.result.content[0].text as string
    }
    const reg = await call('registro_server', { cerca: 'esterna' })
    expect(reg).toContain('[evento] esterna_collegata LindoDJ')
    expect(reg).toContain('Registrazione partita: "Diretta esterna')
    const stato = JSON.parse(await call('stato_server'))
    expect(stato.esterna.dj).toBe('LindoDJ')
    expect(stato.registrazioni_in_corso).toEqual([expect.objectContaining({ programId: 'dirette-esterne' })])
    const prog = JSON.parse(await call('programmi_e_puntate', { programma: 'dirette-esterne' }))
    expect(prog[0].puntate[0].stato).toBe('registrazione')
    expect(Array.isArray(JSON.parse(await call('brani_suonati')))).toBe(true)
    // nuovo indirizzo: il vecchio non funziona più
    const nuovo = await (await fetch(`${base}/api/impostazioni/claude`, { method: 'POST', headers: { ...h, Origin: base }, body: JSON.stringify({ cambia: true }) })).json()
    expect(nuovo.percorso).not.toBe(r.percorso)
    expect((await mcp(r.percorso, { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(404)
    expect((await mcp(nuovo.percorso, { jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(200)
  }, 30_000)
})

describe('dati della regia per il server standalone', () => {
  const database = (): Buffer => {
    const f = join(mkdtempSync(join(tmpdir(), 'dati-')), 'radio.db')
    const db = new DatabaseSync(f)
    db.exec(`CREATE TABLE settings (key TEXT, value TEXT); CREATE TABLE play_log (id INTEGER); CREATE TABLE tracks (id INTEGER);
      INSERT INTO settings VALUES ('ponte', 'token-segreto'), ('voice', 'v'); INSERT INTO play_log VALUES (1); INSERT INTO tracks VALUES (7)`)
    db.close()
    return readFileSync(f)
  }
  const indirizzo = (port: number, coda = ''): string => `http://127.0.0.1:${port}/api/impostazioni/dati-regia${coda}`

  it('il server di oggi prepara la copia dal backup, senza token e registro', async () => {
    const { port } = await startServer()
    const cookie = (await login(port, 'admin', 'adminadmin')).cookie!
    const h = { cookie }
    expect((await fetch(indirizzo(port))).status).toBe(401)
    expect(await (await fetch(indirizzo(port), { headers: h })).json()).toMatchObject({ standalone: false, backup: null })
    const senza = await fetch(indirizzo(port), { method: 'POST', headers: h })
    expect(senza.status).toBe(400)
    expect((await senza.json()).error).toMatch(/nessun backup/)
    await fetch(`http://127.0.0.1:${port}/api/backup`, { method: 'PUT', headers: { Authorization: `Bearer ${TOKEN}` }, body: new Uint8Array(database()) })
    expect((await fetch(indirizzo(port), { method: 'POST', headers: h })).status).toBe(200)
    const r = await fetch(indirizzo(port, '/file'), { headers: h })
    expect(r.headers.get('content-disposition')).toMatch(/dati-regia-\d{4}-\d\d-\d\d\.db/)
    const f = join(mkdtempSync(join(tmpdir(), 'dati-')), 'copia.db')
    writeFileSync(f, new Uint8Array(await r.arrayBuffer()))
    expect(readFileSync(f).includes('token-segreto')).toBe(false)
    const db = new DatabaseSync(f)
    expect(db.prepare('SELECT key FROM settings').all().map((x) => x.key)).toEqual(['voice'])
    expect(db.prepare('SELECT COUNT(*) AS n FROM play_log').get()!.n).toBe(0)
    expect(db.prepare('SELECT id FROM tracks').get()!.id).toBe(7)
    db.close()
    // qui non si carica niente
    expect((await fetch(indirizzo(port), { method: 'PUT', headers: h, body: 'x' })).status).toBe(405)
  })

  it('lo standalone riceve il file e lo fa prendere al motore', async () => {
    const { port } = await startServer({ STANDALONE: 'si' })
    const h = { cookie: (await login(port, 'admin', 'adminadmin')).cookie! }
    const dati = database()
    // motore non ancora collegato
    expect((await fetch(indirizzo(port), { method: 'PUT', headers: h, body: new Uint8Array(dati) })).status).toBe(400)
    const { ws, cmds } = await regia(port)
    let preso: Buffer | null = null
    ws.on('message', async (d) => {
      const m = JSON.parse(String(d))
      if (m.t !== 'cmd') return
      if (m.cmd.type === 'importaRegia') {
        const r = await fetch(`http://127.0.0.1:${port}/api/importa-regia`, { headers: { Authorization: `Bearer ${TOKEN}` } })
        preso = Buffer.from(await r.arrayBuffer())
      }
      ws.send(JSON.stringify({ t: 'reply', id: m.id, ok: true, data: { stato: null, errore: null } }))
    })
    const sbagliato = await fetch(indirizzo(port), { method: 'PUT', headers: h, body: 'una foto' })
    expect((await sbagliato.json()).error).toMatch(/Non è il file giusto/)
    expect(cmds).toHaveLength(0)
    const r = await fetch(indirizzo(port), { method: 'PUT', headers: h, body: new Uint8Array(dati) })
    expect(r.status).toBe(200)
    expect(preso!.equals(dati)).toBe(true)
    expect(await (await fetch(indirizzo(port), { headers: h })).json()).toMatchObject({ standalone: true, motore: { stato: null } })
    // il file non resta sul server
    expect((await fetch(`http://127.0.0.1:${port}/api/importa-regia`, { headers: { Authorization: `Bearer ${TOKEN}` } })).status).toBe(404)
    // un pannello non può mandare il comando da sé
    const p = await openWs(`ws://127.0.0.1:${port}/ws/pannello`, h)
    const risposta = new Promise<any>((ok) => p.on('message', (d) => { const m = JSON.parse(String(d)); if (m.t === 'reply') ok(m) }))
    p.send(JSON.stringify({ t: 'cmd', id: '1', cmd: { type: 'importaRegia' } }))
    expect(await risposta).toMatchObject({ ok: false, error: 'comando non permesso' })
    p.close()
    ws.close()
  })
})

describe('regia aggiunta a un server standalone', () => {
  const H = { authorization: `Bearer ${TOKEN}` }

  it('la regia vede dati e musica solo nella modalità giusta e solo con il codice', async () => {
    const dati = mkdtempSync(join(tmpdir(), 'ponte-'))
    writeFileSync(join(dati, 'dati-standalone.db'), 'dati')
    writeFileSync(join(dati, 'dati-standalone.json'), '{"quando":"2026-12-24T10:00:00.000Z"}')
    const music = mkdtempSync(join(tmpdir(), 'ponte-musica-'))
    mkdirSync(join(music, 'Natale'))
    writeFileSync(join(music, 'Natale', 'uno.mp3'), 'canzone')
    const { port } = await startServer({ STANDALONE: 'regia', CARTELLA_DATI: dati, CARTELLA_MUSICA: music })
    const u = `http://127.0.0.1:${port}/api/standalone`
    expect((await fetch(u)).status).toBe(401)
    let r = { quando: null as string | null, file: [] as { id: string; size: number }[] }
    for (let i = 0; i < 50 && !r.file.length; i++) {
      r = await (await fetch(u, { headers: H })).json()
      if (!r.file.length) await wait(100)
    }
    expect(r).toEqual({ quando: '2026-12-24T10:00:00.000Z', file: [{ id: '/musica/Natale/uno.mp3', size: 7 }] })
    expect(await (await fetch(`${u}/dati`, { headers: H })).text()).toBe('dati')
    expect(await (await fetch(`${u}/file?id=${encodeURIComponent('/musica/Natale/uno.mp3')}`, { headers: H })).text()).toBe('canzone')
    for (const id of ['/etc/passwd', '/musica/../../etc/passwd', join(dati, 'dati-standalone.db'), ''])
      expect((await fetch(`${u}/file?id=${encodeURIComponent(id)}`, { headers: H })).status).toBe(404)
    // il brano prende il percorso della regia anche se non era tra i caricati
    const s = await fetch(`http://127.0.0.1:${port}/api/caricati/sposta`, { method: 'POST', headers: H, body: JSON.stringify({ da: 'Natale/uno.mp3', a: 'regia/Musica/uno.mp3' }) })
    expect(s.status).toBe(200)
    expect(readFileSync(join(dati, 'spostati-standalone.jsonl'), 'utf8')).toBe('["Natale/uno.mp3","regia/Musica/uno.mp3"]\n')
    expect((await fetch(`${u}/presi`, { method: 'POST', headers: H })).status).toBe(200)
    expect((await fetch(`${u}/dati`, { headers: H })).status).toBe(404)
  }, 20_000)

  it('un server normale non ha niente da dare e non cambia modalità', async () => {
    const { port } = await startServer()
    expect((await fetch(`http://127.0.0.1:${port}/api/standalone`, { headers: H })).status).toBe(404)
    const { cookie } = await login(port, 'admin', 'adminadmin')
    const u = `http://127.0.0.1:${port}/api/impostazioni/modalita`
    expect((await fetch(u)).status).toBe(401)
    expect(await (await fetch(u, { headers: { cookie: cookie! } })).json()).toEqual({ modalita: null, daPrendere: null })
    const r = await fetch(u, { method: 'POST', headers: { cookie: cookie!, 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` }, body: '{"modalita":"regia"}' })
    expect(r.status).toBe(400)
  }, 20_000)
})
