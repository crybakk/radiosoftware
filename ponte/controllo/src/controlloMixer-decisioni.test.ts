import { describe, expect, it, vi } from 'vitest'
import { AppEsterna } from './appEsterna.ts'
import { AutonomousPlayer } from './autonoma.ts'
import { ControlloMixer, MESSAGGIO_MIXER_RIAVVIATO, type StatoMixer } from './controlloMixer.ts'
import { ErroriImprevisti } from './erroriImprevisti.ts'
import type { ServerTrack } from './libreria.ts'
import { VoiceHub } from './voce.ts'

const brano = (id: string, artist: string): ServerTrack => ({ id, title: id, artist, duration: 180, bitrate: 128, gainDb: 0, mtime: 0, size: 1 })
const tracce = [brano('a.mp3', 'A'), brano('b.mp3', 'B'), brano('c.mp3', 'C'), brano('d.mp3', 'D')]
const libreria = {
  count: () => tracce.length,
  get: (id: string) => tracce.find((t) => t.id === id),
  path: (t: ServerTrack) => `/musica/${t.id}`,
  all: () => tracce,
  pickRandom: (ids: string[]) => tracce.find((t) => !ids.includes(t.id)) ?? tracce[0],
  search: () => tracce
}

/** Liquidsoap finto: diretta autonoma (interruttore e coda), voci, app Radio Esterna ed esterna. */
function liquidsoap() {
  const m = {
    vivo: true,
    autonoma: false,
    coda: [] as string[],
    voci: new Map([['voce', false], ['ospite1', false], ['ospite2', false], ['ospite3', false]]),
    appOnda: false,
    appAudio: false,
    esterna: false,
    /** File che non si aprono: Liquidsoap li scarta e la coda resta vuota. */
    rovinati: new Set<string>(),
    /** Riavvio: torna tutto come all'accensione (le esterne si ricollegano da sole). */
    riavvia() {
      m.autonoma = false
      m.coda = []
      for (const k of m.voci.keys()) m.voci.set(k, false)
      m.appOnda = false
    },
    stato(): StatoMixer | null {
      if (!m.vivo) return null
      return { autonoma: m.autonoma, autonoma_pronta: m.coda.length > 0, esterna: m.esterna, app: m.appAudio, app_onda: m.appOnda && m.appAudio, voce: [...m.voci] }
    },
    lq: {
      setActive: async (on: boolean) => {
        m.autonoma = on
        if (!on) m.coda = []
        return m.vivo
      },
      push: async (uri: string) => {
        if (!m.vivo) return false
        if (![...m.rovinati].some((f) => uri.endsWith(f))) m.coda.push(uri)
        return true
      },
      skip: async () => true
    }
  }
  return m
}

function impianto() {
  const ls = liquidsoap()
  const auto = new AutonomousPlayer(libreria as never, ls.lq)
  /** Voci in onda per il controllo. */
  const voci = new Set<string>()
  let app = { inOnda: false, davvero: false }
  const allarmi: string[] = []
  const log: string[] = []
  const cm = new ControlloMixer({
    leggi: async () => ls.stato(),
    controllo: () => ({ autonoma: auto.state().active, voci: [...voci], app: app.inOnda, appDavvero: app.davvero }),
    riaccendiAutonoma: () => auto.mixerRiavviato(),
    riprendiAutonoma: () => auto.riprendi(),
    rifornisciAutonoma: () => auto.rifornisci(),
    voce: async (n) => {
      ls.voci.set(n, true)
      return true
    },
    app: async () => {
      ls.appOnda = true
      return true
    },
    allarme: (t) => allarmi.push(t),
    log: (t) => log.push(t)
  })
  return { ls, auto, voci, setApp: (a: typeof app) => (app = a), allarmi, log, cm }
}

