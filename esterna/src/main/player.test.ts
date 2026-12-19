import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applicaModifica, daNomeFile, leggiFile, nuoviBrani, playerPredefinito, pubblico, pulisciPlayer } from './player'

const senzaTag = async (): Promise<{ artista?: string; titolo?: string; durata?: number }> => ({})

describe('player dei file del computer', () => {
  it('titolo e artista dal nome del file', () => {
    expect(daNomeFile('/m/Vasco Rossi - Albachiara.mp3')).toEqual({ artista: 'Vasco Rossi', titolo: 'Albachiara' })
    expect(daNomeFile('C:\\m\\03 - Sigla_apertura.wav'.replace(/\\/g, '/'))).toEqual({ artista: '', titolo: 'Sigla apertura' })
  })

  it('aggiunge solo file audio esistenti e non doppi; la finestra non vede i percorsi', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'player-'))
    const a = join(dir, 'Artista - Uno.mp3')
    const b = join(dir, 'note.txt')
    writeFileSync(a, 'x')
    writeFileSync(b, 'x')
    let p = await nuoviBrani(playerPredefinito(), [a, b, join(dir, 'manca.mp3'), a, 42], senzaTag)
    expect(p.brani.map((x) => x.titolo)).toEqual(['Uno'])
    p = await nuoviBrani(p, [a], senzaTag)
    expect(p.brani).toHaveLength(1)
    expect(JSON.stringify(pubblico(p))).not.toContain(dir)
    expect(Buffer.from(await leggiFile(p, p.brani[0].id)).toString()).toBe('x')
    await expect(leggiFile(p, 'altro')).rejects.toThrow()
  })

  it('dalla finestra si possono solo spostare o togliere i brani, non aggiungere percorsi', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'player-'))
    const f = ['a.mp3', 'b.mp3'].map((n) => join(dir, n))
    for (const x of f) writeFileSync(x, 'x')
    const p = await nuoviBrani(playerPredefinito(), f, senzaTag)
    const [x, y] = pubblico(p).brani
    const n = applicaModifica(p, { brani: [y, { ...x, percorso: '/etc/passwd' }, { id: 'nuovo', file: 'z' }], unoDopoAltro: true, volumeDb: 99 })
    expect(n.brani.map((b) => b.percorso)).toEqual([f[1], f[0]])
    expect(n.unoDopoAltro).toBe(true)
    expect(n.volumeDb).toBe(12)
    expect(applicaModifica(p, { brani: [x] }).brani).toHaveLength(1)
  })

  it('impostazioni rovinate', () => {
    expect(pulisciPlayer(null)).toEqual(playerPredefinito())
    expect(pulisciPlayer({ brani: [{ id: 'a' }, { id: 'b', percorso: '/x.mp3' }, { id: 'b', percorso: '/y.mp3' }], volumeDb: 'x' }).brani.map((b) => b.percorso)).toEqual(['/x.mp3'])
  })
})
