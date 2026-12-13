import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StudioRecorder, type Proc, type Spawn } from '../src/core/registratore'
import { sentinella } from '../src/main/registro'
import { tieniSveglia } from '../src/renderer/src/schedaSveglia'

const dirs: string[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
function dir(): string {
  const d = mkdtempSync(join(tmpdir(), 'blocchi-reg-'))
  dirs.push(d)
  return d
}

/** ffmpeg finto: quello che arriva in ingresso esce uguale (basta per contare i byte). */
function fintoFfmpeg(): { spawn: Spawn; avvii: () => number; uccidi: () => void } {
  let n = 0
  let ultimo: EventEmitter | null = null
  const spawn: Spawn = () => {
    n++
    const ev = new EventEmitter()
    ultimo = ev
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    stdin.pipe(stdout)
    // ingresso chiuso (fine registrazione): ffmpeg finisce pulito
    stdin.on('finish', () => setImmediate(() => ev.emit('exit', 0)))
    return { stdin, stdout, stderr: null, on: (e, cb) => void ev.on(e, cb), kill: () => ev.emit('exit', null) } as Proc
  }
  return { spawn, avvii: () => n, uccidi: () => ultimo?.emit('exit', null) }
}

describe('registrazioni senza fermare la regia', () => {
  it('la grandezza della registrazione si conta in memoria, senza chiederla al disco a ogni controllo', async () => {
    const f = fintoFfmpeg()
    const righe: string[] = []
    const rec = new StudioRecorder({ dir: dir(), ffmpeg: 'ffmpeg', spawn: f.spawn, log: (r) => righe.push(r) })
    rec.start('Mattina', 'p1')
    rec.write(new Uint8Array(10_000))
    rec.write(new Uint8Array(5_000))
    await new Promise((ok) => setTimeout(ok, 20))
    expect(rec.status().bytes).toBe(15_000)
    const done = await rec.stop()
    expect(done?.bytes).toBe(15_000)
    expect(righe.some((r) => r.includes('registrazione avviata: Mattina'))).toBe(true)
    expect(righe.some((r) => r.includes('registrazione finita: Mattina'))).toBe(true)
  })

  it('ffmpeg che si chiude appena aperto non viene riaperto all\'infinito senza pause', async () => {
    vi.useFakeTimers()
    let t = 0
    const f = fintoFfmpeg()
    const righe: string[] = []
    const rec = new StudioRecorder({ dir: dir(), ffmpeg: 'ffmpeg', spawn: f.spawn, now: () => t, log: (r) => righe.push(r) })
    rec.start('Sera')
    expect(f.avvii()).toBe(1)
    // si chiude subito (non parte): si aspetta 2 secondi prima di riprovare
    f.uccidi()
    await vi.advanceTimersByTimeAsync(100)
    expect(f.avvii()).toBe(1)
    t += 2000
    await vi.advanceTimersByTimeAsync(2000)
    expect(f.avvii()).toBe(2)
    expect(rec.status().problem).toMatch(/ffmpeg non parte/)
    expect(righe.some((r) => r.includes('si chiude appena aperto'))).toBe(true)
    // fermato apposta dopo un po' (scheda audio cambiata): riparte subito
    t += 60_000
    rec.setSampleRate(44100)
    await vi.advanceTimersByTimeAsync(0)
    expect(f.avvii()).toBe(3)
    vi.useRealTimers()
    await rec.stop()
  })
})

describe('sentinella del processo principale', () => {
  it('scrive nel registro quando la regia resta ferma più di 5 secondi, con il contesto', () => {
    vi.useFakeTimers()
    let t = 0
    const righe: string[] = []
    const stop = sentinella((r) => righe.push(r), () => 'durante una registrazione', 5000, () => t)
    t += 1000
    vi.advanceTimersByTime(1000)
    expect(righe).toEqual([])
    // il controllo successivo arriva con 12 secondi di ritardo
    t += 13_000
    vi.advanceTimersByTime(1000)
    expect(righe).toHaveLength(1)
    expect(righe[0]).toMatch(/ferma per 12 secondi \(durante una registrazione\)/)
    stop()
  })
})

describe('scheda audio sospesa', () => {
  function fintoContesto(risveglioAlTentativo: number) {
    const ev = new EventTarget()
    let tentativi = 0
    const ctx = {
      state: 'running',
      resume: () => {
        tentativi++
        // i primi tentativi non finiscono mai (come il 12/12 per più di 4 minuti)
        if (tentativi < risveglioAlTentativo) return new Promise<void>(() => {})
        ctx.state = 'running'
        ev.dispatchEvent(new Event('statechange'))
        return Promise.resolve()
      },
      addEventListener: (e: 'statechange', cb: () => void) => ev.addEventListener(e, cb),
      removeEventListener: (e: 'statechange', cb: () => void) => ev.removeEventListener(e, cb),
      sospendi: () => {
        ctx.state = 'suspended'
        ev.dispatchEvent(new Event('statechange'))
      },
      tentativi: () => tentativi
    }
    return ctx
  }

  it('se il primo risveglio non risponde, riprova ogni 3 secondi finché la scheda torna', () => {
    vi.useFakeTimers()
    let t = 0
    const ctx = fintoContesto(4)
    const righe: string[] = []
    const stop = tieniSveglia(ctx, (r) => righe.push(r), 3000, 15_000, () => t)
    ctx.sospendi()
    expect(ctx.tentativi()).toBe(1)
    for (let i = 0; i < 3; i++) {
      t += 3000
      vi.advanceTimersByTime(3000)
    }
    expect(ctx.tentativi()).toBe(4)
    expect(ctx.state).toBe('running')
    expect(righe[0]).toBe('scheda audio: stato "suspended"')
    expect(righe.at(-1)).toBe('scheda audio di nuovo attiva dopo 9 secondi')
    // tornata: niente più tentativi
    t += 30_000
    vi.advanceTimersByTime(30_000)
    expect(ctx.tentativi()).toBe(4)
    stop()
  })

  it('se non torna, lo scrive nel registro una volta sola', () => {
    vi.useFakeTimers()
    let t = 0
    const ctx = fintoContesto(1000)
    const righe: string[] = []
    const stop = tieniSveglia(ctx, (r) => righe.push(r), 3000, 15_000, () => t)
    ctx.sospendi()
    for (let i = 0; i < 20; i++) {
      t += 3000
      vi.advanceTimersByTime(3000)
    }
    expect(righe.filter((r) => r.includes('non si risveglia'))).toHaveLength(1)
    expect(ctx.tentativi()).toBe(21)
    stop()
  })
})
