import { describe, expect, it } from 'vitest'
import { AutonomousPlayer } from './autonoma.ts'
import type { ServerTrack } from './libreria.ts'

const brano = (id: string, artist: string): ServerTrack => ({ id, title: id, artist, duration: 180, bitrate: 128, gainDb: 0, mtime: 0, size: 1 })
const tracce = [brano('a.mp3', 'A'), brano('b.mp3', 'B'), brano('c.mp3', 'C')]
const libreria = {
  count: () => tracce.length,
  get: (id: string) => tracce.find((t) => t.id === id),
  path: (t: ServerTrack) => `/musica/${t.id}`,
  all: () => tracce,
  pickRandom: (ids: string[]) => tracce.find((t) => !ids.includes(t.id)) ?? tracce[0],
  search: () => tracce
}

/** Mixer finto: tiene la coda come Liquidsoap (svuotata da "fuori onda"). */
function mixer() {
  const m = {
    coda: [] as string[],
    attiva: false,
    push: async (uri: string) => {
      m.coda.push(uri)
      return true
    },
    setActive: async (on: boolean) => {
      m.attiva = on
      if (!on) m.coda = []
      return true
    },
    skip: async () => true
  }
  return m
}

describe('diretta autonoma: revisione', () => {
  it('"Ferma" mentre si prepara il brano successivo (annuncio in produzione): nessun brano resta nel mixer', async () => {
    const lq = mixer()
    const p = new AutonomousPlayer(libreria as never, lq)
    await p.run({ type: 'start' })
    p.onTrackStart('/musica/a.mp3')
    // il brano successivo si prepara: l'annuncio vocale ci mette un po'
    let annuncioPronto: (v: null) => void = () => {}
    p.interject = () => new Promise((r) => (annuncioPronto = r))
    const prepara = (p as unknown as { prepareNext(t: number): Promise<void> }).prepareNext(Date.now())
    // intanto qualcuno preme "Ferma"
    await p.run({ type: 'stop' })
    expect(lq.coda).toEqual([])
    annuncioPronto(null)
    await prepara
    // il brano non deve finire nel mixer: con la coda piena la diretta autonoma suonerebbe al posto della regia
    expect(lq.coda).toEqual([])
    expect(p.state().prepared).toBeNull()
  })

  it('"Ferma" e subito "Avvia" mentre una preparazione vecchia è in corso: la diretta riparte con un brano', async () => {
    const lq = mixer()
    const p = new AutonomousPlayer(libreria as never, lq)
    await p.run({ type: 'start' })
    p.onTrackStart('/musica/a.mp3')
    let annuncioPronto: (v: null) => void = () => {}
    p.interject = () => new Promise((r) => (annuncioPronto = r))
    const prepara = (p as unknown as { prepareNext(t: number): Promise<void> }).prepareNext(Date.now())
    await p.run({ type: 'stop' })
    p.interject = async () => null
    const avvio = p.run({ type: 'start' })
    annuncioPronto(null)
    await prepara
    await avvio
    expect(p.state().active).toBe(true)
    expect(lq.coda).toHaveLength(1)
    expect(p.state().prepared).not.toBeNull()
  })
})
