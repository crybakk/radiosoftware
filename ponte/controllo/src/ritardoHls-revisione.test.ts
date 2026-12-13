import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { OreDeiPezzi } from './ritardoHls.ts'

const PLAYLIST = ['#EXTM3U', '#EXT-X-TARGETDURATION:6', '#EXT-X-MEDIA-SEQUENCE:0', '#EXTINF:6.000,', 'aac_lofi_0.ts', ''].join('\n')

describe('ora dei pezzi HLS: revisione', () => {
  it('Liquidsoap riavviato: un pezzo con lo stesso nome di prima prende l\'ora nuova', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hls-ore-'))
    const f = join(dir, 'aac_lofi_0.ts')
    writeFileSync(f, 'x')
    const prima = new Date('2026-12-13T10:00:06.000Z')
    utimesSync(f, prima, prima)
    let adesso = prima.getTime() + 1000
    const ore = new OreDeiPezzi(dir, () => adesso)
    expect(ore.aggiungi(PLAYLIST)).toContain('#EXT-X-PROGRAM-DATE-TIME:2026-12-13T10:00:00.000Z')
    // due ore dopo Liquidsoap riparte e riscrive aac_lofi_0.ts
    const dopo = new Date('2026-12-13T12:00:06.000Z')
    utimesSync(f, dopo, dopo)
    adesso = dopo.getTime() + 1000
    expect(ore.aggiungi(PLAYLIST)).toContain('#EXT-X-PROGRAM-DATE-TIME:2026-12-13T12:00:00.000Z')
  })
})
