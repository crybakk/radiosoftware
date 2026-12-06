import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { RadioDb } from '../src/core/db'

const base = { kind: 'music' as const, size: 1, mtime: 1, album: '', year: null, duration: 200, bitrate: 320, sampleRate: 44100, composer: '', publisher: '', isrc: '', genre: '' }
const nuovoDb = (): RadioDb => new RadioDb(join(mkdtempSync(join(tmpdir(), 'pl-')), 'r.db'))

describe('filtri della selezione brani: artista e cartella', () => {
  it('elenca artisti e cartelle a scalini, e filtra per cartella (con le sottocartelle) e artista esatto', () => {
    const db = nuovoDb()
    db.addFolder('C:\\Musica', 'music')
    db.addFolder('C:\\Jingle', 'jingle')
    db.upsertScanned({ ...base, path: 'C:\\Musica\\Pop\\Mina\\a.mp3', title: 'A', artist: 'Mina' })
    db.upsertScanned({ ...base, path: 'C:\\Musica\\Pop\\Mina\\b.mp3', title: 'B', artist: 'mina ' })
    db.upsertScanned({ ...base, path: 'C:\\Musica\\Pop italiano\\c.mp3', title: 'C', artist: 'Minacelentano' })
    db.upsertScanned({ ...base, path: 'C:\\Musica\\d.mp3', title: 'D', artist: 'Vasco' })
    db.upsertScanned({ ...base, path: 'C:\\Jingle\\j.mp3', title: 'J', artist: '', kind: 'jingle' })

    expect(db.artists()).toEqual([
      { name: expect.stringMatching(/^mina$/i), count: 2 },
      { name: 'Minacelentano', count: 1 },
      { name: 'Vasco', count: 1 }
    ])
    expect(db.cartelle()).toEqual([
      { path: 'C:\\Jingle', name: 'Jingle', count: 1 },
      { path: 'C:\\Musica', name: 'Musica', count: 4 }
    ])
    expect(db.cartelle('C:\\Musica')).toEqual([
      { path: 'C:\\Musica\\Pop', name: 'Pop', count: 2 },
      { path: 'C:\\Musica\\Pop italiano', name: 'Pop italiano', count: 1 }
    ])
    expect(db.cartelle('C:\\Musica\\Pop')).toEqual([{ path: 'C:\\Musica\\Pop\\Mina', name: 'Mina', count: 2 }])
    expect(db.cartelle('C:\\Musica\\Pop\\Mina')).toEqual([])

    const titoli = (q: Parameters<RadioDb['searchTracks']>[0]): string[] => db.searchTracks(q).tracks.map((t) => t.title).sort()
    // "Pop" non prende "Pop italiano"
    expect(titoli({ folder: 'C:\\Musica\\Pop' })).toEqual(['A', 'B'])
    expect(titoli({ folder: 'C:\\Musica' })).toEqual(['A', 'B', 'C', 'D'])
    // artista esatto: "Mina" non prende "Minacelentano", senza badare a maiuscole e spazi
    expect(titoli({ artistExact: 'MINA' })).toEqual(['A', 'B'])
    expect(titoli({ artist: 'mina' })).toEqual(['A', 'B', 'C'])
    expect(titoli({ artistExact: 'Mina', folder: 'C:\\Musica\\Pop italiano' })).toEqual([])
  })
})

describe('playlist tue', () => {
  it('crea "Preferiti" da sola, aggiunge senza doppioni, sposta, toglie, rinomina e cancella', () => {
    const db = nuovoDb()
    const a = db.upsertScanned({ ...base, path: '/m/a.mp3', title: 'A', artist: 'X' })
    const b = db.upsertScanned({ ...base, path: '/m/b.mp3', title: 'B', artist: 'Y' })
    const c = db.upsertScanned({ ...base, path: '/m/c.mp3', title: 'C', artist: 'Z', duration: 100 })

    const [pref] = db.listPlaylists()
    expect(pref).toMatchObject({ name: 'Preferiti', count: 0 })
    expect(db.addToPlaylist(pref.id, [a, b, a, 9999])).toBe(2)
    expect(db.addToPlaylist(pref.id, [b, c])).toBe(1)
    const titoli = (): string[] => db.playlistTracks(pref.id).map((x) => x.track.title)
    expect(titoli()).toEqual(['A', 'B', 'C'])
    expect(db.listPlaylists()[0]).toMatchObject({ count: 3, duration: 500 })

    const items = db.playlistTracks(pref.id)
    db.movePlaylistItem(items[2].itemId, -1)
    expect(titoli()).toEqual(['A', 'C', 'B'])
    db.movePlaylistItem(items[0].itemId, -1) // già in cima: non cambia
    expect(titoli()).toEqual(['A', 'C', 'B'])
    db.removeFromPlaylist(items[0].itemId)
    expect(titoli()).toEqual(['C', 'B'])

    // un brano tolto dalla libreria non compare (e non conta)
    db.updateTrack(b, { enabled: false })
    expect(titoli()).toEqual(['C'])
    expect(db.listPlaylists()[0].count).toBe(1)

    const altra = db.createPlaylist('  Preferiti ')
    expect(db.listPlaylists().map((p) => p.name)).toEqual(['Preferiti', 'Preferiti (2)'])
    db.renamePlaylist(altra, 'Sabato sera')
    expect(db.listPlaylists().map((p) => p.name)).toEqual(['Preferiti', 'Sabato sera'])
    expect(db.createPlaylist('')).toBeGreaterThan(0)
    expect(db.listPlaylists().map((p) => p.name)).toContain('Nuova playlist')

    db.deletePlaylist(pref.id)
    expect(db.listPlaylists().map((p) => p.name)).toEqual(['Nuova playlist', 'Sabato sera'])
    // i brani restano in libreria
    expect(db.getTrack(a)).not.toBeNull()
  })
})

