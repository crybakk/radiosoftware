import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { addUploadedEpisode, dayToSeconds, importFromAzuracast, looksLikeMp3, normalizeBase, prepareMp3, toMp3Args, type ImportState } from './importaPuntate.ts'
import { execFileSync } from 'node:child_process'
import { Programs } from './programmi.ts'
import type { Proc, Spawn } from './puntate.ts'

const tmp = (): string => mkdtempSync(join(tmpdir(), 'importa-'))
const MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(5000, 1)])
const WAV = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(5000, 2)])
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
const seconds = async (): Promise<number> => 1800

/** ffmpeg finto: scrive l'MP3 nel file d'uscita (ultimo argomento). */
const fakeFfmpeg = (calls: string[][]): Spawn => (_cmd, args) => {
  calls.push(args)
  const ev = new EventEmitter()
  writeFileSync(args[args.length - 1], MP3)
  setTimeout(() => ev.emit('exit', 0), 1)
  return { stdout: null, stderr: new EventEmitter() as unknown as NodeJS.ReadableStream, on: (_e, cb) => void ev.on('exit', cb), kill: () => {} } as Proc
}

describe('puntate caricate e importate', () => {
  it('riconosce gli MP3 e sistema indirizzi e date', () => {
    expect(looksLikeMp3(MP3)).toBe(true)
    expect(looksLikeMp3(Buffer.from([0xff, 0xfb, 0x90]))).toBe(true)
    expect(looksLikeMp3(WAV)).toBe(false)
    expect(normalizeBase('radio.esempio.it/')).toBe('https://radio.esempio.it')
    expect(normalizeBase(' http://192.168.1.177 ')).toBe('http://192.168.1.177')
    expect(() => normalizeBase('https://')).toThrow()
    expect(() => normalizeBase('  ')).toThrow()
    expect(() => normalizeBase('http://a b')).toThrow()
    expect(new Date(dayToSeconds('2026-11-30') * 1000).getDate()).toBe(30)
    expect(dayToSeconds('', 5000)).toBe(5)
  })

  it('puntata registrata fuori: un WAV diventa MP3 e si pubblica subito', async () => {
    const p = new Programs(tmp())
    const prog = p.saveProgram({ title: 'Sera', slots: [] })
    const dir = tmp()
    const calls: string[][] = []
    writeFileSync(join(dir, 'a.caricata'), WAV)
    const e = await addUploadedEpisode(p, join(dir, 'a.caricata'), { programId: prog.id, title: '', description: 'ospite', day: '2026-11-20' }, { spawn: fakeFfmpeg(calls), seconds })
    expect(calls).toHaveLength(1)
    expect(e.status).toBe('pubblicata')
    expect(e.title).toBe('Sera del 20 novembre 2026')
    expect(e.length).toBe(1800)
    expect(p.publicEpisodes(prog.id).map((x) => x.id)).toEqual([e.id])
    expect(existsSync(join(dir, 'a.caricata'))).toBe(false)
    // un MP3 resta com'è, senza ffmpeg
    writeFileSync(join(dir, 'b.caricata'), MP3)
    const e2 = await addUploadedEpisode(p, join(dir, 'b.caricata'), { programId: prog.id, title: 'Speciale', description: '', day: '' }, { spawn: fakeFfmpeg(calls), seconds })
    expect(calls).toHaveLength(1)
    expect(readFileSync(p.episodeFile(e2.id))).toEqual(MP3)
    // troppo corta: niente puntata
    writeFileSync(join(dir, 'c.caricata'), MP3)
    await expect(addUploadedEpisode(p, join(dir, 'c.caricata'), { programId: prog.id, title: '', description: '', day: '' }, { seconds: async () => 3 })).rejects.toThrow('10 secondi')
    await expect(addUploadedEpisode(p, join(dir, 'c.caricata'), { programId: 'nessuno', title: '', description: '', day: '' })).rejects.toThrow('programma')
  })

  it('importa da AzuraCast programmi, copertine e puntate con gli stessi identificativi, una volta sola', async () => {
    const base = 'https://vecchio.test'
    const root = `${base}/api/station/1/public`
    const asked: string[] = []
    const routes: Record<string, unknown> = {
      [`${root}/podcasts`]: [
        { id: 'p-1', title: 'DI GIOVEDI', description: 'giovedì sera', author: 'Anna', art: `${base}/art/p-1.jpg`, links: { episodes: `${root}/podcast/p-1/episodes` } },
        { id: 'p-2', title: 'Holis', description: '', author: '', art: '' }
      ],
      [`${root}/podcast/p-1/episodes`]: [
        { id: 'e-1', title: 'Prima', description: 'uno', publish_at: 1_700_000_000, has_media: true, links: { download: `${base}/dl/e-1` } },
        { id: 'e-2', title: 'Senza audio', has_media: false }
      ],
      // AzuraCast diviso in pagine
      [`${root}/podcast/p-2/episodes`]: { page: 1, total_pages: 1, rows: [{ id: 'e-3', title: 'Holis 1', publish_at: 1_700_100_000, has_media: true }] }
    }
    const fakeFetch = async (url: string): Promise<Response> => {
      asked.push(url)
      const clean = url.replace(/[?&]per_page=100&page=\d+$/, '')
      if (clean in routes) return new Response(JSON.stringify(routes[clean]), { status: 200 })
      if (url.endsWith('/art/p-1.jpg')) return new Response(JPG, { status: 200 })
      if (url === `${base}/dl/e-1`) return new Response(MP3, { status: 200 })
      if (url === `${root}/podcast/p-2/episode/e-3/download`) return new Response(WAV, { status: 200 })
      return new Response('no', { status: 404 })
    }
    const p = new Programs(tmp())
    const states: ImportState[] = []
    const calls: string[][] = []
    const st = await importFromAzuracast(p, 'vecchio.test', { fetch: fakeFetch, spawn: fakeFfmpeg(calls), seconds, onState: (s) => states.push(s) })
    expect(st).toMatchObject({ running: false, progress: 'finito', programs: 2, episodes: 2, errors: [] })
    expect(states[0].running).toBe(true)
    expect(p.get('p-1')).toMatchObject({ title: 'DI GIOVEDI', author: 'Anna', art: 'jpg', published: true, record: false, slots: [] })
    expect(p.publicEpisodes('p-1').map((e) => [e.id, e.title, e.publishAt])).toEqual([['e-1', 'Prima', 1_700_000_000]])
    expect(p.publicEpisodes('p-2').map((e) => e.id)).toEqual(['e-3'])
    expect(calls).toHaveLength(1)
    // di nuovo: niente doppioni
    const again = await importFromAzuracast(p, base, { fetch: fakeFetch, spawn: fakeFfmpeg(calls), seconds })
    expect(again).toMatchObject({ programs: 0, episodes: 0, skipped: 2, errors: [] })
    expect(p.list()).toHaveLength(2)
  })

  it('AzuraCast non raggiungibile: lo dice', async () => {
    const st = await importFromAzuracast(new Programs(tmp()), 'https://vecchio.test', { fetch: async () => new Response('x', { status: 502 }) })
    expect(st.progress).toBe('interrotta')
    expect(st.errors[0]).toContain('502')
  })
})

