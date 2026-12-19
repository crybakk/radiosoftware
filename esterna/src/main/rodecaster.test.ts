import { describe, expect, it } from 'vitest'
import { mixerMicrofoni, mixerPredefinito, mixerRodecaster, pulisciMixer, trovaRodecaster } from '../shared/mixer'

const d = (deviceId: string, label: string) => ({ deviceId, label })

describe('RodeCaster', () => {
  it('usa il canale Chat in entrata e in uscita (niente eco in onda)', () => {
    const r = trovaRodecaster(
      [d('mic', 'Microfono (Realtek)'), d('main', 'Microfono (RØDECaster Duo Main)'), d('chat', 'Microfono (RØDECaster Duo Chat)')],
      [d('o1', 'Altoparlanti (Realtek)'), d('omain', 'Altoparlanti (RØDECaster Duo Main)'), d('ochat', 'Altoparlanti (RØDECaster Duo Chat)')]
    )
    expect(r).toEqual({ nome: 'RØDECaster Duo', ingresso: 'chat', uscita: 'ochat' })
    const m = mixerRodecaster(mixerPredefinito(), r!)
    expect(m.modo).toBe('mixer')
    expect(m.canali).toHaveLength(1)
    expect(m.canali[0].deviceId).toBe('chat')
    expect(m.cuffiaId).toBe('ochat')
    expect(m.ritorno).toBe(true)
  })

  it('senza Chat: ingresso principale e niente studio in cuffia', () => {
    const r = trovaRodecaster([d('main', 'RODECaster Pro II Main Multitrack')], [d('omain', 'RODECaster Pro II Main')])
    expect(r).toEqual({ nome: 'RODECaster Pro II', ingresso: 'main', uscita: null })
    expect(mixerRodecaster(mixerPredefinito(), r!).ritorno).toBe(false)
  })

  it('niente RodeCaster, e ritorno ai microfoni', () => {
    expect(trovaRodecaster([d('mic', 'Microfono USB')], [])).toBeNull()
    const m = mixerMicrofoni(mixerRodecaster(mixerPredefinito(), { nome: 'RØDECaster Duo', ingresso: 'chat', uscita: 'ochat' }))
    expect(m.modo).toBe('microfoni')
    expect(m.cuffiaId).toBe('')
    expect(m.canali[0].deviceId).toBe('')
  })

  it('modo salvato', () => {
    expect(pulisciMixer({}).modo).toBeNull()
    expect(pulisciMixer({ modo: 'mixer' }).modo).toBe('mixer')
    expect(pulisciMixer({ modo: 'boh' }).modo).toBeNull()
  })
})
