import { useEffect, useState } from 'react'
import type { LogEntry } from '../../core/types'
import { KIND_LABEL, mmss } from './format'
import { SiaeSection } from './SiaeSection'
import { logRange } from './logRange'
import { Riquadri } from './Riquadri'

function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const SOURCE_LABEL: Record<string, string> = {
  regia: 'Regia',
  'flusso esterno': 'Flusso esterno',
  autonoma: 'Diretta autonoma',
  riserva: 'Riserva del server',
  esterna: 'Esterna'
}

/** Righe mostrate al massimo: un periodo lungo (decine di migliaia di passaggi) bloccava l'interfaccia. */
const MAX_RIGHE = 1000

export function LogView() {
  const today = isoDay(new Date())
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(today)
  const [entries, setEntries] = useState<LogEntry[]>([])
  const [saved, setSaved] = useState<string | null>(null)

  const range = logRange(from, to)

  useEffect(() => {
    // data cancellata o incompleta: resta l'ultimo elenco finché non è di nuovo valida
    if (!range) return
    const [a, b] = range
    // una risposta arrivata tardi (date cambiate nel frattempo) non sostituisce l'elenco nuovo
    let alive = true
    let t: ReturnType<typeof setInterval> | null = null
    const load = (): void =>
      void window.radio
        .listLog(a, b)
        .then((x) => {
          if (!alive) return
          setEntries(x)
          // periodo lungo: le righe mostrate (le prime) non cambiano più, non serve rileggerlo
          if (x.length > MAX_RIGHE && t) {
            clearInterval(t)
            t = null
          }
        })
        .catch(() => {})
    // si riaggiorna da solo solo un periodo che arriva a oggi: rileggere ogni 5 secondi tutto un periodo lungo
    // (anche un anno, o dall'anno "0002" mentre si scrive la data) bloccava a scatti la regia
    if (new Date(b).getTime() > Date.now()) t = setInterval(load, 5000)
    load()
    return () => {
      alive = false
      if (t) clearInterval(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to])

  const music = entries.filter((e) => e.kind === 'music')
  const incomplete = music.filter((e) => !e.composer || !e.siaeCode).length

  return (
    <Riquadri className="log-view" chiave="registro" nome="Registro">
      <SiaeSection />
      <section className="panel grow" data-sezione="registro" data-titolo="Registro di trasmissione">
        <div className="section-title">Registro di trasmissione</div>
        <div className="row">
          <label className="inline">
            Dal <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="inline">
            al <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          <button
            className="primary"
            disabled={!range}
            title={range ? undefined : 'Indica le date del periodo'}
            onClick={async () => {
              if (!range) return
              const [a, b] = range
              setSaved(await window.radio.exportLogCsv(a, b))
            }}
          >
            Esporta CSV
          </button>
          {saved && <span className="hint">Salvato in {saved}</span>}
        </div>
        <div className="hint">
          {entries.length} passaggi, di cui {music.length} brani musicali.
          {incomplete > 0 && ` ${incomplete} brani senza autori o codice SIAE: completali dalla scheda brano in Libreria.`}
        </div>
        <table className="table">
          <thead>
            <tr>
              <th>Ora</th>
              <th>Fonte</th>
              <th>Durata</th>
              <th>Tipo</th>
              <th>Titolo</th>
              <th>Interprete</th>
              <th>Autori</th>
              <th>Cod. SIAE</th>
            </tr>
          </thead>
          <tbody>
            {entries.slice(0, MAX_RIGHE).map((e) => (
              <tr key={e.id}>
                <td className="mono">
                  {new Date(e.startedAt).toLocaleString('it-IT', {
                    day: '2-digit',
                    month: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit'
                  })}
                </td>
                <td>{SOURCE_LABEL[e.source] ?? e.source}</td>
                <td className="mono">{e.endedAt ? mmss(e.playedSeconds) : 'in onda'}</td>
                <td>{KIND_LABEL[e.kind]}</td>
                <td>{e.title}</td>
                <td>{e.artist}</td>
                <td className={e.kind === 'music' && !e.composer ? 'missing' : ''}>{e.composer || '—'}</td>
                <td className={e.kind === 'music' && !e.siaeCode ? 'missing' : ''}>{e.siaeCode || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {entries.length > MAX_RIGHE && (
          <div className="hint">
            Mostrati i primi {MAX_RIGHE} passaggi su {entries.length}: per vederli tutti usa «Esporta CSV» o scegli un periodo più corto.
          </div>
        )}
      </section>
    </Riquadri>
  )
}
