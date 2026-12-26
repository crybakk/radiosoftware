// Pannello (pannello.js, programmi.js): clic persi, doppi clic, messaggi sbagliati e correzioni che sparivano.
// Si caricano gli script del browser con un DOM finto, senza browser (come pannello-revisione.test.ts).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const PANNELLO = join(dirname(fileURLToPath(import.meta.url)), '..', 'pannello')
type Ascoltatore = (e: Record<string, unknown>) => unknown

class El {
  [k: string]: unknown
  figli: El[] = []
  ascoltatori = new Map<string, Ascoltatore[]>()
  dataset: Record<string, string> = {}
  style: Record<string, string> = {}
  hidden = false
  value = ''
  paused = true
  currentTime = 0
  className = ''
  testo = ''
  classList = { toggle: () => false, add: () => {}, remove: () => {}, contains: () => false }
  constructor(public tag = 'div') {}
  get tagName(): string {
    return this.tag.toUpperCase()
  }
  get textContent(): string {
    return this.testo + this.figli.map((f) => f.textContent).join('')
  }
  set textContent(t: string) {
    this.testo = t
    this.figli = []
  }
  get firstChild(): El {
    return this.figli[0]
  }
  get parentElement(): El {
    return new El()
  }
  get childNodes(): El[] {
    return this.figli
  }
  get selectedOptions(): El[] {
    return this.figli.filter((f) => f.value === this.value)
  }
  append(...n: (El | string)[]): void {
    for (const x of n) this.figli.push(typeof x === 'string' ? Object.assign(new El('#testo'), { testo: x }) : x)
  }
  prepend(...n: El[]): void {
    this.figli.unshift(...n)
  }
  replaceChildren(...n: (El | string)[]): void {
    this.figli = []
    this.testo = ''
    this.append(...n)
  }
  tutti(): El[] {
    return this.figli.flatMap((f) => [f, ...f.tutti()])
  }
  querySelectorAll(s: string): El[] {
    return s === 'audio' ? this.tutti().filter((x) => x.tag === 'audio') : []
  }
  querySelector(s: string): El | null {
    if (s.startsWith('.replay-chooser')) return this.tutti().find((x) => x.className.includes('replay-chooser') && !x.hidden) ?? null
    return s === '.hint' ? null : new El()
  }
  contains(x: unknown): boolean {
    return this.tutti().includes(x as El)
  }
  addEventListener(ev: string, cb: Ascoltatore): void {
    this.ascoltatori.set(ev, [...(this.ascoltatori.get(ev) ?? []), cb])
  }
  emetti(ev: string, dati: Record<string, unknown> = {}): void {
    for (const cb of this.ascoltatori.get(ev) ?? []) cb({ preventDefault: () => {}, target: this, detail: 1, ...dati })
  }
  setAttribute(): void {}
  getAttribute(): null {
    return null
  }
  removeAttribute(): void {}
  requestSubmit(): void {}
  focus(): void {}
  load(): void {}
  pause(): void {
    this.paused = true
  }
}

class Ws {
  static ultimo: Ws
  readyState = 1
  inviati: { id: string; cmd?: Record<string, unknown> }[] = []
  onmessage: (e: { data: string }) => void = () => {}
  constructor() {
    Ws.ultimo = this
  }
  send(s: string): void {
    this.inviati.push(JSON.parse(s) as { id: string })
  }
  close(): void {}
  ricevi(m: unknown): void {
    this.onmessage({ data: JSON.stringify(m) })
  }
  comandi(tipo: string): { id: string }[] {
    return this.inviati.filter((x) => x.cmd?.type === tipo)
  }
}

const brano = (n: number) => ({ uid: `u${n}`, id: n, title: `Brano ${n}`, artist: 'X', kind: 'music', duration: 200, eta: '2026-12-26T20:00:00.000Z' })
const stato = (extra = {}) => ({ mode: 'auto', onAir: null, queue: [brano(1), brano(2)], carts: [{ n: 1, name: 'Sigla', playing: false }], lastError: null, ...extra })

