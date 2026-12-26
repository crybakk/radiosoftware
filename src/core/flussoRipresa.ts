/**
 * Streaming di un file dal server che non si ferma a una caduta della linea.
 *
 * La regia legge le repliche (e gli altri flussi) attraverso il protocollo media://stream. Se la connessione
 * cade a metà, prima il lettore riceveva un errore e la puntata finiva lì. Adesso, quando il server dice che il
 * file si può leggere a pezzi (Accept-Ranges + lunghezza nota), la regia si ricollega da sola e riprende dal
 * byte in cui si era fermata: il lettore vede un unico flusso che per qualche secondo rallenta.
 * Le dirette (Icecast, lunghezza sconosciuta) restano come prima.
 */

type Fetch = (url: string, init?: { headers?: Record<string, string> }) => Promise<Response>

/** Per quanto si prova a ricollegarsi dopo una caduta, prima di arrendersi. */
export const RIPRESA_MAX_MS = 2 * 60_000

export interface FlussoRipresa {
  status: number
  headers: Record<string, string>
  body: ReadableStream<Uint8Array> | null
}

const pausa = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export async function flussoConRipresa(
  fetchFn: Fetch,
  url: string,
  opts: {
    headers?: Record<string, string>
    log?: (riga: string) => void
    attesaMs?: number
    ripresaMaxMs?: number
    /** Senza dati per tanto così la linea si considera caduta (il 4G a volte resta appeso senza errori). */
    silenzioMs?: number
  } = {}
): Promise<FlussoRipresa> {
  const first = await fetchFn(url, { headers: opts.headers })
  const tipo = first.headers.get('content-type') ?? 'audio/mpeg'
  const lunghezza = Number(first.headers.get('content-length'))
  const aPezzi = (first.headers.get('accept-ranges') ?? '').toLowerCase().includes('bytes')
  const headers: Record<string, string> = { 'Content-Type': tipo }
  if (!first.ok || !first.body || first.status !== 200 || !aPezzi || !(lunghezza > 0)) {
    // diretta o risposta strana: si passa com'è
    if (first.status === 200 && lunghezza > 0) headers['Content-Length'] = String(lunghezza)
    return { status: first.status, headers, body: first.body }
  }
  headers['Content-Length'] = String(lunghezza)
  const attesa = opts.attesaMs ?? 2000
  const maxMs = opts.ripresaMaxMs ?? RIPRESA_MAX_MS
  const silenzio = opts.silenzioMs ?? 15_000
  const leggi = (r: ReadableStreamDefaultReader<Uint8Array>): Promise<ReadableStreamReadResult<Uint8Array>> => {
    let t: ReturnType<typeof setTimeout> | undefined
    const scaduto = new Promise<never>((_, j) => {
      t = setTimeout(() => {
        void r.cancel().catch(() => undefined)
        j(new Error(`nessun dato per ${Math.round(silenzio / 1000)} s`))
      }, silenzio)
    })
    return Promise.race([r.read(), scaduto]).finally(() => clearTimeout(t))
  }
  let letti = 0
  let reader = first.body.getReader()
  let chiuso = false
  const body = new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      let cadutaDa = 0
      for (;;) {
        try {
          const { done, value } = await leggi(reader)
          if (value?.length) {
            letti += value.length
            if (cadutaDa) opts.log?.(`flusso ripreso dopo ${Math.round((Date.now() - cadutaDa) / 1000)} s senza linea`)
            ctrl.enqueue(value)
            return
          }
          if (done) {
            if (letti >= lunghezza) return ctrl.close()
            throw new Error('flusso finito prima del tempo')
          }
        } catch (err) {
          if (chiuso) return
          if (!cadutaDa) {
            cadutaDa = Date.now()
            opts.log?.(`flusso interrotto a ${Math.round((letti / lunghezza) * 100)}% (${err instanceof Error ? err.message : err}): mi ricollego`)
          }
          if (Date.now() - cadutaDa > maxMs) {
            opts.log?.(`flusso non ripreso dopo ${Math.round(maxMs / 1000)} s: lo chiudo`)
            return ctrl.error(err)
          }
          await pausa(attesa)
          // chi ascoltava se n'è andato (AVANTI, STOP) durante l'attesa: non ci si ricollega per niente
          if (chiuso) return
          try {
            const res = await fetchFn(url, { headers: { ...opts.headers, Range: `bytes=${letti}-` } })
            if (chiuso) return void (await res.body?.cancel().catch(() => undefined))
            if (res.status !== 206 || !res.body) {
              await res.body?.cancel().catch(() => undefined)
              continue
            }
            reader = res.body.getReader()
          } catch {
            // ancora niente linea: si riprova al giro dopo
          }
        }
      }
    },
    cancel() {
      chiuso = true
      return reader.cancel().catch(() => undefined)
    }
  })
  return { status: 200, headers, body }
}
