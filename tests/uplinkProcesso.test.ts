import { describe, expect, it, vi } from 'vitest'
import { explainError, type UplinkConfig } from '../src/core/uplink'
import { UplinkProcesso, type FiglioUplink } from '../src/main/uplinkProcesso'
import type { UplinkNotizia, UplinkOrdine } from '../src/main/uplinkWorker'

class FintoFiglio implements FiglioUplink {
  ordini: UplinkOrdine[] = []
  private msg: ((m: UplinkNotizia) => void)[] = []
  private exit: ((code: number) => void)[] = []
  ucciso = false
  postMessage(m: UplinkOrdine): void {
    this.ordini.push(m)
  }
  on(ev: 'message' | 'exit', fn: ((m: UplinkNotizia) => void) | ((code: number) => void)): this {
    if (ev === 'message') this.msg.push(fn as (m: UplinkNotizia) => void)
    else this.exit.push(fn as (code: number) => void)
    return this
  }
  kill(): boolean {
    this.ucciso = true
    return true
  }
  manda(m: UplinkNotizia): void {
    for (const f of this.msg) f(m)
  }
  cade(code = 1): void {
    for (const f of this.exit) f(code)
  }
}

const config: UplinkConfig = { host: 'ponte.esempio.it', srtPort: 9000, passphrase: 'segreta', latencyMs: 2000, bitrateKbps: 128 }

describe('invio al server in un processo a parte', () => {
  it('avvia, riporta lo stato e il registro del processo', () => {
    const figli: FintoFiglio[] = []
    const righe: string[] = []
    const nuovi: FiglioUplink[] = []
    const u = new UplinkProcesso({ avvia: () => (figli.push(new FintoFiglio()), figli.at(-1)!), ffmpeg: 'ffmpeg', log: (r) => righe.push(r), nuovoFiglio: (f) => nuovi.push(f) })
    const stati: string[] = []
    u.onStatus((s) => stati.push(s.state))
    u.start(config, 48000)
    expect(figli).toHaveLength(1)
    expect(nuovi).toEqual([figli[0]])
    expect(figli[0].ordini[0]).toEqual({ type: 'avvia', ffmpeg: 'ffmpeg', config, sampleRate: 48000 })
    figli[0].manda({ type: 'stato', stato: { ...u.getStatus(), state: 'collegato', message: 'Collegata al server' } })
    figli[0].manda({ type: 'registro', riga: 'collegamento al server caduto: prova' })
    expect(u.getStatus().state).toBe('collegato')
    expect(stati).toEqual(['collegato'])
    expect(righe).toEqual(['collegamento al server caduto: prova'])
  })

  it('se il processo cade riparte da solo, riprende l\'invio e la finestra riceve una porta nuova', () => {
    vi.useFakeTimers()
    try {
      const figli: FintoFiglio[] = []
      const nuovi: FiglioUplink[] = []
      const righe: string[] = []
      const u = new UplinkProcesso({ avvia: () => (figli.push(new FintoFiglio()), figli.at(-1)!), ffmpeg: 'ffmpeg', log: (r) => righe.push(r), nuovoFiglio: (f) => nuovi.push(f) })
      u.start(config, 48000)
      figli[0].cade(3)
      expect(u.getStatus().state).toBe('riconnessione')
      vi.advanceTimersByTime(1000)
      expect(figli).toHaveLength(2)
      expect(nuovi).toEqual([figli[0], figli[1]])
      expect(figli[1].ordini[0]).toMatchObject({ type: 'avvia', sampleRate: 48000 })
      expect(righe[0]).toContain('processo di invio al server chiuso')
      // le notizie del processo vecchio non contano più
      figli[0].manda({ type: 'stato', stato: { ...u.getStatus(), state: 'collegato' } })
      expect(u.getStatus().state).toBe('riconnessione')
    } finally {
      vi.useRealTimers()
    }
  })

  it('fermato o chiuso: non riparte e non manda audio', () => {
    const figli: FintoFiglio[] = []
    const u = new UplinkProcesso({ avvia: () => (figli.push(new FintoFiglio()), figli.at(-1)!), ffmpeg: 'ffmpeg', log: () => {} })
    u.write(new Uint8Array(4))
    expect(figli).toHaveLength(0)
    u.start(config, 48000)
    u.write(new Uint8Array(4))
    expect(figli[0].ordini.at(-1)).toMatchObject({ type: 'pcm' })
    u.stop()
    expect(figli[0].ordini.at(-1)).toEqual({ type: 'ferma' })
    expect(u.getStatus().state).toBe('spento')
    u.chiudi()
    expect(figli[0].ucciso).toBe(true)
  })

  it('una caduta del collegamento non dice più di reinstallare la regia', () => {
    const caduta = `[aost#0:0/libopus @ 0x1] Error submitting a packet to the muxer: Unknown error occurred
[out#0/mpegts @ 0x2] Error muxing a packet
[out#0/mpegts @ 0x2] Error closing file: Unknown error occurred`
    expect(explainError(caduta)).toBe('Collegamento interrotto: la regia riprova da sola.')
    expect(explainError('Error closing file: I/O error')).toBe('Collegamento interrotto: la regia riprova da sola.')
    expect(explainError("Unknown encoder 'libopus'")).toContain('reinstalla')
  })
})

describe('processo di invio (uplinkWorker)', () => {
  it('l\'audio arrivato dalla porta della finestra va a ffmpeg; una porta nuova sostituisce la vecchia', async () => {
    const { Uplink } = await import('../src/core/uplink')
    const scritti: number[] = []
    const avvii: number[] = []
    vi.spyOn(Uplink.prototype, 'write').mockImplementation((pcm: Uint8Array) => void scritti.push(pcm.length))
    vi.spyOn(Uplink.prototype, 'start').mockImplementation((_c, sr: number) => void avvii.push(sr))
    type Ascolto = (e: { data: unknown; ports?: unknown[] }) => void
    let dalPrincipale: Ascolto = () => {}
    const notizie: unknown[] = []
    ;(process as unknown as { parentPort: unknown }).parentPort = {
      on: (_ev: string, fn: Ascolto) => (dalPrincipale = fn),
      postMessage: (m: unknown) => notizie.push(m)
    }
    const portaFinta = () => {
      const a: Record<string, (e?: { data: unknown }) => void> = {}
      return { a, chiusa: false, on(ev: string, fn: (e?: { data: unknown }) => void) { a[ev] = fn }, start() {}, close() { this.chiusa = true } }
    }
    try {
      await import('../src/main/uplinkWorker')
      dalPrincipale({ data: { type: 'avvia', ffmpeg: 'ffmpeg', config, sampleRate: 48000 } })
      expect(avvii).toEqual([48000])
      const p1 = portaFinta()
      dalPrincipale({ data: { type: 'porta' }, ports: [p1] })
      p1.a.message({ data: new Uint8Array(10) })
      const p2 = portaFinta()
      dalPrincipale({ data: { type: 'porta' }, ports: [p2] })
      expect(p1.chiusa).toBe(true)
      p2.a.message({ data: new Uint8Array(20) })
      dalPrincipale({ data: { type: 'pcm', data: new Uint8Array(30) } })
      expect(scritti).toEqual([10, 20, 30])
    } finally {
      delete (process as unknown as { parentPort?: unknown }).parentPort
      vi.restoreAllMocks()
    }
  })
})
