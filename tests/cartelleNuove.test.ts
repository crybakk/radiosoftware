import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ffmpegStatic from 'ffmpeg-static'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RadioDb } from '../src/core/db'
import { scanFolder, scanLibrary } from '../src/core/scanner'
import { LibraryService } from '../src/main/library'
import { ControlloCartelle, cartellaDaRileggere } from '../src/main/controlloCartelle'

const ffmpeg = ffmpegStatic as unknown as string
let dir: string
function mp3(path: string, seconds = 3): void {
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `sine=f=440:d=${seconds}:r=44100`, '-b:a', '128k', path])
}
const aspetta = async (cond: () => boolean, ms = 10_000): Promise<void> => {
  const fine = Date.now() + ms
  while (!cond()) {
    if (Date.now() > fine) throw new Error('tempo scaduto')
    await new Promise((r) => setTimeout(r, 50))
  }
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'radio-nuove-'))
  mkdirSync(join(dir, 'modello'))
  for (const n of ['a', 'b', 'c']) mp3(join(dir, 'modello', `${n}.mp3`))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

function libreria(nome: string): { root: string; db: RadioDb } {
  const root = join(dir, nome)
  mkdirSync(join(root, 'vecchia'), { recursive: true })
  cpSync(join(dir, 'modello', 'a.mp3'), join(root, 'vecchia', 'a.mp3'))
  cpSync(join(dir, 'modello', 'b.mp3'), join(root, 'vecchia', 'b.mp3'))
  const db = new RadioDb(':memory:')
  db.addFolder(root, 'music')
  return { root, db }
}

describe('cartella aggiunta all’ultimo momento', () => {
  it('la scansione di una sola cartella aggiunge i suoi brani e dice quali sono, senza toccare il resto', async () => {
    const { root, db } = libreria('l1')
    await scanLibrary(db)
    mkdirSync(join(root, 'Nuova'))
    cpSync(join(dir, 'modello', 'c.mp3'), join(root, 'Nuova', 'c.mp3'))
    const r = await scanFolder(db, join(root, 'Nuova'))
    expect(r?.added).toBe(1)
    expect(r?.ids).toHaveLength(1)
    expect(r?.seen).toBe(1)
    expect(db.libraryStats().total).toBe(3)
    // la cartella compare subito nel filtro della selezione brani
    expect(db.cartelle(root).map((c) => c.name)).toEqual(['Nuova', 'vecchia'])
    // cartella cancellata: i suoi brani si nascondono, gli altri restano
    rmSync(join(root, 'Nuova'), { recursive: true })
    const r2 = await scanFolder(db, join(root, 'Nuova'))
    expect(r2?.disabled).toBe(1)
    expect(db.libraryStats().total).toBe(2)
    // fuori dalla libreria: niente
    expect(await scanFolder(db, dir)).toBeNull()
    db.close()
  })

  it('i file che si stanno ancora copiando si leggono al giro dopo, senza nasconderli', async () => {
    const { root, db } = libreria('l2')
    await scanLibrary(db)
    const r = await scanFolder(db, join(root, 'vecchia'), undefined, { recentMs: 60_000 })
    expect(r?.recent).toBe(2)
    expect(r?.disabled).toBe(0)
    expect(db.libraryStats().total).toBe(2)
    db.close()
  })

  it('i brani appena arrivati si preparano prima del resto della libreria', async () => {
    const { root, db } = libreria('l3')
    await scanLibrary(db)
    mkdirSync(join(root, 'Nuova'))
    cpSync(join(dir, 'modello', 'c.mp3'), join(root, 'Nuova', 'c.mp3'))
    const r = await scanFolder(db, join(root, 'Nuova'))
    const nuovo = r!.ids[0]
    const ordine: number[] = []
    const save = db.saveAnalysis.bind(db)
    db.saveAnalysis = (id, a) => {
      ordine.push(id)
      save(id, a)
    }
    const lib = new LibraryService(db, ffmpeg)
    void lib.analyzeAll()
    lib.prepara([nuovo])
    expect(lib.status().nuovi?.brani).toBe(1)
    await aspetta(() => ordine.length === 3 && !lib.status().analyzing && !lib.status().fingerprinting && !lib.status().liveChecking)
    expect(ordine[0]).toBe(nuovo)
    expect(db.prontezza([nuovo])).toMatchObject({ brani: 1, analizzati: 1, musica: 1 })
    expect(db.getTrack(nuovo)?.analyzedAt).toBeTruthy()
    expect(lib.status().nuovi).toBeUndefined()
    lib.stop()
    db.close()
  })

  it('la scansione completa con pochi brani nuovi li prepara per primi; ogni cambio fa ricaricare la selezione', async () => {
    const { root, db } = libreria('l4')
    // copiati da un minuto: la copia è finita
    const prima1min = new Date(Date.now() - 60_000)
    for (const n of ['a', 'b']) utimesSync(join(root, 'vecchia', `${n}.mp3`), prima1min, prima1min)
    const lib = new LibraryService(db, null)
    const nuovi: number[][] = []
    lib.onNewTracks = (ids) => nuovi.push(ids)
    const prima = lib.status().changes ?? 0
    await lib.scanFolder(root)
    expect(nuovi[0]).toHaveLength(2)
    expect(lib.status().changes).toBe(prima + 1)
    await lib.scan()
    // niente di nuovo: la selezione non si ricarica
    expect(lib.status().changes).toBe(prima + 1)
    lib.stop()
    db.close()
  })
})

