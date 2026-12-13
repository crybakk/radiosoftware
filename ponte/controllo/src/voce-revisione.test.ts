import { createSocket } from 'node:dgram'
import { afterEach, describe, expect, it, vi } from 'vitest'

const indirizzi = vi.hoisted(() => ({ attuale: '127.0.0.1' }))
vi.mock('node:dns/promises', () => ({ lookup: vi.fn(async () => ({ address: indirizzi.attuale, family: 4 })) }))

import { RIRISOLVI_MS, voiceSockets } from './voce.ts'

const ricevi = (host: string, port: number) =>
  new Promise<{ got: Buffer[]; close: () => void }>((ok) => {
    const s = createSocket('udp4')
    const got: Buffer[] = []
    s.on('message', (m) => got.push(m))
    s.bind(port, host, () => ok({ got, close: () => s.close() }))
  })

/** Aspetta che arrivi il pacchetto (i timer sono finti: si gira con setImmediate). */
async function arriva(got: Buffer[], n: number): Promise<void> {
  for (let i = 0; i < 5000 && got.length < n; i++) await new Promise((r) => setImmediate(r))
}

describe('voce verso Liquidsoap: revisione', () => {
  afterEach(() => vi.useRealTimers())

  it('Liquidsoap ricreato con un altro indirizzo: la voce va al nuovo indirizzo', async () => {
    const port = 30000 + Math.floor(Math.random() * 2000) * 2
    const a = await ricevi('127.0.0.1', port)
    const b = await ricevi('127.0.0.2', port)
    vi.useFakeTimers({ toFake: ['setInterval', 'setTimeout'] })
    const s = voiceSockets({ host: 'liquidsoap', port }, port + 1, () => {})
    try {
      await vi.advanceTimersByTimeAsync(0)
      s.sendVoice(Buffer.from('uno'))
      await arriva(a.got, 1)
      expect(a.got.map(String)).toEqual(['uno'])
      // il contenitore di Liquidsoap è stato ricreato: nuovo indirizzo nella rete Docker
      indirizzi.attuale = '127.0.0.2'
      await vi.advanceTimersByTimeAsync(RIRISOLVI_MS + 10)
      s.sendVoice(Buffer.from('due'))
      await arriva(b.got, 1)
      expect(b.got.map(String)).toEqual(['due'])
    } finally {
      s.close()
      a.close()
      b.close()
    }
  })
})
