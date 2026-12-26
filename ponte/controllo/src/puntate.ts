/**
 * Registrazione automatica delle puntate e taglio per la pubblicazione.
 *
 * Ogni 15 secondi si guarda se un programma con la registrazione attiva è nella sua fascia (con i
 * minuti di margine): se sì, ffmpeg legge il programma in onda dal flusso interno di Liquidsoap e lo
 * salva in registrazioni/<puntata>.mp3. Se ffmpeg si ferma (Liquidsoap riavviato, rete interna) riparte
 * da solo e accoda l'audio allo stesso file. A fine fascia la registrazione diventa una bozza.
 * Se il server si spegne (di colpo, oppure per un aggiornamento o un riavvio) e riparte dentro la stessa fascia,
 * la puntata continua nello stesso file; altrimenti la registrazione interrotta resta una bozza con la durata
 * letta dal file. Una registrazione in fascia fermata a mano (app Radio Esterna) non riparte fino alla fascia dopo.
 * Con il disco quasi pieno (noSpace) non si avvia nessuna registrazione nuova.
 *
 * Dirette esterne (scelta di cristian, 14/12/2026): ogni esterna in onda (BUTT, Larix, app Radio Esterna) si
 * registra da sola anche fuori dagli orari dei programmi, nel programma "Dirette esterne" (vedi
 * Programs.ensureEsterne). Se in quel momento si sta già registrando un programma, basta quella. Se durante
 * l'esterna parte la fascia di un programma (o la registrazione a mano dall'app), la registrazione dell'esterna
 * continua (un file unico per tutta l'esterna, scelta di cristian del 19/12/2026) e intanto si registra la puntata.
 * Se l'esterna cade per pochi secondi (4G) e rientra entro ESTERNA_ATTESA_MS si continua lo stesso file.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { createWriteStream, existsSync, renameSync, rmSync, type WriteStream } from 'node:fs'
import { parseFile } from 'music-metadata'
import { activeSlot, ESTERNE_ID, type Episode, type Programs } from './programmi.ts'

export interface Proc {
  stdout: NodeJS.ReadableStream | null
  stderr: NodeJS.ReadableStream | null
  on(ev: 'exit', cb: (code: number | null) => void): void
  kill(signal?: NodeJS.Signals): void
}
export type Spawn = (cmd: string, args: string[]) => Proc

/**
 * ffmpeg come processo figlio. Se non parte (programma mancante, troppi processi aperti) Node segnala
 * un "error" e nessun "exit": senza ascoltatori farebbe cadere il server, e chi aspetta la fine
 * aspetterebbe per sempre. Qui l'errore diventa una fine con codice null, segnalata una volta sola.
 */
const defaultSpawn: Spawn = (cmd, args) => {
  const c = nodeSpawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  const ev = new EventEmitter()
  let done = false
  const end = (code: number | null): void => {
    if (done) return
    done = true
    ev.emit('exit', code)
  }
  c.on('exit', (code) => end(code))
  c.on('error', () => end(null))
  return {
    stdout: c.stdout,
    stderr: c.stderr,
    on: (e: 'exit', cb: (code: number | null) => void) => void ev.on(e, cb),
    kill: (signal?: NodeJS.Signals) => {
      try {
        c.kill(signal)
      } catch {
        // già finito
      }
    }
  }
}

/** Legge il programma in onda e lo scrive in MP3 sull'uscita standard. */
export function recordArgs(url: string, bitrate: string): string[] {
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin',
    '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_at_eof', '1', '-reconnect_delay_max', '5',
    '-i', url,
    '-vn', '-c:a', 'libmp3lame', '-b:a', bitrate, '-ar', '44100',
    '-f', 'mp3', 'pipe:1'
  ]
}

/** Taglio senza ricodifica: da `from` a `to` secondi. */
export function cutArgs(input: string, output: string, from: number, to: number): string[] {
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-ss', from.toFixed(2), '-to', to.toFixed(2),
    '-i', input,
    '-map', '0:a', '-c', 'copy', '-map_metadata', '-1',
    '-f', 'mp3', output
  ]
}

