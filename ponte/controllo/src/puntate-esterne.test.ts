import { EventEmitter } from 'node:events'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { ESTERNE_ID, Programs, type Episode } from './programmi.ts'
import { ESTERNA_ATTESA_MS, Recorder, type Proc } from './puntate.ts'

class FakeProc extends EventEmitter implements Proc {
  stdout = new PassThrough()
  stderr = new PassThrough()
  kill(): void {
    setImmediate(() => this.emit('exit', null))
  }
}

const at = (s: string): number => new Date(s).getTime()
const wait = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms))

function setup(start: string, extra: Partial<ConstructorParameters<typeof Recorder>[0]> = {}) {
  const clock = { t: at(start) }
  const p = new Programs(mkdtempSync(join(tmpdir(), 'programmi-')))
  const procs: FakeProc[] = []
  const drafts: Episode[] = []
  const rec = new Recorder({
    programs: p,
    url: 'x',
    now: () => clock.t,
    spawn: () => (procs.push(new FakeProc()), procs.at(-1)!),
    seconds: async () => 600,
    onDraft: (e) => drafts.push(e),
    log: () => {},
    ...extra
  })
  /** Un po' di audio nell'ultima registrazione partita (senza, la bozza si scarta). */
  const audio = async (): Promise<void> => {
    procs.at(-1)!.stdout.write(Buffer.alloc(12_000, 1))
    await wait()
  }
  return { clock, p, rec, procs, drafts, audio }
}

