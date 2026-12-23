import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppEsterna, ATTESA_LINEA_MS, DISSOLVENZA_MS } from './appEsterna.ts'
import { AutonomousPlayer } from './autonoma.ts'
import { BranoRegia, inCorsoAdesso, RITARDO_SRT_MS, type InCorso } from './fineBrano.ts'
import type { EsternaStatus, RemoteState } from './protocol.ts'

const stato = (id: number | null, remaining = 0, extra: Partial<RemoteState> = {}): RemoteState => ({
  mode: 'auto',
  onAir: id === null ? null : { id, title: `T${id}`, artist: 'A', kind: 'music', duration: 200, position: 0, remaining },
  queue: [], carts: [], uplink: 'collegato', lastError: null, at: '', ...extra
})

describe('fine del brano della regia', () => {
  it('aggiunge il ritardo con cui l\'audio arriva al server, anche se la regia non lo dice', () => {
    const b = new BranoRegia()
    b.stato(stato(1, 60, { ritardoAudio: 3 }), 0)
    expect(b.adesso(0)).toMatchObject({ titolo: 'A – T1', finisce: 60_000 + 3000 + 1100 })
    const v = new BranoRegia()
    v.stato(stato(1, 60), 0)
    expect(v.adesso(0)?.finisce).toBe(60_000 + RITARDO_SRT_MS + 1100)
  })

  it('un messaggio in ritardo non sposta la fine in avanti; brano fermo o ripartito sì', () => {
    const b = new BranoRegia()
    b.stato(stato(1, 60, { ritardoAudio: 0 }), 0)
    b.stato(stato(1, 59, { ritardoAudio: 0 }), 1900) // arrivato 900 ms tardi
    expect(b.adesso(1900)?.finisce).toBe(61_100)
    b.stato(stato(1, 200, { ritardoAudio: 0 }), 3000)
    expect(b.adesso(3000)?.finisce).toBe(204_100)
  })

  it('chiave nuova a ogni brano, niente in onda, durata sconosciuta, stato che non arriva più', () => {
    const b = new BranoRegia()
    b.stato(stato(1, 60), 0)
    const k = b.adesso(0)?.chiave
    b.stato(stato(2, 60), 1000)
    expect(b.adesso(1000)?.chiave).not.toBe(k)
    b.stato(stato(null), 2000)
    expect(b.adesso(2000)).toBeNull()
    const ignota = stato(3, 0)
    ignota.onAir!.duration = 0
    b.stato(ignota, 3000)
    expect(b.adesso(3000)?.finisce).toBeNull()
    expect(b.adesso(20_000)).toBeUndefined()
  })
})

describe('cosa si sente adesso', () => {
  const c = (chiave: string): InCorso => ({ chiave, titolo: chiave, finisce: 50_000, ritardo: 0 })
  const base = { altraEsterna: false, autonomaAttiva: false, autonoma: null, studio: false, regia: undefined, riserva: null, now: 0 }
  it('stesso ordine del mixer', () => {
    const tutto = { ...base, altraEsterna: true, autonomaAttiva: true, autonoma: c('a'), studio: true, regia: c('r'), riserva: c('s') }
    expect(inCorsoAdesso(tutto)).toBeUndefined()
    expect(inCorsoAdesso({ ...tutto, altraEsterna: false })?.chiave).toBe('a')
    expect(inCorsoAdesso({ ...tutto, altraEsterna: false, autonomaAttiva: false })?.chiave).toBe('r')
    expect(inCorsoAdesso({ ...tutto, altraEsterna: false, autonomaAttiva: false, studio: false })?.chiave).toBe('s')
    expect(inCorsoAdesso(base)).toBeNull()
  })
  it('un brano già finito secondo i conti non ha più una fine nota', () => {
    expect(inCorsoAdesso({ ...base, riserva: c('s'), now: 60_000 })?.finisce).toBeNull()
  })
})