/** Durata di un MP3 in secondi (0 se non leggibile). */
export async function mp3Seconds(file: string): Promise<number> {
  try {
    const m = await parseFile(file, { duration: false, skipCovers: true })
    return Math.round(m.format.duration ?? 0)
  } catch {
    return 0
  }
}

export interface RecorderDeps {
  programs: Programs
  /** Flusso interno del programma (MP3 di Liquidsoap). */
  url: string
  bitrate?: string
  ffmpeg?: string
  spawn?: Spawn
  now?: () => number
  /** Durata della registrazione finita (sostituibile nei test). */
  seconds?: (file: string) => Promise<number>
  log?: (s: string) => void
  /** Nuova bozza da rivedere. */
  onDraft?: (e: Episode) => void
  /** Cambio dell'elenco delle registrazioni in corso. */
  onChange?: () => void
  /** Motivo per non registrare (disco quasi pieno), null se si può. Si ricontrolla a ogni giro. */
  noSpace?: () => string | null
  /** Registrare le dirette esterne fuori dagli orari dei programmi (predefinito: sì). */
  esterne?: boolean
  /**
   * Avviso a chi gestisce la radio (bot Telegram/email): registrazione partita, non partita, che non salva audio,
   * scartata (scelta di cristian, 17/12/2026: una diretta di 4 ore era sparita senza che nessuno lo sapesse).
   */
  avvisa?: (text: string) => void
  /**
   * Programma scelto nell'app Radio Esterna in onda ("Quale programma fai?"), null se non c'è (BUTT, Larix, nessuna
   * scelta). Fuori dalle fasce la registrazione dell'esterna va in quel programma invece che in "Dirette esterne"
   * (scelta di cristian, 19/12/2026); resta comunque da rivedere.
   */
  programmaEsterna?: () => string | null
}

/** Dopo quanto tempo senza audio nuovo nel file si avvisa che la registrazione non sta salvando niente. */
export const SENZA_AUDIO_MS = 60_000

/**
 * Bozze rimaste da registrazioni interrotte all'improvviso (server spento di colpo): la durata non
 * era stata scritta, la si legge dal file.
 */
export async function fixInterrupted(programs: Programs, seconds: (file: string) => Promise<number> = mp3Seconds): Promise<void> {
  for (const e of programs.interruptedDrafts()) {
    const length = await seconds(programs.rawFile(e.id)).catch(() => 0)
    programs.setInterruptedLength(e.id, length)
  }
}

interface Running {
  episodeId: string
  programId: string
  to: number
  proc: Proc | null
  out: WriteStream
  stopping: boolean
  /** Il file adesso non si scrive (disco pieno...): si riprova ogni RIPROVA_FILE_MS, nello stesso file. */
  broken: boolean
  restart: ReturnType<typeof setTimeout> | null
  /** Avviata a mano (app Radio Esterna): non segue le fasce, finisce con stopManual o dopo `to`. */
  manual?: boolean
  /** Diretta esterna fuori fascia: finisce quando l'esterna non è più in onda (vedi setEsterna). */
  esterna?: boolean
  /** Titolo della puntata (per gli avvisi). */
  title: string
  /** Byte scritti nel file all'ultimo controllo e da quando non crescono (ms). */
  bytes: number
  fermoDa: number
  /** Avviso "non salva audio" già mandato (si manda di nuovo solo dopo che è ripartita). */
  avvisatoFermo: boolean
}

/** File che non si scrive: ogni quanto si riprova (liberando spazio la registrazione riprende da sola). */
export const RIPROVA_FILE_MS = 60_000

/** Durata massima di una registrazione avviata a mano, se nessuno la ferma (ore). */
export const MANUAL_MAX_HOURS = 8

/** Quanto si aspetta un'esterna caduta prima di chiudere la sua registrazione (rientri del 4G: stesso file). */
export const ESTERNA_ATTESA_MS = 90_000

