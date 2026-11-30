import { describe, expect, it } from 'vitest'
import { azuracastPublic, playlistText } from './paginePubblicheAzuracast.ts'

describe('vecchi indirizzi pubblici di AzuraCast', () => {
  const st = 'radioattivainformazione'
  it('player, riquadro, playlist e podcast', () => {
    expect(azuracastPublic(`/public/${st}`, st)).toEqual({ tipo: 'vai', dove: '/' })
    expect(azuracastPublic(`/public/${st}/`, st)).toEqual({ tipo: 'vai', dove: '/' })
    expect(azuracastPublic('/public/1', st)).toEqual({ tipo: 'vai', dove: '/' })
    expect(azuracastPublic(`/public/${st}/embed`, st)).toEqual({ tipo: 'embed' })
    expect(azuracastPublic(`/public/${st}/embed/`, st)).toEqual({ tipo: 'embed' })
    expect(azuracastPublic(`/public/${st}/playlist.pls`, st)).toEqual({ tipo: 'playlist', formato: 'pls' })
    expect(azuracastPublic(`/public/${st}/playlist.m3u`, st)).toEqual({ tipo: 'playlist', formato: 'm3u' })
    expect(azuracastPublic(`/public/${st}/podcasts`, st)).toEqual({ tipo: 'vai', dove: '/podcast.html' })
    expect(azuracastPublic(`/public/${st}/podcast/abc`, st)).toEqual({ tipo: 'vai', dove: '/podcast.html' })
    expect(azuracastPublic(`/public/${st}/history`, st)).toEqual({ tipo: 'vai', dove: '/' })
  })
  it('altre stazioni e altri indirizzi no', () => {
    expect(azuracastPublic('/public/radio', st)).toBeNull()
    expect(azuracastPublic('/publicx', st)).toBeNull()
    expect(azuracastPublic('/', st)).toBeNull()
  })
  it('playlist', () => {
    expect(playlistText('m3u', 'R', 'https://x/a.mp3')).toBe('#EXTM3U\n#EXTINF:-1,R\nhttps://x/a.mp3\n')
    expect(playlistText('pls', 'R', 'https://x/a.mp3')).toContain('File1=https://x/a.mp3')
  })
})
