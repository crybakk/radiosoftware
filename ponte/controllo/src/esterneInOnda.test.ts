import { describe, expect, it } from 'vitest'
import { EsterneInOnda } from './esterneInOnda.ts'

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
