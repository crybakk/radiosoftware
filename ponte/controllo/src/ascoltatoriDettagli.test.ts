import { appendFileSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CaddyTail, cityName, classifyAgent, details, EpisodeSessions, HlsSessions, hlsQuality, listClients, liveByStream, liveRows, maskIp, mergeSessions, sessionFromCaddy, SessionRecorder, type Session } from './ascoltatoriDettagli.ts'
import { isPrivateIp, placeFromRecord, UNKNOWN } from './posizione.ts'

const at = (s: string): number => new Date(s).getTime()

describe('dettagli sugli ascoltatori', () => {
  it("accorcia l'indirizzo come Caddy", () => {
    expect(maskIp('93.44.12.201')).toBe('93.44.12.0')
    expect(maskIp('::ffff:93.44.12.201')).toBe('93.44.12.0')
    expect(maskIp('2a01:e11:1007:4d0:1::5')).toBe('2a01:e11:1007::')
    expect(maskIp('2a01:e11::1')).toBe('2a01:e11:0::')
    expect(maskIp('boh')).toBe('')
  })

  it('riconosce app e dispositivi', () => {
    expect(classifyAgent('TuneIn Radio/29.1 (Android 14; SM-A546B; Java)', '8000')).toEqual({ app: 'TuneIn', device: 'Telefono' })
    expect(classifyAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1', 'hls')).toEqual({ app: 'Sito o app della radio', device: 'Telefono' })
    expect(classifyAgent('AppleCoreMedia/1.0.0.22B83 (iPhone; U; CPU OS 18_1 like Mac OS X; it_it)', 'hls').app).toBe('Sito o app della radio')
    expect(classifyAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36', 'mp3')).toEqual({ app: 'Browser (Chrome)', device: 'Computer' })
    expect(classifyAgent('AlexaMediaPlayer/2.1.4676.0 (Linux;Android 6.0.1)', 'mp3')).toEqual({ app: 'Alexa', device: 'Altoparlante smart' })
    expect(classifyAgent('VLC/3.0.21 LibVLC/3.0.21', 'mp3').app).toBe('VLC')
    expect(classifyAgent('RadioXY/2.1 (iOS)', 'mp3').app).toBe('RadioXY')
    expect(classifyAgent('', 'mp3')).toEqual({ app: 'Sconosciuto', device: 'Altro' })
  })

  it('legge le posizioni nei due formati del database', () => {
    expect(placeFromRecord({ country: { iso_code: 'IT' }, subdivisions: [{ names: { en: 'Veneto' } }], city: { names: { en: 'Padua', it: 'Padova' } } })).toEqual({ country: 'IT', region: 'Veneto', city: 'Padova' })
    expect(placeFromRecord({ country_code: 'de', state1: 'Bavaria', city: 'Munich' })).toEqual({ country: 'DE', region: 'Bavaria', city: 'Munich' })
    expect(placeFromRecord(null)).toEqual(UNKNOWN)
    expect(isPrivateIp('192.168.1.0')).toBe(true)
    expect(isPrivateIp('93.44.12.0')).toBe(false)
    expect(cityName({ p: 'IT', r: 'Veneto', c: 'Padova' })).toBe('Padova (Veneto)')
    expect(cityName({ p: 'DE', r: '', c: 'Monaco' })).toBe('Monaco, Germania')
    expect(cityName({ p: 'LAN', r: '', c: '' })).toBe('Rete locale')
  })

  it('una sessione HLS finisce quando il lettore smette di chiedere la playlist', () => {
    const h = new HlsSessions(30_000)
    const t0 = at('2026-12-06T10:00:00')
    h.hit('93.44.12.201', 'ua', t0)
    h.hit('93.44.12.201', 'ua', t0 + 6000)
    h.hit('93.44.12.201', 'ua', t0 + 600_000)
    expect(h.finished(t0 + 610_000)).toEqual([])
    const done = h.finished(t0 + 640_000)
    expect(done).toEqual([{ ip: '93.44.12.0', ua: 'ua', start: t0, seconds: 606, stream: 'hls' }])
  })

  it('registra gli ascolti con codice anonimo, nuovi e abituali, senza IP', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dett-'))
    const rec = new SessionRecorder(dir, (ip) => (ip === '93.44.12.0' ? { country: 'IT', region: 'Veneto', city: 'Padova' } : UNKNOWN))
    const a = rec.record({ ip: '93.44.12.201', ua: 'TuneIn/1', start: at('2026-12-05T10:00'), seconds: 600, stream: '8000' })!
    const b = rec.record({ ip: '93.44.12.77', ua: 'TuneIn/1', start: at('2026-12-06T10:00'), seconds: 1200, stream: '8000' })!
    expect(rec.record({ ip: '1.2.3.4', ua: 'x', start: at('2026-12-06T10:00'), seconds: 3, stream: 'mp3' })).toBeNull()
    expect(a.n).toBe(1)
    expect(b.n).toBe(0)
    expect(a.k).toBe(b.k)
    expect(JSON.stringify(a)).not.toContain('93.44')
    expect(rec.log.read(at('2026-12-06T00:00'), at('2026-12-07T00:00'))).toHaveLength(1)
    expect(rec.log.firstDay()).toBe('2026-12-05')
    // il codice cambia con un altro server (sale diverso)
    const other = new SessionRecorder(mkdtempSync(join(tmpdir(), 'dett-')), () => UNKNOWN)
    expect(other.visitors.key('93.44.12.0', 'TuneIn/1')).not.toBe(a.k)
  })

  it('unisce i riattacchi e calcola i dettagli del periodo', () => {
    const base = { p: 'IT', r: 'Veneto', c: 'Padova', a: 'TuneIn', v: 'Telefono', f: '8000' as const }
    const t = at('2026-12-06T10:00')
    const list: Session[] = [
      { ...base, s: t, d: 600, k: 'aaa', n: 1 },
      // riattacco dopo 30 secondi: stesso ascolto
      { ...base, s: t + 630_000, d: 600, k: 'aaa', n: 0 },
      { ...base, s: t, d: 4 * 3600, k: 'bbb', n: 0, p: 'DE', r: '', c: 'Berlin', a: 'Sito o app della radio', v: 'Computer', f: 'hls' as const }
    ]
    expect(mergeSessions(list)).toHaveLength(2)
    const d = details(list, '2026-12-01')
    expect(d).toMatchObject({ listeners: 2, newListeners: 1, returning: 1, sessions: 2 })
    expect(d.countries).toEqual([
      { name: 'Germania', n: 1 },
      { name: 'Italia', n: 1 }
    ])
    expect(d.durations.map((x) => x.n)).toEqual([0, 1, 0, 1])
    expect(d.avgMinutes).toBe(130.3)
    expect(d.streams.map((x) => x.name)).toContain('Indirizzo vecchio :8000 (TuneIn, radio internet)')
  })

  it('legge il registro di Caddy una riga sola volta, anche quando si rinnova', () => {
    const dir = mkdtempSync(join(tmpdir(), 'caddy-'))
    const state = join(dir, 'stato.json')
    const line = (ts: number, ua: string, status = 200): string =>
      `${JSON.stringify({ ts, duration: 120.5, status, request: { remote_ip: '93.44.12.0', client_ip: '93.44.12.0', method: 'GET', headers: { 'User-Agent': [ua] } } })}\n`
    writeFileSync(join(dir, 'https.log'), line(1796590671, 'A') + line(1796590672, 'B', 404))
    const tail = new CaddyTail(dir, state)
    const first = tail.read()
    expect(first).toHaveLength(2)
    expect(sessionFromCaddy(first[0].line, first[0].stream)).toEqual({ ip: '93.44.12.0', ua: 'A', start: (1796590671 - 120.5) * 1000, seconds: 120.5, stream: 'mp3' })
    expect(sessionFromCaddy(first[1].line, first[1].stream)).toBeNull()
    // riga a metà: si aspetta che sia finita
    appendFileSync(join(dir, 'https.log'), '{"ts":')
    expect(new CaddyTail(dir, state).read()).toEqual([])
    // Caddy rinnova il file: si legge il nuovo dall'inizio
    renameSync(join(dir, 'https.log'), join(dir, 'https-vecchio.log'))
    writeFileSync(join(dir, 'https.log'), line(1796590680, 'C'))
    writeFileSync(join(dir, 'porta8000.log'), line(1796590681, 'D'))
    const again = new CaddyTail(dir, state).read()
    expect(again.map((x) => [x.stream, JSON.parse(x.line).request.headers['User-Agent'][0]])).toEqual([
      ['mp3', 'C'],
      ['8000', 'D']
    ])
  })
})

describe('bot', () => {
  it('riconosce i bot e lascia le persone', async () => {
    const { isBot, botName, botsInListClients } = await import('./bot.ts')
    for (const ua of ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'Mozilla/5.0+(compatible; UptimeRobot/2.0; http://www.uptimerobot.com/)', 'curl/8.5.0', 'python-requests/2.31', 'Go-http-client/1.1', 'facebookexternalhit/1.1', 'RadioBrowser/1.0']) expect(isBot(ua), ua).toBe(true)
    for (const ua of ['TuneIn Radio/29.1 (Android 14)', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Safari/604.1', 'okhttp/4.12.0', 'AlexaMediaPlayer/2.1', 'HomeAssistant/2026.12 aiohttp/3.11 Python/3.13', 'VLC/3.0.21 LibVLC/3.0.21', '']) expect(isBot(ua), ua).toBe(false)
    expect(botName('Mozilla/5.0 (compatible; Googlebot/2.1)')).toBe('Googlebot')
    expect(botName('curl/8.5.0')).toBe('curl')
    const xml = '<icestats><source mount="/radio.mp3"><Listeners>3</Listeners><listener id="1"><IP>1.2.3.4</IP><UserAgent>TuneIn/1</UserAgent></listener><listener id="2"><IP>5.6.7.8</IP><UserAgent>UptimeRobot/2.0</UserAgent></listener><listener><IP>9.9.9.9</IP><UserAgent>curl/8</UserAgent></listener></source></icestats>'
    expect(botsInListClients(xml)).toEqual({ total: 3, bots: 2 })
    expect(botsInListClients('errore')).toBeNull()
  })

  it('i bot non entrano tra gli ascoltatori ma si contano', () => {
    const rec = new SessionRecorder(mkdtempSync(join(tmpdir(), 'dett-')), () => UNKNOWN)
    const t = at('2026-12-06T10:00')
    rec.record({ ip: '1.2.3.4', ua: 'UptimeRobot/2.0', start: t, seconds: 60, stream: 'mp3' })
    rec.record({ ip: '1.2.3.4', ua: 'TuneIn/1', start: t, seconds: 60, stream: 'mp3' })
    const d = details(rec.log.read(t - 1, t + 3600_000), null)
    expect(d).toMatchObject({ listeners: 1, newListeners: 1, bots: 1, botNames: [{ name: 'UptimeRobot', n: 1 }] })
    expect(d.apps).toEqual([{ name: 'TuneIn', n: 1 }])
  })
})

describe('HLS senza bot', () => {
  it('non conta i bot tra gli ascoltatori HLS', async () => {
    const { HlsListeners } = await import('./hls.ts')
    const h = new HlsListeners()
    h.hit('1.2.3.4', 'Mozilla/5.0 (iPhone)')
    h.hit('1.2.3.5', 'Googlebot/2.1')
    expect(h.count()).toBe(1)
  })
})

describe('chi ascolta cosa e puntate', () => {
  const ep = { episodeId: 'e1', programId: 'p1', title: 'Puntata del 1 dicembre', programTitle: 'Mattino', length: 3600 }

  it('ascolti delle puntate: in corso, poi registrati e contati per puntata e programma', () => {
    const t0 = at('2026-12-07T10:00')
    const es = new EpisodeSessions(600_000)
    es.hit('93.44.12.201', 'Mozilla/5.0 (iPhone)', ep, t0)
    es.hit('93.44.12.201', 'Mozilla/5.0 (iPhone)', ep, t0 + 60_000)
    es.hit('5.6.7.8', 'Mozilla/5.0 (Windows NT 10.0) Chrome/131', ep, t0 + 1000)
    expect(es.current(t0 + 120_000)).toHaveLength(2)
    expect(es.finished(t0 + 120_000)).toEqual([])
    const done = es.finished(t0 + 700_000)
    expect(done).toHaveLength(2)
    const rec = new SessionRecorder(mkdtempSync(join(tmpdir(), 'dett-')), () => UNKNOWN)
    for (const s of done) rec.record(s)
    const d = details(rec.log.read(t0 - 1, t0 + 3600_000), null)
    // le puntate non entrano negli ascoltatori della diretta
    expect(d.listeners).toBe(0)
    expect(d.episodeListeners).toBe(2)
    expect(d.episodes).toEqual([{ id: 'e1', title: 'Puntata del 1 dicembre', program: 'Mattino', listeners: 2, plays: 2, avgMinutes: null, avgPercent: null, avgText: '–' }])
    expect(d.episodePrograms).toEqual([{ id: 'p1', title: 'Mattino', listeners: 2, plays: 2, avgMinutes: null, avgPercent: null, avgText: '–' }])
  })

  it('ascolto medio: misurato dalla pagina, senza gli ascolti sconosciuti e senza misure gonfiate', () => {
    const t0 = at('2026-12-07T10:00')
    const min = 60_000
    const es = new EpisodeSessions(10 * min)
    // iPhone: l'audio lo chiede un lettore con un altro nome, poi il telefono passa dal Wi-Fi al 4G
    es.hit('93.44.12.201', 'AppleCoreMedia/1.0', ep, t0, 'aaaaaaaa1')
    es.hit('37.1.2.3', 'AppleCoreMedia/1.0', ep, t0 + 5 * min, 'aaaaaaaa1')
    expect(es.listened('aaaaaaaa1', 1200, t0 + 20 * min)).toBe(true)
    // pausa di un quarto d'ora: l'ascolto è ancora lo stesso
    expect(es.finished(t0 + 35 * min)).toEqual([])
    expect(es.listened('aaaaaaaa1', 1800, t0 + 45 * min)).toBe(true)
    // misura inventata: non passa il tempo trascorso (10 minuti)
    es.hit('5.6.7.8', 'Mozilla/5.0 Chrome/131', ep, t0, 'bbbbbbbb2')
    es.listened('bbbbbbbb2', 999_999, t0 + 10 * min)
    // altra app: tempo sconosciuto, non entra nella media
    es.hit('9.9.9.9', 'AltraApp/1.0', ep, t0)
    // codici sconosciuti, storti o misure non valide
    expect(es.listened('cccccccc3', 60, t0)).toBe(false)
    expect(es.listened('', 60, t0)).toBe(false)
    expect(es.listened('aaaaaaaa1', Number.NaN, t0)).toBe(false)
    const done = es.finished(t0 + 5 * 60 * min)
    expect(done.map((s) => s.heard)).toEqual([1800, 600, null])
    expect(es.listened('aaaaaaaa1', 1900, t0 + 301 * min)).toBe(false)
    const rec = new SessionRecorder(mkdtempSync(join(tmpdir(), 'dett-')), () => UNKNOWN)
    for (const s of done) rec.record(s)
    const d = details(rec.log.read(t0 - 1, t0 + 60 * min), null)
    expect(d.episodes).toEqual([{ id: 'e1', title: 'Puntata del 1 dicembre', program: 'Mattino', listeners: 3, plays: 3, avgMinutes: 20, avgPercent: 33, avgText: '20 min (33%)' }])
    expect(d.episodePrograms[0].avgText).toBe('20 min (33%)')
  })

  it('elenco di chi ascolta adesso e quanti per flusso, senza bot', () => {
    const now = at('2026-12-07T16:00')
    const hs = new HlsSessions()
    hs.hit('93.44.12.201', 'Mozilla/5.0 (iPhone)', now - 600_000, hlsQuality('aac_midfi.m3u8'))
    hs.hit('93.44.12.201', 'Mozilla/5.0 (iPhone)', now - 5000)
    const rows = liveRows({
      hls: hs.current(now),
      mp3: listClients('<icestats><source mount="/r.mp3"><listener id="1"><IP>172.18.0.5</IP><UserAgent>TuneIn/1</UserAgent><Connected>120</Connected></listener><listener id="2"><UserAgent>UptimeRobot/2.0</UserAgent><Connected>5</Connected></listener></source></icestats>'),
      episodes: [{ ip: '5.6.7.0', ua: 'Mozilla/5.0 (Windows NT 10.0) Chrome/131', start: now - 30_000, episode: ep }],
      locate: (ip) => (ip === '93.44.12.0' ? { country: 'IT', region: 'Veneto', city: 'Padova' } : UNKNOWN),
      now
    })
    expect(rows.map((r) => [r.what, r.place, r.stream])).toEqual([
      ['Puntata: Puntata del 1 dicembre', 'Sconosciuto', 'Puntata on demand'],
      ['Diretta', '', 'Indirizzo MP3'],
      ['Diretta', 'Padova (Veneto)', "Player del sito o dell'app (128 kbit/s)"]
    ])
    expect(liveByStream(rows, 4)).toEqual([
      { name: 'Icecast secondario', n: 4 },
      { name: 'Indirizzo MP3', n: 1 },
      { name: "Player del sito o dell'app (128 kbit/s)", n: 1 },
      { name: 'Puntata on demand', n: 1 }
    ])
  })
})
