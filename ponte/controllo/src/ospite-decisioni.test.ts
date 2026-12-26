// Pagina dell'ospite (ospite.js): se la rete cade si ricollega da sola con lo stesso link e ripassa dalla sala
// d'attesa. Si carica lo script del browser con un DOM finto, senza browser (come pannello-revisione.test.ts).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const PANNELLO = join(dirname(fileURLToPath(import.meta.url)), '..', 'pannello')

type Ascoltatore = (e?: unknown) => void

class FintoEl {
  textContent = ''
  hidden = false
  value = ''
  checked = true
  volume = 1
  paused = true
  src = ''
  srcObject: unknown = null
  className = ''
  style: Record<string, string> = {}
  ascoltatori = new Map<string, Ascoltatore[]>()
  play = vi.fn(async () => {
    this.paused = false
  })
  pause(): void {
    this.paused = true
  }
  removeAttribute(k: string): void {
    if (k === 'src') this.src = ''
  }
  replaceChildren(): void {}
  load(): void {}
  addEventListener(ev: string, cb: Ascoltatore): void {
    this.ascoltatori.set(ev, [...(this.ascoltatori.get(ev) ?? []), cb])
  }
  emetti(ev: string): void {
    for (const cb of this.ascoltatori.get(ev) ?? []) cb({ preventDefault: () => {} })
  }
}

class FintoWs {
  static tutti: FintoWs[] = []
  readyState = 0
  inviati: Record<string, unknown>[] = []
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  constructor(public url: string) {
    FintoWs.tutti.push(this)
  }
  send(s: string): void {
    this.inviati.push(JSON.parse(s) as Record<string, unknown>)
  }
  close(): void {
    if (this.readyState === 3) return
    this.readyState = 3
    queueMicrotask(() => this.onclose?.())
  }
  // comandi del test
  apri(): void {
    this.readyState = 1
    this.onopen?.()
  }
  ricevi(m: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(m) })
  }
  cade(): void {
    this.readyState = 3
    this.onclose?.()
  }
}

class FintaPc {
  static tutte: FintaPc[] = []
  chiusa = false
  iceGatheringState = 'complete'
  connectionState = 'new'
  localDescription = { sdp: 'offerta' }
  ontrack: unknown = null
  onconnectionstatechange: unknown = null
  constructor() {
    FintaPc.tutte.push(this)
  }
  addTrack(): void {}
  addEventListener(): void {}
  async createOffer(): Promise<unknown> {
    return { type: 'offer', sdp: 'offerta' }
  }
  async setLocalDescription(): Promise<void> {}
  async setRemoteDescription(): Promise<void> {}
  close(): void {
    this.chiusa = true
  }
}

function caricaOspite() {
  FintoWs.tutti = []
  FintaPc.tutte = []
  const els = new Map<string, FintoEl>()
  const el = (id: string): FintoEl => {
    if (!els.has(id)) els.set(id, new FintoEl())
    return els.get(id)!
  }
  const finestra = new FintoEl() as FintoEl & { isSecureContext: boolean }
  finestra.isSecureContext = true
  const tracce: { stop: ReturnType<typeof vi.fn> }[] = []
  const getUserMedia = vi.fn(async () => {
    const t = { stop: vi.fn() }
    tracce.push(t)
    return { getTracks: () => [t], getAudioTracks: () => [t] }
  })
  const nav = { mediaDevices: { getUserMedia } }
  const doc = { getElementById: el, title: '' }
  const store = new Map<string, string>([['nome-ospite', 'Mario']])
  const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) }
  const fetchFinto = vi.fn(async (): Promise<{ ok: boolean }> => {
    throw new Error('rete assente')
  })
  class FintoAudioContext {
    createAnalyser() {
      return { fftSize: 0, getFloatTimeDomainData: () => {} }
    }
    createMediaStreamSource() {
      return { connect: () => {} }
    }
    close = async (): Promise<void> => {}
  }
  const loc = { search: '?t=abc', protocol: 'https:', host: 'radio.example', pathname: '/ospite.html' }
  const codice = readFileSync(join(PANNELLO, 'ospite.js'), 'utf8')
  new Function(
    'document',
    'navigator',
    'window',
    'localStorage',
    'fetch',
    'location',
    'WebSocket',
    'RTCPeerConnection',
    'AudioContext',
    'MediaStream',
    'requestAnimationFrame',
    'lineaEl',
    codice
  )(doc, nav, finestra, localStorage, fetchFinto, loc, FintoWs, FintaPc, FintoAudioContext, class {}, () => 0, () => null)
  return { el, finestra, fetchFinto, getUserMedia, tracce }
}

const aspetta = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms)
}
const ultimo = (): FintoWs => FintoWs.tutti[FintoWs.tutti.length - 1]
const HELLO = { t: 'hello', station: 'Radio', label: '', listenUrl: 'https://radio.example/radio.mp3' }

/** Ospite entrato e collegato in audio (dentro). */
async function dentro() {
  const p = caricaOspite()
  const ws = ultimo()
  ws.apri()
  ws.ricevi(HELLO)
  expect(p.el('g-join').hidden).toBe(false)
  p.el('g-join').emetti('submit')
  await aspetta(10)
  expect(ws.inviati).toContainEqual({ t: 'join', name: 'Mario' })
  ws.ricevi({ t: 'state', state: 'attesa', onAir: false })
  ws.ricevi({ t: 'state', state: 'dentro', onAir: false })
  await aspetta(10)
  const offerta = ws.inviati.find((m) => m.t === 'rtc-offer')!
  ws.ricevi({ t: 'reply', id: offerta.id, ok: true, data: { sdp: 'risposta' } })
  await aspetta(10)
  expect(p.el('g-in').hidden).toBe(false)
  expect(FintaPc.tutte).toHaveLength(1)
  return { ...p, ws }
}