describe('controllo delle cartelle', () => {
  it('quale cartella rileggere quando cambia qualcosa', () => {
    const root = join(dir, 'modello')
    expect(cartellaDaRileggere(root, 'a.mp3')).toBe(root)
    expect(cartellaDaRileggere(root, 'sparito/x.mp3')).toBe(join(root, 'sparito'))
    expect(cartellaDaRileggere(root, '.nascosta/x.mp3')).toBeNull()
    writeFileSync(join(root, 'copertina.jpg'), 'x')
    expect(cartellaDaRileggere(root, 'copertina.jpg')).toBeNull()
    mkdirSync(join(root, 'Album nuovo'))
    expect(cartellaDaRileggere(root, 'Album nuovo')).toBe(join(root, 'Album nuovo'))
  })

  it('file e cartelle solo letti (analisi, messa in onda) non fanno rileggere la libreria', async () => {
    const { root, db } = libreria('letti')
    await scanLibrary(db)
    const noto = (p: string) => db.fileState(p)
    const nota = (d: string) => db.hasTracksUnder(d)
    // brano già in libreria e non cambiato: Windows segnala la lettura, ma non c'è niente da rileggere
    expect(cartellaDaRileggere(root, 'vecchia/a.mp3', noto, nota)).toBeNull()
    expect(cartellaDaRileggere(root, 'vecchia', noto, nota)).toBeNull()
    // brano cambiato davvero: si rilegge
    utimesSync(join(root, 'vecchia', 'a.mp3'), new Date(), new Date(Date.now() - 60_000))
    expect(cartellaDaRileggere(root, 'vecchia/a.mp3', noto, nota)).toBe(join(root, 'vecchia'))
    // brano nuovo e cartella nuova: si rileggono
    cpSync(join(dir, 'modello', 'c.mp3'), join(root, 'vecchia', 'c.mp3'))
    expect(cartellaDaRileggere(root, 'vecchia/c.mp3', noto, nota)).toBe(join(root, 'vecchia'))
    mkdirSync(join(root, 'Nuovissima'))
    expect(cartellaDaRileggere(root, 'Nuovissima', noto, nota)).toBe(join(root, 'Nuovissima'))
    // copertina cancellata: niente; brano cancellato: si rilegge dove stava
    expect(cartellaDaRileggere(root, 'vecchia/copertina.jpg', noto, nota)).toBeNull()
    rmSync(join(root, 'vecchia', 'b.mp3'))
    expect(cartellaDaRileggere(root, 'vecchia/b.mp3', noto, nota)).toBe(join(root, 'vecchia'))
    // file di lavoro di Synology Drive/OneDrive che nascono e spariscono: niente
    expect(cartellaDaRileggere(root, 'vecchia/sparito.mp3', noto, nota)).toBeNull()
    expect(cartellaDaRileggere(root, 'vecchia/sdtmp12345', noto, nota)).toBeNull()
    expect(cartellaDaRileggere(root, '@eaDir/a.mp3', noto, nota)).toBeNull()
    expect(cartellaDaRileggere(root, 'vecchia/~a.mp3', noto, nota)).toBeNull()
    // cartella della libreria con brani cancellata o rinominata: si rilegge dove stava
    renameSync(join(root, 'vecchia'), join(root, 'rinominata'))
    expect(cartellaDaRileggere(root, 'vecchia', noto, nota)).toBe(root)
    db.close()
  })

  it('una cartella copiata nella libreria si rilegge da sola; una chiavetta tolta e rimessa si rilegge', async () => {
    const root = join(dir, 'usb')
    mkdirSync(root)
    const lette: string[] = []
    const c = new ControlloCartelle({
      folders: () => [{ id: 1, path: root, kind: 'music' }],
      scanFolder: async (d) => {
        lette.push(d)
      },
      scanAll: async () => {},
      onOffline: () => {},
      log: () => {},
      quietMs: 200,
      maxWaitMs: 2000,
      presenceMs: 100_000,
      fullMs: 100_000,
      firstFullMs: 100_000
    })
    await c.sync()
    mkdirSync(join(root, 'Puntata di stasera'))
    cpSync(join(dir, 'modello', 'a.mp3'), join(root, 'Puntata di stasera', 'a.mp3'))
    await aspetta(() => lette.length > 0, 5000)
    // la cartella copiata (o la libreria intera se il sistema segnala solo quella), non altro
    expect([join(root, 'Puntata di stasera'), root]).toContain(lette[0])
    lette.length = 0
    renameSync(root, `${root}-tolta`)
    await c.sync()
    expect(c.offline()).toEqual([root])
    expect(lette).toContain(root)
    renameSync(`${root}-tolta`, root)
    lette.length = 0
    await c.sync()
    expect(c.offline()).toEqual([])
    expect(lette).toContain(root)
    c.stop()
  })

  it('la stessa cartella toccata di continuo si rilegge al massimo una volta ogni tanto', async () => {
    const root = join(dir, 'toccata')
    mkdirSync(join(root, 'sotto'), { recursive: true })
    const lette: string[] = []
    const righe: string[] = []
    const c = new ControlloCartelle({
      folders: () => [{ id: 1, path: root, kind: 'music' }],
      scanFolder: async (d) => {
        lette.push(d)
      },
      scanAll: async () => {},
      onOffline: () => {},
      log: (r) => righe.push(r),
      quietMs: 20,
      maxWaitMs: 50,
      minGapMs: 400,
      presenceMs: 100_000,
      fullMs: 100_000,
      firstFullMs: 100_000
    })
    c.changed(root, 'sotto')
    await aspetta(() => lette.length === 1, 2000)
    // segnalata di nuovo senza cambiamenti (Windows segnala anche le letture): niente
    c.changed(root, 'sotto')
    await new Promise((r) => setTimeout(r, 600))
    expect(lette).toHaveLength(1)
    // cambiata davvero (un file in più): si rilegge, ma non prima della pausa minima
    utimesSync(join(root, 'sotto'), new Date(), new Date(Date.now() + 5000))
    c.changed(root, 'sotto')
    c.changed(root, 'sotto')
    await new Promise((r) => setTimeout(r, 30))
    expect(lette).toHaveLength(2)
    utimesSync(join(root, 'sotto'), new Date(), new Date(Date.now() + 10000))
    c.changed(root, 'sotto')
    await new Promise((r) => setTimeout(r, 150))
    expect(lette).toHaveLength(2)
    await aspetta(() => lette.length === 3, 2000)
    // senza nome (il sistema ha perso il conto): niente rilettura della libreria intera
    c.changed(root, null)
    await new Promise((r) => setTimeout(r, 100))
    expect(lette).toHaveLength(3)
    expect(righe[0]).toContain('cartella da rileggere')
    c.stop()
  })
})