export class Recorder {
  private readonly d: RecorderDeps
  private readonly spawn: Spawn
  private readonly now: () => number
  private readonly log: (s: string) => void
  private readonly running = new Map<string, Running>()
  private timer: ReturnType<typeof setInterval> | null = null
  /** Programmi già segnalati nel log come "non registrati per il disco pieno". */
  private readonly noSpaceLogged = new Set<string>()
  /**
   * Registrazioni in fascia fermate a mano (app Radio Esterna): programma → fine della fascia. Fino a lì non si
   * riparte da soli, altrimenti nascerebbe una seconda puntata con il resto della fascia.
   */
  private readonly fermate = new Map<string, number>()
  /** Diretta esterna in onda adesso. */
  private esternaOn = false
  /** Esterna caduta: da quando (ms), per chiudere la registrazione dopo ESTERNA_ATTESA_MS. null = in onda o mai. */
  private esternaFinita: number | null = null
  private esternaTimer: ReturnType<typeof setTimeout> | null = null
  /** Già scritto nel registro che l'esterna è dentro la registrazione di un programma. */
  private esternaDentro = false

  constructor(d: RecorderDeps) {
    this.d = d
    this.spawn = d.spawn ?? defaultSpawn
    this.now = d.now ?? (() => Date.now())
    this.log = d.log ?? ((s) => console.log(`[puntate] ${s}`))
  }

  start(intervalMs = 15_000): void {
    // prima si riprendono le registrazioni interrotte nella fascia in corso, poi si sistemano le altre
    this.tick()
    this.timer = setInterval(() => this.tick(), intervalMs)
    // quelle non riprese (fascia finita durante lo spegnimento): durata dal file e, come a fine fascia, da rivedere
    void this.chiudiInterrotte().catch((err: unknown) => this.fail('durata delle registrazioni interrotte', err))
  }

  private async chiudiInterrotte(): Promise<void> {
    const seconds = this.d.seconds ?? mp3Seconds
    for (const e of this.d.programs.interruptedDrafts()) {
      const length = await seconds(this.d.programs.rawFile(e.id)).catch(() => 0)
      // ripresa nel frattempo (non dovrebbe: il primo giro è già passato)
      if (!this.d.programs.interruptedDrafts().some((x) => x.id === e.id)) continue
      this.d.programs.setInterruptedLength(e.id, length)
      const done = this.d.programs.episode(e.id)
      if (done && done.status === 'bozza') {
        this.log(`registrazione interrotta chiusa: ${done.title} (${Math.round(length / 60)} minuti), da rivedere`)
        try {
          this.d.onDraft?.(done)
        } catch (err) {
          this.fail('avviso della registrazione interrotta', err)
        }
      }
    }
  }

  private fail(what: string, err: unknown): void {
    this.log(`${what}: ${err instanceof Error ? err.message : String(err)}`)
  }

  /** Avviso a chi gestisce la radio, scritto anche nel registro del server. */
  private avvisa(text: string): void {
    this.log(`avviso: ${text}`)
    try {
      this.d.avvisa?.(text)
    } catch (err) {
      this.fail('invio dell\'avviso', err)
    }
  }

  /**
   * Controllo a ogni giro: se il file di una registrazione non cresce da SENZA_AUDIO_MS (ffmpeg non riesce a
   * leggere l'audio del server, disco che non scrive) si avvisa subito, invece di scoprirlo il giorno dopo.
   */
  private controllaAudio(now: number): void {
    for (const r of this.running.values()) {
      if (r.stopping) continue
      const bytes = r.out.bytesWritten + r.out.writableLength
      if (bytes > r.bytes) {
        r.bytes = bytes
        r.fermoDa = now
        if (r.avvisatoFermo) {
          r.avvisatoFermo = false
          this.avvisa(`✅ La registrazione di "${r.title}" ha ripreso a salvare l'audio.`)
        }
        continue
      }
      if (!r.avvisatoFermo && now - r.fermoDa >= SENZA_AUDIO_MS) {
        r.avvisatoFermo = true
        this.avvisa(
          `⚠️ La registrazione di "${r.title}" non sta salvando audio da ${Math.round((now - r.fermoDa) / 60_000)} minuti. Il server continua a riprovare da solo.`
        )
      }
    }
  }

