import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CambioModalita } from '../ponte/controllo/src/modalita'
import { RadioDb, type ScannedFile } from '../src/core/db'
import type { PonteClient } from '../src/core/ponteClient'
import { ritrovaBrani, scanLibrary } from '../src/core/scanner'
import type { TrackKind } from '../src/core/types'
import { adattaAlPc, mettiDaParte } from '../src/main/importaDati'
import { applyPendingRestore } from '../src/main/ponte'
import { ServerLibrarySync } from '../src/main/serverSync'

let base: string
let pc: string
let casa: string
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'aggiungi-'))
  pc = join(base, 'pc')
  casa = join(base, 'casa')
  mkdirSync(pc)
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

const brano = (path: string, size: number, kind: TrackKind = 'music'): ScannedFile => ({
  path, kind, size, mtime: 1000, title: path.split('/').at(-1)!.replace('.mp3', ''), artist: 'Artista', album: '', year: 1990, genre: 'Pop',
  composer: '', publisher: '', isrc: '', duration: 200, bitrate: 320, sampleRate: 44100
})

/** I file sul server, con la grandezza. */
let sulServer: Map<string, number>
const spostati: [string, string][] = []
const client = {
  standalone: async () => ({ quando: null, file: [...sulServer].map(([id, size]) => ({ id, size })) }),
  standaloneFile: async (id: string) => new Response(new Uint8Array(sulServer.get(id)!).fill(1)).body!,
  moveUploaded: async (da: string, a: string) => {
    spostati.push([da, a])
    sulServer.set(`/musica/${a}`, sulServer.get(`/musica/${da}`)!)
    sulServer.delete(`/musica/${da}`)
  }
} as unknown as PonteClient

/** I dati di uno standalone, come li lascia il motore. */
function datiStandalone(): Buffer {
  const file = join(base, 'motore.db')
  const db = new RadioDb(file)
  for (const [p, k] of [['/musica', 'music'], ['/jingle', 'jingle'], ['/spot', 'spot']] as const) db.addFolder(p, k)
  const a = db.upsertScanned(brano('/musica/caricati/Uno.mp3', 100))
  const b = db.upsertScanned(brano('/musica/Natale/Due.mp3', 200))
  const j = db.upsertScanned(brano('/jingle/Sigla.mp3', 30, 'jingle'))
  db.updateTrack(a, { genre: 'Rock' })
  db.addToPlaylist(db.createPlaylist('La mia'), [b, a])
  db.saveSettings({ cartwall: [j, ...Array<null>(11).fill(null)], jingleEvery: 6, outputDeviceId: '', ponte: { ...db.getSettings().ponte, host: 'controllo', controlToken: 'x' } })
  db.saveEvent({
    label: 'Natale', time: '10:00', days: [0, 1, 2, 3, 4, 5, 6], repeatMinutes: 0, untilTime: null, validFrom: null, validTo: null, mode: 'soft', toleranceSeconds: 0,
    actions: [{ type: 'random', folder: '/musica/Natale' } as never], enabled: true
  })
  const id = db.logStart(db.getTrack(a)!, new Date('2026-12-20T10:00:00Z'))
  db.logEnd(id, new Date('2026-12-20T10:03:00Z'), 180)
  db.close()
  // tutto nel file principale, come un backup
  const s = new DatabaseSync(file)
  s.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  s.close()
  return readFileSync(file)
}

/** La regia prende i dati e si riavvia. `prima` prepara la regia che c'era. */
async function prendi(prima: (db: RadioDb) => void = () => {}): Promise<RadioDb> {
  const vecchio = new RadioDb(join(pc, 'radio.db'))
  vecchio.saveSettings({ outputDeviceId: 'rodecaster', ponte: { ...vecchio.getSettings().ponte, host: 'radio.esempio.it', controlToken: 'mio' } })
  prima(vecchio)
  vecchio.close()
  mettiDaParte(pc, datiStandalone())
  applyPendingRestore(pc)
  const db = new RadioDb(join(pc, 'radio.db'))
  expect(db.importDaFare()).toBe(true)
  expect(adattaAlPc(db, pc, casa)).toBe(true)
  await ritrovaBrani(db)
  return db
}

