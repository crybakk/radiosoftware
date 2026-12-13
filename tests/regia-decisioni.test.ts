import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ffmpegStatic from 'ffmpeg-static'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { RadioDb } from '../src/core/db'
import type { PonteClient } from '../src/core/ponteClient'
import { ServerLibrarySync } from '../src/main/serverSync'
import { RIGA_ARTISTA, righeVisibili, scorriA } from '../src/renderer/src/artisti'

vi.mock('electron', () => ({ app: { getVersion: () => '1.0.0', isPackaged: false, getPath: () => tmpdir() } }))
vi.mock('electron-updater', () => ({ default: { autoUpdater: { on: () => undefined } } }))

const { sorvegliaScaricamento, FERMO_MS, MSG_FERMO } = await import('../src/main/aggiornamenti')

describe('E. aggiornamento fermo a metà (4G debole)', () => {
  afterEach(() => vi.useRealTimers())

  it('se la percentuale non si muove per 2 minuti interrompe e dà l\'errore con "Riprova"', async () => {
    vi.useFakeTimers()
    expect(FERMO_MS).toBe(2 * 60_000)
    let interrotto = false
    // uno scaricamento che non finisce mai (e che non risponde neanche all'interruzione)
    const s = sorvegliaScaricamento(new Promise<void>(() => {}), () => (interrotto = true))
    const esito = s.fatto.then(
      () => 'finito',
      (e: Error) => e.message
    )
    s.avanza(10)
    await vi.advanceTimersByTimeAsync(FERMO_MS - 1000)
    expect(interrotto).toBe(false)
    s.avanza(37) // si muove: l'attesa riparte
    await vi.advanceTimersByTimeAsync(FERMO_MS - 1000)
    s.avanza(37) // stessa percentuale: non conta
    expect(interrotto).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(interrotto).toBe(true)
    expect(await esito).toBe(MSG_FERMO)
    expect(MSG_FERMO).toMatch(/Riprova/)
  })

  it('uno scaricamento che va avanti e finisce non viene interrotto', async () => {
    vi.useFakeTimers()
    let fine: () => void = () => {}
    let interrotto = false
    const s = sorvegliaScaricamento(new Promise<void>((r) => (fine = r)), () => (interrotto = true))
    for (let p = 0; p <= 100; p += 10) {
      s.avanza(p)
      await vi.advanceTimersByTimeAsync(FERMO_MS - 1)
    }
    fine()
    await expect(s.fatto).resolves.toBeUndefined()
    await vi.advanceTimersByTimeAsync(10 * FERMO_MS)
    expect(interrotto).toBe(false)
  })

  it("l'errore dello scaricamento interrotto non resta senza risposta", async () => {
    vi.useFakeTimers()
    let rifiuta: (e: Error) => void = () => {}
    const s = sorvegliaScaricamento(new Promise<void>((_, r) => (rifiuta = r)), () => rifiuta(new Error('cancelled')))
    const esito = s.fatto.catch((e: Error) => e.message)
    await vi.advanceTimersByTimeAsync(FERMO_MS)
    expect(await esito).toBe(MSG_FERMO)
  })
})

describe('F. elenco artisti lunghissimo', () => {
  const tanti = 5000
  const alto = 320

  it('disegna solo le righe in vista (poche decine), non tutti gli artisti', () => {
    const { da, a } = righeVisibili(0, alto, tanti)
    expect(da).toBe(0)
    expect(a - da).toBeLessThan(40)
    expect(a).toBeGreaterThanOrEqual(Math.ceil(alto / RIGA_ARTISTA))
  })

  it('scorrendo si raggiungono tutti, anche l\'ultimo', () => {
    const fondo = tanti * RIGA_ARTISTA - alto
    const { da, a } = righeVisibili(fondo, alto, tanti)
    expect(a).toBe(tanti)
    expect(da).toBeLessThanOrEqual(Math.floor(fondo / RIGA_ARTISTA))
    expect(a - da).toBeLessThan(40)
    // a metà elenco le righe in vista sono tutte disegnate
    const meta = 2500 * RIGA_ARTISTA
    const r = righeVisibili(meta, alto, tanti)
    expect(r.da).toBeLessThanOrEqual(2500)
    expect(r.a).toBeGreaterThanOrEqual(2500 + Math.ceil(alto / RIGA_ARTISTA))
  })

  it('con pochi artisti o nessuno funziona lo stesso', () => {
    expect(righeVisibili(0, alto, 0)).toEqual({ da: 0, a: 0 })
    expect(righeVisibili(0, alto, 3)).toEqual({ da: 0, a: 3 })
  })

  it("con le frecce l'elenco scorre fino all'artista evidenziato", () => {
    // già in vista: non si scorre
    expect(scorriA(2, 0, alto)).toBeNull()
    // sotto: si scorre quanto basta perché si veda tutto
    expect(scorriA(100, 0, alto)).toBe(101 * RIGA_ARTISTA - alto)
    // sopra: torna in cima alla riga
    expect(scorriA(3, 50 * RIGA_ARTISTA, alto)).toBe(3 * RIGA_ARTISTA)
    // l'ultimo dei 5000
    const y = scorriA(tanti - 1, 0, alto)!
    const { a } = righeVisibili(y, alto, tanti)
    expect(a).toBe(tanti)
  })
})

