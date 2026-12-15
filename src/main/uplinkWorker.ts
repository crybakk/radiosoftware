/**
 * Processo separato per l'invio dell'audio al ponte (ffmpeg → SRT).
 *
 * La finestra della regia gli manda l'audio direttamente (MessagePort), senza passare dal processo principale:
 * se quello si ferma qualche secondo (controllo della libreria, database, disco occupato) l'audio continua ad
 * arrivare al server. Prima ogni fermo del processo principale era un buco in onda e spesso una caduta del
 * collegamento ("Mi collego al server").
 */
import { Uplink, type UplinkConfig, type UplinkStatus } from '../core/uplink'

/** Ordini dal processo principale. */
export type UplinkOrdine =
  | { type: 'avvia'; ffmpeg: string; config: UplinkConfig; sampleRate: number }
  | { type: 'ferma' }
  /** Arriva con una MessagePort: da lì l'audio della finestra della regia. */
  | { type: 'porta' }
  /** Audio passato dal processo principale (quando la finestra non ha ancora la sua porta). */
  | { type: 'pcm'; data: Uint8Array }

/** Notizie per il processo principale. */
export type UplinkNotizia = { type: 'stato'; stato: UplinkStatus } | { type: 'registro'; riga: string }

interface PortaAudio {
  on(ev: 'message', fn: (e: { data: unknown }) => void): void
  on(ev: 'close', fn: () => void): void
  start(): void
  close(): void
}

interface ParentPort {
  on(ev: 'message', fn: (e: { data: UplinkOrdine; ports?: PortaAudio[] }) => void): void
  postMessage(m: UplinkNotizia): void
}

const parent = (process as unknown as { parentPort?: ParentPort }).parentPort
const avvisa = (m: UplinkNotizia): void => parent?.postMessage(m)

let uplink: Uplink | null = null
let porta: PortaAudio | null = null

function scrivi(data: unknown): void {
  if (!uplink) return
  if (data instanceof Uint8Array) uplink.write(data)
  else if (data instanceof ArrayBuffer) uplink.write(new Uint8Array(data))
}

parent?.on('message', ({ data: o, ports }) => {
  if (o.type === 'avvia') {
    if (!uplink) {
      uplink = new Uplink(o.ffmpeg, (riga) => avvisa({ type: 'registro', riga }))
      uplink.onStatus((stato) => avvisa({ type: 'stato', stato }))
    }
    uplink.start(o.config, o.sampleRate)
  } else if (o.type === 'ferma') {
    uplink?.stop()
  } else if (o.type === 'porta') {
    const nuova = ports?.[0]
    if (!nuova) return
    // la finestra si è ricaricata: vale solo la porta nuova
    porta?.close()
    porta = nuova
    nuova.on('message', (e) => scrivi(e.data))
    nuova.on('close', () => {
      if (porta === nuova) porta = null
    })
    nuova.start()
  } else if (o.type === 'pcm') {
    scrivi(o.data)
  }
})