  /** Programmi che si stanno registrando, con l'ora di fine. */
  recording(): { programId: string; episodeId: string; to: number }[] {
    return [...this.running.values()].map((r) => ({ programId: r.programId, episodeId: r.episodeId, to: r.to }))
  }

  tick(): void {
    const now = this.now()
    const margin = this.d.programs.settings().marginMinutes
    for (const p of this.d.programs.list()) {
      // un errore (disco pieno...) non deve fermare il controllo degli altri programmi né far cadere il server
      try {
        const r = this.running.get(p.id)
        // diretta esterna fuori fascia: la gestisce tickEsterna
        if (r?.esterna) continue
        // registrazione a mano: si ferma solo con stopManual o dopo la durata massima
        if (r?.manual) {
          if (now >= r.to) void this.finish(r)
          continue
        }
        const slot = p.record ? activeSlot(p.slots, new Date(now), margin) : null
        // fascia allungata o fascia attaccata alla successiva: si continua nello stesso file
        if (r && !r.stopping && slot && slot.to > r.to) r.to = slot.to
        if (r && (!slot || now >= r.to)) void this.finish(r)
        else if (!r && slot) {
          // fermata a mano dentro questa fascia: si riparte solo alla fascia dopo
          const ferma = this.fermate.get(p.id)
          if (ferma !== undefined && now < ferma) continue
          this.fermate.delete(p.id)
          const full = this.d.noSpace?.() ?? null
          if (full) {
            if (!this.noSpaceLogged.has(p.id)) this.avvisa(`⚠️ Registrazione di "${p.title}" NON partita: ${full}`)
            this.noSpaceLogged.add(p.id)
            continue
          }
          this.noSpaceLogged.delete(p.id)
          this.begin(p.id, now, slot)
        }
      } catch (err) {
        this.fail(`registrazione di ${p.title}`, err)
      }
    }
    // programmi eliminati durante la registrazione (non le esterne: il loro programma si ricrea, il file si tiene)
    for (const r of this.running.values()) if (!r.esterna && !this.d.programs.get(r.programId)) void this.finish(r, true)
    try {
      this.tickEsterna(now)
    } catch (err) {
      this.fail('registrazione della diretta esterna', err)
    }
    try {
      this.controllaAudio(now)
    } catch (err) {
      this.fail('controllo dell\'audio delle registrazioni', err)
    }
  }

  /** La diretta esterna è andata in onda o non lo è più (eventi di Liquidsoap, per BUTT e per l'app). */
  setEsterna(on: boolean): void {
    this.log(`diretta esterna ${on ? 'in onda' : 'finita'}${this.d.esterne === false ? ' (registrazione delle esterne spenta: REGISTRA_ESTERNE=no)' : ''}`)
    if (on) {
      this.esternaOn = true
      this.esternaFinita = null
    } else if (this.esternaOn) {
      this.esternaOn = false
      this.esternaFinita = this.now()
      // si richiude anche senza aspettare il giro dei 15 secondi
      if (this.esternaTimer) clearTimeout(this.esternaTimer)
      this.esternaTimer = setTimeout(() => {
        this.esternaTimer = null
        try {
          this.tickEsterna(this.now())
        } catch (err) {
          this.fail('registrazione della diretta esterna', err)
        }
      }, ESTERNA_ATTESA_MS + 50)
      this.esternaTimer.unref?.()
    }
    try {
      this.tickEsterna(this.now())
    } catch (err) {
      this.fail('registrazione della diretta esterna', err)
    }
  }

  private esternaRunning(): Running | undefined {
    return [...this.running.values()].find((r) => r.esterna && !r.stopping)
  }

