/**
 * Revisione di libreria, database, eventi, rotazioni e sincronizzazione (13/12/2026).
 */
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { RadioDb, type ScannedFile } from '../src/core/db'
import { RegistrazioneProgrammi, type FineRegia, type ProgrammaStudio } from '../src/core/registrazioneProgrammi'
import { syncServerPlays } from '../src/core/serverPlays'
import type { PonteClient, ServerPlay } from '../src/core/ponteClient'

const file = (path: string, p: Partial<ScannedFile> = {}): ScannedFile => ({
  path,
  kind: 'music',
  size: 1000,
  mtime: 1,
  title: path.split('/').pop()!,
  artist: 'Artista',
  album: '',
  year: null,
  genre: '',
  composer: '',
  publisher: '',
  isrc: '',
  duration: 200,
  bitrate: 192,
  sampleRate: 44100,
  ...p
})

describe('letture di tutta la libreria senza le battute del Mix DJ', () => {
  it('rotazione, server e pulizia non si portano dietro battute, voce e parti (pesano decine di MB su 20.000 brani)', () => {
    const db = new RadioDb(':memory:')
    db.addFolder('/m', 'music')
    const id = db.upsertScanned(file('/m/a.mp3', { title: 'Track 01' }))
    db.saveDj(id, { bpm: 120, firstDownbeat: 0.5, gridConfidence: 0.9, key: '8A', energy: 6, introEnd: 10, outroStart: 190, downbeats: [0.5, 2.5, 4.5], vocals: [[10, 50]] })
    const rot = db.rotationCandidates('music')[0]
    expect(rot.dj?.bpm).toBe(120)
    expect(rot.dj?.downbeats).toBeUndefined()
    const srv = db.musicForServer()[0].track
    expect(srv.title).toBe('Track 01')
    expect(srv.dj?.energy).toBe(6)
    expect(srv.dj?.downbeats).toBeUndefined()
    expect(srv.dj?.vocals).toBeUndefined()
    expect(db.daControllare().tracks[0].dj?.downbeats).toBeUndefined()
    // la scheda del brano (e il Mix DJ) le ha ancora
    expect(db.getTrack(id)?.dj?.downbeats).toEqual([0.5, 2.5, 4.5])
  })
})

describe('categorie ed etichette con le lettere accentate', () => {
  it('un\'etichetta "novità" trova i suoi brani nella libreria e nel brano a caso degli eventi', () => {
    const db = new RadioDb(':memory:')
    const id = db.upsertScanned(file('/m/a.mp3'))
    db.upsertScanned(file('/m/b.mp3'))
    db.setUserTag([id], 'Novità', true)
    const cat = db.categories().find((c) => c.mine)!
    expect(cat.name).toBe('novità')
    expect(db.searchTracks({ category: cat.name }).tracks.map((t) => t.id)).toEqual([id])
    expect(db.randomTrack({ genre: 'Novità' })?.id).toBe(id)
  })
})

describe('brano a caso da una cartella', () => {
  it('"…/Pop" non prende i brani di "…/Pop italiano"', () => {
    const db = new RadioDb(':memory:')
    db.upsertScanned(file('/m/Pop italiano/a.mp3'))
    const b = db.upsertScanned(file('/m/Pop/b.mp3'))
    for (let i = 0; i < 20; i++) expect(db.randomTrack({ folder: '/m/Pop' })?.id).toBe(b)
    expect(db.randomTrack({ folder: 'C:\\Musica\\Pop' })).toBeNull()
  })
})

describe('passaggi suonati dal server', () => {
  it('ogni 10 minuti si riscarica l\'ultimo giorno: se non c\'è niente di nuovo non si rilegge tutta la libreria', async () => {
    const db = new RadioDb(':memory:')
    db.addFolder('/m', 'music')
    db.upsertScanned(file('/m/a.mp3', { title: 'A' }))
    const plays: ServerPlay[] = [{ id: 'regia/m/a.mp3', at: '2026-12-13T10:00:00.000Z', duration: 200, source: 'autonoma', title: 'A', artist: 'Artista' } as ServerPlay]
    const client = { listPlays: async () => plays } as unknown as PonteClient
    const spy = vi.spyOn(db, 'musicForServer')
    expect(await syncServerPlays(db, client, new Date('2026-12-13T11:00:00Z'))).toBe(1)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(await syncServerPlays(db, client, new Date('2026-12-13T11:10:00Z'))).toBe(0)
    expect(spy).toHaveBeenCalledTimes(1)
    // uno nuovo sì
    plays.push({ ...plays[0], at: '2026-12-13T11:05:00.000Z' })
    expect(await syncServerPlays(db, client, new Date('2026-12-13T11:20:00Z'))).toBe(1)
    expect(spy).toHaveBeenCalledTimes(2)
    expect(db.listLog(new Date('2026-12-13T00:00:00Z'), new Date('2026-12-14T00:00:00Z'))).toHaveLength(2)
  })
})

describe('invio delle registrazioni dei programmi', () => {
  const fds = (): number => readdirSync('/proc/self/fd').length
  it.skipIf(!existsSync('/proc/self/fd'))('un invio non riuscito non lascia il file aperto (su Windows resterebbe bloccato)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'regrev-'))
    const rec = join(dir, 'reg.mp3')
    const at = (hm: string): number => new Date(`2026-11-23T${hm}:00`).getTime()
    const PROG: ProgrammaStudio = { id: 'sera', title: 'Sera', studio: true, marginMinutes: 2, slots: [{ days: [1], start: '21:00', end: '22:00' }] }
    let now = at('21:00')
    let active = false
    const recorder = {
      start: () => {
        active = true
      },
      stop: async () => {
        active = false
        writeFileSync(rec, Buffer.alloc(200_000))
        return { file: rec, startedAt: '', endedAt: '' }
      },
      status: () => ({ active, bytes: 0, problem: null })
    }
    const server = {
      fine: async () => ({ usa: 'regia' as const }),
      // il ponte non risponde: l'invio fallisce senza leggere il file
      upload: async (_f: FineRegia, _body: ReadableStream<Uint8Array>) => {
        throw new Error('ponte non raggiungibile')
      }
    }
    const r = new RegistrazioneProgrammi({ recorder, server: () => server, programs: async () => [PROG], stateFile: join(dir, 's.json'), now: () => now, log: () => {} })
    await r.tick()
    now = at('22:03')
    await r.tick()
    await new Promise((res) => setTimeout(res, 50))
    const prima = fds()
    for (let i = 0; i < 10; i++) {
      now += 61_000
      await r.tick()
    }
    await new Promise((res) => setTimeout(res, 100))
    expect(r.status().invii[0].errore).toBe('ponte non raggiungibile')
    expect(fds() - prima).toBeLessThan(3)
  })
})
