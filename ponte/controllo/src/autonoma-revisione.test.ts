import { describe, expect, it, vi } from 'vitest'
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
    salti: 0,
    skip: async () => {
      m.salti++
      m.coda.shift()
      return true
    }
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

  it('"Salta" premuto due volte di fila salta un brano solo: quello appena partito resta', async () => {
    let ora = 1_000_000
    const lq = mixer()
    const p = new AutonomousPlayer(libreria as never, lq, () => ora)
    await p.run({ type: 'start' })
    // subito dopo "avvia" il primo brano non è ancora partito: "salta" lo toglierebbe
    await p.run({ type: 'skip' })
    expect(lq.salti).toBe(0)
    p.onTrackStart('/musica/a.mp3')
    ora += 60_000
    await Promise.all([p.run({ type: 'skip' }), p.run({ type: 'skip' })])
    ora += 500
    await p.run({ type: 'skip' })
    expect(lq.salti).toBe(1)
    expect(lq.coda).toHaveLength(1)
    // partito: si può saltare di nuovo, anche subito
    p.onTrackStart('/musica/b.mp3')
    await p.run({ type: 'skip' })
    expect(lq.salti).toBe(2)
    expect(lq.coda).toHaveLength(1)
    // il mixer non avvisa mai (avviso perso): dopo qualche secondo "salta" funziona di nuovo
    ora += 5000
    await p.run({ type: 'skip' })
    expect(lq.salti).toBe(3)
  })

  it('"Ferma" mentre la diretta si sta avviando: non va in onda', async () => {
    const lq = mixer()
    const p = new AutonomousPlayer(libreria as never, lq)
    const avvisi: string[] = []
    p.onActive = (on) => avvisi.push(String(on))
    let pronto: (v: null) => void = () => {}
    p.interject = () => new Promise((r) => (pronto = r))
    const avvio = p.run({ type: 'start' })
    const ferma = p.run({ type: 'stop' })
    pronto(null)
    await Promise.all([avvio, ferma])
    expect(p.state()).toMatchObject({ active: false, prepared: null })
    expect(lq.attiva).toBe(false)
    expect(lq.coda).toEqual([])
    expect(avvisi).toEqual([])
  })

  it('"Avvia, Ferma, Avvia" di fila: vale l\'ultimo', async () => {
    const lq = mixer()
    const p = new AutonomousPlayer(libreria as never, lq)
    let pronto: (v: null) => void = () => {}
    p.interject = () => new Promise((r) => (pronto = r))
    const primo = p.run({ type: 'start' })
    const ferma = p.run({ type: 'stop' })
    p.interject = async () => null
    const secondo = p.run({ type: 'start' })
    pronto(null)
    await Promise.all([primo, ferma, secondo])
    expect(p.state().active).toBe(true)
    expect(lq.attiva).toBe(true)
    expect(lq.coda).toHaveLength(1)
  })

  it('il mixer non prende il brano successivo: si riprova, la diretta non si ferma', async () => {
    vi.useFakeTimers()
    try {
      const lq = mixer()
      const p = new AutonomousPlayer(libreria as never, lq)
      await p.run({ type: 'start' })
      lq.coda = []
      p.onTrackStart('/musica/a.mp3')
      const vero = lq.push
      lq.push = async () => false
      await vi.advanceTimersByTimeAsync(161_000)
      expect(p.state().prepared).toBeNull()
      lq.push = vero
      await vi.advanceTimersByTimeAsync(6000)
      expect(p.state().prepared).not.toBeNull()
      expect(lq.coda).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('titolo durante gli annunci con la voce', () => {
  it('autonoma e riserva mandano il titolo di quando si parla, non il testo dell\'annuncio', async () => {
    const m = mixer()
    const p = new AutonomousPlayer(libreria as never, m)
    p.titoloAnnuncio = () => ({ title: 'Il programma', artist: 'Dj' })
    p.interject = async () => ({ id: '.annunci/a.mp3', title: 'Sono le 22', seconds: 5 })
    expect(await p.nextReserve()).toBe('annotate:title="Il programma",artist="Dj":/musica/.annunci/a.mp3')
    await p.run({ type: 'start' })
    expect(m.coda[0]).toContain('title="Il programma",artist="Dj"')
    await p.run({ type: 'stop' })
  })
})