  private tickEsterna(now: number): void {
    const r = this.esternaRunning()
    if (r) {
      const caduta = !this.esternaOn && this.esternaFinita !== null && now - this.esternaFinita >= ESTERNA_ATTESA_MS
      // se nel frattempo parte la registrazione di un programma (fascia o a mano) questa continua lo stesso:
      // un file unico per tutta l'esterna più quello della puntata (scelta di cristian, 19/12/2026)
      if (caduta || now >= r.to || this.d.esterne === false) void this.finish(r)
      return
    }
    if (!this.esternaOn || this.d.esterne === false) return
    // si sta già registrando un programma: l'esterna è già dentro quella registrazione
    const dentro = [...this.running.values()].find((x) => !x.stopping)
    if (dentro) {
      if (!this.esternaDentro) this.log(`diretta esterna: è già dentro la registrazione di ${dentro.title}`)
      this.esternaDentro = true
      return
    }
    this.esternaDentro = false
    const scelto = this.d.programmaEsterna?.() ?? null
    const prog = scelto ? this.d.programs.get(scelto) : undefined
    const pid = prog ? prog.id : ESTERNE_ID
    // registrazione dell'esterna appena chiusa (ffmpeg si sta fermando): si riparte al giro dopo
    if (this.running.has(ESTERNE_ID) || this.running.has(pid)) return
    const full = this.d.noSpace?.() ?? null
    if (full) {
      if (!this.noSpaceLogged.has(ESTERNE_ID)) this.avvisa(`⚠️ Registrazione della diretta esterna NON partita: ${full}`)
      this.noSpaceLogged.add(ESTERNE_ID)
      return
    }
    this.noSpaceLogged.delete(ESTERNE_ID)
    if (!prog) this.d.programs.ensureEsterne()
    const d = new Date(now)
    const quando = `del ${d.toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' })}, ore ${d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}`
    const title = prog ? `${prog.title} – diretta esterna ${quando}` : `Diretta esterna ${quando}`
    this.begin(pid, now, { from: now, to: now + MANUAL_MAX_HOURS * 3600_000 }, true, title)
  }

  /**
   * Registrazione a mano del programma in onda (app Radio Esterna), anche fuori fascia. Se il programma si
   * sta già registrando nella sua fascia si continua quella (e non si ferma più a fine fascia, finché non
   * arriva stopManual). Restituisce l'id della puntata.
   */
  startManual(programId: string): string {
    if (!this.d.programs.get(programId)) throw new Error('programma non trovato')
    const now = this.now()
    // si ricomincia a registrare di proposito: la "fermata" di prima non vale più
    this.fermate.delete(programId)
    const old = this.running.get(programId)
    if (old && !old.stopping) {
      old.manual = true
      old.to = Math.max(old.to, now + MANUAL_MAX_HOURS * 3600_000)
      return old.episodeId
    }
    const full = this.d.noSpace?.() ?? null
    if (full) throw new Error(full)
    this.begin(programId, now, { from: now, to: now + MANUAL_MAX_HOURS * 3600_000 }, true)
    // la registrazione della diretta esterna fuori fascia (se c'era) si chiude: da qui vale questa
    this.tickEsterna(now)
    return this.running.get(programId)?.episodeId ?? ''
  }

  /** Ferma la registrazione a mano del programma (se c'è). */
  async stopManual(programId: string): Promise<void> {
    const r = this.running.get(programId)
    if (!r?.manual) return
    // fermata dentro la fascia del programma: niente seconda puntata per il resto della fascia
    const slot = this.slotOf(programId, this.now())
    if (slot) this.fermate.set(programId, slot.to)
    await this.finish(r)
  }

  /** Fascia in corso del programma (con il margine), null se non c'è o se il programma non si registra da solo. */
  private slotOf(programId: string, now: number): { from: number; to: number } | null {
    const p = this.d.programs.get(programId)
    if (!p?.record) return null
    return activeSlot(p.slots, new Date(now), this.d.programs.settings().marginMinutes)
  }

  private begin(programId: string, now: number, slot: { from: number; to: number }, manual = false, esterna?: string): void {
    const to = slot.to
    // server ripartito dopo uno spegnimento improvviso dentro la stessa fascia: si continua la stessa
    // puntata, accodando l'audio allo stesso file (come quando ffmpeg riparte), invece di farne un'altra
    const old = manual ? undefined : this.d.programs.interruptedDrafts().find((x) => x.programId === programId && x.recordedFrom >= slot.from)
    const e = old ? this.d.programs.resumeRecording(old.id) : this.d.programs.startRecording(programId, now, esterna)
    const r: Running = {
      episodeId: e.id,
      programId,
      to,
      proc: null,
      out: createWriteStream(this.d.programs.rawFile(e.id), { flags: 'a' }),
      stopping: false,
      broken: false,
      restart: null,
      manual,
      esterna: esterna !== undefined,
      title: e.title,
      bytes: 0,
      fermoDa: now,
      avvisatoFermo: false
    }
    this.sorvegliaFile(r)
    this.running.set(programId, r)
    this.avvisa(`🔴 Registrazione ${old ? 'ripresa' : 'partita'}: "${e.title}".`)
    this.launch(r)
    this.d.onChange?.()
  }

