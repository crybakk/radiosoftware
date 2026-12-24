import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { filePagina, passaAlMotore, percorsoMotore } from '../ponte/controllo/src/paginaMusica.ts'
import { DEFAULT_SETTINGS, type Settings } from '../src/core/types'
import { CHIAVE_SALVATA, FUNZIONI, impostazioniDaPagina, impostazioniPerPagina, nomeAudio, serverMotore, voceDaPagina } from '../src/main/serverMotore'

const salvate: Settings = {
  ...DEFAULT_SETTINGS,
  discogsToken: 'segreto-discogs',
  voice: { ...DEFAULT_SETTINGS.voice, googleKey: 'segreto-google' },
  ponte: { ...DEFAULT_SETTINGS.ponte, controlToken: 'segreto-token', passphrase: 'segreto-frase' }
}

/** Un WAV vero, di un decimo di secondo. */
function wav(campioni = 800): Buffer {
  const b = Buffer.alloc(44 + campioni * 2)
  b.write('RIFF', 0)
  b.writeUInt32LE(36 + campioni * 2, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(8000, 24)
  b.writeUInt32LE(16000, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(campioni * 2, 40)
  return b
}

describe('impostazioni viste dalla pagina Musica', () => {
  it('le chiavi e i dati del collegamento non escono dal server', () => {
    expect(JSON.stringify(impostazioniPerPagina(salvate))).not.toContain('segreto')
    expect(impostazioniPerPagina(salvate).discogsToken).toBe(CHIAVE_SALVATA)
    expect(impostazioniPerPagina(salvate).lastfmKey).toBe('')
  })

  it('risalvando quello che ha ricevuto le chiavi restano, e si possono cambiare o togliere', () => {
    const r = impostazioniDaPagina({ ...impostazioniPerPagina(salvate), jingleEvery: 2 }, salvate, ['/musica'])
    expect(r).toMatchObject({ jingleEvery: 2, discogsToken: 'segreto-discogs', voice: { googleKey: 'segreto-google' } })
    expect(r).not.toHaveProperty('ponte')
    expect(r).not.toHaveProperty('playoutMode')
    expect(impostazioniDaPagina({ discogsToken: `${CHIAVE_SALVATA}nuova` }, salvate, []).discogsToken).toBe('nuova')
    expect(impostazioniDaPagina({ discogsToken: '' }, salvate, []).discogsToken).toBe('')
    expect(voceDaPagina({ ...salvate.voice, googleKey: CHIAVE_SALVATA }, salvate.voice).googleKey).toBe('segreto-google')
  })

  it('rifiuta valori sbagliati e file dei notiziari fuori dalla musica', () => {
    expect(() => impostazioniDaPagina({ jingleEvery: 'due' }, salvate, [])).toThrow()
    expect(() => impostazioniDaPagina({ cartwall: {} }, salvate, [])).toThrow()
    const n = { id: 'a', name: 'GR', url: 'https://x/y.mp3', maxAgeMinutes: 0, ifMissing: 'file' as const, fallbackFile: '/dati/radio.db' }
    expect(impostazioniDaPagina({ news: [n] }, salvate, ['/musica']).news).toEqual([{ ...n, fallbackFile: '', ifMissing: 'salta' }])
  })
})

describe('nomi e percorsi', () => {
  it('il nome del file caricato non esce dalla cartella', () => {
    expect(nomeAudio('../../etc/Perché no?.MP3')).toBe('Perché no_.mp3')
    expect(nomeAudio('.nascosto.mp3')).toBe('nascosto.mp3')
    expect(nomeAudio('virus.exe')).toBeNull()
    expect(nomeAudio('.mp3')).toBeNull()
  })

  it('al motore arrivano solo le richieste previste', () => {
    expect(percorsoMotore('POST', '/api/motore/api/search')).toBe('/api/search')
    expect(percorsoMotore('GET', '/api/motore/media/track/7')).toBe('/media/track/7')
    expect(percorsoMotore('PUT', '/api/motore/carica')).toBe('/carica')
    expect(percorsoMotore('GET', '/api/motore/api/search')).toBeNull()
    expect(percorsoMotore('GET', '/api/motore/media/file/a/../b')).toBeNull()
    expect(percorsoMotore('POST', '/api/motore/altro')).toBeNull()
  })

  it('le funzioni pericolose della regia non sono raggiungibili', () => {
    for (const f of ['choosePath', 'removeFolder', 'leggiMedia', 'saveEvent', 'ponteState', 'registrazioniApriCartella', 'aiTitoliStart']) expect(FUNZIONI.has(f)).toBe(false)
  })
})

describe('richieste dal pannello al motore', () => {
  let dir: string
  let motore: Server
  let controllo: Server
  let base: string
  const arrivato = vi.fn(async () => {})
  const esegui = vi.fn(async (nome: string, args: unknown[]) => ({ nome, args }))
  const ascolta = (s: Server): Promise<string> => new Promise((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)))

  beforeEach(async () => {
    vi.clearAllMocks()
    dir = mkdtempSync(join(tmpdir(), 'motore-'))
    mkdirSync(join(dir, 'musica'))
    writeFileSync(join(dir, 'brano.mp3'), 'audio')
    motore = serverMotore({
      token: 'segreto',
      cartelle: [
        { path: join(dir, 'musica'), kind: 'music' },
        { path: join(dir, 'jingle'), kind: 'jingle' }
      ],
      esegui,
      percorsoMedia: (u) => (u.hostname === 'track' ? (u.pathname === '/1' ? join(dir, 'brano.mp3') : null) : 'vietato'),
      servi: (p) => new Response(readFileSync(p), { headers: { 'content-type': 'audio/mpeg' } }),
      arrivato,
      log: () => {}
    })
    const m = await ascolta(motore)
    controllo = createServer((req, res) => void passaAlMotore(req, res, { base: m, token: 'segreto', percorso: req.url! }))
    base = await ascolta(controllo)
  })
  afterEach(() => {
    motore.closeAllConnections()
    motore.close()
    controllo.closeAllConnections()
    controllo.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const carica = (q: string, body: Buffer): Promise<Response> => fetch(`${base}/carica?${q}`, { method: 'PUT', body: new Uint8Array(body) })

  it('esegue le funzioni previste e dice perché le altre no', async () => {
    const r = await fetch(`${base}/api/search`, { method: 'POST', body: JSON.stringify({ args: [{ text: 'a' }] }) })
    expect(await r.json()).toEqual({ data: { nome: 'search', args: [{ text: 'a' }] } })
    expect((await fetch(`${base}/api/leggiMedia`, { method: 'POST', body: '{}' })).status).toBe(404)
    esegui.mockRejectedValueOnce(new Error('playlist non trovata'))
    const e = await fetch(`${base}/api/deletePlaylist`, { method: 'POST', body: '{}' })
    expect([e.status, await e.json()]).toEqual([400, { error: 'playlist non trovata' }])
  })

  it('senza il token del server non risponde', async () => {
    const m = `http://127.0.0.1:${(motore.address() as AddressInfo).port}`
    expect((await fetch(`${m}/api/search`, { method: 'POST', body: '{}' })).status).toBe(401)
    expect((await fetch(`${m}/media/track/1`, { headers: { authorization: 'Bearer sbagliato' } })).status).toBe(401)
  })

  it('preascolto', async () => {
    expect(await (await fetch(`${base}/media/track/1`)).text()).toBe('audio')
    expect((await fetch(`${base}/media/track/2`)).status).toBe(404)
    expect((await fetch(`${base}/media/file/x`)).status).toBe(403)
  })

  it('carica musica e jingle al loro posto, senza doppioni e senza sovrascrivere', async () => {
    expect(await (await carica('tipo=music&nome=Uno.wav', wav())).json()).toEqual({ data: { nome: 'Uno.wav', giaPresente: false } })
    expect(arrivato).toHaveBeenCalledWith(join(dir, 'musica', 'caricati'))
    expect(await (await carica('tipo=music&nome=uno.wav', wav())).json()).toMatchObject({ data: { giaPresente: true } })
    await carica('tipo=music&nome=Uno.wav', wav(1600))
    expect(readdirSync(join(dir, 'musica', 'caricati')).sort()).toEqual(['Uno (2).wav', 'Uno.wav'])
    await carica('tipo=jingle&nome=sigla.wav', wav())
    expect(readdirSync(join(dir, 'jingle'))).toEqual(['sigla.wav'])
  })

  it('rifiuta i file che non sono audio e non lascia resti', async () => {
    const r = await carica('tipo=music&nome=finto.mp3', Buffer.from('ciao'))
    expect([r.status, ((await r.json()) as { error: string }).error]).toEqual([400, expect.stringContaining('rovinato')])
    expect((await carica('tipo=music&nome=a.txt', wav())).status).toBe(400)
    expect((await carica('tipo=altro&nome=a.wav', wav())).status).toBe(400)
    expect(readdirSync(join(dir, 'musica', 'caricati'))).toEqual([])
    expect(arrivato).not.toHaveBeenCalled()
  })

  it('col motore spento lo dice in parole semplici', async () => {
    motore.closeAllConnections()
    await new Promise((r) => motore.close(r))
    const r = await fetch(`${base}/api/search`, { method: 'POST', body: '{}' })
    expect([r.status, ((await r.json()) as { error: string }).error]).toEqual([503, expect.stringContaining('si sta avviando')])
  })

  it('serve solo i file della pagina', async () => {
    writeFileSync(join(dir, 'index.html'), 'pagina')
    expect((await filePagina(dir, '/musica/'))?.dati.toString()).toBe('pagina')
    expect(await filePagina(dir, '/musica/../server.ts')).toBeNull()
    expect(await filePagina(dir, '/musica/assets/../../x')).toBeNull()
  })
})
