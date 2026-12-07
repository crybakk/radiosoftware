import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ElaboraPuntate } from './elaboraPuntate.ts'
import { Programs } from './programmi.ts'

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'elabora-'))
  const p = new Programs(dir)
  const prog = p.saveProgram({ title: 'Holis', slots: [] })
  const add = (id: string, length = 600) => {
    writeFileSync(p.episodeFile(id), 'ORIGINALE')
    return p.addReadyEpisode({ id, programId: prog.id, title: id, publishAt: 1_700_000_000, length })
  }
  return { dir, p, add }
}

describe('puntate arrivate da fuori in Stereo Tool', () => {
  it('le nuove puntate pronte vanno in coda e dopo l\'elaborazione il file è sostituito (originale tenuto)', async () => {
    const { p, add } = setup()
    add('e1')
    add('e2')
    expect(p.toProcess().map((e) => e.id)).toEqual(['e1', 'e2'])
    const calls: number[][] = []
    const el = new ElaboraPuntate({
      programs: p,
      mancante: () => null,
      elabora: async (input, output, from, to) => {
        calls.push([from, to])
        writeFileSync(output, `ELABORATO ${readFileSync(input, 'utf8')}`)
      },
      seconds: async () => 598
    })
    expect(await el.giro()).toBe(2)
    expect(calls).toEqual([[0, 605], [0, 605]])
    expect(readFileSync(p.episodeFile('e1'), 'utf8')).toBe('ELABORATO ORIGINALE')
    expect(readFileSync(p.originalFile('e1'), 'utf8')).toBe('ORIGINALE')
    expect(p.episode('e1')).toMatchObject({ daElaborare: false, length: 598, status: 'pubblicata' })
    expect(p.toProcess()).toEqual([])
    expect(el.stato()).toBeNull()
    // eliminando la puntata si toglie anche l'originale
    p.removeEpisode('e1')
    expect(existsSync(p.originalFile('e1'))).toBe(false)
  })

  it('senza Stereo Tool aspetta, e le puntate restano ascoltabili com\'erano', async () => {
    const { p, add } = setup()
    add('e1')
    const el = new ElaboraPuntate({ programs: p, mancante: () => 'manca la libreria di Stereo Tool sul server', elabora: async () => { throw new Error('non deve partire') } })
    expect(await el.giro()).toBe(0)
    expect(p.toProcess().length).toBe(1)
    expect(readFileSync(p.episodeFile('e1'), 'utf8')).toBe('ORIGINALE')
    expect(el.stato()).toContain('aspetta Stereo Tool')
  })

  it('dopo 3 errori lascia la puntata com\'è e avvisa una volta', async () => {
    const { p, add } = setup()
    add('e1')
    const avvisi: string[] = []
    const el = new ElaboraPuntate({ programs: p, mancante: () => null, elabora: async () => { throw new Error('preset rotto') }, avvisa: (t) => avvisi.push(t) })
    for (let i = 0; i < 3; i++) await el.giro()
    expect(p.episode('e1')).toMatchObject({ daElaborare: false, errori: 3 })
    expect(readFileSync(p.episodeFile('e1'), 'utf8')).toBe('ORIGINALE')
    expect(avvisi.length).toBe(1)
    expect(await el.giro()).toBe(0)
  })

  it('scarta un file elaborato troppo corto', async () => {
    const { p, add } = setup()
    add('e1')
    const el = new ElaboraPuntate({ programs: p, mancante: () => null, elabora: async (_i, o) => writeFileSync(o, 'X'), seconds: async () => 100 })
    expect(await el.giro()).toBe(0)
    expect(readFileSync(p.episodeFile('e1'), 'utf8')).toBe('ORIGINALE')
    expect(p.episode('e1')).toMatchObject({ daElaborare: true, errori: 1 })
  })

  it('le puntate importate prima di questa versione si mettono in coda una volta sola', () => {
    const { dir, p, add } = setup()
    add('vecchia')
    // com'erano salvate prima: senza il campo
    const f = join(dir, 'programmi.json')
    const data = JSON.parse(readFileSync(f, 'utf8'))
    delete data.episodes[0].daElaborare
    // una registrazione del ponte già pubblicata non va toccata
    data.episodes.push({ ...data.episodes[0], id: 'ponte', recordedFrom: 1_699_990_000_000 })
    writeFileSync(f, JSON.stringify(data))
    void p
    const again = new Programs(dir)
    expect(again.toProcess().map((e) => e.id)).toEqual(['vecchia'])
    again.processed('vecchia', { length: 600 })
    expect(new Programs(dir).toProcess()).toEqual([])
  })

  it('le puntate fermate dal vecchio contatore di errori si riprovano una volta', () => {
    const { dir, add } = setup()
    add('ferma')
    const f = join(dir, 'programmi.json')
    const data = JSON.parse(readFileSync(f, 'utf8'))
    Object.assign(data.episodes[0], { daElaborare: false, tentativi: 3 })
    writeFileSync(f, JSON.stringify(data))
    const again = new Programs(dir)
    expect(again.toProcess().map((e) => e.id)).toEqual(['ferma'])
    expect(again.episode('ferma')?.tentativi).toBeUndefined()
    expect(new Programs(dir).toProcess().map((e) => e.id)).toEqual(['ferma'])
  })

  it('dopo la correzione di Stereo Tool le puntate fallite si riprovano una volta sola', () => {
    const { dir, add } = setup()
    add('fallita')
    const f = join(dir, 'programmi.json')
    const data = JSON.parse(readFileSync(f, 'utf8'))
    Object.assign(data.episodes[0], { daElaborare: false, errori: 3 })
    delete data.ripresaElaborazione
    writeFileSync(f, JSON.stringify(data))
    const again = new Programs(dir)
    expect(again.toProcess().map((e) => e.id)).toEqual(['fallita'])
    for (let i = 0; i < 3; i++) again.processed('fallita', { error: 'ancora' })
    expect(new Programs(dir).toProcess()).toEqual([])
  })
})
