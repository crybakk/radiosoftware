import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const leggi = (f: string): string => readFileSync(new URL(f, import.meta.url), 'utf8')

describe('posti voce (microfono e ospiti)', () => {
  it('controllo, ponte.liq e file .sdp usano gli stessi nomi e le stesse porte, senza sovrapposizioni', () => {
    const controllo = [...leggi('./server.ts').matchAll(/\{ name: '(\w+)', voce: (\d+), ritorno: (\d+) \}/g)].map((m) => [m[1], +m[2], +m[3]] as const)
    const mixer = [...leggi('../../liquidsoap/ponte.liq').matchAll(/voce_slot\("(\w+)", (\d+)\)/g)].map((m) => [m[1], +m[2]])
    expect(controllo.map(([n]) => n)).toEqual(['voce', 'ospite1', 'ospite2', 'ospite3', 'ospite4', 'ospite5'])
    expect(mixer).toEqual(controllo.map(([n, , r]) => [n, r]))
    for (const [nome, voce] of controllo) {
      const sdp = `../../liquidsoap/${nome}.sdp`
      expect(existsSync(new URL(sdp, import.meta.url))).toBe(true)
      expect(leggi(sdp)).toContain(`m=audio ${voce} RTP/AVP`)
    }
    // 41050 e 41060 sono dell'app Radio Esterna; ogni porta usa anche la successiva (RTCP)
    const porte = [...controllo.flatMap(([, v, r]) => [v, r]), 41050, 41060]
    expect(porte.every((p) => p % 2 === 0)).toBe(true)
    expect(new Set(porte).size).toBe(porte.length)
  })
})
