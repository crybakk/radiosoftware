import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { Programs } from './programmi.ts'
import { Recorder, RIPROVA_FILE_MS, type Proc } from './puntate.ts'

class FakeProc extends EventEmitter implements Proc {
  stdout = new PassThrough()
  stderr = new PassThrough()
  killed = false
  kill(): void {
    this.killed = true
    setImmediate(() => this.emit('exit', null))
  }
}

describe('registrazione delle puntate: revisione', () => {
  it('"Ferma" e subito "Registra" dall\'app: la registrazione nuova resta sotto controllo e si ferma', async () => {
    const p = new Programs(mkdtempSync(join(tmpdir(), 'programmi-')))
    const prog = p.saveProgram({ title: 'Fuori fascia', record: false, slots: [{ days: [1], start: '21:00', end: '22:00' }] })
    const procs: FakeProc[] = []
    const rec = new Recorder({
      programs: p,
      url: 'x',
      now: () => new Date('2026-11-17T10:00:00').getTime(),
      spawn: () => (procs.push(new FakeProc()), procs.at(-1)!),
      seconds: async () => 0,
      log: () => {}
    })
    rec.startManual(prog.id)
    // "Ferma": la chiusura di ffmpeg e del file richiede un momento; intanto si preme di nuovo "Registra"
    const stop = rec.stopManual(prog.id)
    rec.startManual(prog.id)
    expect(procs).toHaveLength(2)
    await stop
    // la seconda registrazione è ancora quella in corso: si vede e si può fermare (altrimenti ffmpeg resterebbe acceso
    // per sempre e il file crescerebbe fino a riempire il disco)
    expect(rec.recording()).toHaveLength(1)
    await rec.stopManual(prog.id)
    expect(procs[1].killed).toBe(true)
    expect(rec.recording()).toHaveLength(0)
  })
  it('disco pieno durante la registrazione: liberato lo spazio riprende da sola, nella stessa puntata', async () => {
    const p = new Programs(mkdtempSync(join(tmpdir(), 'programmi-')))
    const prog = p.saveProgram({ title: 'Mattina', record: false, slots: [{ days: [1], start: '21:00', end: '22:00' }] })
    let pieno = true
    const vero = p.rawFile.bind(p)
    p.rawFile = (id) => (pieno ? '/dev/full' : vero(id))
    const procs: FakeProc[] = []
    const avvisi: string[] = []
    const rec = new Recorder({
      programs: p,
      url: 'x',
      spawn: () => (procs.push(new FakeProc()), procs.at(-1)!),
      seconds: async () => 60,
      log: () => {},
      avvisa: (t) => void avvisi.push(t)
    })
    const giro = async (ok: () => boolean): Promise<void> => {
      // a tempo e non a giri: con il computer carico il disco può metterci più di qualche millisecondo
      for (const fino = Date.now() + 10_000; Date.now() < fino && !ok(); ) await new Promise((r) => setImmediate(r))
      expect(ok()).toBe(true)
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const id = rec.startManual(prog.id)
      procs[0].stdout.write('perso')
      await giro(() => procs[0].killed)
      // ancora pieno: riprova, ma l'avviso non si ripete ogni minuto
      vi.advanceTimersByTime(RIPROVA_FILE_MS)
      procs[1].stdout.write('perso')
      await giro(() => procs[1].killed)
      expect(avvisi.filter((x) => /non si scrive/.test(x))).toHaveLength(1)
      pieno = false
      vi.advanceTimersByTime(RIPROVA_FILE_MS)
      expect(procs).toHaveLength(3)
      procs[2].stdout.write('salvato '.repeat(2000))
      await new Promise((r) => setImmediate(r))
      vi.useRealTimers()
      expect(rec.recording().map((x) => x.episodeId)).toEqual([id])
      await rec.stopManual(prog.id)
      expect(readFileSync(vero(id), 'utf8')).toBe('salvato '.repeat(2000))
    } finally {
      vi.useRealTimers()
    }
  })
})