async function apri() {
  const els = new Map<string, El>()
  const $ = (id: string): El => {
    if (!els.has(id)) els.set(id, new El())
    return els.get(id)!
  }
  const avanti = Object.assign(new El('button'), { dataset: { cmd: 'next' } })
  const doc = {
    getElementById: $,
    createElement: (t: string) => new El(t),
    createTextNode: (t: string) => Object.assign(new El('#testo'), { testo: t }),
    querySelector: () => Object.assign(new El(), { value: 'logo' }),
    querySelectorAll: (s: string) => (s === '[data-cmd]' ? [avanti] : []),
    activeElement: null as El | null
  }
  const utente = { user: { name: 'prova', role: 'amministratore' } }
  const fetchFinto = vi.fn(async (u: string) => ({ ok: u === '/api/io', status: 200, json: async () => (u === '/api/io' ? utente : {}) }))
  const leggi = (f: string): string => readFileSync(join(PANNELLO, f), 'utf8').replace("'use strict'", '')
  const codice = `${leggi('microfoni.js')}\n${leggi('pannello.js')}\n${leggi('programmi.js')}\nreturn { drawProgs, progBusy, unaAllaVolta: typeof unaAllaVolta === 'undefined' ? null : unaAllaVolta }`
  const store = new Map<string, string>()
  const api = new Function('document', 'navigator', 'window', 'location', 'localStorage', 'fetch', 'WebSocket', 'module', codice)(
    doc,
    {},
    { isSecureContext: false },
    { protocol: 'http:', host: 'x', origin: 'http://x' },
    { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
    fetchFinto,
    Ws,
    undefined
  ) as { drawProgs: (s: unknown) => void; progBusy: () => boolean; unaAllaVolta: (fn: () => Promise<void>) => () => Promise<void> }
  await vi.advanceTimersByTimeAsync(10)
  const ws = Ws.ultimo
  ws.ricevi({ t: 'hello', studio: true, ...utente, state: stato() })
  return { $, ws, avanti, doc, api }
}

const pulsante = (e: El, testo: string): El => e.tutti().find((x) => x.tag === 'button' && x.textContent === testo)!

describe('pannello: pulsanti premuti mentre arriva lo stato della regia', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('uno stato uguale non rifà i pulsanti: il clic a metà non va perso', async () => {
    const { $, ws } = await apri()
    const jingle = $('carts').figli[0]
    const riga = $('queue').figli[0]
    ws.ricevi({ t: 'state', state: stato() })
    expect($('carts').figli[0]).toBe(jingle)
    expect($('queue').figli[0]).toBe(riga)
    // quando cambia davvero si vede
    ws.ricevi({ t: 'state', state: stato({ queue: [brano(2)], carts: [{ n: 1, name: 'Sigla', playing: true }] }) })
    expect($('carts').figli[0].className).toMatch(/playing/)
    expect($('queue').textContent).toMatch(/Brano 2/)
    expect($('queue').textContent).not.toMatch(/Brano 1/)
  })

  it('ospiti: i pulsanti restano gli stessi finché non cambia qualcosa', async () => {
    const { $, ws } = await apri()
    const ospite = { id: 'g1', name: 'Anna', state: 'dentro', onAir: false, connected: true, since: '2026-12-26T20:00:00Z', volume: 1 }
    ws.ricevi({ t: 'ospiti', guests: [ospite] })
    const tasto = pulsante($('guests-list'), 'Metti in onda')
    ws.ricevi({ t: 'state', state: stato() })
    expect(pulsante($('guests-list'), 'Metti in onda')).toBe(tasto)
    ws.ricevi({ t: 'ospiti', guests: [{ ...ospite, onAir: true }] })
    expect(pulsante($('guests-list'), '● IN ONDA')).toBeTruthy()
    expect($('guests-list').textContent.match(/Anna/g)).toHaveLength(1)
  })

  it('AVANTI con un doppio clic salta un brano solo', async () => {
    const { ws, avanti } = await apri()
    avanti.emetti('click', { detail: 1 })
    avanti.emetti('click', { detail: 2 })
    expect(ws.comandi('next')).toHaveLength(1)
  })

  it('"aggiunto in coda" si legge solo se la regia l\'ha fatto davvero', async () => {
    const { $, ws } = await apri()
    $('search-form').emetti('submit')
    ws.ricevi({ t: 'reply', id: ws.comandi('search')[0].id, ok: true, data: [brano(9)] })
    await vi.advanceTimersByTimeAsync(1)
    pulsante($('results'), '+').emetti('click')
    ws.ricevi({ t: 'reply', id: ws.comandi('enqueue')[0].id, ok: false, error: 'la regia non ha risposto' })
    await vi.advanceTimersByTimeAsync(1)
    expect($('notice').textContent).toBe('la regia non ha risposto')
    pulsante($('results'), '+').emetti('click')
    ws.ricevi({ t: 'reply', id: ws.comandi('enqueue')[1].id, ok: true })
    await vi.advanceTimersByTimeAsync(1)
    expect($('notice').textContent).toMatch(/aggiunto in coda/)
  })

  it('un errore della regia si dice una volta, senza coprire gli altri messaggi', async () => {
    const { $, ws } = await apri()
    ws.ricevi({ t: 'state', state: stato({ lastError: 'file rovinato' }) })
    expect($('notice').textContent).toBe('file rovinato')
    $('notice').textContent = 'Link copiato'
    ws.ricevi({ t: 'state', state: stato({ lastError: 'file rovinato' }) })
    expect($('notice').textContent).toBe('Link copiato')
  })

  it('Salva premuto due volte: parte una richiesta sola, poi si può salvare di nuovo', async () => {
    const { api } = await apri()
    let fine!: () => void
    const fn = vi.fn(() => new Promise<void>((ok) => (fine = ok)))
    const salva = api.unaAllaVolta(fn)
    const primo = salva()
    void salva()
    expect(fn).toHaveBeenCalledTimes(1)
    fine()
    await primo
    void salva()
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('puntate da rivedere: titolo e taglio non salvati restano quando l\'elenco si aggiorna da solo', async () => {
    const { $, api } = await apri()
    const s = {
      canEdit: true,
      canAdmin: true,
      programs: [{ id: 'p', title: 'Programma', slots: [], published: true }],
      recording: [],
      settings: { station: 'radio', marginMinutes: 5 },
      episodes: [{ id: 'e1', programId: 'p', status: 'bozza', title: 'Vecchio', description: '', length: 3600, recordedFrom: 0 }]
    }
    Object.assign($('prog-settings-form'), { station: new El(), marginMinutes: new El() })
    Object.assign($('up-form'), { programma: new El('select'), data: new El() })
    Object.assign($('az-form'), { indirizzo: new El() })
    api.drawProgs(s)
    const campo = (nome: string): El => $('drafts').tutti().find((x) => x.name === nome)!
    const form = $('drafts').tutti().find((x) => x.tag === 'form')!
    campo('title').value = 'Intervista al sindaco'
    form.emetti('input')
    $('drafts').tutti().find((x) => x.tag === 'audio')!.currentTime = 65
    pulsante($('drafts'), 'Inizio qui').emetti('click')
    api.drawProgs(s)
    expect(campo('title').value).toBe('Intervista al sindaco')
    expect(campo('inizio').value).toBe('0:01:05')
  })
})
