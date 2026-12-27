/**
 * Microfono remoto: il conduttore parla dal browser del pannello (WebRTC).
 *
 * Browser ⇄ (WebRTC, Opus) ⇄ controllo ⇄ (RTP su rete Docker) ⇄ Liquidsoap
 *   - la voce va a Liquidsoap, che la mescola al programma abbassando la musica;
 *   - Liquidsoap rimanda il programma senza la voce (ritorno in cuffia, "mix-minus").
 *
 * Un solo microfono remoto alla volta. Se il conduttore si scollega, il microfono
 * esce da solo dall'onda.
 */
import { createSocket, type Socket } from 'node:dgram'
import { lookup } from 'node:dns/promises'
import { GenericNack, MediaStreamTrack, RTCPeerConnection, RTCRtpCodecParameters, RtcpTransportLayerFeedback } from 'werift'
import type { OpusCodec } from './opus.ts'
import type { MicStatus } from './protocol.ts'
import { Ricevitore } from './ricevitore.ts'

/** Una sessione WebRTC aperta con un browser. */
export interface RtcSession {
  answer: string
  /** Chiede di nuovo i pacchetti persi (solo con l'opzione rinvio). */
  chiediRinvio?(ssrc: number, seqs: number[]): void
  close(): void
}

export interface RtcSessionHandlers {
  /** Pacchetto RTP della voce arrivato dal browser. */
  onVoice(pkt: Buffer): void
  /** La connessione si è chiusa o è caduta. */
  onEnd(): void
}

export type SessionFactory = (offerSdp: string, h: RtcSessionHandlers, host?: string) => Promise<RtcSession & { sendReturn(pkt: Buffer): void }>

export interface VoiceOptions {
  factory: SessionFactory
  /** Inoltra la voce a Liquidsoap. */
  sendVoice(pkt: Buffer): void
  /** Mette in onda o toglie la voce in Liquidsoap. */
  setOnAir(on: boolean, volume: number): Promise<boolean>
  /** Cambia solo il volume della voce in Liquidsoap (non la mette in onda). */
  setVolume?(volume: number): Promise<boolean>
  /** Attese (ms) tra un tentativo e l'altro quando il mixer non conferma il "fuori onda". */
  offRetryMs?: number[]
  /**
   * libopus per il ricevitore (buffer adattivo, FEC, ricostruzione dei pezzi persi). null o assente =
   * pacchetti passati come arrivano (prima del 26/11/2026).
   */
  codec?: OpusCodec | null
  /** false nei test: niente orologio del ricevitore. */
  timer?: boolean
}

/** Volume massimo di una voce: il doppio di com'è arrivata. */
export const VOLUME_MAX = 2

export class VoiceHub {
  private owner: object | null = null
  private user: string | null = null
  private onAir = false
  private volume = 1
  private session: (RtcSession & { sendReturn(pkt: Buffer): void }) | null = null
  /** Apertura in corso (diverso a ogni apertura): se cambia, l'apertura è stata superata o chiusa. */
  private opening: object | null = null
  private mixerQueue: Promise<unknown> = Promise.resolve()
  private mixerBusy = 0
  private readonly ricevitore: Ricevitore
  onChange: (s: MicStatus) => void = () => {}

  private readonly opts: VoiceOptions

  constructor(opts: VoiceOptions) {
    this.opts = opts
    this.ricevitore = new Ricevitore({
      codec: opts.codec ?? null,
      send: (pkt) => opts.sendVoice(pkt),
      onLinea: () => this.emit(),
      timer: opts.timer
    })
  }

  status(): MicStatus {
    return { user: this.user, onAir: this.onAir, linea: this.session ? this.ricevitore.stato() : null }
  }

