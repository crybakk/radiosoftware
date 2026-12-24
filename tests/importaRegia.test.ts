import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copiaDatiRegia } from '../ponte/controllo/src/copiaDatiRegia'
import { RadioDb, type ScannedFile } from '../src/core/db'
import { codaComune, pezzi, rotazioneDiAdesso } from '../src/core/importaRegia'
import { ritrovaBrani, scanLibrary } from '../src/core/scanner'
import type { EventAction, ScheduledEvent, TrackKind } from '../src/core/types'
import { adattaDati, mettiDaParte, rispostaImport } from '../src/main/importaDati'
import { applyPendingRestore } from '../src/main/ponte'

let base: string
let regia: RadioDb
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'importa-'))
  for (const d of ['pc', 'dati', 'musica', 'jingle']) mkdirSync(join(base, d))
  regia = new RadioDb(join(base, 'pc', 'radio.db'))
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

const brano = (path: string, size: number, kind: TrackKind = 'music', extra: Partial<ScannedFile> = {}): ScannedFile => ({
  path, kind, size, mtime: 1000, title: path.split('\\').at(-1)!.replace('.mp3', ''), artist: 'Artista', album: '', year: 1990, genre: 'Pop',
  composer: '', publisher: '', isrc: '', duration: 200, bitrate: 320, sampleRate: 44100, ...extra
})
const evento = (label: string, actions: EventAction[], extra: Partial<ScheduledEvent> = {}): Omit<ScheduledEvent, 'id'> => ({
  label, time: '10:00', days: [0, 1, 2, 3, 4, 5, 6], repeatMinutes: 0, untilTime: null, validFrom: null, validTo: null, mode: 'soft', toleranceSeconds: 0, actions, enabled: true, ...extra
})
/** Un file sul server, grande `size` byte. */
function file(rel: string, size: number): string {
  const p = join(base, rel)
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, Buffer.alloc(size, 1))
  utimesSync(p, 5000, 5000)
  return p
}
const cartelle = (): { path: string; kind: TrackKind }[] => [
  { path: join(base, 'musica'), kind: 'music' },
  { path: join(base, 'jingle'), kind: 'jingle' }
]

/** Tutto il giro: copia dal server di oggi, arrivo sullo standalone, riavvio del motore. */
async function porta(): Promise<RadioDb> {
  regia.close()
  const copia = join(base, 'copia.db')
  copiaDatiRegia(join(base, 'pc', 'radio.db'), copia)
  mettiDaParte(join(base, 'dati'), readFileSync(copia))
  applyPendingRestore(join(base, 'dati'))
  const db = new RadioDb(join(base, 'dati', 'radio.db'))
  expect(db.importDaFare()).toBe(true)
  db.disableCommandEvents()
  expect(adattaDati(db, join(base, 'dati'), cartelle())).toBe(true)
  expect(db.importDaFare()).toBe(false)
  for (const c of cartelle()) db.addFolder(c.path, c.kind)
  await ritrovaBrani(db)
  return db
}

describe('confronto dei percorsi', () => {
  it('Windows e Linux, maiuscole e accenti', () => {
    expect(codaComune(pezzi('D:\\Musica\\Mina\\Città.mp3'), pezzi('/musica/mina/Citta\u0300.MP3'))).toBe(3)
    expect(codaComune(pezzi('a/b.mp3'), pezzi('c/b.mp3'))).toBe(1)
  })
})

