import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// 17/12/2026: in Liquidsoap 2.3.3 un'uscita harbor che si ferma (fallible, es. "studio" quando la regia cade) porta
// via anche gli altri indirizzi sulla stessa porta: /programma rispondeva 404 e le registrazioni restavano vuote.
describe('ponte.liq: uscite harbor', () => {
  it('ogni output.harbor ha una porta tutta sua', () => {
    const liq = readFileSync(join(__dirname, '..', 'ponte', 'liquidsoap', 'ponte.liq'), 'utf8')
    const porte = [...liq.matchAll(/output\.harbor\(([\s\S]*?)\n\)/g)].map((m) => /port=(\d+)/.exec(m[1])?.[1])
    expect(porte.length).toBeGreaterThanOrEqual(3)
    expect(porte.every(Boolean)).toBe(true)
    expect(new Set(porte).size).toBe(porte.length)
    expect(porte).toContain('8093')
  })
})
