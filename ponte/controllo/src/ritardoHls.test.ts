import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { distanzaDallaDiretta, fraseRitardo, MAX_S_POCHI, OreDeiPezzi, RITARDO_STIMATO, RitardoHls } from './ritardoHls.ts'

const PLAYLIST = ['#EXTM3U', '#EXT-X-TARGETDURATION:6', '#EXT-X-VERSION:3', '#EXT-X-MEDIA-SEQUENCE:10', '#EXTINF:6.000,', 'aac_lofi_10.ts', '#EXTINF:6.000,', 'aac_lofi_11.ts', ''].join('\n')

describe('ora dei pezzi HLS', () => {
  it("aggiunge l'ora di partenza di ogni pezzo (fine del file meno la durata) e la tiene uguale", () => {
    const dir = mkdtempSync(join(tmpdir(), 'hls-ore-'))
    const fine10 = new Date('2026-12-07T15:00:06.000Z')
    const fine11 = new Date('2026-12-07T15:00:12.000Z')
    writeFileSync(join(dir, 'aac_lofi_10.ts'), 'x')
    writeFileSync(join(dir, 'aac_lofi_11.ts'), 'x')
    utimesSync(join(dir, 'aac_lofi_10.ts'), fine10, fine10)
    utimesSync(join(dir, 'aac_lofi_11.ts'), fine11, fine11)
    const ore = new OreDeiPezzi(dir)
    const out = ore.aggiungi(PLAYLIST)
    const righe = out.split('\n')
    expect(righe[4]).toBe('#EXT-X-PROGRAM-DATE-TIME:2026-12-07T15:00:00.000Z')
    expect(righe[5]).toBe('#EXTINF:6.000,')
    expect(righe[6]).toBe('aac_lofi_10.ts')
    expect(righe[7]).toBe('#EXT-X-PROGRAM-DATE-TIME:2026-12-07T15:00:06.000Z')
    // il file cambia data (non dovrebbe): l'ora già data resta quella
    utimesSync(join(dir, 'aac_lofi_10.ts'), fine11, fine11)
    expect(ore.aggiungi(PLAYLIST)).toBe(out)
  })

  it('lascia stare playlist che hanno già le ore e pezzi che non trova', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hls-ore-'))
    const ore = new OreDeiPezzi(dir)
    expect(ore.aggiungi(PLAYLIST)).toBe(PLAYLIST)
    const con = PLAYLIST.replace('#EXTINF', '#EXT-X-PROGRAM-DATE-TIME:2026-12-07T15:00:00.000Z\n#EXTINF')
    expect(ore.aggiungi(con)).toBe(con)
  })
})

describe('ritardo di chi ascolta in HLS', () => {
  it('prima della prima misura vale la stima, poi la mediana degli ascoltatori', () => {
    let t = 0
    const r = new RitardoHls(null, () => t)
    expect(r.stato()).toMatchObject({ secondi: RITARDO_STIMATO, fonte: 'stimato', ascoltatori: 0 })
    expect(r.misura('a', 20)).toBe(true)
    expect(r.misura('b', 24)).toBe(true)
    expect(r.misura('c', 90)).toBe(true)
    expect(r.stato()).toMatchObject({ secondi: 24, fonte: 'misurato', ascoltatori: 3 })
  })

  it('scarta valori impossibili e misure troppo fitte dello stesso ascoltatore', () => {
    let t = 0
    const r = new RitardoHls(null, () => t)
    expect(r.misura('a', 0)).toBe(false)
    expect(r.misura('a', 500)).toBe(false)
    expect(r.misura('a', Number.NaN)).toBe(false)
    expect(r.misura('a', 22)).toBe(true)
    t = 5_000
    expect(r.misura('a', 99)).toBe(false)
    t = 30_000
    expect(r.misura('a', 26)).toBe(true)
    expect(r.stato().secondi).toBe(26)
  })

  it("senza ascoltatori resta l'ultimo misurato, anche dopo un riavvio", () => {
    let t = Date.parse('2026-12-07T15:00:00Z')
    const file = join(mkdtempSync(join(tmpdir(), 'ritardo-')), 'ritardo-hls.json')
    const r = new RitardoHls(file, () => t)
    r.misura('a', 27.4)
    t += 11 * 60_000
    expect(r.stato()).toMatchObject({ secondi: 27, fonte: 'ultimo', ascoltatori: 0 })
    const dopo = new RitardoHls(file, () => t)
    expect(dopo.stato()).toMatchObject({ secondi: 27, fonte: 'ultimo' })
    expect(fraseRitardo(dopo.stato())).toContain('circa 27 secondi dopo')
  })

  it('il valore scelto a mano vince sulla misura', () => {
    const r = new RitardoHls(null, () => 0)
    r.misura('a', 20)
    expect(r.stato(12)).toMatchObject({ secondi: 12, fonte: 'manuale' })
    expect(fraseRitardo(r.stato())).toBe('Chi ascolta in HLS sente la radio 20 secondi dopo (misurato adesso su 1 ascoltatore). Annunci e titoli ne tengono conto da soli.')
  })
})

describe('ritardo HLS: una persona sola non lo sposta a piacere (audit 08/12/2026)', () => {
  it('con meno di 3 ascoltatori resta entro 60 secondi e si muove a passi di 10', () => {
    let t = 0
    const r = new RitardoHls(null, () => t)
    expect(r.misura('furbo', 180)).toBe(true)
    expect(r.stato().secondi).toBe(RITARDO_STIMATO + 10)
    for (let i = 1; i < 20; i++) {
      t = i * 25_000
      r.misura('furbo', 180)
    }
    expect(r.stato().secondi).toBe(MAX_S_POCHI)
  })

  it('con 3 o più ascoltatori segue la mediana, sempre a passi', () => {
    let t = 0
    const r = new RitardoHls(null, () => t)
    for (let i = 0; i < 12; i++) {
      t = i * 25_000
      for (const chi of ['a', 'b', 'c']) r.misura(chi, 120)
    }
    expect(r.stato().secondi).toBe(120)
  })
})

describe('distanza dalla diretta per tutti i lettori', () => {
  it('tre pezzi: da dove partire e quanto stare indietro, una volta sola', () => {
    const out = distanzaDallaDiretta(PLAYLIST)
    expect(out.split('\n').slice(1, 4)).toEqual(['#EXT-X-TARGETDURATION:6', '#EXT-X-START:TIME-OFFSET=-18.0', '#EXT-X-SERVER-CONTROL:HOLD-BACK=18.0'])
    expect(distanzaDallaDiretta(out)).toBe(out)
    expect(distanzaDallaDiretta('#EXTM3U\n')).toBe('#EXTM3U\n')
  })
})
