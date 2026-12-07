import { describe, expect, it } from 'vitest'
import { ritardoAscoltoRegia } from '../src/core/ponteClient'

describe('ritardo di ascolto della regia', () => {
  it('somma ritardo HLS del server, latenza SRT e un secondo; 0 se il server non lo dice', () => {
    expect(ritardoAscoltoRegia(24, 2000)).toBe(27)
    expect(ritardoAscoltoRegia(24.4, 0)).toBe(25)
    expect(ritardoAscoltoRegia(null, 2000)).toBe(0)
    expect(ritardoAscoltoRegia(-1, 2000)).toBe(0)
  })
})
