// Revisione del mixer della finestra (renderer/src/motore.ts) con un Web Audio finto: niente browser.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ImpostazioniMixer } from '../shared/api'

class Nodo {
  collegati = new Set<unknown>()
  gain = { value: 1, setTargetAtTime: vi.fn() }
  threshold = { value: 0 }
  knee = { value: 0 }
  ratio = { value: 0 }
  attack = { value: 0 }
  release = { value: 0 }
  reduction = 0
  fftSize = 2048
  stream = { getAudioTracks: () => [] }
  connect(n: unknown): void {
    this.collegati.add(n)
  }
  disconnect(n?: unknown): void {
    if (n === undefined) this.collegati.clear()
    else if (!this.collegati.delete(n)) throw new Error('non collegato')
  }
  getFloatTimeDomainData(): void {}
}

class FintoContesto {
  state = 'running'
  currentTime = 0
  destination = new Nodo()
  createGain = () => new Nodo()
  createDynamicsCompressor = () => new Nodo()
  createAnalyser = () => new Nodo()
  createMediaStreamDestination = () => new Nodo()
  createMediaStreamSource = () => new Nodo()
  createMediaElementSource = () => new Nodo()
  createChannelSplitter = () => new Nodo()
  createChannelMerger = () => new Nodo()
  setSinkId = async () => {}
  resume = async () => {}
}

class FintoAudio {
  paused = true
  volume = 1
  src = ''
  srcObject: unknown = null
  preload = ''
  error = null
  ended = false
  play = async () => {
    this.paused = false
  }
  pause(): void {
    this.paused = true
  }
  removeAttribute(): void {
    this.src = ''
  }
  load(): void {}
  addEventListener(): void {}
  setSinkId = async () => {}
}

const aperture: { fermato: boolean; ok: () => void }[] = []

beforeAll(() => {
  vi.stubGlobal('window', { esterna: { piattaforma: 'win32', rtcOfferta: () => {}, rtcChiudi: () => {}, audio: () => {} } })
  vi.stubGlobal('AudioContext', FintoContesto)
  vi.stubGlobal('Audio', FintoAudio)
  vi.stubGlobal('navigator', {
    mediaDevices: {
      addEventListener: () => {},
      enumerateDevices: async () => [],
      // il microfono si apre solo quando lo decide il test (permesso, scheda audio lenta…)
      getUserMedia: () =>
        new Promise((ok) => {
          const a = { fermato: false, ok: () => ok(stream) }
          const stream = { getTracks: () => [{ stop: () => (a.fermato = true) }], getAudioTracks: () => [] }
          aperture.push(a)
        })
    }
  })
})
afterAll(() => {
  vi.unstubAllGlobals()
})

const mixer = (volumeDb: number, muto = false): ImpostazioniMixer => ({
  modo: null,
  musicaId: '',
  canali: [{ id: 'm1', nome: 'Microfono 1', deviceId: 'dev1', parte: 'stereo', volumeDb, muto }],
  pc: { attivo: false, volumeDb: -6, muto: false, inCuffia: false },
  cuffiaId: '',
  cuffiaVolume: 0.8,
  tipiUscita: {},
  ritorno: false,
  ritornoVolume: 0.7,
  kbps: 160
})

describe('Radio Esterna: mixer', () => {
  it('cursore mosso mentre il microfono si sta aprendo: il microfono si apre una volta sola', async () => {
    const { Motore } = await import('../renderer/src/motore')
    const m = new Motore()
    const primo = m.applica(mixer(0))
    await new Promise((r) => setTimeout(r, 0))
    // mentre si aspetta il microfono, chi è fuori muove il cursore e poi preme muto
    const secondo = m.applica(mixer(-3))
    const terzo = m.applica(mixer(-3, true))
    await new Promise((r) => setTimeout(r, 0))
    expect(aperture).toHaveLength(1)
    aperture[0].ok()
    await Promise.all([primo, secondo, terzo])
    await new Promise((r) => setTimeout(r, 0))
    // nessun secondo microfono aperto (prima restava nel mix: voce doppia e muto che non funzionava)
    expect(aperture.filter((a) => !a.fermato)).toHaveLength(1)
    expect(aperture).toHaveLength(1)
    // e il muto vale per il microfono che è nel mix
    const ingresso = (m as unknown as { ingressi: Map<string, { gain: Nodo }> }).ingressi.get('m1')!
    expect(ingresso.gain.gain.setTargetAtTime.mock.calls.at(-1)?.[0]).toBe(0)
  })

  it('audio del computer spento e riacceso: si sente di nuovo in cuffia', async () => {
    const { Motore } = await import('../renderer/src/motore')
    const traccia = { stop: () => {}, addEventListener: () => {} }
    Object.assign(navigator.mediaDevices, {
      getDisplayMedia: async () => ({ getVideoTracks: () => [], getAudioTracks: () => [traccia], getTracks: () => [traccia] })
    })
    const m = new Motore()
    const con = (attivo: boolean): ImpostazioniMixer => ({ ...mixer(0), canali: [], pc: { attivo, volumeDb: -6, muto: false, inCuffia: true } })
    const v = m as unknown as { pc: { gain: Nodo }; cuffiaBus: Nodo }
    await m.applica(con(true))
    expect(v.pc.gain.collegati.has(v.cuffiaBus)).toBe(true)
    await m.applica(con(false))
    await m.applica(con(true))
    expect(v.pc.gain.collegati.has(v.cuffiaBus)).toBe(true)
  })
})
