import { EventEmitter } from 'node:events'
import { mkdtempSync, writeFileSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scriviPezzo } from './ascoltoLento.ts'
import { nomeLibero } from './nomeLibero.ts'
import { StereoTool } from './stereotool.ts'

describe('ascolto dal server su una linea lenta', () => {
  const risposta = (): ServerResponse => Object.assign(new EventEmitter(), { destroyed: false, write: () => false }) as unknown as ServerResponse

  it('se il collegamento cade mentre si aspetta, il posto si libera', async () => {
    const res = risposta()
    const p = scriviPezzo(res, new Uint8Array(1))
    res.emit('close')
    await p
    expect(res.listenerCount('drain') + res.listenerCount('close')).toBe(0)
  })

  it('altrimenti aspetta che chi ascolta sia pronto', async () => {
    const res = risposta()
    let fatto = false
    const p = scriviPezzo(res, new Uint8Array(1)).then(() => (fatto = true))
    await new Promise((ok) => setTimeout(ok, 5))
    expect(fatto).toBe(false)
    res.emit('drain')
    await p
  })
})

describe('caricamenti con lo stesso nome', () => {
  it('un brano diverso non cancella quello di prima; lo stesso file sì', async () => {
    const f = join(mkdtempSync(join(tmpdir(), 'nome-')), 'Traccia 1.mp3')
    expect(await nomeLibero(f, 10)).toBe(f)
    writeFileSync(f, Buffer.alloc(10))
    expect(await nomeLibero(f, 10)).toBe(f)
    const due = await nomeLibero(f, 20)
    expect(due).toMatch(/Traccia 1 \(2\)\.mp3$/)
    writeFileSync(due, Buffer.alloc(20))
    expect(await nomeLibero(f, 30)).toMatch(/Traccia 1 \(3\)\.mp3$/)
  })
})

describe('preset di Stereo Tool con un nome molto lungo', () => {
  it('compare nell\'elenco e si può usare', async () => {
    const st = new StereoTool(mkdtempSync(join(tmpdir(), 'st-')))
    await st.salvaPreset(`${'Golden Punch '.repeat(10)}.sts`, Buffer.from('[Stereo Tool]'))
    const [p] = st.stato().salvati
    expect(p.attivo).toBe(true)
    expect(p.nome.length).toBeLessThanOrEqual(100)
    await st.usaPreset(p.nome)
  })
})