describe('regia aggiunta a un server standalone', () => {
  beforeEach(() => {
    spostati.length = 0
    sulServer = new Map([['/musica/caricati/Uno.mp3', 100], ['/musica/Natale/Due.mp3', 200], ['/jingle/Sigla.mp3', 30]])
  })

  it('tiene collegamento e schede audio del PC e prende tutto il resto dal server', async () => {
    const db = await prendi()
    expect(db.getSettings()).toMatchObject({ outputDeviceId: 'rodecaster', jingleEvery: 6, benvenutoFatto: true, ponte: { host: 'radio.esempio.it', controlToken: 'mio', librarySync: true } })
    expect(db.listFolders().map((f) => [f.path, f.kind])).toEqual([[join(casa, 'Jingle'), 'jingle'], [join(casa, 'Musica'), 'music'], [join(casa, 'Spot'), 'spot']])
    expect(db.listPlaylists().map((p) => p.name)).toContain('La mia')
    expect(db.listLog(new Date('2026-12-01'), new Date('2027-01-01'))).toHaveLength(1)
    // niente in onda finché i file non ci sono
    expect(db.searchTracks({ text: '', limit: 9 }).tracks).toEqual([])
    db.close()
  })

  it('i brani scendono dal server e tengono playlist, correzioni, tasti jingle ed eventi', async () => {
    const db = await prendi()
    const sync = new ServerLibrarySync(db, pc, () => client, () => {})
    const ac = new AbortController()
    expect(await sync.prendiDaStandalone(client, ac.signal, false, true)).toBe(2)
    expect(existsSync(join(casa, 'Jingle', 'Sigla.mp3'))).toBe(true)
    expect(spostati).toEqual([])
    expect(await sync.prendiDaStandalone(client, ac.signal, true)).toBe(0)
    const tasto = db.getTrack(db.getSettings().cartwall[0]!)!
    expect([tasto.kind, tasto.enabled, tasto.path]).toEqual(['jingle', true, join(casa, 'Jingle', 'Sigla.mp3')])
    const lista = db.playlistTracks(db.listPlaylists().find((p) => p.name === 'La mia')!.id).map((x) => x.track)
    expect(lista.map((t) => [t.title, t.genre, statSync(t.path).size])).toEqual([['Due', 'Pop', 200], ['Uno', 'Rock', 100]])
    expect(db.listEvents()[0].actions[0]).toMatchObject({ folder: join(casa, 'Musica', 'Natale') })
    // sul server prendono il percorso della regia, così non si rimandano su
    expect(spostati.sort()).toEqual([['Natale/Due.mp3', 'regia/Musica/Natale/Due.mp3'], ['caricati/Uno.mp3', 'regia/Musica/caricati/Uno.mp3']])
    // anche se la regola della qualità non li manderebbe, sul server restano: può tornare a fare la musica da solo
    db.saveSettings({ ponte: { ...db.getSettings().ponte, libraryMinKbps: 999 } })
    expect((await sync.keepOnServer())('regia/Musica/Natale/Due.mp3')).toBe(true)
    // una seconda volta non c'è niente da fare
    expect(await sync.prendiDaStandalone(client, ac.signal, true)).toBe(0)
    expect(spostati).toHaveLength(2)
    db.close()
  })

  it('con la stessa musica già sul PC non scarica niente', async () => {
    const mia = join(base, 'Canzoni')
    for (const [n, k] of [['Uno.mp3', 100], ['Natale/Due.mp3', 200]] as const) {
      mkdirSync(join(mia, n, '..'), { recursive: true })
      writeFileSync(join(mia, n), Buffer.alloc(k, 1))
    }
    const db = await prendi((v) => void v.addFolder(mia, 'music'))
    const scarica = vi.spyOn(client, 'standaloneFile')
    const sync = new ServerLibrarySync(db, pc, () => client, () => {})
    expect(await sync.prendiDaStandalone(client, new AbortController().signal, true)).toBe(0)
    expect(scarica.mock.calls.map((c) => c[0])).toEqual(['/jingle/Sigla.mp3'])
    expect(spostati).toHaveLength(2)
    expect(db.listFolders().map((f) => f.path)).toContain(mia)
    scarica.mockRestore()
    db.close()
  })

  it('oltre il limite di MB del giorno si ferma e dice quanti ne mancano', async () => {
    const db = await prendi()
    db.saveSettings({ ponte: { ...db.getSettings().ponte, libraryDailyMb: 0 } })
    const sync = new ServerLibrarySync(db, pc, () => client, () => {})
    expect(await sync.prendiDaStandalone(client, new AbortController().signal, true)).toBe(2)
    // la libreria non dà per spariti i brani che aspettano
    await scanLibrary(db)
    expect(db.braniImportati().filter((b) => b.path === null)).toHaveLength(2)
    db.close()
  })
})

it('il database di prima si mette da parte intero anche se la regia vecchia non ha finito di chiudersi', () => {
  const vecchio = new RadioDb(join(pc, 'radio.db'))
  vecchio.saveSettings({ radioName: 'La mia' })
  // qualcuno lo sta ancora leggendo: il -wal non si può svuotare
  const lettore = new DatabaseSync(join(pc, 'radio.db'))
  lettore.exec('BEGIN')
  lettore.prepare('SELECT count(*) FROM settings').get()
  vecchio.saveSettings({ radioName: 'La mia radio' })
  mettiDaParte(pc, datiStandalone())
  const messo = applyPendingRestore(pc)!
  const copia = new RadioDb(messo)
  expect(copia.getSettings().radioName).toBe('La mia radio')
  copia.close()
  lettore.close()
  vecchio.close()
})