  /**
   * Il browser chiede di aprire il microfono: risponde con la risposta SDP.
   * host = nome con cui il browser ha aperto il pannello (per esempio il dominio):
   * il suo indirizzo viene annunciato al browser per il collegamento audio.
   */
  async open(owner: object, user: string, offerSdp: string, host?: string): Promise<string> {
    if (this.owner && this.owner !== owner) throw new Error(`il microfono remoto è già usato da ${this.user}`)
    // una sola apertura alla volta: altrimenti la prima connessione resterebbe aperta senza nessuno (porte UDP occupate)
    if (this.owner === owner && this.opening) throw new Error('il microfono si sta già aprendo: riprova tra poco')
    if (this.owner === owner) this.drop(false)
    const ticket = {}
    this.opening = ticket
    this.owner = owner
    this.user = user
    let session: (RtcSession & { sendReturn(pkt: Buffer): void }) | null = null
    try {
      session = await this.opts.factory(offerSdp, {
        onVoice: (pkt) => {
          if (this.session !== session) return
          this.ricevitore.push(pkt)
        },
        onEnd: () => {
          if (this.session === session) this.close(owner)
        }
      }, host)
    } catch (e) {
      if (this.opening === ticket) {
        this.opening = null
        this.owner = null
        this.user = null
        this.emit()
      }
      throw e
    }
    if (this.opening !== ticket) {
      // chiuso mentre si apriva
      session.close()
      throw new Error('microfono chiuso')
    }
    this.opening = null
    this.session = session
    this.ricevitore.apri()
    this.emit()
    return session.answer
  }

  /** Mette in onda o toglie la voce; solo chi ha aperto il microfono. */
  async setMic(owner: object, on: boolean): Promise<void> {
    const session = this.session
    if (this.owner !== owner || !session) throw new Error('apri prima il microfono')
    const ok = await this.mixer(on)
    if (this.session !== session) {
      // microfono chiuso mentre il mixer rispondeva (rete caduta, ospite chiuso):
      // la voce non deve restare aperta nel mixer, con la musica abbassata
      if (on && !this.onAir) this.ensureOff()
      throw new Error('microfono chiuso')
    }
    if (!ok) {
      // il mixer può aver acceso la voce senza riuscire a rispondere: meglio spegnerla di sicuro
      if (on && !this.onAir) this.ensureOff()
      throw new Error('il mixer del ponte non risponde')
    }
    this.onAir = on
    this.emit()
  }

  /** Volume della voce (1 = com'è arrivata). */
  livello(): number {
    return this.volume
  }

  /**
   * Regola il volume della voce, anche in onda. Il valore va al mixer anche ogni volta che la voce va in onda,
   * quindi non si perde se il mixer si riavvia. Fuori onda non importa se il mixer non risponde.
   */
  async regolaVolume(volume: number): Promise<void> {
    if (typeof volume !== 'number' || !Number.isFinite(volume)) throw new Error('volume non valido')
    this.volume = Math.min(VOLUME_MAX, Math.max(0, volume))
    this.emit()
    // al momento dell'invio si legge il valore più recente: muovendo il cursore in fretta vince l'ultimo
    const ok = await this.comando(() => this.opts.setVolume?.(this.volume) ?? Promise.resolve(true))
    if (!ok && this.onAir) throw new Error('il mixer del ponte non risponde')
  }

  /** Volume di partenza per chi prende il posto adesso (si manda al mixer quando va in onda). */
  azzeraVolume(): void {
    this.volume = 1
  }

  /** In onda secondo il controllo (per il confronto con lo stato del mixer). */
  inOnda(): boolean {
    return this.onAir
  }

  /**
   * Il mixer si è riavviato e ha perso la voce: la si rimette in onda, se lo è ancora per il controllo.
   * true = il mixer ha confermato (o la voce nel frattempo non è più in onda).
   */
  async riallinea(): Promise<boolean> {
    if (!this.onAir) return true
    const ok = await this.mixer(true)
    // chiusa o tolta dall'onda mentre il mixer rispondeva: il fuori onda lo rimanda chi l'ha tolta, ma qui
    // l'acceso è arrivato dopo, quindi va spento di sicuro
    if (!this.onAir) this.ensureOff()
    return ok
  }

  /** Comandi al mixer uno dopo l'altro: con due comandi insieme vince l'ultimo dato, non il più lento. */
  private mixer(on: boolean): Promise<boolean> {
    return this.comando(() => this.opts.setOnAir(on, this.volume))
  }

  private comando(manda: () => Promise<boolean>): Promise<boolean> {
    const run = async (): Promise<boolean> => {
      try {
        return await manda()
      } catch {
        return false
      }
    }
    // nessun comando in corso: parte subito
    const p = this.mixerBusy ? this.mixerQueue.then(run) : run()
    this.mixerBusy++
    this.mixerQueue = p.finally(() => this.mixerBusy--)
    return p
  }

  /** Il programma senza la voce, da rimandare in cuffia al conduttore. */
  sendReturn(pkt: Buffer): void {
    this.session?.sendReturn(pkt)
  }

  /** Chiude il microfono di questo pannello (pannello chiuso, rete caduta, tasto "Chiudi"). */
  close(owner: object): void {
    if (this.owner !== owner) return
    this.drop(true)
  }

