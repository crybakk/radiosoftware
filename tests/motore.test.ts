import { generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cartelleDaAggiungere, guardiano, impostazioniMotore, motivoFermo, motoreDaAmbiente, MOTORE_AVVIO_MS } from '../src/main/motore'
import { DEFAULT_SETTINGS } from '../src/core/types'
import { serverId, usaLibreriaDelServer } from '../src/core/serverLibrary'

const radice = join(__dirname, '..')
const ambiente = { RADIO_MOTORE: 'si', NOME_RADIO: 'Radio Prova', CONTROLLO_TOKEN: 't', SRT_PASSPHRASE: 'frase', SRT_PORT: '9000' }

describe('motore musicale del server standalone', () => {
  it('senza RADIO_MOTORE la regia resta quella di sempre', () => {
    expect(motoreDaAmbiente({})).toBeNull()
    expect(motoreDaAmbiente({ RADIO_MOTORE: 'no' })).toBeNull()
  })

  it('parte in automatico, manda l\'audio al mixer e non copia la libreria', () => {
    const c = motoreDaAmbiente(ambiente)!
    const s = impostazioniMotore(c, { ...DEFAULT_SETTINGS, playoutMode: 'manual' })
    expect(s).toMatchObject({ playoutMode: 'auto', radioName: 'Radio Prova', benvenutoFatto: true })
    expect(s.ponte).toMatchObject({ enabled: true, host: 'controllo', controlPort: 9080, controlHttps: false, controlToken: 't', passphrase: 'frase', source: 'programma', librarySync: false, remoteControl: true })
    expect(c.mixerHost).toBe('liquidsoap')
  })

  it('aggiunge solo le cartelle che esistono e non ci sono già', () => {
    const c = motoreDaAmbiente(ambiente)!
    expect(cartelleDaAggiungere(c, [{ path: '/musica' }], (p) => p !== '/spot')).toEqual([{ path: '/jingle', kind: 'jingle' }])
  })

  describe('chiave di attivazione', () => {
    const g = globalThis as { __radioChiavePubblicaProve?: string }
    afterEach(() => delete g.__radioChiavePubblicaProve)
    it('senza chiave valida il motore non parte', () => {
      const { publicKey, privateKey } = generateKeyPairSync('ed25519')
      g.__radioChiavePubblicaProve = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
      const testa = `RADIO1.${Buffer.from(JSON.stringify({ radio: 'P', creata: '2026-01-01' })).toString('base64url')}`
      const CHIAVE_ATTIVAZIONE = `${testa}.${sign(null, Buffer.from(testa), privateKey).toString('base64url')}`
      expect(motivoFermo(motoreDaAmbiente(ambiente)!)).toMatch(/chiave/)
      expect(motivoFermo(motoreDaAmbiente({ ...ambiente, CHIAVE_ATTIVAZIONE })!)).toBeNull()
      expect(motivoFermo(motoreDaAmbiente({ ...ambiente, CONTROLLO_TOKEN: '', CHIAVE_ATTIVAZIONE })!)).toMatch(/TOKEN/)
    })
  })

  describe('guardiano', () => {
    beforeEach(() => void vi.useFakeTimers())
    afterEach(() => void vi.useRealTimers())
    it('chiude il motore se la messa in onda tace per un minuto', () => {
      const chiudi = vi.fn()
      const g = guardiano(chiudi)
      g.vivo()
      vi.advanceTimersByTime(50_000)
      g.vivo()
      vi.advanceTimersByTime(55_000)
      expect(chiudi).not.toHaveBeenCalled()
      vi.advanceTimersByTime(15_000)
      expect(chiudi).toHaveBeenCalledTimes(1)
    })
    it("all'avvio aspetta di più, poi chiude lo stesso", () => {
      const chiudi = vi.fn()
      guardiano(chiudi)
      vi.advanceTimersByTime(MOTORE_AVVIO_MS - 10_000)
      expect(chiudi).not.toHaveBeenCalled()
      vi.advanceTimersByTime(20_000)
      expect(chiudi).toHaveBeenCalledTimes(1)
    })
  })

  it('i percorsi dei brani sono quelli della libreria del server', () => {
    const cartelle = [{ id: 1, path: '/musica', kind: 'music' as const }]
    expect(serverId('/musica/A/b.mp3', cartelle)).toBe('regia/musica/A/b.mp3')
    usaLibreriaDelServer('/musica')
    try {
      expect(serverId('/musica/A/b.mp3', cartelle)).toBe('A/b.mp3')
      expect(serverId('/musica/caricati/c.mp3', cartelle)).toBe('caricati/c.mp3')
    } finally {
      usaLibreriaDelServer(null)
    }
  })

  it('i pacchetti del motore hanno le stesse versioni della regia', () => {
    const motore = JSON.parse(readFileSync(join(radice, 'standalone/motore/package.json'), 'utf8')) as { dependencies: Record<string, string> }
    const regia = JSON.parse(readFileSync(join(radice, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
    const lock = JSON.parse(readFileSync(join(radice, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version: string }> }
    for (const [nome, versione] of Object.entries(motore.dependencies)) expect(`${nome} ${versione}`).toBe(`${nome} ${lock.packages[`node_modules/${nome}`].version}`)
    // una dipendenza nuova della regia va messa anche qui (React è già dentro il programma compilato, l'AI locale non c'è)
    const mancanti = Object.keys(regia.dependencies).filter((n) => !motore.dependencies[n] && !['react', 'react-dom', 'node-llama-cpp'].includes(n))
    expect(mancanti).toEqual([])
  })

  it('riavvio, impostazioni e aggiornamento del server conoscono il motore', () => {
    for (const f of ['riavvia.sh', 'sistema/applica-impostazioni.sh', 'sistema/aggiorna-server.sh'])
      expect(readFileSync(join(radice, 'ponte', f), 'utf8')).toContain('docker-compose.motore.yml')
  })
})
