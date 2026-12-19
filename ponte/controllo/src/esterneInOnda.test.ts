import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EsterneInOnda, StoricoEsterne } from './esterneInOnda.ts'

describe('dirette esterne insieme (BUTT e app Radio Esterna)', () => {
  it('19/12/2026: LindoDJ con BUTT, RickyDJ con l\'app, LindoDJ chiude: la diretta continua', () => {
    const e = new EsterneInOnda()
    expect(e.cambia('butt', true, 'LindoDJ')).toEqual({ iniziata: true, finita: false, dj: 'LindoDJ', inOnda: 'butt' })
    expect(e.cambia('app', true, 'RickyDJ')).toEqual({ iniziata: false, finita: false, dj: 'RickyDJ', inOnda: 'app' })
    expect(e.cambia('butt', false)).toEqual({ iniziata: false, finita: false, dj: 'RickyDJ', inOnda: 'app' })
    expect(e.attiva()).toBe(true)
    expect(e.cambia('app', false)).toEqual({ iniziata: false, finita: true, dj: null, inOnda: null })
    expect(e.attiva()).toBe(false)
  })

  it('l\'app esce prima: resta BUTT', () => {
    const e = new EsterneInOnda()
    e.cambia('butt', true, 'LindoDJ')
    e.cambia('app', true, 'RickyDJ')
    expect(e.cambia('app', false)).toEqual({ iniziata: false, finita: false, dj: 'LindoDJ', inOnda: 'butt' })
    expect(e.cambia('butt', false).finita).toBe(true)
  })

  it('una sola esterna: inizia e finisce come prima', () => {
    const e = new EsterneInOnda()
    expect(e.cambia('app', true, 'RickyDJ').iniziata).toBe(true)
    // un secondo "in onda" dello stesso ingresso non ricomincia la diretta
    expect(e.cambia('app', true, 'RickyDJ').iniziata).toBe(false)
    expect(e.cambia('app', false).finita).toBe(true)
    // un "fuori onda" in più non chiude niente
    expect(e.cambia('app', false).finita).toBe(false)
  })
})

describe('storico delle esterne in onda', () => {
  it('ricorda i periodi anche dopo un riavvio, e chiude quello rimasto aperto', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'storico-')), 'esterne.json')
    let now = 1_000_000
    const a = new StoricoEsterne(file, () => now)
    a.inizio()
    now += 60_000
    a.fine()
    now += 60_000
    a.inizio()
    now += 30_000
    expect(a.cera(1_000_000 + 10_000, 1_000_000 + 20_000)).toBe(true)
    expect(a.cera(1_000_000 + 61_000, 1_000_000 + 119_000)).toBe(false)
    // in onda adesso: conta
    expect(a.cera(now - 1000, now)).toBe(true)
    // riavvio: il periodo aperto si chiude all'avvio
    now += 10_000
    const b = new StoricoEsterne(file, () => now)
    expect(b.cera(1_000_000 + 10_000, 1_000_000 + 20_000)).toBe(true)
    now += 60_000
    expect(b.cera(now - 30_000, now)).toBe(false)
  })
})