describe('playlist tue negli eventi e dal pannello', () => {
  it('evento "★ Playlist tua": brani in coda nell\'ordine, errore chiaro se vuota o cancellata', async () => {
    const { expandEvent } = await import('../src/core/eventActions')
    const db = nuovoDb()
    const a = db.upsertScanned({ ...base, path: '/m/a.mp3', title: 'A', artist: 'X' })
    const b = db.upsertScanned({ ...base, path: '/m/b.mp3', title: 'B', artist: 'Y' })
    const id = db.createPlaylist('Sera')
    db.addToPlaylist(id, [b, a])
    const ev = (playlistId: number, name: string) => ({
      id: 1, label: 'Prova', time: '10:00', days: [1], repeatMinutes: 0, untilTime: null, validFrom: null, validTo: null,
      mode: 'soft' as const, toleranceSeconds: 0, enabled: true,
      actions: [{ type: 'myPlaylist' as const, playlistId, name, placement: 'replace' as const }]
    })
    const fx = { now: () => new Date(), runCommand: () => {} }
    const steps = await expandEvent(db, ev(id, 'Sera'), fx)
    expect(steps[0]).toMatchObject({ kind: 'tracks', placement: 'replace' })
    expect((steps[0] as { tracks: { title: string }[] }).tracks.map((t) => t.title)).toEqual(['B', 'A'])
    const vuota = db.createPlaylist('Vuota')
    expect(await expandEvent(db, ev(vuota, 'Vuota'), fx)).toEqual([{ kind: 'error', message: 'la playlist «Vuota» è vuota' }])
    db.deletePlaylist(id)
    expect(await expandEvent(db, ev(id, 'Sera'), fx)).toEqual([{ kind: 'error', message: "la playlist «Sera» non c'è più" }])
  })

  it('azione da remoto ripulita e richiesta la scelta della playlist', async () => {
    const { cleanAction } = await import('../src/core/remoteEvents')
    const { validateEvent } = await import('../src/core/db')
    expect(cleanAction({ type: 'myPlaylist', playlistId: '7', name: 'Sera', placement: 'boh', extra: 1 })).toEqual({ type: 'myPlaylist', playlistId: 7, name: 'Sera', placement: 'front' })
    const e = { label: 'x', time: '10:00', days: [1], repeatMinutes: 0, untilTime: null, validFrom: null, validTo: null, mode: 'soft' as const, toleranceSeconds: 0, enabled: true }
    expect(() => validateEvent({ ...e, actions: [{ type: 'myPlaylist', playlistId: 0, name: '', placement: 'front' }] })).toThrow('Scegli quale playlist')
  })

  it('comandi del pannello: elenco, brani, tutta in coda, aggiungi e togli', async () => {
    const { executeRemote } = await import('../src/core/remote')
    const { PlayoutEngine } = await import('../src/core/playout')
    const { FakeBackend, FakeClock } = await import('./helpers')
    const db = nuovoDb()
    const a = db.upsertScanned({ ...base, path: '/m/a.mp3', title: 'A', artist: 'X' })
    const b = db.upsertScanned({ ...base, path: '/m/b.mp3', title: 'B', artist: 'Y' })
    const c = db.upsertScanned({ ...base, path: '/m/c.mp3', title: 'C', artist: 'Z' })
    const id = db.listPlaylists()[0].id
    db.addToPlaylist(id, [a, b])
    const clock = new FakeClock()
    const host = { pickNext: async () => null, onPlayed: () => {}, onError: () => {} }
    const engine = new PlayoutEngine(new FakeBackend(clock), host as never, { crossfadeSeconds: 2, targetLoudness: -16, autoQueueLength: 3 }, () => clock.now())
    engine.enqueue(db.getTrack(c)!)
    const deps = {
      getTrack: async (i: number) => db.getTrack(i),
      search: async () => [],
      carts: () => [],
      replay: async () => null,
      playlists: {
        list: async () => db.listPlaylists(),
        tracks: async (i: number) => db.playlistTracks(i),
        add: async (i: number, ids: number[]) => db.addToPlaylist(i, ids),
        remove: async (itemId: number) => db.removeFromPlaylist(itemId)
      }
    }
    expect(await executeRemote(engine, { type: 'playlists' }, deps)).toMatchObject([{ name: 'Preferiti', count: 2 }])
    const tr = (await executeRemote(engine, { type: 'playlistTracks', id }, deps)) as { title: string; itemId: number; path?: string }[]
    expect(tr.map((t) => t.title)).toEqual(['A', 'B'])
    expect(tr[0].path).toBeUndefined()
    // "next": tutta la playlist prima del resto della coda, nel suo ordine
    expect(await executeRemote(engine, { type: 'playlistEnqueue', id, where: 'next' }, deps)).toEqual({ count: 2 })
    expect(engine.snapshot().queue.map((q) => q.track.title)).toEqual(['A', 'B', 'C'])
    expect(await executeRemote(engine, { type: 'playlistAdd', id, trackId: c }, deps)).toEqual({ added: 1 })
    expect(await executeRemote(engine, { type: 'playlistAdd', id, trackId: c }, deps)).toEqual({ added: 0 })
    await executeRemote(engine, { type: 'playlistRemove', itemId: tr[0].itemId }, deps)
    expect(db.playlistTracks(id).map((x) => x.track.title)).toEqual(['B', 'C'])
    // regia senza playlist (versione vecchia del collegamento)
    const { playlists: _p, ...senza } = deps
    await expect(executeRemote(engine, { type: 'playlists' }, senza)).rejects.toThrow('aggiorna la regia')
  })
})
