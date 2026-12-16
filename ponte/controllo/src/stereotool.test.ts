import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { controllaPreset, StereoTool } from './stereotool.ts'

describe('Stereo Tool', () => {
  it('dice cosa c\'è nella cartella e salva il preset caricato', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'st-'))
    const st = new StereoTool(dir, () => Date.parse('2026-11-17T21:00:00Z'))
    expect(st.stato()).toEqual({ disponibile: true, libreria: false, preset: null, salvati: [] })
    writeFileSync(join(dir, 'libStereoTool.so'), 'x')
    const quando = await st.salvaPreset('Mio preset.sts', Buffer.from('[Stereo Tool]\nx=1\n'))
    expect(quando).toBe('2026-11-17T21:00:00.000Z')
    expect(readFileSync(join(dir, 'preset.sts'), 'utf8')).toContain('Stereo Tool')
    expect(st.stato()).toMatchObject({ disponibile: true, libreria: true, preset: { nome: 'Mio preset.sts', byte: 18, quando } })
  })

  it('cartella non collegata: niente salvataggio', async () => {
    const st = new StereoTool('/non/esiste')
    expect(st.stato().disponibile).toBe(false)
    await expect(st.salvaPreset('a.sts', Buffer.from('x'))).rejects.toThrow(/aggiorna il server/)
  })

  it('rifiuta file che non sono preset', () => {
    expect(() => controllaPreset('a.zip', Buffer.from('x'))).toThrow(/\.sts/)
    expect(() => controllaPreset('a.sts', Buffer.alloc(0))).toThrow(/vuoto/)
    expect(() => controllaPreset('a.sts', Buffer.from([0x50, 0x4b, 0, 1]))).toThrow(/non sembra/)
    expect(() => controllaPreset('a.sts', Buffer.alloc(3 * 1024 * 1024, 65))).toThrow(/grande/)
  })
})

describe('Stereo Tool: scelta tra i preset caricati', () => {
  it('ogni preset caricato resta nell\'elenco e si può rimettere in uso', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'st-'))
    let t = Date.parse('2026-12-16T20:00:00Z')
    const st = new StereoTool(dir, () => t)
    await st.salvaPreset('Golden Punch.sts', Buffer.from('[A]\nx=1\n'))
    t += 60_000
    await st.salvaPreset('Punch HD.sts', Buffer.from('[A]\nx=2\n'))
    expect(st.stato().preset?.nome).toBe('Punch HD.sts')
    expect(st.stato().salvati.map((p) => [p.nome, p.attivo]).sort()).toEqual([
      ['Golden Punch.sts', false],
      ['Punch HD.sts', true]
    ])
    await st.usaPreset('Golden Punch.sts')
    expect(readFileSync(join(dir, 'preset.sts'), 'utf8')).toContain('x=1')
    expect(st.stato().preset?.nome).toBe('Golden Punch.sts')
    await expect(st.eliminaPreset('Golden Punch.sts')).rejects.toThrow(/in uso/)
    await st.eliminaPreset('Punch HD.sts')
    expect(st.stato().salvati.map((p) => p.nome)).toEqual(['Golden Punch.sts'])
  })

  it('il preset in uso prima dell\'elenco non si perde', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'st-'))
    writeFileSync(join(dir, 'preset.sts'), '[A]\nvecchio=1\n')
    writeFileSync(join(dir, 'preset.json'), JSON.stringify({ nome: 'Vecchio.sts', quando: '2026-11-17T21:00:00Z' }))
    const st = new StereoTool(dir)
    await st.conservaAttivo()
    await st.salvaPreset('Nuovo.sts', Buffer.from('[A]\nnuovo=1\n'))
    await st.usaPreset('Vecchio.sts')
    expect(readFileSync(join(dir, 'preset.sts'), 'utf8')).toContain('vecchio=1')
  })

  it('accetta solo nomi dell\'elenco', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'st-'))
    const st = new StereoTool(dir)
    await expect(st.usaPreset('../preset.sts')).rejects.toThrow(/non trovato/)
    await expect(st.usaPreset('nessuno.sts')).rejects.toThrow(/non trovato/)
    await expect(st.eliminaPreset('preset.json')).rejects.toThrow(/non trovato/)
  })
})