describe('registrazione automatica delle dirette esterne (scelta del 14/12/2026)', () => {
  it('esterna fuori fascia: si registra da sola nel programma "Dirette esterne", non pubblicato', async () => {
    const { clock, p, rec, drafts, audio } = setup('2026-12-14T23:10:00')
    rec.setEsterna(true)
    expect(rec.recording()).toEqual([expect.objectContaining({ programId: ESTERNE_ID })])
    const prog = p.get(ESTERNE_ID)!
    expect(prog).toMatchObject({ title: 'Dirette esterne', published: false, record: false, slots: [] })
    expect(p.episodes()[0].title).toBe('Diretta esterna del 14 dicembre 2026, ore 23:10')
    await audio()
    clock.t = at('2026-12-14T23:50:00')
    rec.setEsterna(false)
    // subito dopo la caduta si aspetta (potrebbe rientrare)
    rec.tick()
    expect(rec.recording()).toHaveLength(1)
    clock.t += ESTERNA_ATTESA_MS
    rec.tick()
    await wait()
    expect(rec.recording()).toHaveLength(0)
    expect(drafts).toHaveLength(1)
    expect(p.episodes()[0]).toMatchObject({ programId: ESTERNE_ID, status: 'bozza' })
    await rec.stop()
  })

  it("esterna fuori fascia con il programma scelto nell'app: la registrazione va in quel programma, da rivedere", async () => {
    let scelto: string | null = null
    const { clock, p, rec, drafts, audio } = setup('2026-12-14T23:10:00', { programmaEsterna: () => scelto })
    const prog = p.saveProgram({ title: 'Musica in piazza', slots: [] })
    scelto = prog.id
    rec.setEsterna(true)
    expect(rec.recording()).toEqual([expect.objectContaining({ programId: prog.id })])
    expect(p.get(ESTERNE_ID)).toBeUndefined()
    expect(p.episodes()[0].title).toBe('Musica in piazza – diretta esterna del 14 dicembre 2026, ore 23:10')
    await audio()
    clock.t += 30 * 60_000
    rec.setEsterna(false)
    clock.t += ESTERNA_ATTESA_MS
    rec.tick()
    await wait()
    expect(rec.recording()).toHaveLength(0)
    expect(drafts).toHaveLength(1)
    expect(p.episodes()[0]).toMatchObject({ programId: prog.id, status: 'bozza' })
    // programma scelto che non esiste più: si torna a "Dirette esterne"
    scelto = 'sparito'
    rec.setEsterna(true)
    expect(rec.recording()).toEqual([expect.objectContaining({ programId: ESTERNE_ID })])
    await rec.stop()
  })

  it('esterna che cade e rientra in pochi secondi (4G): stessa registrazione', async () => {
    const { clock, p, rec, audio } = setup('2026-12-14T23:10:00')
    rec.setEsterna(true)
    await audio()
    clock.t += 20_000
    rec.setEsterna(false)
    clock.t += 30_000
    rec.tick()
    rec.setEsterna(true)
    clock.t += ESTERNA_ATTESA_MS * 2
    rec.tick()
    expect(rec.recording()).toHaveLength(1)
    expect(p.episodes()).toHaveLength(1)
    await rec.stop()
    expect(p.episodes()[0].status).toBe('bozza')
  })

  it('esterna dentro la fascia di un programma: basta la registrazione del programma', async () => {
    const { rec, p } = setup('2026-11-16T21:10:00') // lunedì
    const prog = p.saveProgram({ title: 'Sera', slots: [{ days: [1], start: '21:00', end: '22:00' }] })
    rec.tick()
    rec.setEsterna(true)
    expect(rec.recording()).toEqual([expect.objectContaining({ programId: prog.id })])
    expect(p.get(ESTERNE_ID)).toBeUndefined()
    await rec.stop()
  })

  it('parte la fascia di un programma durante l\'esterna: un file unico per l\'esterna più quello della puntata', async () => {
    const { clock, rec, p, audio } = setup('2026-11-16T20:30:00')
    const prog = p.saveProgram({ title: 'Sera', slots: [{ days: [1], start: '21:00', end: '22:00' }] })
    rec.setEsterna(true)
    await audio()
    clock.t = at('2026-11-16T21:00:00')
    rec.tick()
    await wait()
    expect(rec.recording().map((r) => r.programId).sort()).toEqual([ESTERNE_ID, prog.id].sort())
    await audio()
    // fine fascia (con i 2 minuti di margine): l'esterna è ancora in onda e continua nello stesso file
    clock.t = at('2026-11-16T22:03:00')
    rec.tick()
    await wait()
    rec.tick()
    expect(rec.recording()).toEqual([expect.objectContaining({ programId: ESTERNE_ID })])
    expect(p.episodes(ESTERNE_ID)).toEqual([expect.objectContaining({ status: 'registrazione' })])
    expect(p.episodes(prog.id)).toEqual([expect.objectContaining({ status: 'bozza' })])
    await rec.stop()
  })

  it('registrazione a mano dall\'app durante l\'esterna: si registrano tutte e due', async () => {
    const { rec, p, audio } = setup('2026-12-14T23:10:00')
    const prog = p.saveProgram({ title: 'Notte', slots: [] })
    rec.setEsterna(true)
    await audio()
    rec.startManual(prog.id)
    await wait()
    // la registrazione dell'esterna continua: un file per l'esterna, uno per la puntata
    expect(rec.recording().map((r) => r.programId).sort()).toEqual([ESTERNE_ID, prog.id].sort())
    await rec.stop()
  })

  it('si può spegnere (REGISTRA_ESTERNE=no) e con il disco pieno non parte', async () => {
    const off = setup('2026-12-14T23:10:00', { esterne: false })
    off.rec.setEsterna(true)
    expect(off.rec.recording()).toHaveLength(0)
    const full = setup('2026-12-14T23:10:00', { noSpace: () => 'disco pieno' })
    full.rec.setEsterna(true)
    full.rec.tick()
    expect(full.rec.recording()).toHaveLength(0)
  })

  it('spegnimento del controllo durante l\'esterna: la registrazione diventa una bozza', async () => {
    const { rec, p, audio } = setup('2026-12-14T23:10:00')
    rec.setEsterna(true)
    await audio()
    await rec.stop()
    expect(p.episodes()[0]).toMatchObject({ programId: ESTERNE_ID, status: 'bozza' })
  })
})

describe('spostare una bozza in un altro programma', () => {
  it('la diretta esterna va nel programma scelto e prende il suo nome', async () => {
    const { rec, p, audio } = setup('2026-12-14T23:10:00')
    const prog = p.saveProgram({ title: 'Notte', slots: [] })
    rec.setEsterna(true)
    await audio()
    await rec.stop()
    const id = p.episodes()[0].id
    const e = p.moveEpisode(id, prog.id)
    expect(e).toMatchObject({ programId: prog.id, title: 'Notte del 14 dicembre 2026, ore 23:10', status: 'bozza' })
    // titolo scritto a mano: resta com'è
    p.editEpisode(id, { title: 'Speciale dal festival' })
    const altro = p.saveProgram({ title: 'Giorno', slots: [] })
    expect(p.moveEpisode(id, altro.id).title).toBe('Speciale dal festival')
    expect(() => p.moveEpisode(id, 'non-esiste')).toThrow('programma non trovato')
  })

  it('le puntate già pubblicate o in registrazione non si spostano', () => {
    const { rec, p } = setup('2026-12-14T23:10:00')
    const prog = p.saveProgram({ title: 'Notte', slots: [] })
    rec.setEsterna(true)
    expect(() => p.moveEpisode(p.episodes()[0].id, prog.id)).toThrow('solo le puntate da rivedere')
  })
})