describe('musica del server', () => {
  it('riserva e diretta autonoma dicono titolo e fine', async () => {
    const t = { id: 'x.mp3', title: 'Uno', artist: 'Tizio', duration: 100, bitrate: 192, gainDb: 0, mtime: 0, size: 0 }
    const lib = { count: () => 1, path: () => '/m/x.mp3', all: () => [t], get: () => t, pickRandom: () => t, search: () => [t] }
    const p = new AutonomousPlayer(lib as never, { setActive: async () => true, push: async () => true, skip: async () => true }, () => 1000)
    expect(p.riservaInCorso()).toBeNull()
    await p.nextReserve()
    p.onReserveStart('/m/x.mp3')
    const r1 = p.riservaInCorso()
    expect(r1).toMatchObject({ titolo: 'Tizio – Uno', finisce: 101_000 })
    p.onReserveStart('/m/x.mp3')
    expect(p.riservaInCorso()?.chiave).not.toBe(r1?.chiave)
    p.reserveStopped()
    expect(p.riservaInCorso()).toBeNull()
    await p.run({ type: 'start' })
    p.onTrackStart('/m/x.mp3')
    expect(p.inCorso()).toMatchObject({ titolo: 'Tizio – Uno', finisce: 101_000 })
    await p.run({ type: 'stop' })
    expect(p.inCorso()).toBeNull()
  })
})