  /** Il file smette di scriversi (disco pieno...): si avvisa una volta e si riprova da soli, accodando allo stesso file. */
  private sorvegliaFile(r: Running): void {
    const out = r.out
    out.on('error', (err) => {
      if (r.broken || r.out !== out) return
      r.broken = true
      this.fail(`registrazione di ${r.title} interrotta, il file non si scrive`, err)
      if (!r.avvisatoFermo) {
        this.avvisa(`⚠️ Registrazione di "${r.title}" interrotta: il file non si scrive (${err instanceof Error ? err.message : String(err)}). Riprovo da solo ogni minuto.`)
      }
      r.avvisatoFermo = true
      // quello che sta leggendo non si può più salvare: si chiude subito
      r.proc?.kill('SIGKILL')
      if (r.stopping) return
      if (r.restart) clearTimeout(r.restart)
      r.restart = setTimeout(() => {
        r.restart = null
        if (r.stopping) return
        r.out = createWriteStream(this.d.programs.rawFile(r.episodeId), { flags: 'a' })
        r.broken = false
        r.bytes = 0
        this.sorvegliaFile(r)
        this.launch(r)
      }, RIPROVA_FILE_MS)
    })
  }

  private launch(r: Running): void {
    if (r.broken || r.stopping) return
    const proc = this.spawn(this.d.ffmpeg ?? 'ffmpeg', recordArgs(this.d.url, this.d.bitrate ?? '128k'))
    r.proc = proc
    // pipe e non write: se il disco è lento ffmpeg aspetta invece di riempire la memoria
    proc.stdout?.pipe(r.out, { end: false })
    let err = ''
    proc.stderr?.on('data', (c: Buffer) => (err = (err + String(c)).slice(-500)))
    proc.on('exit', () => {
      if (r.proc !== proc) return
      r.proc = null
      // file che non si scrive: riparte tutto insieme quando si riprova il file (vedi sorvegliaFile)
      if (r.stopping || r.broken) return
      // ffmpeg si è fermato da solo: si riprova tra poco, accodando allo stesso file
      this.log(`ffmpeg fermo${err.trim() ? ` (${err.trim().split('\n').pop()})` : ''}: riparto tra 5 secondi`)
      r.restart = setTimeout(() => {
        r.restart = null
        if (!r.stopping) this.launch(r)
      }, 5000)
    })
  }

