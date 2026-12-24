import { useRef, useState } from 'react'
import type { TrackKind } from '../../../core/types'

type Tipo = Extract<TrackKind, 'music' | 'jingle' | 'spot'>

const TIPI: { tipo: Tipo; nome: string; spiega: string }[] = [
  { tipo: 'music', nome: '🎵 Musica', spiega: 'Le canzoni: vanno in onda da sole, a rotazione.' },
  { tipo: 'jingle', nome: '🔔 Jingle', spiega: 'Si alternano alle canzoni e si mettono sui tasti jingle.' },
  { tipo: 'spot', nome: '📣 Spot', spiega: 'Vanno in onda solo quando lo dice un evento.' }
]

interface Riga {
  nome: string
  stato: 'attesa' | 'carico' | 'fatto' | 'presente' | 'errore'
  percento: number
  errore?: string
}

/** Un file al server, con l'avanzamento (fetch non lo dà). */
function invia(file: File, tipo: Tipo, avanza: (p: number) => void): Promise<{ giaPresente: boolean }> {
  return new Promise((fine, errore) => {
    const x = new XMLHttpRequest()
    x.open('PUT', `/api/motore/carica?tipo=${tipo}&nome=${encodeURIComponent(file.name)}`)
    x.responseType = 'json'
    x.upload.onprogress = (e) => e.lengthComputable && avanza(Math.floor((e.loaded / e.total) * 100))
    x.onload = () => {
      const r = x.response as { data?: { giaPresente: boolean }; error?: string } | null
      if (x.status === 200 && r?.data) fine(r.data)
      else errore(new Error(r?.error ?? `errore ${x.status}`))
    }
    x.onerror = () => errore(new Error('collegamento caduto: riprova'))
    x.send(file)
  })
}

/** Caricamento di musica, jingle e spot dal browser: un file alla volta, anche tanti insieme. */
export function CaricaMusica() {
  const [tipo, setTipo] = useState<Tipo>('music')
  const [righe, setRighe] = useState<Riga[]>([])
  const [sopra, setSopra] = useState(false)
  const scelta = useRef<HTMLInputElement>(null)
  const coda = useRef<{ file: File; tipo: Tipo; i: number }[]>([])
  const lavora = useRef(false)
  const totale = useRef(0)

  const segna = (i: number, r: Partial<Riga>): void => setRighe((l) => l.map((x, j) => (j === i ? { ...x, ...r } : x)))

  const aggiungi = async (files: File[]): Promise<void> => {
    if (!files.length) return
    // giro finito: l'elenco riparte da capo
    const daCapo = !lavora.current
    if (daCapo) totale.current = 0
    coda.current.push(...files.map((file, k) => ({ file, tipo, i: totale.current + k })))
    totale.current += files.length
    const nuove = files.map((f): Riga => ({ nome: f.name, stato: 'attesa', percento: 0 }))
    setRighe((l) => (daCapo ? nuove : [...l, ...nuove]))
    if (lavora.current) return
    lavora.current = true
    const avvisa = (e: BeforeUnloadEvent): void => e.preventDefault()
    window.addEventListener('beforeunload', avvisa)
    for (let c = coda.current.shift(); c; c = coda.current.shift()) {
      const { file, i } = c
      segna(i, { stato: 'carico' })
      try {
        const r = await invia(file, c.tipo, (p) => segna(i, { percento: p }))
        segna(i, { stato: r.giaPresente ? 'presente' : 'fatto', percento: 100 })
      } catch (e) {
        segna(i, { stato: 'errore', errore: (e as Error).message })
      }
    }
    window.removeEventListener('beforeunload', avvisa)
    lavora.current = false
  }

  const finiti = righe.filter((r) => r.stato === 'fatto' || r.stato === 'presente').length
  const errori = righe.filter((r) => r.stato === 'errore')
  const adesso = righe.find((r) => r.stato === 'carico')
  const t = TIPI.find((x) => x.tipo === tipo)!

  return (
    <div className="carica">
      <div className="section-title">Carica musica, jingle e spot</div>
      <div className="row">
        {TIPI.map((x) => (
          <button key={x.tipo} className={tipo === x.tipo ? 'primary' : ''} onClick={() => setTipo(x.tipo)}>
            {x.nome}
          </button>
        ))}
      </div>
      <div
        className={`carica-zona ${sopra ? 'sopra' : ''}`}
        onDragOver={(e) => {
          e.preventDefault()
          setSopra(true)
        }}
        onDragLeave={() => setSopra(false)}
        onDrop={(e) => {
          e.preventDefault()
          setSopra(false)
          void aggiungi([...e.dataTransfer.files])
        }}
      >
        <p>{t.spiega}</p>
        <button className="primary big-ish" onClick={() => scelta.current?.click()}>
          Scegli i file da caricare
        </button>
        <p className="hint">Puoi sceglierne tanti insieme, o trascinarli qui. Vanno bene mp3, m4a, aac, flac, ogg, opus e wav.</p>
        <input
          ref={scelta}
          type="file"
          multiple
          hidden
          accept="audio/*,.mp3,.m4a,.aac,.flac,.ogg,.opus,.wav"
          onChange={(e) => {
            const f = [...(e.target.files ?? [])]
            e.target.value = ''
            void aggiungi(f)
          }}
        />
      </div>
      {righe.length > 0 && (
        <div className={`banner inline-banner ${adesso ? 'warn' : errori.length ? 'error' : 'ok'}`} role="status">
          {adesso
            ? `Carico ${finiti + errori.length + 1} di ${righe.length}: ${adesso.nome} (${adesso.percento}%). Non chiudere questa pagina.`
            : `Caricati ${finiti} file su ${righe.length}.`}
          {errori.map((r, i) => (
            <div key={i}>
              ✗ {r.nome}: {r.errore}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