  private drop(notify: boolean): void {
    const wasOnAir = this.onAir
    this.session?.close()
    this.session = null
    this.ricevitore.chiudi()
    this.opening = null
    this.owner = null
    this.user = null
    this.onAir = false
    if (wasOnAir) this.ensureOff()
    if (notify) this.emit()
  }

  /**
   * Toglie la voce dal mixer e riprova finché il mixer non conferma: altrimenti chi apre
   * dopo il microfono potrebbe finire in onda senza saperlo. Si ferma se nel frattempo
   * qualcuno è andato in onda di proposito.
   */
  private ensureOff(): void {
    const delays = this.opts.offRetryMs ?? [1000, 2000, 5000, 10_000, 30_000, 60_000]
    const attempt = async (i: number): Promise<void> => {
      if (this.onAir) return
      if (await this.mixer(false)) return
      if (i >= delays.length || this.onAir) {
        console.error('Microfono remoto: il mixer non conferma il fuori onda')
        return
      }
      setTimeout(() => void attempt(i + 1), delays[i]).unref?.()
    }
    void attempt(0)
  }

  private emit(): void {
    this.onChange(this.status())
  }
}

// ---------- WebRTC con werift ----------

export interface WeriftOptions {
  /** Porte UDP usate per WebRTC (da aprire sul router). */
  portRange: [number, number]
  /** Server STUN, per esempio "stun:stun.l.google.com:19302"; vuoto = nessuno. */
  stun: string
  /** Altri indirizzi o nomi da annunciare al browser (oltre a quello con cui ha aperto il pannello). */
  addresses: string[]
  /** Parametri Opus chiesti a chi manda (default: voce del pannello, fino a 128 kbit/s). */
  opus?: string
  /** I pacchetti persi si possono chiedere di nuovo (NACK): lo dice al browser, che li tiene da parte. */
  rinvio?: boolean
}

/** Voce del pannello e degli ospiti. */
export const OPUS_VOCE = 'minptime=10;useinbandfec=1;maxaveragebitrate=128000'
/** App Radio Esterna: stereo (musica dal mixer) fino a 256 kbit/s, con la copia di riserva (FEC). */
export const OPUS_APP = 'minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1;maxaveragebitrate=256000'

async function resolveAll(names: string[]): Promise<string[]> {
  const out = new Set<string>()
  for (const n of names) {
    const r = await lookup(n, { family: 4 }).catch(() => null)
    if (r) out.add(r.address)
    else console.error(`[microfono] indirizzo non risolto: ${n}`)
  }
  return [...out]
}

/**
 * L'offerta del browser deve contenere solo audio, al massimo 4 tracce, e se ne ha più di una
 * devono viaggiare insieme (BUNDLE): così ogni collegamento occupa una sola porta UDP e un
 * ospite non può prendersi tutte le porte del microfono remoto.
 */
export function checkOffer(sdp: string): void {
  if (sdp.length > 20_000) throw new Error('offerta audio troppo grande')
  const media = sdp.match(/^m=\S+/gm) ?? []
  if (!media.length || media.length > 4 || media.some((m) => m !== 'm=audio')) throw new Error('offerta audio non valida')
  if (media.length > 1 && !/^a=group:BUNDLE /m.test(sdp)) throw new Error('offerta audio non valida')
}

/** Aggiunge alla risposta la richiesta di tenere da parte i pacchetti e rimandarli (NACK): werift non la mette. */
export function rispostaRinvio(sdp: string): string {
  return sdp.replace(/^a=rtpmap:(\d+) opus\/48000\/2\r?\n/gim, (r, pt: string) => (new RegExp(`^a=rtcp-fb:${pt} nack\\s*$`, 'm').test(sdp) ? r : `${r}a=rtcp-fb:${pt} nack\r\n`))
}

