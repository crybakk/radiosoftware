import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { replayTrack } from '../src/core/eventActions'
import { flussoConRipresa } from '../src/core/flussoRipresa'
import { ReplicheCache, replicheInArrivo } from '../src/core/replicheCache'
import type { EventAction, ScheduledEvent } from '../src/core/types'

// Le repliche arrivano dal server: una caduta del 4G non deve più farle finire a metà.

const audio = Uint8Array.from({ length: 300_000 }, (_, i) => (i * 7) % 251)
const URL_PUNTATA = 'https://ponte.test/api/station/radio/public/podcast/digiovedi/episode/e3/download.mp3'

/** Server finto con le richieste parziali; `taglia` = dopo quanti byte la prima risposta cade. */
function server(opts: { taglia?: number; appesa?: boolean; diretta?: boolean } = {}) {
  const richieste: (string | null)[] = []
  let prima = true
  const fetchFn = async (_url: string, init?: { headers?: Record<string, string> }): Promise<Response> => {
    const range = init?.headers?.Range ?? null
    richieste.push(range)
    const da = range ? Number(/bytes=(\d+)-/.exec(range)![1]) : 0
    const pezzo = audio.subarray(da)
    const tagliaQui = prima && opts.taglia != null
    prima = false
    let mandati = false
    const body = new ReadableStream<Uint8Array>({
      start(ctrl) {
        if (tagliaQui) return
        for (let i = 0; i < pezzo.length; i += 16_384) ctrl.enqueue(pezzo.slice(i, i + 16_384))
        ctrl.close()
      },
      // la prima risposta manda un pezzo, poi cade (o resta appesa)
      pull(ctrl) {
        if (!tagliaQui) return
        if (!mandati) {
          mandati = true
          ctrl.enqueue(pezzo.slice(0, opts.taglia))
          return
        }
        if (!opts.appesa) ctrl.error(new Error('connessione caduta'))
        return new Promise<void>(() => undefined)
      }
    })
    const headers: Record<string, string> = { 'Content-Type': 'audio/mpeg' }
    if (!opts.diretta) {
      headers['Accept-Ranges'] = 'bytes'
      headers['Content-Length'] = String(pezzo.length)
      if (range) headers['Content-Range'] = `bytes ${da}-${audio.length - 1}/${audio.length}`
    }
    return new Response(body, { status: range ? 206 : 200, headers })
  }
  return { fetchFn, richieste }
}

async function tutto(body: ReadableStream<Uint8Array> | null): Promise<Uint8Array> {
  return new Uint8Array(await new Response(body).arrayBuffer())
}

const dirs: string[] = []
const cartella = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'repliche-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const ev = (p: Partial<ScheduledEvent>): ScheduledEvent => ({
  id: 1, label: 'Replica', time: '21:01', days: [0, 1, 2, 3, 4, 5, 6], repeatMinutes: 0, untilTime: null, validFrom: null, validTo: null,
  mode: 'hard', toleranceSeconds: 0, enabled: true,
  actions: [{ type: 'replay', programId: 'digiovedi', title: 'DI GIOVEDI', episodeId: 'e3' } as EventAction],
  ...p
})

describe('repliche in arrivo', () => {
  it('trova le repliche delle prossime 3 ore, anche dopo mezzanotte, e non quelle passate o spente', () => {
    const now = new Date(2026, 11, 17, 18, 30)
    expect(replicheInArrivo([ev({})], now).map((r) => r.at)).toEqual([new Date(2026, 11, 17, 21, 1)])
    expect(replicheInArrivo([ev({})], new Date(2026, 11, 17, 17, 0))).toEqual([])
    expect(replicheInArrivo([ev({})], new Date(2026, 11, 17, 21, 2))).toEqual([])
    expect(replicheInArrivo([ev({ enabled: false })], now)).toEqual([])
    expect(replicheInArrivo([ev({ validTo: '2026-12-16' })], now)).toEqual([])
    expect(replicheInArrivo([ev({ time: '00:30' })], new Date(2026, 11, 17, 23, 0))[0]).toMatchObject({ programId: 'digiovedi', episodeId: 'e3' })
    expect(replicheInArrivo([ev({ actions: [{ type: 'clear' }] })], now)).toEqual([])
  })
})

