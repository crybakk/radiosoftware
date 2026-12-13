// Revisione del player pubblico (player.js): si carica lo script del browser con un DOM finto, senza browser.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const PANNELLO = join(dirname(fileURLToPath(import.meta.url)), '..', 'pannello')

type Ascoltatore = (e?: unknown) => void

class FintoEl {
  textContent = ''
  hidden = false
  value = '1'
  volume = 1
  paused = true
  src = ''
  attributi = new Map<string, string>()
  classi = new Set<string>()
  ascoltatori = new Map<string, Ascoltatore[]>()
  play = vi.fn(async () => {
    this.paused = false
  })
  classList = {
    toggle: (c: string, on?: boolean) => {
      const si = on ?? !this.classi.has(c)
      if (si) this.classi.add(c)
      else this.classi.delete(c)
      return si
    },
    contains: (c: string) => this.classi.has(c)
  }
  setAttribute(k: string, v: string): void {
    this.attributi.set(k, v)
  }
  getAttribute(k: string): string | null {
    return this.attributi.get(k) ?? null
  }
  removeAttribute(k: string): void {
    if (k === 'src') this.src = ''
    this.attributi.delete(k)
  }
  addEventListener(ev: string, cb: Ascoltatore): void {
    this.ascoltatori.set(ev, [...(this.ascoltatori.get(ev) ?? []), cb])
  }
  emetti(ev: string): void {
    for (const cb of this.ascoltatori.get(ev) ?? []) cb({})
  }
  pause(): void {
    this.paused = true
  }
  load(): void {}
  canPlayType(): string {
    return ''
  }
  append(): void {}
}

function caricaPlayer(station: Record<string, unknown>) {
  const els = new Map<string, FintoEl>()
  const el = (id: string): FintoEl => {
    if (!els.has(id)) els.set(id, new FintoEl())
    return els.get(id)!
  }
  const finestra = new FintoEl()
  const nav = { onLine: true }
  const doc = { getElementById: el, addEventListener: () => {}, visibilityState: 'visible', head: new FintoEl(), createElement: () => new FintoEl() }
  const fetchFinto = vi.fn(async (url: string) => ({
    ok: true,
    json: async () => (String(url).startsWith('/api/nowplaying') ? [{ station: { name: 'Radio', ...station }, now_playing: { song: { title: 'Brano' } }, live: {}, is_online: true }] : {})
  }))
  const store = new Map<string, string>()
  const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) }
  const codice = readFileSync(join(PANNELLO, 'player.js'), 'utf8')
  new Function('document', 'navigator', 'window', 'localStorage', 'fetch', 'MediaMetadata', codice)(doc, nav, finestra, localStorage, fetchFinto, undefined)
  return { el, finestra, nav }
}

const aspetta = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms)
}

describe('player pubblico: la rete cade mentre si ascolta', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  async function inAscoltoMp3() {
    const p = caricaPlayer({ listen_url: 'https://radio.example/radio.mp3', hls_enabled: false })
    await aspetta(10) // prima lettura di /api/nowplaying
    const audio = p.el('audio')
    p.el('play').emetti('click')
    await aspetta(10)
    expect(audio.src).toMatch(/^https:\/\/radio\.example\/radio\.mp3\?t=/)
    audio.emetti('playing')
    expect(p.el('play').textContent).toBe('■')
    return { ...p, audio }
  }

  it('MP3: dopo un errore della rete riparte da solo', async () => {
    const { audio, el } = await inAscoltoMp3()
    const primo = audio.src
    const giri = audio.play.mock.calls.length
    audio.src = '' // il browser ha perso il flusso
    audio.emetti('error')
    expect(el('play').classList.contains('loading')).toBe(true)
    expect(el('msg').textContent).toMatch(/riprovo da solo/)
    await aspetta(2_100)
    expect(audio.play.mock.calls.length).toBe(giri + 1)
    expect(audio.src).toMatch(/radio\.mp3\?t=/)
    expect(audio.src).not.toBe(primo)
    audio.emetti('playing')
    expect(el('play').textContent).toBe('■')
  })

  it('MP3: il server chiude il flusso ("ended"): riparte da solo', async () => {
    const { audio } = await inAscoltoMp3()
    const giri = audio.play.mock.calls.length
    audio.emetti('ended')
    await aspetta(2_100)
    expect(audio.play.mock.calls.length).toBe(giri + 1)
  })

  it('fermo in "sto caricando" per più di 20 secondi: si ricomincia', async () => {
    const { audio, el } = await inAscoltoMp3()
    const giri = audio.play.mock.calls.length
    audio.emetti('waiting')
    expect(el('play').classList.contains('loading')).toBe(true)
    await aspetta(19_000)
    expect(audio.play.mock.calls.length).toBe(giri)
    await aspetta(1_000 + 2_100)
    expect(audio.play.mock.calls.length).toBe(giri + 1)
  })

  it('un breve rallentamento che riprende da solo non fa ripartire niente', async () => {
    const { audio } = await inAscoltoMp3()
    const giri = audio.play.mock.calls.length
    audio.emetti('waiting')
    await aspetta(5_000)
    audio.emetti('playing')
    await aspetta(60_000)
    expect(audio.play.mock.calls.length).toBe(giri)
  })

  it('premere ■ mentre aspetta di riprovare ferma tutto', async () => {
    const { audio, el } = await inAscoltoMp3()
    const giri = audio.play.mock.calls.length
    audio.emetti('ended')
    el('play').emetti('click')
    expect(el('play').textContent).toBe('▶')
    await aspetta(120_000)
    expect(audio.play.mock.calls.length).toBe(giri)
  })

  it('senza rete continua a riprovare, poi si arrende e lo dice', async () => {
    const { audio, el } = await inAscoltoMp3()
    audio.play.mockImplementation(async () => {
      throw Object.assign(new Error('rete'), { name: 'NotSupportedError' })
    })
    audio.emetti('error')
    await aspetta(5 * 60_000)
    expect(el('play').classList.contains('loading')).toBe(true)
    expect(el('msg').textContent).toMatch(/riprovo da solo/)
    await aspetta(10 * 60_000)
    expect(el('play').textContent).toBe('▶')
    expect(el('msg').textContent).toMatch(/premi ▶/)
  })

  it('la rete torna durante l\'attesa: riprova subito', async () => {
    const { audio, finestra } = await inAscoltoMp3()
    const giri = audio.play.mock.calls.length
    audio.emetti('ended')
    await aspetta(100)
    finestra.emetti('online')
    await aspetta(10)
    expect(audio.play.mock.calls.length).toBe(giri + 1)
  })

  it('il pulsante ▶ dopo una pausa voluta non riparte da solo', async () => {
    const { audio, el } = await inAscoltoMp3()
    el('play').emetti('click') // ■
    const giri = audio.play.mock.calls.length
    audio.emetti('error')
    audio.emetti('ended')
    await aspetta(60_000)
    expect(audio.play.mock.calls.length).toBe(giri)
    expect(el('play').textContent).toBe('▶')
  })
})
