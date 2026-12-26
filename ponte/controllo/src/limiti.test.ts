import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EpisodeSessions, HlsSessions, MAX_APERTI_PER_RETE, MAX_ASCOLTI_GIORNO_PER_RETE, SessionRecorder } from './ascoltatoriDettagli.ts'
import { HlsListeners, MAX_LETTORI_PER_INDIRIZZO } from './hls.ts'
import { Frequenza, indirizzoLimite, PerIndirizzo } from './limiti.ts'
import { RitardoHls } from './ritardoHls.ts'

const UNKNOWN = { country: '', region: '', city: '' }

describe('limiti delle parti pubbliche (audit 07/12/2026)', () => {
  it('IPv4 intero, IPv6 ridotto alla rete /64', () => {
    expect(indirizzoLimite('93.44.12.7')).toBe('93.44.12.7')
    expect(indirizzoLimite('::ffff:93.44.12.7')).toBe('93.44.12.7')
    expect(indirizzoLimite('2a01:4f8:1:2:aaaa::1')).toBe('2a01:4f8:1:2::/64')
    expect(indirizzoLimite('2a01:4f8:1:2:bbbb:cccc:dddd:eeee')).toBe('2a01:4f8:1:2::/64')
    expect(indirizzoLimite('2a01:4f8::1')).toBe('2a01:4f8:0:0::/64')
  })

  it('PerIndirizzo e Frequenza', () => {
    const p = new PerIndirizzo(2)
    expect(p.prendi('a')).toBe(true)
    expect(p.prendi('a')).toBe(true)
    expect(p.prendi('a')).toBe(false)
    p.togli('a')
    expect(p.prendi('a')).toBe(true)
    let t = 0
    const f = new Frequenza(2, 1000, () => t)
    expect([f.ok(), f.ok(), f.ok()]).toEqual([true, true, false])
    t = 1000
    expect(f.ok()).toBe(true)
  })

  it('cambiare il nome del lettore non gonfia gli ascoltatori HLS', () => {
    let t = 0
    const h = new HlsListeners(() => t)
    for (let i = 0; i < 500; i++) h.hit('1.2.3.4', `Lettore ${i}`)
    expect(h.count()).toBe(MAX_LETTORI_PER_INDIRIZZO)
    h.hit('5.6.7.8', 'Lettore 1')
    expect(h.count()).toBe(MAX_LETTORI_PER_INDIRIZZO + 1)
    expect(h.ascolta('5.6.7.8')).toBe(true)
    expect(h.ascolta('9.9.9.9')).toBe(false)
    // passati 30 secondi i posti si liberano
    t = 31_000
    h.hit('1.2.3.4', 'Nuovo')
    expect(h.count()).toBe(1)
  })

  it("su iPhone l'audio lo chiede il sistema con un altro nome: la misura dalla pagina vale lo stesso", () => {
    let t = 0
    const h = new HlsListeners(() => t)
    h.hit('2a01:db8:1:2:aaaa::1', 'AppleCoreMedia/1.0.0.22B83 (iPhone; U; CPU OS 18_1 like Mac OS X; it_it)')
    // la pagina (Safari) manda la misura, magari da un altro indirizzo IPv6 della stessa rete
    expect(h.ascolta('2a01:db8:1:2:bbbb::7')).toBe(true)
    t = 31_000
    expect(h.ascolta('2a01:db8:1:2:bbbb::7')).toBe(false)
  })

  it('ascolti aperti e ascolti scritti per rete hanno un massimo', () => {
    const hs = new HlsSessions(30_000)
    for (let i = 0; i < 300; i++) hs.hit('1.2.3.4', `L${i}`, 0)
    expect(hs.current(0)).toHaveLength(MAX_APERTI_PER_RETE)
    hs.finished(100_000)
    hs.hit('1.2.3.4', 'dopo', 100_000)
    expect(hs.current(100_000)).toHaveLength(1)

    const es = new EpisodeSessions(600_000)
    const ep = { episodeId: 'e', programId: 'p', title: 't', programTitle: 'g', length: 3600 }
    for (let i = 0; i < 300; i++) es.hit('1.2.3.4', `L${i}`, ep, 0)
    expect(es.current(0)).toHaveLength(MAX_APERTI_PER_RETE)

    const rec = new SessionRecorder(mkdtempSync(join(tmpdir(), 'limiti-')), () => UNKNOWN)
    const t = Date.parse('2026-12-07T12:00:00Z')
    let scritti = 0
    for (let i = 0; i < MAX_ASCOLTI_GIORNO_PER_RETE + 20; i++) if (rec.record({ ip: '1.2.3.4', ua: `L${i}`, start: t, seconds: 60, stream: 'hls' })) scritti++
    expect(scritti).toBe(MAX_ASCOLTI_GIORNO_PER_RETE)
    expect(rec.record({ ip: '8.8.8.8', ua: 'altro', start: t, seconds: 60, stream: 'hls' })).not.toBeNull()
  })

  it('il ritardo HLS non ricorda ascoltatori senza fine', () => {
    let t = 0
    const r = new RitardoHls(null, () => t)
    for (let i = 0; i < 6000; i++) r.misura(`chi${i}`, 20)
    expect(r.stato().ascoltatori).toBe(5000)
    t = 11 * 60_000
    expect(r.misura('nuovo', 25)).toBe(true)
    expect(r.stato().ascoltatori).toBe(1)
  })
})
