import { expect, it } from 'vitest'
import { unisciBozza } from '../src/renderer/src/bozza'

it('impostazioni cambiate da sole mentre si scrive: le modifiche non salvate restano', () => {
  const prima = { nome: 'Radio', rotazione: { name: 'notte' }, carte: [1, null] }
  const bozza = { ...prima, nome: 'Radio nuova' }
  const adesso = { ...prima, rotazione: { name: 'giorno' }, carte: [1, null] }
  expect(unisciBozza(bozza, prima, adesso)).toEqual({ nome: 'Radio nuova', rotazione: { name: 'giorno' }, carte: [1, null] })
  // appena salvato: la bozza è uguale alle impostazioni
  expect(unisciBozza(bozza, prima, bozza)).toEqual(bozza)
})