describe("pagina dell'ospite: la rete cade", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('si ricollega da sola con lo stesso link, rimanda il nome e ripassa dalla sala d\'attesa', async () => {
    const p = await dentro()
    p.ws.cade()
    // messaggio chiaro, audio e microfono vecchi chiusi
    expect(p.el('g-retry').hidden).toBe(false)
    expect(p.el('g-in').hidden).toBe(true)
    expect(p.el('g-retry-text').textContent).toMatch(/Collegamento perso, mi ricollego/)
    expect(p.el('g-end').hidden).toBe(true)
    expect(FintaPc.tutte[0].chiusa).toBe(true)
    expect(p.tracce[0].stop).toHaveBeenCalled()
    expect(p.el('g-leave').hidden).toBe(false)

    await aspetta(1_100)
    expect(FintoWs.tutti).toHaveLength(2)
    const nuovo = ultimo()
    expect(nuovo.url).toBe('wss://radio.example/ws/ospite?t=abc')
    nuovo.apri()
    nuovo.ricevi(HELLO)
    // il nome si rimanda da solo, senza mostrare di nuovo il modulo
    expect(nuovo.inviati).toContainEqual({ t: 'join', name: 'Mario' })
    expect(p.el('g-join').hidden).toBe(true)
    nuovo.ricevi({ t: 'state', state: 'attesa', onAir: false })
    expect(p.el('g-wait').hidden).toBe(false)
    // il conduttore lo fa rientrare: audio nuovo, microfono riaperto
    nuovo.ricevi({ t: 'state', state: 'dentro', onAir: false })
    await aspetta(10)
    expect(FintaPc.tutte).toHaveLength(2)
    expect(p.getUserMedia).toHaveBeenCalledTimes(2)
    expect(nuovo.inviati.some((m) => m.t === 'rtc-offer')).toBe(true)
  })

  it('senza rete riprova con attese crescenti', async () => {
    const p = await dentro()
    p.ws.cade()
    const tempi: number[] = []
    let ora = 0
    for (let i = 0; i < 5; i++) {
      const prima = FintoWs.tutti.length
      while (FintoWs.tutti.length === prima) {
        await aspetta(100)
        ora += 100
      }
      tempi.push(ora)
      ora = 0
      ultimo().cade() // non si apre: rete assente (fetch fallisce)
    }
    expect(tempi.map((t) => Math.round(t / 1000))).toEqual([1, 2, 4, 8, 15])
    expect(p.el('g-retry').hidden).toBe(false)
    expect(p.el('g-end').hidden).toBe(true)
  })

  it('torna la rete ("online"): riprova subito', async () => {
    const p = await dentro()
    p.ws.cade()
    await aspetta(1_100)
    ultimo().cade()
    await aspetta(10)
    const n = FintoWs.tutti.length
    p.finestra.emetti('online')
    expect(FintoWs.tutti.length).toBe(n + 1)
  })

  it('il conduttore ha chiuso il link: la radio risponde ma il link non apre più, ci si ferma con un messaggio chiaro', async () => {
    const p = await dentro()
    p.fetchFinto.mockImplementation(async () => ({ ok: true }))
    p.ws.cade()
    await aspetta(1_100)
    ultimo().cade()
    await aspetta(2_100)
    ultimo().cade()
    await aspetta(10)
    expect(p.el('g-end').hidden).toBe(false)
    expect(p.el('g-end-text').textContent).toMatch(/chiuso il link/)
    const n = FintoWs.tutti.length
    await aspetta(120_000)
    expect(FintoWs.tutti.length).toBe(n)
  })

  it('il link non vale più al momento di rientrare: messaggio finale chiaro, niente altri tentativi', async () => {
    const p = await dentro()
    p.ws.cade()
    await aspetta(1_100)
    const nuovo = ultimo()
    nuovo.apri()
    nuovo.ricevi(HELLO)
    nuovo.ricevi({ t: 'state', state: 'chiuso', onAir: false })
    expect(p.el('g-end').hidden).toBe(false)
    expect(p.el('g-end-text').textContent).toMatch(/chiuso il link/)
    const n = FintoWs.tutti.length
    await aspetta(120_000)
    expect(FintoWs.tutti.length).toBe(n)
  })

  it('"Esci" mentre si ricollega ferma tutto', async () => {
    const p = await dentro()
    p.ws.cade()
    p.el('g-leave').emetti('click')
    expect(p.el('g-end-text').textContent).toBe('Sei uscito')
    const n = FintoWs.tutti.length
    await aspetta(120_000)
    expect(FintoWs.tutti.length).toBe(n)
  })

  it('il conduttore chiude il collegamento (non è la rete): non ci si ricollega', async () => {
    const p = await dentro()
    p.ws.ricevi({ t: 'state', state: 'chiuso', onAir: false })
    p.ws.cade()
    expect(p.el('g-end-text').textContent).toBe('Collegamento chiuso')
    await aspetta(120_000)
    expect(FintoWs.tutti).toHaveLength(1)
  })

  it('link non valido già alla prima apertura: lo dice subito, come prima', async () => {
    const p = caricaOspite()
    ultimo().cade()
    expect(p.el('g-end-text').textContent).toMatch(/Link non valido o scaduto/)
    await aspetta(120_000)
    expect(FintoWs.tutti).toHaveLength(1)
  })
})
