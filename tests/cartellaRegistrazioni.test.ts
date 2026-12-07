import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import { cartellaInUso, provaCartella } from '../src/core/cartellaRegistrazioni'
import { StudioRecorder, type Proc, type Spawn } from '../src/core/registratore'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) {
    try {
      chmodSync(d, 0o755)
    } catch {
      // già sistemata
    }
    rmSync(d, { recursive: true, force: true })
  }
})
function dir(): string {
  const d = mkdtempSync(join(tmpdir(), 'cartella-reg-'))
  dirs.push(d)
  return d
}

describe('cartella delle registrazioni', () => {
  it('di base resta quella del programma (come prima)', () => {
    const base = dir()
    expect(cartellaInUso('', base)).toEqual({ dir: base, ripiego: false, motivo: null })
    expect(cartellaInUso('   ', base).dir).toBe(base)
  })

  it('usa la cartella scelta, creandola se serve, senza lasciare file di prova', () => {
    const base = dir()
    const scelta = join(dir(), 'Registrazioni radio')
    expect(cartellaInUso(scelta, base)).toEqual({ dir: scelta, ripiego: false, motivo: null })
    expect(existsSync(scelta)).toBe(true)
    expect(readdirSync(scelta)).toEqual([])
  })

  it('cartella che non si raggiunge (disco staccato): si registra in quella di base e si dice perché', () => {
    const base = dir()
    const file = join(dir(), 'non-una-cartella')
    writeFileSync(file, 'x')
    const c = cartellaInUso(join(file, 'dentro'), base)
    expect(c.dir).toBe(base)
    expect(c.ripiego).toBe(true)
    expect(c.motivo).toMatch(/non si raggiunge/)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('cartella dove non si può scrivere: motivo in parole semplici', () => {
    const d = dir()
    chmodSync(d, 0o555)
    expect(provaCartella(d)).toMatch(/non lascia scrivere/)
  })
})

describe('il registratore legge la cartella a ogni registrazione', () => {
  /** ffmpeg finto: finisce appena gli si chiude l'ingresso. */
  function finto(): Spawn {
    return () => {
      const ev = new EventEmitter()
      const stdin = new PassThrough()
      stdin.on('finish', () => setImmediate(() => ev.emit('exit', 0)))
      const p: Proc = { stdin, stdout: null, stderr: null, on: (e, cb) => void ev.on(e, cb), kill: () => ev.emit('exit', null) }
      return p
    }
  }
  it('cambio di cartella: la registrazione dopo va nella nuova, con l\'avviso se c\'è', async () => {
    const a = dir()
    const b = dir()
    let attuale: { dir: string; avviso: string | null } = { dir: a, avviso: null }
    const rec = new StudioRecorder({ dir: () => attuale, ffmpeg: 'ffmpeg', spawn: finto(), log: () => {} })
    const s1 = rec.start('Uno')
    expect(s1.file?.startsWith(a)).toBe(true)
    expect(s1.problem).toBeNull()
    await rec.stop()
    attuale = { dir: b, avviso: 'Registro nella cartella di base: disco staccato' }
    const s2 = rec.start('Due')
    expect(s2.file?.startsWith(b)).toBe(true)
    expect(s2.problem).toMatch(/cartella di base/)
    await rec.stop()
  })
})