  /**
   * discard = puntata da togliere (programma eliminato). keepOpen = spegnimento del controllo dentro la fascia:
   * ffmpeg e il file si chiudono, ma la puntata resta "in registrazione" e alla ripartenza continua la stessa
   * (come dopo uno spegnimento improvviso, vedi Programs e begin).
   */
  private async finish(r: Running, discard = false, keepOpen = false): Promise<void> {
    if (r.stopping) return
    r.stopping = true
    if (r.restart) clearTimeout(r.restart)
    try {
      const proc = r.proc
      if (proc) {
        const exited = new Promise<boolean>((ok) => {
          proc.on('exit', () => ok(true))
          setTimeout(() => ok(false), 3000)
        })
        proc.kill()
        // ffmpeg non si ferma: lo si chiude per forza, altrimenti resterebbe acceso per sempre
        if (!(await exited)) proc.kill('SIGKILL')
        await new Promise((ok) => setImmediate(ok))
        // da qui in poi niente più audio nel file (scrivere su un file chiuso farebbe cadere il server)
        proc.stdout?.unpipe(r.out)
      }
      await new Promise<void>((ok) => {
        if (r.out.destroyed || r.out.writableFinished) return ok()
        r.out.once('close', () => ok())
        r.out.end()
        setTimeout(ok, 5000)
      })
    } catch (err) {
      this.fail('chiusura della registrazione', err)
    }
    // durante la chiusura può essere partita una registrazione nuova dello stesso programma (app Radio Esterna:
    // "Ferma" e subito "Registra"): quella resta in elenco, altrimenti il suo ffmpeg non si fermerebbe più
    if (this.running.get(r.programId) === r) this.running.delete(r.programId)
    if (keepOpen) {
      this.log(`registrazione sospesa per lo spegnimento del controllo: alla ripartenza continua la stessa puntata`)
      return
    }
    try {
      if (discard) {
        this.d.programs.removeEpisode(r.episodeId)
      } else {
        const length = await (this.d.seconds ?? mp3Seconds)(this.d.programs.rawFile(r.episodeId)).catch(() => 0)
        const e = this.d.programs.endRecording(r.episodeId, this.now(), length)
        if (e) {
          this.log(`registrazione finita: ${e.title} (${Math.round(length / 60)} minuti), da rivedere`)
          this.d.onDraft?.(e)
        } else {
          this.avvisa(`⚠️ Registrazione di "${r.title}" finita SENZA audio: il file era vuoto ed è stato scartato.`)
        }
      }
    } catch (err) {
      this.fail('fine della registrazione', err)
    }
    try {
      this.d.onChange?.()
    } catch (err) {
      this.fail('aggiornamento', err)
    }
  }

  /**
   * Spegnimento (aggiornamento, riavvio): le registrazioni della fascia in corso restano aperte e alla ripartenza
   * continuano la stessa puntata; le altre (a mano fuori fascia) diventano bozze.
   */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.esternaTimer) clearTimeout(this.esternaTimer)
    this.esternaTimer = null
    const now = this.now()
    await Promise.all(
      [...this.running.values()].map((r) => {
        const slot = this.slotOf(r.programId, now)
        const e = this.d.programs.episode(r.episodeId)
        // si riprende solo se alla ripartenza begin la ritrova (iniziata dentro la fascia)
        const keepOpen = !!slot && !!e && e.status === 'registrazione' && e.recordedFrom >= slot.from
        return this.finish(r, false, keepOpen)
      })
    )
  }
}

/** Bozze che si stanno tagliando adesso (una volta sola per bozza). */
const publishing = new Set<string>()

/** La bozza si sta pubblicando: niente altre operazioni finché non ha finito. */
export function isPublishing(id: string): boolean {
  return publishing.has(id)
}

/**
 * Stereo Tool sulle registrazioni della regia (vedi stereotoolFile.ts): lo imposta il server all'avvio.
 * Senza, le registrazioni della regia restano bozze (non si pubblicano senza elaborazione).
 */
export interface Elaborazione {
  /** Taglia `input` tra from e to (secondi), lo passa in Stereo Tool e scrive `output`. */
  elabora: (input: string, output: string, from: number, to: number) => Promise<void>
  /** Messaggio per chi gestisce la radio (Telegram/email). */
  avvisa?: (text: string) => void
  /** Dopo la pubblicazione (o l'errore): per ridisegnare il pannello. */
  fatto?: (e: Episode | null) => void
}
let elaborazione: Elaborazione | null = null
export function configuraElaborazione(e: Elaborazione | null): void {
  elaborazione = e
}

/**
 * Taglia la bozza tra inizio e fine (secondi) e la pubblica. Le registrazioni della regia passano prima
 * in Stereo Tool: ci vogliono minuti, quindi la puntata resta "in elaborazione" e si pubblica da sola alla
 * fine (la funzione risponde subito).
 */
export async function publishEpisode(
  programs: Programs,
  id: string,
  meta: { from: number; to: number; title: string; description: string },
  opts: { ffmpeg?: string; spawn?: Spawn; seconds?: (file: string) => Promise<number> } = {}
): Promise<Episode> {
  const e = programs.episode(id)
  if (!e) throw new Error('puntata non trovata')
  if (e.status !== 'bozza') throw new Error('si possono pubblicare solo le bozze')
  if (publishing.has(id)) throw new Error('la puntata si sta già pubblicando')
  if (e.stereotool) return startProcessing(programs, e, meta, opts)
  publishing.add(id)
  try {
    return await cutAndPublish(programs, e, meta, opts)
  } finally {
    publishing.delete(id)
  }
}

