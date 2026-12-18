import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HlsListeners, hlsPlaylistName, isVariantPlaylist, readHlsPlaylist } from './hls.ts'

describe('flusso HLS', () => {
  it('accetta gli indirizzi come AzuraCast e niente altro', () => {
    expect(hlsPlaylistName('/hls/radio_test/live.m3u8', 'radio_test')).toBe('live.m3u8')
    expect(hlsPlaylistName('/hls/1/aac_hifi.m3u8', 'radio_test')).toBe('aac_hifi.m3u8')
    expect(hlsPlaylistName('/hls/altra/live.m3u8', 'radio_test')).toBeNull()
    expect(hlsPlaylistName('/hls/radio_test/../.env', 'radio_test')).toBeNull()
    expect(hlsPlaylistName('/hls/radio_test/aac_hifi_3.ts', 'radio_test')).toBeNull()
    expect(isVariantPlaylist('live.m3u8')).toBe(false)
    expect(isVariantPlaylist('aac_lofi.m3u8')).toBe(true)
  })

  it('legge la playlist dalla cartella, null se manca', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hls-'))
    writeFileSync(join(dir, 'live.m3u8'), '#EXTM3U\n')
    expect(await readHlsPlaylist(dir, 'live.m3u8')).toBe('#EXTM3U\n')
    expect(await readHlsPlaylist(dir, 'aac_hifi.m3u8')).toBeNull()
  })

  it('conta un ascoltatore per indirizzo e browser finché richiede la playlist', () => {
    let t = 0
    const l = new HlsListeners(() => t)
    l.hit('1.2.3.4', 'Safari')
    l.hit('1.2.3.4', 'Safari')
    l.hit('1.2.3.4', 'Chrome')
    l.hit('5.6.7.8', 'Safari')
    expect(l.count()).toBe(3)
    t = 20_000
    l.hit('5.6.7.8', 'Safari')
    t = 40_000
    expect(l.count()).toBe(1)
    t = 80_000
    expect(l.count()).toBe(0)
  })
})

describe('ascoltatori HLS: limite per rete (audit 08/12/2026)', () => {
  it('tutti gli indirizzi IPv6 della stessa rete /64 contano insieme', async () => {
    const { HlsListeners, MAX_LETTORI_PER_INDIRIZZO } = await import('./hls.ts')
    const l = new HlsListeners(() => 0)
    for (let i = 1; i <= 500; i++) l.hit(`2001:db8:1:2::${i.toString(16)}`, 'Mozilla/5.0 Firefox/140.0')
    expect(l.count()).toBe(MAX_LETTORI_PER_INDIRIZZO)
    l.hit('2001:db8:1:3::1', 'Mozilla/5.0 Firefox/140.0')
    expect(l.count()).toBe(MAX_LETTORI_PER_INDIRIZZO + 1)
  })
})

describe('qualità HLS 48/64/96 (18/12/2026)', () => {
  it('legge la qualità dai nomi nuovi e da quelli vecchi', async () => {
    const { hlsQuality } = await import('./ascoltatoriDettagli.ts')
    expect(hlsQuality('aac_48k.m3u8')).toBe(48)
    expect(hlsQuality('aac_64k.m3u8')).toBe(64)
    expect(hlsQuality('aac_96k.m3u8')).toBe(96)
    expect(hlsQuality('aac_midfi.m3u8')).toBe(128)
    expect(hlsQuality('live.m3u8')).toBeNull()
  })
})
