import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { exportTitoliPerClaude, leggiRispostaClaude } from '../src/core/aiTitoli'
import { RadioDb } from '../src/core/db'

const base = { kind: 'music' as const, size: 1, mtime: 1, album: '', year: null, bitrate: 320, sampleRate: 44100, composer: '', publisher: '', isrc: '', genre: '', duration: 200 }

describe('titoli fatti controllare a Claude in chat', () => {
  it('il file ha le istruzioni, la parte e una riga per brano col suo numero', () => {
    const md = exportTitoliPerClaude(
      [
        { id: 7, artist: 'Vasco', title: 'Albachiara', path: '/m/Rock/Vasco/Albachiara.mp3' },
        { id: 12, artist: 'Band', title: 'Live at Wembley', path: '/m/Live 1999/x.mp3' }
      ],
      100
    )
    expect(md).toContain('{"da":7,"a":12}')
    expect(md).toContain('7. Vasco — Albachiara [Rock/Vasco]')
    expect(md).toContain('12. Band — Live at Wembley [m/Live 1999]')
    expect(md).toContain('- esibizione dal vivo')
    expect(md).toContain('ne restano 100')
  })

  it('legge la risposta anche dentro un testo, scarta motivi inventati', () => {
    const r = leggiRispostaClaude(
      'Ecco:\n```json\n{"parte":{"da":7,"a":12},"segnalati":[{"id":12,"motivo":"Esibizione dal vivo"},{"id":7,"motivo":"brutto"}]}\n```\nCiao'
    )
    expect(r).toEqual({ parte: { da: 7, a: 12 }, segnalati: [{ id: 12, motivo: 'esibizione dal vivo' }] })
    expect(leggiRispostaClaude('{"segnalati":[{"id":3,"motivo":"Poco radiofonico"}]}').segnalati).toEqual([{ id: 3, motivo: 'poco radiofonico' }])
    expect(leggiRispostaClaude('{"segnalati":[]}').parte).toBeNull()
    expect(() => leggiRispostaClaude('niente')).toThrow()
  })

  it('importata: i segnalati vanno in "Da controllare", gli altri della parte sono a posto', () => {
    const db = new RadioDb(join(mkdtempSync(join(tmpdir(), 'tit-')), 'r.db'))
    const a = db.upsertScanned({ ...base, path: '/m/a.mp3', title: 'Una canzone', artist: 'A' })
    const b = db.upsertScanned({ ...base, path: '/m/b.mp3', title: 'Concerto completo', artist: 'B' })
    const c = db.upsertScanned({ ...base, path: '/m/c.mp3', title: 'Fuori parte', artist: 'C' })
    const parte = db.pendingAiTitoli(2)
    expect(parte.map((t) => t.id)).toEqual([a, b])
    expect(db.salvaRispostaClaude({ da: a, a: b }, [{ id: b, motivo: 'esibizione dal vivo' }])).toBe(1)
    expect(db.daControllare().tracks.map((t) => [t.id, t.motivo])).toEqual([[b, "secondo l'AI: esibizione dal vivo"]])
    expect(db.pendingAiTitoli(10).map((t) => t.id)).toEqual([c])
  })
})