describe('puntata scaricata sul PC', () => {
  it('scarica la puntata e la replica va in onda dal file', async () => {
    const { fetchFn } = server()
    const cache = new ReplicheCache(cartella(), fetchFn, undefined, { velocitaMax: 0 })
    const t = replayTrack({ title: 'DI GIOVEDI' }, { title: 'Di Giovedi 03', length: 3600, path: URL_PUNTATA })
    expect(cache.perLaMessaInOnda(t).path).toBe(URL_PUNTATA)
    const file = await cache.scarica(URL_PUNTATA)
    expect(readFileSync(file)).toEqual(Buffer.from(audio))
    const inOnda = cache.perLaMessaInOnda(t)
    expect(inOnda.path).toBe(file)
    expect(inOnda.duration).toBe(3600)
  })

  it('se la linea cade a metà riprende da dove era arrivata', async () => {
    const { fetchFn, richieste } = server({ taglia: 100_000 })
    const cache = new ReplicheCache(cartella(), fetchFn, undefined, { velocitaMax: 0, attesaTentativiMs: 1 })
    const file = await cache.scarica(URL_PUNTATA)
    expect(readFileSync(file)).toEqual(Buffer.from(audio))
    expect(richieste).toEqual([null, 'bytes=100000-'])
  })

  it('anche se la linea resta appesa senza errori', async () => {
    const { fetchFn, richieste } = server({ taglia: 70_000, appesa: true })
    const cache = new ReplicheCache(cartella(), fetchFn, undefined, { velocitaMax: 0, attesaTentativiMs: 1, silenzioMs: 50 })
    expect(readFileSync(await cache.scarica(URL_PUNTATA))).toEqual(Buffer.from(audio))
    expect(richieste).toEqual([null, 'bytes=70000-'])
  })

  it('chiesta due volte si scarica una volta sola', async () => {
    const { fetchFn, richieste } = server()
    const cache = new ReplicheCache(cartella(), fetchFn, undefined, { velocitaMax: 0 })
    await Promise.all([cache.scarica(URL_PUNTATA), cache.scarica(URL_PUNTATA)])
    await cache.scarica(URL_PUNTATA)
    expect(richieste.length).toBe(1)
  })

  it('disco non scrivibile: lo scaricamento fallisce con un errore, senza bloccare o chiudere la regia', async () => {
    const dir = cartella()
    const cache = new ReplicheCache(dir, server().fetchFn, undefined, { velocitaMax: 0, attesaTentativiMs: 1 })
    // al posto del file parziale c'è una cartella: la scrittura fallisce subito
    mkdirSync(`${cache.fileFor(URL_PUNTATA)}.part`)
    await expect(cache.scarica(URL_PUNTATA)).rejects.toThrow(/EISDIR/)
    expect(cache.pronto(URL_PUNTATA)).toBeNull()
  })

  it('puntata rifatta più corta sul server: il pezzo vecchio si butta e si riscarica', async () => {
    const vero = server().fetchFn
    const fetchFn: typeof vero = async (u, i) => {
      const da = Number(/bytes=(\d+)-/.exec(i?.headers?.Range ?? '')?.[1] ?? 0)
      if (da >= audio.length) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${audio.length}` } })
      return vero(u, i)
    }
    const cache = new ReplicheCache(cartella(), fetchFn, undefined, { velocitaMax: 0, attesaTentativiMs: 1 })
    const parte = `${cache.fileFor(URL_PUNTATA)}.part`
    writeFileSync(parte, Buffer.alloc(audio.length + 5000))
    expect(readFileSync(await cache.scarica(URL_PUNTATA))).toEqual(Buffer.from(audio))
    // e se il pezzo è già la puntata intera si usa com'è
    const altra = new ReplicheCache(cartella(), fetchFn, undefined, { velocitaMax: 0 })
    writeFileSync(`${altra.fileFor(URL_PUNTATA)}.part`, audio)
    expect(readFileSync(await altra.scarica(URL_PUNTATA))).toEqual(Buffer.from(audio))
  })

  it('le puntate vecchie di più di due giorni si cancellano', () => {
    const dir = cartella()
    const cache = new ReplicheCache(dir, server().fetchFn)
    const vecchia = cache.fileFor('https://x/vecchia.mp3')
    const nuova = cache.fileFor('https://x/nuova.mp3')
    writeFileSync(vecchia, 'a')
    writeFileSync(nuova, 'b')
    const tre = (Date.now() - 3 * 24 * 3600_000) / 1000
    utimesSync(vecchia, tre, tre)
    cache.pulisci()
    expect(existsSync(vecchia)).toBe(false)
    expect(existsSync(nuova)).toBe(true)
  })
})

describe('streaming con ripresa automatica', () => {
  it('una caduta a metà non interrompe il flusso: si ricollega dal byte giusto', async () => {
    const { fetchFn, richieste } = server({ taglia: 120_000 })
    const righe: string[] = []
    const f = await flussoConRipresa(fetchFn, URL_PUNTATA, { attesaMs: 1, log: (r) => righe.push(r) })
    expect(f.status).toBe(200)
    expect(await tutto(f.body)).toEqual(audio)
    expect(richieste).toEqual([null, 'bytes=120000-'])
    expect(righe.join('\n')).toMatch(/interrotto a 40%/)
    expect(righe.join('\n')).toMatch(/ripreso/)
  })

  it('anche se la linea resta appesa senza errori', async () => {
    const { fetchFn } = server({ taglia: 50_000, appesa: true })
    const f = await flussoConRipresa(fetchFn, URL_PUNTATA, { attesaMs: 1, silenzioMs: 50 })
    expect(await tutto(f.body)).toEqual(audio)
  })

  it('se chi ascolta se ne va durante l\'attesa non ci si ricollega', async () => {
    const { fetchFn, richieste } = server({ taglia: 1000 })
    const f = await flussoConRipresa(fetchFn, URL_PUNTATA, { attesaMs: 30 })
    const r = f.body!.getReader()
    await r.read()
    void r.read().catch(() => undefined)
    await new Promise((ok) => setTimeout(ok, 10))
    await r.cancel()
    await new Promise((ok) => setTimeout(ok, 60))
    expect(richieste).toEqual([null])
  })

  it('dopo troppo tempo senza linea si arrende', async () => {
    let n = 0
    const base = server({ taglia: 1000 }).fetchFn
    const fetchFn = async (u: string, i?: { headers?: Record<string, string> }): Promise<Response> => {
      if (n++ === 0) return base(u, i)
      throw new Error('niente linea')
    }
    const f = await flussoConRipresa(fetchFn, URL_PUNTATA, { attesaMs: 5, ripresaMaxMs: 30 })
    await expect(tutto(f.body)).rejects.toThrow()
  })

  it('le dirette (senza lunghezza) passano com\'erano', async () => {
    const { fetchFn } = server({ diretta: true })
    const f = await flussoConRipresa(fetchFn, 'https://radio.test/live')
    expect(f.headers['Content-Length']).toBeUndefined()
    expect(await tutto(f.body)).toEqual(audio)
  })
})