function startProcessing(
  programs: Programs,
  e: Episode,
  meta: { from: number; to: number; title: string; description: string },
  opts: { seconds?: (file: string) => Promise<number> }
): Episode {
  const el = elaborazione
  if (!el) throw new Error('Stereo Tool non è disponibile sul server: la registrazione della regia non si può elaborare')
  const id = e.id
  if (!existsSync(programs.rawFile(id))) throw new Error('il file della registrazione non c\'è più')
  const from = Math.max(0, Number(meta.from) || 0)
  const to = Math.min(e.length || Infinity, Number(meta.to) || e.length)
  if (!(to - from >= 10)) throw new Error('la puntata deve durare almeno 10 secondi: controlla inizio e fine')
  publishing.add(id)
  programs.editEpisode(id, { title: meta.title, description: meta.description })
  const started = programs.patchEpisode(id, { status: 'elaborazione', cut: { from, to }, reason: undefined })
  const out = programs.episodeFile(id)
  const tmp = `${out}.tmp`
  void (async () => {
    let done: Episode | null = null
    try {
      await el.elabora(programs.rawFile(id), tmp, from, to)
      if (!programs.episode(id)) throw new Error('puntata eliminata durante l\'elaborazione')
      renameSync(tmp, out)
      const length = (await (opts.seconds ?? mp3Seconds)(out).catch(() => 0)) || Math.round(to - from)
      done = programs.published(id, { title: meta.title, description: meta.description, length })
      el.avvisa?.(`✅ Puntata pubblicata (passata in Stereo Tool): ${done.title}`)
    } catch (err) {
      rmSync(tmp, { force: true })
      const why = err instanceof Error ? err.message : String(err)
      if (programs.episode(id)) {
        programs.patchEpisode(id, { status: 'bozza', reason: `pubblicazione non riuscita: ${why}` })
        el.avvisa?.(`❌ Puntata non pubblicata (${e.title}): ${why}. È rimasta da rivedere nel pannello.`)
      }
    } finally {
      publishing.delete(id)
      el.fatto?.(done)
    }
  })()
  return started
}

async function cutAndPublish(
  programs: Programs,
  e: Episode,
  meta: { from: number; to: number; title: string; description: string },
  opts: { ffmpeg?: string; spawn?: Spawn; seconds?: (file: string) => Promise<number> }
): Promise<Episode> {
  const id = e.id
  if (!existsSync(programs.rawFile(id))) throw new Error('il file della registrazione non c\'è più')
  const from = Math.max(0, Number(meta.from) || 0)
  const to = Math.min(e.length || Infinity, Number(meta.to) || e.length)
  if (!(to - from >= 10)) throw new Error('la puntata deve durare almeno 10 secondi: controlla inizio e fine')
  const out = programs.episodeFile(id)
  const tmp = `${out}.tmp`
  const proc = (opts.spawn ?? defaultSpawn)(opts.ffmpeg ?? 'ffmpeg', cutArgs(programs.rawFile(id), tmp, from, to))
  let err = ''
  proc.stderr?.on('data', (c: Buffer) => (err = (err + String(c)).slice(-500)))
  const code = await new Promise<number | null>((ok) => proc.on('exit', ok))
  if (code !== 0) {
    rmSync(tmp, { force: true })
    throw new Error(`taglio non riuscito${err.trim() ? `: ${err.trim().split('\n').pop()}` : ''}`)
  }
  if (!programs.episode(id)) {
    // eliminata mentre si tagliava
    rmSync(tmp, { force: true })
    throw new Error('puntata non trovata')
  }
  renameSync(tmp, out)
  const length = (await (opts.seconds ?? mp3Seconds)(out).catch(() => 0)) || Math.round(to - from)
  return programs.published(id, { title: meta.title, description: meta.description, length })
}
