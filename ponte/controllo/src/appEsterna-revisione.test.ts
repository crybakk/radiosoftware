import { describe, expect, it, vi } from 'vitest'
import { AppEsterna } from './appEsterna.ts'

class FakePeer {
  sent: unknown[] = []
  send(d: string): void {
    this.sent.push(JSON.parse(d))
  }
  close(): void {}
}

describe('app Radio Esterna: revisione', () => {
  it('FUORI ONDA non confermato dal mixer: si riprova finché il mixer conferma', async () => {
    vi.useFakeTimers()
    try {
      const calls: boolean[] = []
      let mixerOk = true
      const app = new AppEsterna({
        lq: async (path, body) => {
          if (path === '/app/onda') calls.push((body as { on: boolean }).on)
          return path === '/app/onda' ? mixerOk : true
        },
        icecastUrl: 'icecast://source:pw@liquidsoap:9011/app',
        programTitle: () => null,
        stationName: 'Radio',
        onAir: () => {},
        log: () => {}
      })
      const peer = new FakePeer()
      const h = app.attach(peer, 'mario')
      h.message(Buffer.from(JSON.stringify({ t: 'onda', on: true })), false)
      await vi.advanceTimersByTimeAsync(0)
      expect(app.status().inOnda).toBe(true)
      // il mixer non risponde al FUORI ONDA
      mixerOk = false
      h.message(Buffer.from(JSON.stringify({ t: 'onda', on: false })), false)
      await vi.advanceTimersByTimeAsync(0)
      expect(calls).toEqual([true, false])
      // poi torna: il fuori onda va riprovato da solo
      mixerOk = true
      await vi.advanceTimersByTimeAsync(3100)
      expect(calls).toEqual([true, false, false])
      expect(app.status().inOnda).toBe(false)
      // confermato: niente altri tentativi
      await vi.advanceTimersByTimeAsync(10_000)
      expect(calls).toEqual([true, false, false])
    } finally {
      vi.useRealTimers()
    }
  })

  it('FUORI ONDA non confermato e poi di nuovo IN ONDA: il vecchio tentativo non spegne', async () => {
    vi.useFakeTimers()
    try {
      const calls: boolean[] = []
      let mixerOk = true
      const app = new AppEsterna({
        lq: async (path, body) => {
          if (path === '/app/onda') calls.push((body as { on: boolean }).on)
          return path === '/app/onda' ? mixerOk : true
        },
        icecastUrl: 'icecast://source:pw@liquidsoap:9011/app',
        programTitle: () => null,
        stationName: 'Radio',
        onAir: () => {},
        log: () => {}
      })
      const h = app.attach(new FakePeer(), 'mario')
      h.message(Buffer.from(JSON.stringify({ t: 'onda', on: true })), false)
      await vi.advanceTimersByTimeAsync(0)
      mixerOk = false
      h.message(Buffer.from(JSON.stringify({ t: 'onda', on: false })), false)
      await vi.advanceTimersByTimeAsync(0)
      mixerOk = true
      h.message(Buffer.from(JSON.stringify({ t: 'onda', on: true })), false)
      await vi.advanceTimersByTimeAsync(5000)
      expect(calls).toEqual([true, false, true])
      expect(app.status().inOnda).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('IN ONDA e subito FUORI ONDA con il mixer lento: i comandi arrivano in ordine e si resta fuori onda', async () => {
    const mandati: boolean[] = []
    const risposte: (() => void)[] = []
    const app = new AppEsterna({
      lq: (path, body) => {
        if (path !== '/app/onda') return Promise.resolve(true)
        mandati.push((body as { on: boolean }).on)
        return new Promise((r) => risposte.push(() => r(true)))
      },
      icecastUrl: 'icecast://source:pw@liquidsoap:9011/app',
      programTitle: () => null,
      stationName: 'Radio',
      onAir: () => {},
      log: () => {}
    })
    const flush = () => new Promise((r) => setImmediate(r))
    const h = app.attach(new FakePeer(), 'mario')
    h.message(Buffer.from(JSON.stringify({ t: 'onda', on: true })), false)
    h.message(Buffer.from(JSON.stringify({ t: 'onda', on: false })), false)
    await flush()
    // il secondo aspetta che il mixer abbia finito con il primo
    expect(mandati).toEqual([true])
    risposte[0]()
    await flush()
    expect(mandati).toEqual([true, false])
    risposte[1]()
    await flush()
    expect(app.status().inOnda).toBe(false)
  })
})