export function weriftFactory(o: WeriftOptions): SessionFactory {
  return async (offerSdp, h, host) => {
    checkOffer(offerSdp)
    const pc = new RTCPeerConnection({
      codecs: {
        audio: [
          new RTCRtpCodecParameters({
            mimeType: 'audio/opus',
            clockRate: 48000,
            channels: 2,
            // qualità radio: chiede al browser fino a 128 kbit/s (256 e stereo per l'app) con la FEC
            parameters: o.opus ?? OPUS_VOCE
          })
        ]
      },
      icePortRange: o.portRange,
      iceServers: o.stun ? [{ urls: o.stun }] : [],
      iceAdditionalHostAddresses: await resolveAll(host ? [host, ...o.addresses] : o.addresses)
    })
    const ret = new MediaStreamTrack({ kind: 'audio' })
    const tr = pc.addTransceiver(ret, { direction: 'sendrecv' })
    pc.onTrack.subscribe((track) => {
      track.onReceiveRtp.subscribe((rtp) => h.onVoice(rtp.serialize()))
    })
    let ended = false
    const end = (): void => {
      if (ended) return
      ended = true
      h.onEnd()
    }
    pc.connectionStateChange.subscribe((s) => {
      // 'disconnected' può essere un'interruzione breve (4G): si aspetta 'failed'
      if (s === 'failed' || s === 'closed') end()
    })
    // se il browser non si collega entro 20 secondi, si chiude
    const guard = setTimeout(() => {
      if (pc.connectionState !== 'connected') {
        void pc.close().catch(() => {})
        end()
      }
    }, 20_000)
    pc.connectionStateChange.subscribe((s) => s === 'connected' && clearTimeout(guard))
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: offerSdp })
      await pc.setLocalDescription(await pc.createAnswer())
    } catch (e) {
      clearTimeout(guard)
      void pc.close().catch(() => {})
      throw new Error(`offerta del browser non valida: ${e instanceof Error ? e.message : String(e)}`)
    }
    return {
      answer: o.rinvio ? rispostaRinvio(pc.localDescription?.sdp ?? '') : (pc.localDescription?.sdp ?? ''),
      sendReturn: (pkt) => {
        if (pc.connectionState === 'connected') ret.writeRtp(pkt)
      },
      chiediRinvio: (ssrc, seqs) => {
        if (!o.rinvio || pc.connectionState !== 'connected') return
        const nack = new GenericNack({ senderSsrc: tr.receiver.rtcpSsrc, mediaSourceSsrc: ssrc, lost: seqs })
        void tr.receiver.dtlsTransport.sendRtcp([new RtcpTransportLayerFeedback({ feedback: nack })]).catch(() => {})
      },
      close: () => {
        clearTimeout(guard)
        ended = true
        void pc.close().catch(() => {})
      }
    }
  }
}

// ---------- collegamento con Liquidsoap ----------

/** Ogni quanto si ricontrolla l'indirizzo di Liquidsoap nella rete Docker. */
export const RIRISOLVI_MS = 15_000

/** Socket UDP: manda la voce a Liquidsoap e riceve il ritorno da Liquidsoap. */
export function voiceSockets(
  voiceTarget: { host: string; port: number },
  returnPort: number,
  onReturn: (pkt: Buffer) => void
): { sendVoice(pkt: Buffer): void; close(): void } {
  const out: Socket = createSocket('udp4')
  const rx: Socket = createSocket('udp4')
  rx.on('message', (m) => {
    // solo RTP: i pacchetti RTCP (tipo 200-204) non vanno al browser
    if (m.length < 12 || m[0] >> 6 !== 2 || (m[1] >= 200 && m[1] <= 204)) return
    try {
      onReturn(m)
    } catch (e) {
      // un pacchetto rovinato non deve fermare il ponte
      console.error(`[microfono] ritorno scartato: ${e instanceof Error ? e.message : String(e)}`)
    }
  })
  rx.on('error', (e) => console.error(`[microfono] ritorno: ${e.message}`))
  out.on('error', (e) => console.error(`[microfono] invio voce: ${e.message}`))
  rx.bind(returnPort)
  let target: string | null = null
  let closed = false
  const resolve = (): void => {
    lookup(voiceTarget.host, { family: 4 })
      .then((r) => (target = r.address))
      .catch(() => {
        if (!target && !closed) setTimeout(resolve, 5000)
      })
  }
  resolve()
  // Liquidsoap ricreato (impostazioni applicate dal pannello, aggiornamento) può avere un indirizzo nuovo nella rete
  // Docker: senza ricontrollarlo voce, ospiti e app Radio Esterna andrebbero al vecchio indirizzo (muti in onda)
  const refresh = setInterval(resolve, RIRISOLVI_MS)
  refresh.unref?.()
  return {
    sendVoice: (pkt) => {
      if (target) out.send(pkt, voiceTarget.port, target)
    },
    close: () => {
      closed = true
      clearInterval(refresh)
      out.close()
      rx.close()
    }
  }
}
