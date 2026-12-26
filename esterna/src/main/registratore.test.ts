import { EventEmitter } from 'node:events'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { avviaDove, Registratore } from './registratore'

const EBML = Buffer.from([0x1a, 0x45, 0xdf, 0xa3])

/** ffmpeg finto: scrive il file con quello che riceve e finisce quando si chiude l'ingresso. */
function prepara() {
  const processi: { file: string; pezzi: Buffer[] }[] = []
  const spawn = (_cmd: string, args: string[]) => {
    const p = new EventEmitter() as EventEmitter & { stdin: unknown; stderr: null; kill(): void }
    const io = { file: args.at(-1)!, pezzi: [] as Buffer[] }
    processi.push(io)
    p.stdin = {
      on: () => {},
      write: (b: Buffer) => io.pezzi.push(b),
      end: () =>
        setTimeout(() => {
          writeFileSync(io.file, Buffer.alloc(5000))
          p.emit('exit', 0)
        }, 50)
    }
    p.stderr = null
    p.kill = () => p.emit('exit', null)
    return p
  }
  const r = new Registratore({ ffmpeg: 'ffmpeg', spawn: spawn as never, pezzi: () => {} })
  return { r, processi, dir: mkdtempSync(join(tmpdir(), 'reg-')) }
}

describe('registratore di Radio Esterna', () => {
  it('gli ultimi pezzi, che arrivano dopo lo stop, finiscono nel file', async () => {
    const { r, processi, dir } = prepara()
    r.avvia(dir, 'Prova')
    r.pezzo(EBML)
    const fine = r.ferma()
    r.pezzo(Buffer.from('ultima frase'))
    expect(await fine).not.toBeNull()
    expect(processi[0].pezzi.map(String)).toContain('ultima frase')
  })

  it('FUORI ONDA e subito IN ONDA: la prima si chiude senza aspettare la seconda, e i pezzi non si mescolano', async () => {
    const { r, processi, dir } = prepara()
    r.avvia(dir, 'Prima')
    r.pezzo(EBML)
    const fine = r.ferma()
    r.avvia(dir, 'Seconda')
    r.pezzo(Buffer.from('coda della prima'))
    r.pezzo(EBML)
    r.pezzo(Buffer.from('seconda'))
    const f = await fine
    expect(f?.file).toContain('Prima')
    expect(r.attivo()).toBe(true)
    expect(processi[0].pezzi.map(String)).toContain('coda della prima')
    expect(processi[1].pezzi.map(String)).toEqual([String(EBML), 'seconda'])
    expect((await r.ferma())?.file).toContain('Seconda')
  })

  it('cartella che non si può usare (chiavetta tolta): si registra in quella dopo, senza errori', () => {
    const { r, dir } = prepara()
    const errore = vi.spyOn(console, 'error').mockImplementation(() => {})
    const occupata = join(dir, 'file')
    writeFileSync(occupata, '')
    expect(avviaDove(r, [join(occupata, 'sotto'), dir], 'Prova')).toContain('Prova')
    expect(r.attivo()).toBe(true)
    expect(avviaDove(prepara().r, [join(occupata, 'sotto')], 'Prova')).toBeNull()
    errore.mockRestore()
  })
})