describe('conversione delle puntate caricate: solo audio, con limiti (audit 08/12/2026)', () => {
  it('ffmpeg accetta solo formati audio dal file stesso, con durata, grandezza e tempo massimi', () => {
    const a = toMp3Args('in', 'out')
    expect(a.slice(a.indexOf('-protocol_whitelist'), a.indexOf('-protocol_whitelist') + 2)).toEqual(['-protocol_whitelist', 'file'])
    expect(a).toContain('-format_whitelist')
    expect(a.indexOf('-format_whitelist')).toBeLessThan(a.indexOf('-i'))
    expect(a).toContain('-t')
    expect(a).toContain('-fs')
  })

  it('un elenco di file (concat) non diventa una puntata', async () => {
    let ffmpeg = true
    try {
      execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
    } catch {
      ffmpeg = false
    }
    if (!ffmpeg) return
    const dir = tmp()
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=d=2', join(dir, 'bozza.mp3')])
    const lista = join(dir, 'lista.caricata')
    writeFileSync(lista, `ffconcat version 1.0\n${'file bozza.mp3\n'.repeat(50)}`)
    await expect(prepareMp3(lista, join(dir, 'uscita.mp3'))).rejects.toThrow('non è un audio leggibile')
    expect(existsSync(join(dir, 'uscita.mp3'))).toBe(false)
  })

  it('una conversione che non finisce si ferma da sola', async () => {
    const dir = tmp()
    const src = join(dir, 'x.caricata')
    writeFileSync(src, WAV)
    let ucciso = false
    const ev = new EventEmitter()
    const lento: Spawn = () =>
      ({ stdout: null, stderr: new EventEmitter() as unknown as NodeJS.ReadableStream, on: (_e, cb) => void ev.on('exit', cb), kill: () => { ucciso = true; ev.emit('exit', null) } }) as Proc
    await expect(prepareMp3(src, join(dir, 'y.mp3'), { spawn: lento, timeoutMs: 20 })).rejects.toThrow('durata troppo')
    expect(ucciso).toBe(true)
  })
})