describe('diretta autonoma con un file che non si apre', () => {
  it('dopo due giri senza niente da suonare si prepara un altro brano, non lo stesso; durante un\'esterna si aspetta', async () => {
    const { ls, auto, allarmi, cm } = impianto()
    ls.rovinati.add('a.mp3')
    await auto.run({ type: 'start' }, 'cristian')
    expect(auto.state().prepared?.id).toBe('a.mp3')
    expect(ls.coda).toEqual([])
    ls.esterna = true
    for (let i = 0; i < 4; i++) await cm.controlla()
    expect(ls.coda).toEqual([])
    ls.esterna = false
    await cm.controlla()
    expect(ls.coda).toEqual([])
    await cm.controlla()
    expect(ls.coda).toEqual(['annotate:title="b.mp3",artist="B":/musica/b.mp3'])
    for (let i = 0; i < 4; i++) await cm.controlla()
    expect(ls.coda).toHaveLength(1)
    expect(allarmi).toEqual([])
  })
})

describe('A: mixer (Liquidsoap) riavviato da solo', () => {
  it('diretta autonoma: si riaccende con il brano preparato, un allarme, e nessun accodamento ripetuto', async () => {
    const { ls, auto, allarmi, log, cm } = impianto()
    await auto.run({ type: 'start' }, 'cristian')
    auto.onTrackStart('/musica/a.mp3')
    // il brano dopo è già pronto nel mixer
    await (auto as unknown as { prepareNext(t: number): Promise<void> }).prepareNext(Date.now())
    expect(ls.coda).toHaveLength(2)
    const preparato = auto.state().prepared?.id
    // tutto a posto: niente
    await cm.controlla()
    expect(allarmi).toEqual([])
    expect(log).toEqual([])

    ls.riavvia()
    await cm.controlla()
    expect(ls.autonoma).toBe(true)
    expect(ls.coda).toEqual([`annotate:title="${preparato}",artist="${preparato?.[0].toUpperCase()}":/musica/${preparato}`])
    expect(allarmi).toHaveLength(1)
    expect(allarmi[0]).toContain(MESSAGGIO_MIXER_RIAVVIATO)
    expect(allarmi[0]).toContain('diretta autonoma')
    expect(log.some((l) => l.includes('non coincide'))).toBe(true)

    // i giri dopo non accodano altro e non riavvisano
    for (let i = 0; i < 5; i++) await cm.controlla()
    expect(ls.coda).toHaveLength(1)
    expect(allarmi).toHaveLength(1)
    // il brano parte: la diretta continua come sempre
    auto.onTrackStart(`/musica/${preparato}`)
    expect(auto.state().onAir?.id).toBe(preparato)

    // un secondo riavvio più tardi: un nuovo allarme
    ls.riavvia()
    await cm.controlla()
    expect(allarmi).toHaveLength(2)
    expect(ls.coda).toHaveLength(1)
    await auto.run({ type: 'stop' })
  })

  it('durante un\'esterna la diretta autonoma è in pausa: si riaccende ma il brano entra solo a esterna finita', async () => {
    const { ls, auto, allarmi, cm } = impianto()
    await auto.run({ type: 'start' })
    auto.onTrackStart('/musica/a.mp3')
    ls.esterna = true
    ls.riavvia()
    await cm.controlla()
    expect(ls.autonoma).toBe(true)
    expect(ls.coda).toEqual([])
    for (let i = 0; i < 5; i++) await cm.controlla()
    expect(ls.coda).toEqual([])
    expect(allarmi).toHaveLength(1)
    // fine dell'esterna: un brano, uno solo
    ls.esterna = false
    await cm.controlla()
    expect(ls.coda).toHaveLength(1)
    for (let i = 0; i < 5; i++) await cm.controlla()
    expect(ls.coda).toHaveLength(1)
    expect(allarmi).toHaveLength(1)
    await auto.run({ type: 'stop' })
  })

  it('diretta autonoma fermata mentre aspettava la fine dell\'esterna: nessun brano nel mixer', async () => {
    const { ls, auto, cm } = impianto()
    await auto.run({ type: 'start' })
    ls.esterna = true
    ls.riavvia()
    await cm.controlla()
    await auto.run({ type: 'stop' })
    ls.esterna = false
    await cm.controlla()
    expect(ls.coda).toEqual([])
    expect(ls.autonoma).toBe(false)
  })

  it('microfono, ospiti e app Radio Esterna IN ONDA nel controllo ma spenti nel mixer: si rimettono in onda', async () => {
    const { ls, voci, setApp, allarmi, cm } = impianto()
    voci.add('voce').add('ospite2')
    ls.voci.set('voce', true).set('ospite2', true)
    setApp({ inOnda: true, davvero: true })
    ls.appAudio = true
    ls.appOnda = true
    await cm.controlla()
    expect(allarmi).toEqual([])
    ls.riavvia()
    await cm.controlla()
    expect([...ls.voci].filter(([, on]) => on).map(([n]) => n)).toEqual(['voce', 'ospite2'])
    expect(ls.appOnda).toBe(true)
    expect(allarmi).toHaveLength(1)
    expect(allarmi[0]).toContain('microfono')
    expect(allarmi[0]).toContain('ospite2')
    expect(allarmi[0]).toContain('app Radio Esterna')
  })

  it('solo l\'app Radio Esterna persa (audio che arriva ma non in onda): si rimette in onda', async () => {
    const { ls, setApp, allarmi, cm } = impianto()
    setApp({ inOnda: true, davvero: true })
    ls.appAudio = true
    await cm.controlla()
    expect(ls.appOnda).toBe(true)
    expect(allarmi).toHaveLength(1)
  })

  it('app in onda nel controllo ma senza audio: non è un riavvio (il mixer non la mette in onda comunque)', async () => {
    const { ls, setApp, allarmi, cm } = impianto()
    setApp({ inOnda: true, davvero: false })
    ls.appAudio = false
    await cm.controlla()
    expect(allarmi).toEqual([])
  })

  it('mixer che non risponde: nessuna azione (si riprova al giro dopo)', async () => {
    const { ls, auto, allarmi, cm } = impianto()
    await auto.run({ type: 'start' })
    ls.riavvia()
    ls.vivo = false
    await cm.controlla()
    expect(allarmi).toEqual([])
    ls.vivo = true
    await cm.controlla()
    expect(allarmi).toHaveLength(1)
    expect(ls.coda).toHaveLength(1)
    await auto.run({ type: 'stop' })
  })

  it('un tasto premuto mentre si legge lo stato del mixer: il giro non vale (niente falso allarme)', async () => {
    const { ls, voci, allarmi, cm } = impianto()
    const cm2 = new ControlloMixer({
      leggi: async () => {
        const st = ls.stato()
        // mentre il mixer risponde, qualcuno mette in onda il microfono
        voci.add('voce')
        return st
      },
      controllo: () => ({ autonoma: false, voci: [...voci], app: false, appDavvero: false }),
      riaccendiAutonoma: async () => true,
      riprendiAutonoma: async () => true,
      rifornisciAutonoma: async () => true,
      voce: async () => true,
      app: async () => true,
      allarme: (t) => allarmi.push(t),
      log: () => {}
    })
    await cm2.controlla()
    expect(allarmi).toEqual([])
    void cm
  })

  it('il controllo ogni 10 secondi parte da solo', async () => {
    vi.useFakeTimers()
    try {
      const { ls, auto, allarmi, cm } = impianto()
      await auto.run({ type: 'start' })
      cm.avvia()
      ls.riavvia()
      await vi.advanceTimersByTimeAsync(10_100)
      expect(allarmi).toHaveLength(1)
      expect(ls.coda).toHaveLength(1)
      cm.ferma()
      await auto.run({ type: 'stop' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('microfono/ospite: riallinea rimanda IN ONDA solo se è in onda per il controllo', async () => {
    const calls: boolean[] = []
    const hub = new VoiceHub({
      factory: async () => ({ answer: 'r', close: () => {}, sendReturn: () => {} }),
      sendVoice: () => {},
      setOnAir: async (on) => (calls.push(on), true),
      timer: false
    })
    expect(await hub.riallinea()).toBe(true)
    expect(calls).toEqual([])
    const a = {}
    await hub.open(a, 'ospite', 'offerta')
    await hub.setMic(a, true)
    expect(hub.inOnda()).toBe(true)
    calls.length = 0
    expect(await hub.riallinea()).toBe(true)
    expect(calls).toEqual([true])
    hub.close(a)
  })

  it('app Radio Esterna: riallinea rimanda IN ONDA anche con l\'app scollegata, e niente se è fuori onda', async () => {
    vi.useFakeTimers()
    try {
      const calls: [string, unknown][] = []
      const app = new AppEsterna({
        lq: async (path, body) => (calls.push([path, body]), true),
        icecastUrl: 'icecast://source:pw@liquidsoap:9011/app',
        programTitle: () => null,
        stationName: 'Radio',
        onAir: () => {},
        log: () => {}
      })
      expect(await app.riallinea()).toBe(true)
      expect(calls.filter(([p]) => p === '/app/onda')).toEqual([])
      const peer = { send: () => {}, close: () => {} }
      const h = app.attach(peer, 'mario')
      h.message(Buffer.from(JSON.stringify({ t: 'onda', on: true })), false)
      await vi.advanceTimersByTimeAsync(0)
      expect(app.onda().inOnda).toBe(true)
      calls.length = 0
      expect(await app.riallinea()).toBe(true)
      expect(calls.filter(([p]) => p === '/app/onda')).toEqual([['/app/onda', { on: true }]])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('I: errori imprevisti nel controllo', () => {
  const crea = (t = { now: 0 }) => {
    const log: string[] = []
    const uscite: number[] = []
    const e = new ErroriImprevisti({ log: (s) => log.push(s), esci: (c) => uscite.push(c), now: () => t.now })
    return { e, log, uscite, t }
  }

  it('promessa non gestita: si scrive nel log e si va avanti', () => {
    const { e, log, uscite } = crea()
    e.pronto()
    e.promessaNonGestita(new Error('rete'))
    expect(log).toHaveLength(1)
    expect(uscite).toEqual([])
  })

  it('eccezione sfuggita dopo l\'avvio: si scrive nel log e si va avanti', () => {
    const { e, log, uscite } = crea()
    e.pronto()
    expect(e.eccezione(new TypeError('x is undefined'))).toBe(true)
    expect(log[0]).toContain('va avanti')
    expect(uscite).toEqual([])
  })

  it('si riparte quando andare avanti non è sicuro: durante l\'avvio, memoria o file finiti, errori a raffica', () => {
    const a = crea()
    expect(a.e.eccezione(new Error('porta occupata'))).toBe(false)
    expect(a.uscite).toEqual([1])

    const b = crea()
    b.e.pronto()
    expect(b.e.eccezione(Object.assign(new Error('troppi file'), { code: 'EMFILE' }))).toBe(false)
    expect(b.uscite).toEqual([1])

    const c = crea()
    c.e.pronto()
    for (let i = 0; i < 5; i++) {
      c.t.now += 1000
      expect(c.e.eccezione(new Error('x'))).toBe(true)
    }
    c.t.now += 1000
    expect(c.e.eccezione(new Error('x'))).toBe(false)
    expect(c.uscite).toEqual([1])
    // errori sparsi nel tempo non si sommano
    const d = crea()
    d.e.pronto()
    for (let i = 0; i < 20; i++) {
      d.t.now += 61_000
      expect(d.e.eccezione(new Error('x'))).toBe(true)
    }
    expect(d.uscite).toEqual([])
  })

  it('collega i due eventi del processo', () => {
    const { e, log } = crea()
    const handlers = new Map<string, (x: unknown) => void>()
    e.installa({ on: ((ev: string, cb: (x: unknown) => void) => handlers.set(ev, cb)) as never })
    e.pronto()
    handlers.get('unhandledRejection')?.(new Error('a'))
    handlers.get('uncaughtException')?.(new Error('b'))
    expect(log).toHaveLength(2)
  })
})