describe('dati della regia nello standalone', () => {
  it('eventi, playlist e categorie restano legati ai brani, qualunque sia la cartella', async () => {
    regia.addFolder('D:\\Musica', 'music')
    const a = regia.upsertScanned(brano('D:\\Musica\\Mina\\uno.mp3', 100))
    const b = regia.upsertScanned(brano('D:\\Musica\\Natale\\due.mp3', 200))
    const manca = regia.upsertScanned(brano('D:\\Musica\\Mina\\tre.mp3', 300))
    const spento = regia.upsertScanned(brano('D:\\Musica\\Mina\\quattro.mp3', 400))
    const j = regia.upsertScanned(brano('E:\\Jingle\\sigla.mp3', 50, 'jingle'))
    regia.updateTrack(spento, { enabled: false })
    const pl = regia.createPlaylist('Preferiti')
    regia.addToPlaylist(pl, [a, manca])
    regia.saveEvent(evento('Uno', [{ type: 'play', trackId: a }]))
    regia.saveEvent(evento('Natale', [{ type: 'random', kind: 'music', folder: 'D:\\Musica\\Natale', genre: '' }]))
    regia.saveEvent(evento('Replica', [{ type: 'replay', programId: 'x', title: 'X' }]))
    regia.saveEvent(evento('Programma PC', [{ type: 'command', command: 'calc.exe' }]))

    const uno = file('musica/archivio/uno.mp3', 100)
    const due = file('musica/Natale/due.mp3', 200)
    file('musica/quattro.mp3', 400)
    const sigla = file('musica/roba/sigla.mp3', 50)
    const db = await porta()

    expect(db.getTrack(a)).toMatchObject({ path: uno, enabled: true, genre: 'Pop' })
    expect(db.getTrack(b)).toMatchObject({ path: due, enabled: true })
    expect(db.getTrack(manca)!.enabled).toBe(false)
    // spento a mano nella regia: resta spento anche se il file c'è
    expect(db.getTrack(spento)!.enabled).toBe(false)
    // il jingle copiato in mezzo alla musica non va in rotazione come canzone
    expect(db.getTrack(j)).toMatchObject({ path: sigla, kind: 'jingle' })
    expect(db.listFolders().map((f) => f.path).sort()).toEqual(cartelle().map((c) => c.path).sort())
    expect(db.playlistTracks(pl).map((x) => x.track.id)).toContain(a)
    const ev = db.listEvents()
    expect(ev.find((e) => e.label === 'Natale')!.actions[0]).toMatchObject({ folder: join(base, 'musica/Natale') })
    expect(ev.find((e) => e.label === 'Programma PC')!.enabled).toBe(false)

    const { stato, errore } = rispostaImport(db, join(base, 'dati'))
    expect(errore).toBeNull()
    expect(stato).toMatchObject({ eventi: 4, playlist: 1, brani: 4, trovati: 3, mancantiUsati: ['Artista - tre'], mancantiUsatiTotale: 1 })
    expect(stato!.avvisi.join('\n')).toMatch(/replica.*«Replica»[\s\S]*«Programma PC»/)
    db.close()
  })

  it('un brano copiato dopo si ritrova con il controllo della libreria, senza doppioni', async () => {
    const t = regia.upsertScanned(brano('D:\\Musica\\Mina\\uno.mp3', 100))
    const db = await porta()
    expect(db.getTrack(t)!.enabled).toBe(false)
    const p = file('musica/uno.mp3', 100)
    await scanLibrary(db)
    expect(db.getTrack(t)).toMatchObject({ path: p, enabled: true })
    expect(db.lastTrackId()).toBe(t)
    expect(db.statoImport()).toMatchObject({ brani: 1, trovati: 1 })
    db.close()
  })

  it('stesso nome ma file diverso: vale solo se anche la cartella è la stessa', async () => {
    const mina = regia.upsertScanned(brano('D:\\Musica\\Mina\\uno.mp3', 100))
    const altro = regia.upsertScanned(brano('D:\\Musica\\Altri\\traccia 1.mp3', 100))
    const p = file('musica/Mina/uno.mp3', 111)
    file('musica/Sconosciuto/traccia 1.mp3', 999)
    const db = await porta()
    expect(db.getTrack(mina)).toMatchObject({ path: p, enabled: true })
    // la grandezza resta quella vecchia: la libreria vede il file cambiato e lo rilegge
    expect(db.fileState(p)!.size).toBe(100)
    expect(db.getTrack(altro)!.enabled).toBe(false)
    db.close()
  })

  it('due file con lo stesso nome e la stessa grandezza vanno ognuno al suo posto', async () => {
    const a = regia.upsertScanned(brano('D:\\Musica\\A\\x.mp3', 100))
    const b = regia.upsertScanned(brano('D:\\Musica\\B\\x.mp3', 100))
    const pa = file('musica/A/x.mp3', 100)
    const pb = file('musica/B/x.mp3', 100)
    const db = await porta()
    expect([db.getTrack(a)!.path, db.getTrack(b)!.path]).toEqual([pa, pb])
    db.close()
  })

  it('cartella dell\'evento persa (tutto in un mucchio): l\'evento non pesca da tutta la musica e si avvisa', async () => {
    regia.addFolder('D:\\Musica', 'music')
    regia.upsertScanned(brano('D:\\Musica\\Natale\\due.mp3', 200))
    regia.saveEvent(evento('Natale', [{ type: 'random', kind: 'music', folder: 'D:\\Musica\\Natale', genre: '' }]))
    regia.saveEvent(evento('Tutta', [{ type: 'random', kind: 'music', folder: 'D:\\Musica', genre: '' }]))
    file('musica/due.mp3', 200)
    const db = await porta()
    expect(db.listEvents().find((e) => e.label === 'Natale')!.actions[0]).toMatchObject({ folder: 'D:\\Musica\\Natale' })
    expect(db.statoImport()!.avvisi.join()).toMatch(/cartella che qui non trovo ancora: «Natale»\./)
    // la cartella intera della libreria invece è quella del server
    expect(db.listEvents().find((e) => e.label === 'Tutta')!.actions[0]).toMatchObject({ folder: join(base, 'musica') })
    db.close()
  })

  it('il registro dei brani suonati resta quello dello standalone, i segreti della regia non arrivano', async () => {
    const qui = new RadioDb(join(base, 'dati', 'radio.db'))
    const s = qui.upsertScanned(brano('/musica/suonato.mp3', 10, 'music', { title: 'Suonato qui' }))
    qui.logStart(qui.getTrack(s)!, new Date('2026-12-20T10:00:00Z'))
    qui.close()
    const t = regia.upsertScanned(brano('D:\\Musica\\uno.mp3', 100))
    regia.logStart(regia.getTrack(t)!, new Date('2026-12-20T10:00:00Z'))
    regia.saveSettings({ ponte: { ...regia.getSettings().ponte, controlToken: 'segretissimo', host: 'radio.esempio' } })
    const db = await porta()
    db.close()
    const grezzo = new DatabaseSync(join(base, 'dati', 'radio.db'))
    expect((grezzo.prepare('SELECT title FROM play_log').all() as { title: string }[]).map((r) => r.title)).toEqual(['Suonato qui'])
    grezzo.close()
    expect(readFileSync(join(base, 'copia.db')).includes('segretissimo')).toBe(false)
  })

  it('un file sbagliato si rifiuta e non tocca niente', () => {
    expect(() => mettiDaParte(join(base, 'dati'), Buffer.from('SQLite format 3\0 ma rovinato'))).toThrow(/non contiene i dati/)
    const altro = new DatabaseSync(join(base, 'altro.db'))
    altro.exec('CREATE TABLE x (y)')
    altro.close()
    expect(() => mettiDaParte(join(base, 'dati'), readFileSync(join(base, 'altro.db')))).toThrow(/non contiene i dati/)
    expect(existsSync(join(base, 'dati', 'radio-ripristino.db'))).toBe(false)
  })

  it('se adattare i dati non riesce torna il database di prima', () => {
    const dati = join(base, 'dati')
    const qui = new RadioDb(join(dati, 'radio.db'))
    qui.saveSettings({ aiDescription: 'di prima' })
    qui.close()
    regia.close()
    mettiDaParte(dati, readFileSync(join(base, 'pc', 'radio.db')))
    applyPendingRestore(dati)
    const db = new RadioDb(join(dati, 'radio.db'))
    db.preparaImport = () => {
      throw new Error('disco pieno')
    }
    const zitto = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(adattaDati(db, dati, cartelle())).toBe(false)
    zitto.mockRestore()
    const dopo = new RadioDb(join(dati, 'radio.db'))
    expect(dopo.getSettings().aiDescription).toBe('di prima')
    expect(rispostaImport(dopo, dati)).toMatchObject({ stato: null, errore: expect.stringMatching(/rimasto tutto com'era/) })
    dopo.close()
  })
})

it('la rotazione attiva è quella dell\'ora di adesso, non quella del backup della notte', () => {
  const profilo = (name: string) => ({ name, genres: [], yearFrom: null, yearTo: null, artistSeparationMinutes: null, jingleEvery: null })
  const e = (time: string, name: string, enabled = true): ScheduledEvent => ({ id: 1, ...evento(name, [{ type: 'rotation', profile: profilo(name) }, { type: 'djMix', on: true, level: 'morbido' }], { time, enabled }) })
  const eventi = [e('07:00', 'Mattina'), e('22:00', 'Notte'), e('09:00', 'Spento', false)]
  expect(rotazioneDiAdesso(eventi, new Date(2026, 11, 24, 10, 0))).toMatchObject({ rotationProfile: { name: 'Mattina' }, djMix: true, djLevel: 'morbido' })
  expect(rotazioneDiAdesso(eventi, new Date(2026, 11, 24, 5, 0))).toMatchObject({ rotationProfile: { name: 'Notte' } })
  expect(rotazioneDiAdesso([], new Date())).toEqual({})
})
