import { describe, expect, it } from 'vitest'
import { apiSchedule, azuracastPublic, isOldRadioPath, playlistText, sseMessage } from './paginePubblicheAzuracast.ts'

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
  it('vecchio indirizzo con la porta', () => {
    expect(isOldRadioPath('/radio/8000/radio.mp3')).toBe(true)
    expect(isOldRadioPath('/radio/8000')).toBe(false)
    expect(isOldRadioPath('/radio.mp3')).toBe(false)
  })
  it('palinsesto come AzuraCast: fasce dei programmi visibili, in corso e prossime', () => {
    // lunedì 30/11/2026 alle 21:30
    const now = new Date(2026, 10, 30, 21, 30)
    const progs = [
      { id: 'a', title: 'Sera', description: 'd', published: true, slots: [{ days: [1], start: '21:00', end: '22:00' }, { days: [3], start: '23:30', end: '00:30' }] },
      { id: 'b', title: 'Nascosto', description: '', published: false, slots: [{ days: [1, 2], start: '10:00', end: '11:00' }] }
    ]
    const s = apiSchedule(progs, now, 7)
    // lunedì in corso, mercoledì notte e il lunedì dopo (entro 7 giorni)
    expect(s.map((x) => [x.title, x.is_now])).toEqual([['Sera', true], ['Sera', false], ['Sera', false]])
    expect(new Date((s[1].end_timestamp as number) * 1000).getDate()).toBe(3)
    expect(s[0]).toMatchObject({ type: 'playlist', name: 'Sera', description: 'd' })
  })
  it('messaggi SSE come Centrifugo', () => {
    const first = JSON.parse(sseMessage('station:x', { a: 1 }, true).slice(6))
    expect(first.connect.subs['station:x'].publications[0].data.np).toEqual({ a: 1 })
    const next = JSON.parse(sseMessage('station:x', { a: 2 }, false).slice(6))
    expect(next).toEqual({ channel: 'station:x', pub: { data: { np: { a: 2 }, triggers: [] } } })
  })
})