describe('cambio dal pannello', () => {
  it('mette al sicuro i dati, poi chiede di spegnere il motore; tornando indietro li butta', async () => {
    const richieste = join(base, 'richieste')
    mkdirSync(richieste)
    mkdirSync(join(base, 'jingle', 'natale'), { recursive: true })
    writeFileSync(join(base, 'jingle', 'natale', 'a.mp3'), 'xx')
    writeFileSync(join(base, 'jingle', 'note.txt'), 'xx')
    writeFileSync(join(base, 'b.db'), 'dati')
    const applica = vi.fn()
    let rotto = true
    const m = new CambioModalita({
      dataDir: pc, cartellaRichieste: richieste, applica, cartellaMusica: join(base, 'musica'), altre: [join(base, 'jingle'), join(base, 'spot')],
      backupMotore: async () => {
        if (rotto) throw new Error('il motore non risponde')
        return join(base, 'b.db')
      }
    })
    await expect(m.passa('regia')).rejects.toThrow('non risponde')
    expect([existsSync(join(richieste, 'modalita')), applica.mock.calls.length, m.quando()]).toEqual([false, 0, null])
    rotto = false
    await m.passa('regia')
    expect(readFileSync(m.dati, 'utf8')).toBe('dati')
    expect(readFileSync(join(richieste, 'modalita'), 'utf8')).toBe('regia\n')
    expect(m.quando()).not.toBeNull()
    expect(await m.altriFile()).toEqual([{ id: join(base, 'jingle', 'natale', 'a.mp3'), size: 2 }])
    // la regia dà ai brani il suo percorso; tornando indietro ritrovano il loro
    mkdirSync(join(base, 'musica', 'regia'), { recursive: true })
    writeFileSync(join(base, 'musica', 'regia', 'Due.mp3'), 'due')
    await m.segnaSpostato('Natale/Uno.mp3', 'regia/tolto.mp3')
    await m.segnaSpostato('Natale/Due.mp3', 'regia/Due.mp3')
    await m.passa('standalone')
    expect(readFileSync(join(base, 'musica', 'Natale', 'Due.mp3'), 'utf8')).toBe('due')
    expect([existsSync(join(base, 'musica', 'regia', 'Due.mp3')), existsSync(join(base, 'musica', 'Natale', 'Uno.mp3'))]).toEqual([false, false])
    expect([existsSync(m.dati), m.quando(), applica.mock.calls.length]).toEqual([false, null, 2])
  })
})

describe('applica-impostazioni.sh nel server standalone', () => {
  it('accende e spegne il motore secondo la richiesta del pannello, e nient\'altro', () => {
    const srv = join(base, 'srv')
    for (const d of ['sistema', 'richieste', 'bin']) mkdirSync(join(srv, d), { recursive: true })
    cpSync('ponte/sistema/applica-impostazioni.sh', join(srv, 'sistema', 'applica-impostazioni.sh'))
    for (const f of ['docker-compose.motore.yml', 'docker-compose.regia.yml', '.env']) writeFileSync(join(srv, f), '')
    writeFileSync(join(srv, 'bin', 'docker'), `#!/bin/sh\necho "$@" >> ${srv}/fatto\n`)
    chmodSync(join(srv, 'bin', 'docker'), 0o755)
    const giro = (richiesta: string | null): string => {
      if (richiesta !== null) writeFileSync(join(srv, 'richieste', 'modalita'), richiesta)
      rmSync(join(srv, 'fatto'), { force: true })
      execFileSync('bash', [join(srv, 'sistema', 'applica-impostazioni.sh')], { env: { ...process.env, PATH: `${join(srv, 'bin')}:${process.env.PATH}` } })
      expect(existsSync(join(srv, 'richieste', 'modalita'))).toBe(false)
      return readFileSync(join(srv, 'fatto'), 'utf8')
    }
    const con = (f: string): string => `compose -f docker-compose.yml -f docker-compose.${f}.yml`
    expect(giro(null)).toBe(`${con('motore')} up -d --remove-orphans\n`)
    expect(giro('regia\n')).toBe(`${con('regia')} up -d --remove-orphans\n`)
    expect(giro(null)).toBe(`${con('regia')} up -d --remove-orphans\n`)
    expect(giro('; rm -rf / standalone')).toBe(`${con('regia')} up -d --remove-orphans\n`)
    expect(giro('standalone\n')).toBe(`${con('motore')} build motore\n${con('motore')} up -d --remove-orphans\n`)
  })
})