describe('J. brano caricato dal pannello che in regia c\'è già', () => {
  const dir = mkdtempSync(join(tmpdir(), 'radio-regia-dec-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const music = join(dir, 'Musica')
  mkdirSync(music, { recursive: true })
  const db = new RadioDb(':memory:')
  db.addFolder(music, 'music')
  db.saveSettings({ ponte: { ...db.getSettings().ponte, libraryDailyMb: 100 } })
  const audio = execFileSync(ffmpegStatic as unknown as string, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-f', 'mp3', 'pipe:1'])

  class Client {
    uploaded: { id: string; size: number; title: string; artist: string; duration: number }[] = []
    scaricati: string[] = []
    moved: [string, string][] = []
    async listUploaded() {
      return this.uploaded
    }
    async downloadUploaded(id: string) {
      this.scaricati.push(id)
      return new Blob([new Uint8Array(audio)]).stream()
    }
    async moveUploaded(from: string, to: string) {
      this.moved.push([from, to])
      this.uploaded = this.uploaded.filter((u) => u.id !== from)
    }
  }

  it('non rifà le analisi né MusicBrainz: sul server prende solo il percorso della regia', async () => {
    const c = new Client()
    const sync = new ServerLibrarySync(db, dir, () => c as unknown as PonteClient, () => {})
    const catalogati: number[] = []
    sync.onCatalogued = (ids) => catalogati.push(...ids)
    const brano = { size: audio.length, title: 'Canzone', artist: 'Band', duration: 1 }
    c.uploaded.push({ id: 'caricati/uno.mp3', ...brano })
    expect(await sync.downloadUploaded(c as unknown as PonteClient, new AbortController().signal, true)).toEqual({ done: 1, left: 0 })
    expect(c.scaricati).toEqual(['caricati/uno.mp3'])
    expect(catalogati).toHaveLength(1)

    // lo stesso brano ricaricato da un conduttore: stesso nome e stessa grandezza
    const requeue = vi.spyOn(db, 'mbRequeue')
    const upsert = vi.spyOn(db, 'upsertScanned')
    c.uploaded.push({ id: 'caricati/due.mp3', ...brano })
    expect(await sync.downloadUploaded(c as unknown as PonteClient, new AbortController().signal, true)).toEqual({ done: 1, left: 0 })
    expect(c.scaricati).toEqual(['caricati/uno.mp3']) // non riscaricato
    expect(requeue).not.toHaveBeenCalled()
    expect(upsert).not.toHaveBeenCalled()
    expect(catalogati).toHaveLength(1) // niente analisi rifatte
    expect(c.moved.map(([, to]) => to)).toEqual(['regia/Musica/Band/Canzone.mp3', 'regia/Musica/Band/Canzone.mp3'])
    requeue.mockRestore()
    upsert.mockRestore()
  })

  it('se in libreria il brano risulta sparito, lo cataloga di nuovo come prima', async () => {
    const c = new Client()
    const sync = new ServerLibrarySync(db, dir, () => c as unknown as PonteClient, () => {})
    const catalogati: number[] = []
    sync.onCatalogued = (ids) => catalogati.push(...ids)
    const file = join(music, 'Band', 'Canzone.mp3')
    const id = db.findByPath(file)!.id
    db.markMissing(id)
    expect(db.fileState(file)?.missing).toBe(true)
    c.uploaded.push({ id: 'caricati/tre.mp3', size: audio.length, title: 'Canzone', artist: 'Band', duration: 1 })
    await sync.downloadUploaded(c as unknown as PonteClient, new AbortController().signal, true)
    expect(c.scaricati).toEqual([])
    expect(db.fileState(file)?.missing).toBe(false)
    expect(catalogati).toHaveLength(1)
  })
})