describe('Radio Esterna in onda alla fine del brano', () => {
  beforeEach(() => void vi.useFakeTimers({ now: 0 }))
  afterEach(() => vi.useRealTimers())

  function setup(primo: InCorso | null | undefined, lqOk = true) {
    let corso = primo
    const onda: { on: boolean; at: number }[] = []
    let status: EsternaStatus | null = null
    const app = new AppEsterna({
      lq: async (path, body) => {
        if (path === '/app/onda') onda.push({ on: (body as { on: boolean }).on, at: Date.now() })
        return lqOk
      },
      icecastUrl: 'icecast://x',
      programTitle: () => null,
      stationName: 'R',
      onAir: () => {},
      onChange: (s) => (status = s),
      inCorso: () => corso,
      log: () => {}
    })
    const collega = (utente = 'Mario') => {
      const sent: any[] = []
      const h = app.attach({ send: (d) => void sent.push(JSON.parse(d)), close: () => {} }, utente)
      return { sent, close: h.close, manda: (m: unknown) => h.message(Buffer.from(JSON.stringify(m)), false), ultimo: (t: string) => sent.filter((m) => m.t === t).at(-1) }
    }
    return { app, onda, collega, status: () => status!, metti: (c: InCorso | null | undefined) => (corso = c) }
  }
  const brano = (chiave: string, finisce: number | null, ritardo = 0): InCorso => ({ chiave, titolo: chiave, finisce, ritardo })
  const passa = (ms: number) => vi.advanceTimersByTimeAsync(ms)

  it('dice all\'app cosa suona, aspetta e la mette in onda sull\'ultimo secondo', async () => {
    const t = setup(brano('uno', 30_000))
    const a = t.collega()
    t.app.setAudio(true)
    await passa(300)
    expect(a.ultimo('in-corso').brano.titolo).toBe('uno')
    a.manda({ t: 'onda-fine', on: true })
    expect(t.status()).toMatchObject({ inOnda: false, attesa: { titolo: 'uno' } })
    expect(t.status().attesa!.tra).toBeCloseTo(28.7, 1)
    await passa(28_000)
    expect(t.onda).toEqual([])
    await passa(1500)
    expect(t.onda).toHaveLength(1)
    expect(t.onda[0].at - (30_000 - DISSOLVENZA_MS)).toBeLessThanOrEqual(250)
    expect(t.status()).toMatchObject({ inOnda: true, inOndaDavvero: true, attesa: null })
    // mai uno stato "né in attesa né in onda" in mezzo
    const stati = a.sent.filter((m) => m.t === 'stato').map((m) => m.stato)
    const i = stati.findIndex((s) => s.attesa)
    expect(stati.slice(i).every((s) => s.attesa || s.inOnda)).toBe(true)
  })

  it('brano cambiato prima ("Avanti" o regia vecchia che mixa): si entra al cambio, quando si sente', async () => {
    const t = setup(brano('uno', 60_000, 2800))
    const a = t.collega()
    t.app.setAudio(true)
    a.manda({ t: 'onda-fine', on: true })
    await passa(10_000)
    t.metti(brano('due', 300_000, 2800))
    await passa(1000)
    expect(t.onda).toEqual([])
    await passa(1200)
    expect(t.onda).toHaveLength(1)
  })

  it('stato della regia perso durante l\'attesa: vale l\'ultima fine conosciuta', async () => {
    const t = setup(brano('uno', 20_000))
    const a = t.collega()
    t.app.setAudio(true)
    a.manda({ t: 'onda-fine', on: true })
    t.metti(undefined)
    await passa(18_500)
    expect(t.onda).toEqual([])
    await passa(1000)
    expect(t.onda).toHaveLength(1)
  })

  it('annullata: non entra più', async () => {
    const t = setup(brano('uno', 20_000))
    const a = t.collega()
    t.app.setAudio(true)
    a.manda({ t: 'onda-fine', on: true })
    a.manda({ t: 'onda-fine', on: false })
    await passa(30_000)
    expect(t.onda.some((o) => o.on)).toBe(false)
    expect(t.status()).toMatchObject({ inOnda: false, attesa: null })
  })

  it('niente in onda: si entra subito; fine sconosciuta o troppo lontana: si dice, senza entrare', async () => {
    const t = setup(null)
    const a = t.collega()
    a.manda({ t: 'onda-fine', on: true })
    await passa(10)
    expect(t.status().inOnda).toBe(true)
    for (const c of [undefined, brano('x', null), brano('replica', 3_600_000)]) {
      const s = setup(c)
      const b = s.collega()
      await passa(300)
      expect(b.ultimo('in-corso')).toBeUndefined()
      b.manda({ t: 'onda-fine', on: true })
      await passa(10)
      expect(b.ultimo('fuori-onda').messaggio).toContain('Subito')
      expect(s.onda).toEqual([])
      expect(s.status().attesa).toBeNull()
    }
  })

  it('linea caduta proprio a fine brano: non copre il brano dopo, aspetta la fine del prossimo', async () => {
    const t = setup(brano('uno', 20_000))
    const a = t.collega()
    t.app.setAudio(true)
    a.manda({ t: 'onda-fine', on: true })
    await passa(15_000)
    t.app.setAudio(false)
    await passa(5000)
    t.metti(brano('due', 60_000))
    await passa(ATTESA_LINEA_MS + 500)
    expect(t.onda).toEqual([])
    expect(t.status().attesa?.titolo).toBe('due')
    t.app.setAudio(true)
    await passa(10_000)
    expect(t.onda).toEqual([])
    await passa(25_000)
    expect(t.onda).toHaveLength(1)
  })

  it('app ricollegata: continua ad aspettare; se è già entrata resta in onda; se l\'attesa era annullata no', async () => {
    const t = setup(brano('uno', 40_000))
    const a = t.collega()
    t.app.setAudio(true)
    a.manda({ t: 'onda-fine', on: true })
    a.close()
    await passa(5000)
    const b = t.collega()
    b.manda({ t: 'hello', inOnda: false, attesa: true })
    expect(t.status().attesa?.titolo).toBe('uno')
    await passa(35_000)
    expect(t.status().inOnda).toBe(true)
    // il socket cade prima che l'app sappia di essere in onda
    b.close()
    const c = t.collega()
    c.manda({ t: 'hello', inOnda: false, attesa: true })
    await passa(10)
    expect(t.status().inOnda).toBe(true)

    const s = setup(brano('uno', 40_000))
    const d = s.collega()
    d.manda({ t: 'onda-fine', on: true })
    d.close()
    s.collega().manda({ t: 'hello', inOnda: false, attesa: false })
    expect(s.status().attesa).toBeNull()
  })

  it('app sparita per più di un minuto, o un altro utente: non si aspetta più', async () => {
    const t = setup(brano('uno', 200_000))
    const a = t.collega()
    a.manda({ t: 'onda-fine', on: true })
    a.close()
    await passa(61_000)
    expect(t.status().attesa).toBeNull()
    const b = t.collega()
    b.manda({ t: 'onda-fine', on: true })
    b.close()
    t.collega('Luisa')
    expect(t.status().attesa).toBeNull()
  })

  it('mixer che non conferma: si dice e non si resta in attesa per sempre', async () => {
    const t = setup(brano('uno', 5000), false)
    const a = t.collega()
    t.app.setAudio(true)
    a.manda({ t: 'onda-fine', on: true })
    await passa(6000)
    expect(a.ultimo('errore').messaggio).toContain('non ha confermato IN ONDA')
    expect(t.status()).toMatchObject({ inOnda: false, attesa: null })
  })
})
