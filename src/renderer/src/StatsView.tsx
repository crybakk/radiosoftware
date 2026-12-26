import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ListenerStats } from '../../core/ponteClient'
import { cleanError } from './errori'
import { Riquadri } from './Riquadri'

/**
 * Ascoltatori: gli stessi dati del pannello remoto, letti dal ponte (Icecast principale e secondario,
 * un campione al minuto, storico di un anno).
 */

const isoDay = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const num = (n: number): string => (Math.round(n * 10) / 10).toLocaleString('it-IT')

/** Massimo dell'asse: 4 righe con passo tondo (1, 2, 5 × 10^n). */
function niceMax(v: number): number {
  const raw = Math.max(1, v / 4)
  const p = 10 ** Math.floor(Math.log10(raw))
  return ([1, 2, 5, 10].map((m) => m * p).find((x) => x >= raw) ?? raw) * 4
}

interface Tip {
  x: number
  y: number
  content: ReactNode
}

function Tooltip({ tip }: { tip: Tip | null }) {
  if (!tip) return null
  return (
    <div className="viz-tip" style={{ left: `${tip.x}%`, top: `${tip.y}%` }}>
      {tip.content}
    </div>
  )
}

function Grid({ max, y, L, R, W }: { max: number; y: (v: number) => number; L: number; R: number; W: number }) {
  return (
    <>
      {[0, 1, 2, 3, 4].map((i) => {
        const v = (max / 4) * i
        return (
          <g key={i}>
            <line className="viz-grid" x1={L} x2={W - R} y1={y(v)} y2={y(v)} />
            <text x={L - 6} y={y(v) + 4} textAnchor="end">
              {num(v)}
            </text>
          </g>
        )
      })}
    </>
  )
}

function LineChart({ r }: { r: ListenerStats }) {
  const W = 800, H = 240, L = 36, R = 10, T = 10, B = 24
  const [hover, setHover] = useState<number | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const max = niceMax(Math.max(1, ...r.series.map((p) => p.peak)))
  const half = (r.step * 60_000) / 2
  const x = (t: number): number => L + ((t - r.from) / (r.to - r.from)) * (W - L - R)
  const y = (v: number): number => T + (1 - v / max) * (H - T - B)
  const week = r.to - r.from > 2 * 86_400_000
  const ticks: number[] = []
  const month = r.to - r.from > 8 * 86_400_000
  for (let t = r.from; t < r.to; t += month ? 5 * 86_400_000 : week ? 86_400_000 : 3 * 3600_000) ticks.push(t)
  // segmenti separati dove mancano i dati
  const runs: (typeof r.series)[] = []
  for (const p of r.series) {
    const last = runs.at(-1)?.at(-1)
    if (!last || p.t - last.t > r.step * 60_000 * 1.5) runs.push([p])
    else runs.at(-1)!.push(p)
  }
  const line = runs.map((run) => `M${run.map((p) => `${x(p.t + half).toFixed(1)},${y(p.avg).toFixed(1)}`).join('L')}`).join('')
  const area = runs
    .map((run) => `M${x(run[0].t + half)},${y(0)}L${run.map((p) => `${x(p.t + half).toFixed(1)},${y(p.avg).toFixed(1)}`).join('L')}L${x(run.at(-1)!.t + half)},${y(0)}Z`)
    .join('')
  const p = hover === null ? null : r.series[hover]
  const label = (t: number): string =>
    new Date(t).toLocaleString('it-IT', week ? { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit' })
  const move = (e: React.PointerEvent): void => {
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect || !r.series.length) return
    const t = r.from + ((((e.clientX - rect.left) / rect.width) * W - L) / (W - L - R)) * (r.to - r.from)
    let best = 0
    r.series.forEach((q, i) => {
      if (Math.abs(q.t - t) < Math.abs(r.series[best].t - t)) best = i
    })
    setHover(best)
  }
  return (
    <div className="viz">
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Ascoltatori nel periodo">
        <Grid max={max} y={y} L={L} R={R} W={W} />
        {ticks.map((t) => (
          <text key={t} x={x(t) + (week ? 4 : 0)} y={H - 6} textAnchor={week ? 'start' : 'middle'}>
            {month
              ? new Date(t).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' })
              : week
              ? new Date(t).toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric' })
              : new Date(t).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}
          </text>
        ))}
        <path className="viz-area" d={area} />
        <path className="viz-line" d={line} />
        {p && (
          <>
            <line className="viz-cross" x1={x(p.t + half)} x2={x(p.t + half)} y1={T} y2={H - B} />
            <circle className="viz-dot" cx={x(p.t + half)} cy={y(p.avg)} r={4} />
          </>
        )}
        <rect x={L} y={T} width={W - L - R} height={H - T - B} fill="transparent" onPointerMove={move} onPointerDown={move} onPointerLeave={() => setHover(null)} />
      </svg>
      <Tooltip
        tip={
          p && {
            x: (x(p.t + half) / W) * 100,
            y: (y(p.avg) / H) * 100,
            content: (
              <>
                {label(p.t)}
                <b>{num(p.avg)} in media</b>
                picco {p.peak} · principale {num(p.a)}
                {p.b !== null && ` · secondario ${num(p.b)}`}
              </>
            )
          }
        }
      />
    </div>
  )
}

function HourChart({ hours }: { hours: ListenerStats['byHour'] }) {
  const W = 800, H = 200, L = 36, R = 10, T = 10, B = 22
  const [hover, setHover] = useState<number | null>(null)
  const max = niceMax(Math.max(1, ...hours.map((h) => h.avg)))
  const y = (v: number): number => T + (1 - v / max) * (H - T - B)
  const bw = (W - L - R) / 24
  const h = hover === null ? null : hours[hover]
  return (
    <div className="viz">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Media degli ascoltatori per ora del giorno">
        <Grid max={max} y={y} L={L} R={R} W={W} />
        {hours.map((b) => {
          const bx = L + b.hour * bw + 1
          const w = bw - 2
          const top = y(b.avg)
          const height = Math.max(0, y(0) - top)
          const rr = Math.min(4, height, w / 2)
          const d = height > 0 ? `M${bx},${y(0)}V${top + rr}Q${bx},${top} ${bx + rr},${top}H${bx + w - rr}Q${bx + w},${top} ${bx + w},${top + rr}V${y(0)}Z` : ''
          return (
            <g key={b.hour}>
              <path className={`viz-bar ${hover === b.hour ? 'dim' : ''}`} d={d} />
              {b.hour % 3 === 0 && (
                <text x={bx + w / 2} y={H - 6} textAnchor="middle">
                  {b.hour}
                </text>
              )}
              <rect x={bx - 1} y={T} width={bw} height={H - T - B} fill="transparent" onPointerEnter={() => setHover(b.hour)} onPointerLeave={() => setHover(null)} />
            </g>
          )
        })}
      </svg>
      <Tooltip
        tip={
          h && {
            x: ((L + h.hour * bw + bw / 2) / W) * 100,
            y: (y(h.avg) / H) * 100,
            content: (
              <>
                dalle {String(h.hour).padStart(2, '0')}:00
                <b>{num(h.avg)} in media</b>
                picco {h.peak}
              </>
            )
          }
        }
      />
    </div>
  )
}

type Row = { name: string; n: number }

/** Elenco con barre orizzontali (paesi, città, app...). */
function Bars({ rows, unit }: { rows: Row[]; unit: string }) {
  if (!rows.length) return <div className="hint">Nessun dato in questo periodo.</div>
  const max = Math.max(1, ...rows.map((r) => r.n))
  const sum = rows.reduce((n, r) => n + r.n, 0)
  return (
    <div className="hbars">
      {rows.map((r) => (
        <div className="hbar" key={r.name} title={`${r.name}: ${r.n} ${unit}`}>
          <span className="name">{r.name}</span>
          <span className="n">
            {r.n} · {Math.round((r.n / sum) * 100)}%
          </span>
          <div className="track">
            <div className="fill" style={{ width: `${(r.n / max) * 100}%` }} />
          </div>
        </div>
      ))}
    </div>
  )
}

function sinceText(t: number): string {
  const min = Math.max(0, Math.round((Date.now() - t) / 60_000))
  if (min < 1) return 'meno di un minuto'
  if (min < 60) return `${min} min`
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`
}

/** Chi sta ascoltando adesso: quanti per flusso e una riga per ascoltatore (diretta o puntata). */
function Live({ r }: { r: ListenerStats }) {
  const a = r.adesso
  if (!a) return null
  return (
    <section className="panel" data-sezione="adesso" data-titolo="Chi sta ascoltando adesso">
      <div className="section-title">Chi sta ascoltando adesso</div>
      {a.byStream.length > 0 && <Bars rows={a.byStream} unit="ascoltatori" />}
      <table className="table">
        <thead>
          <tr>
            <th>Cosa</th>
            <th>Da dove</th>
            <th>Con cosa</th>
            <th>Flusso</th>
            <th>Da</th>
          </tr>
        </thead>
        <tbody>
          {a.rows.map((x, i) => (
            <tr key={i}>
              <td>{x.program ? `${x.what} (${x.program})` : x.what}</td>
              <td>{x.place || '–'}</td>
              <td>
                {x.app} · {x.device}
              </td>
              <td>{x.stream}</td>
              <td>{sinceText(x.since)}</td>
            </tr>
          ))}
          {!a.rows.length && (
            <tr>
              <td colSpan={5} className="hint">
                Nessuno sta ascoltando in questo momento.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <div className="hint">Per chi ascolta l&apos;indirizzo MP3 la città si sa solo quando smette di ascoltare.</div>
    </section>
  )
}

function Details({ r }: { r: ListenerStats }) {
  const d = r.dettagli
  if (!d)
    return (
      <section className="panel" data-sezione="chi-ascolta" data-titolo="Chi ascolta">
        <div className="section-title">Chi ascolta</div>
        <div className="hint">Aggiorna il server per vedere da dove e con cosa ascoltano.</div>
      </section>
    )
  const since = d.since ? new Date(`${d.since}T12:00`).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' }) : null
  return (
    <>
      <section className="panel" data-sezione="chi-ascolta" data-titolo="Chi ascolta">
        <div className="section-title">Chi ascolta</div>
        <div className="tiles">
          <div className="tile">
            <div className="v">{d.listeners}</div>
            <div className="l">ascoltatori diversi</div>
          </div>
          <div className="tile">
            <div className="v">{d.newListeners}</div>
            <div className="l">nuovi</div>
          </div>
          <div className="tile">
            <div className="v">{d.returning}</div>
            <div className="l">abituali (già sentiti prima)</div>
          </div>
          <div className="tile">
            <div className="v">{num(d.avgMinutes)} min</div>
            <div className="l">durata media di un ascolto</div>
          </div>
        </div>
        <div className="hint">
          {since ? `Dettagli raccolti dal ${since}. ` : 'I dettagli si raccolgono da adesso: i primi compaiono quando qualcuno finisce di ascoltare. '}
          {d.bots > 0 &&
            `Tolti ${d.bots} collegamenti di bot (programmi automatici, non persone${d.botNames?.length ? `: ${d.botNames.slice(0, 3).map((b) => b.name).join(', ')}` : ''}). `}
          {r.posizioni === false && "Le città non sono ancora disponibili: il server sta scaricando l'elenco (qualche minuto)."}
        </div>
      </section>
      <section className="panel stats-two" data-sezione="da-dove" data-titolo="Da dove">
        <div>
          <div className="section-title">Da dove: paesi</div>
          <Bars rows={d.countries} unit="ascoltatori" />
        </div>
        <div>
          <div className="section-title">Da dove: città (indicative)</div>
          <Bars rows={d.cities} unit="ascoltatori" />
        </div>
      </section>
      <section className="panel stats-two" data-sezione="con-cosa" data-titolo="Con cosa">
        <div>
          <div className="section-title">Con cosa ascoltano</div>
          <Bars rows={d.apps} unit="ascoltatori" />
        </div>
        <div>
          <div className="section-title">Dispositivo</div>
          <Bars rows={d.devices} unit="ascoltatori" />
        </div>
      </section>
      <section className="panel stats-two" data-sezione="quanto" data-titolo="Quanto restano">
        <div>
          <div className="section-title">Quanto dura un ascolto</div>
          <Bars rows={d.durations} unit="ascolti" />
        </div>
        <div>
          <div className="section-title">Indirizzo usato</div>
          <Bars rows={d.streams} unit="ascoltatori" />
        </div>
      </section>
      <section className="panel" data-sezione="puntate" data-titolo="Puntate ascoltate">
        <div className="section-title">Puntate ascoltate (on demand)</div>
        <table className="table">
          <thead>
            <tr>
              <th>Puntata</th>
              <th>Programma</th>
              <th>Ascoltatori</th>
              <th>Ascolti</th>
              <th>Ascolto medio</th>
            </tr>
          </thead>
          <tbody>
            {(d.episodes ?? []).map((e) => (
              <tr key={e.id}>
                <td>{e.title}</td>
                <td>{e.program}</td>
                <td>{e.listeners}</td>
                <td>{e.plays}</td>
                <td>{e.avgText ?? '–'}</td>
              </tr>
            ))}
            {!d.episodes?.length && (
              <tr>
                <td colSpan={5} className="hint">
                  Nessuna puntata ascoltata in questo periodo.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        <div className="hint">
          Ascolto medio: quanto si ferma chi ascolta e che parte della puntata sente. Lo misura la pagina delle puntate della radio; "–" vuol dire che non c'è ancora nessun ascolto misurato.
        </div>
        <div className="section-title">Per programma</div>
        <Bars rows={(d.episodePrograms ?? []).map((p) => ({ name: p.avgMinutes ? `${p.title} · in media ${p.avgText}` : p.title, n: p.listeners }))} unit="ascoltatori" />
      </section>
      <div className="hint">
        Gli indirizzi IP degli ascoltatori non vengono conservati. Le città sono indicative (chi usa il telefono può risultare nella città del suo operatore). Posizioni: IP Geolocation by
        DB-IP (db-ip.com).
      </div>
    </>
  )
}

export function StatsView() {
  const [kind, setKind] = useState<'giorno' | 'settimana' | 'mese'>('giorno')
  const [saving, setSaving] = useState<string | null>(null)
  const [date, setDate] = useState(isoDay(new Date()))
  const [r, setR] = useState<ListenerStats | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    const load = (): void =>
      void window.radio
        .ponteListeners(kind, date)
        .then((x) => {
          if (!alive) return
          setR(x)
          setError(null)
        })
        .catch((e: unknown) => alive && setError(cleanError(e)))
    load()
    const t = setInterval(load, 60_000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [kind, date])

  const shift = (dir: number): void => {
    const d = new Date(`${date}T12:00:00`)
    if (kind === 'mese') d.setMonth(d.getMonth() + dir, 1)
    else d.setDate(d.getDate() + dir * (kind === 'settimana' ? 7 : 1))
    setDate(isoDay(d))
  }
  const save = (formato: 'excel' | 'pdf'): void => {
    setSaving(formato === 'pdf' ? 'Preparo il PDF…' : 'Preparo il file Excel…')
    void window.radio
      .ponteListenersExport(formato, kind, date)
      .then((f) => setSaving(f ? `Salvato: ${f}` : null))
      .catch((e: unknown) => setSaving(`Non riuscito: ${cleanError(e)}`))
  }
  const now = r?.now ? r.now.a + (r.now.b ?? 0) : null
  const when = (t: number): string =>
    new Date(t).toLocaleString('it-IT', kind === 'giorno' ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

  return (
    <Riquadri className="stats-view" chiave="ascoltatori" nome="Ascoltatori">
      <section className="panel" data-sezione="ascoltatori" data-titolo="Ascoltatori">
        <div className="section-title">Ascoltatori</div>
        <div className="row">
          <button className={kind === 'giorno' ? 'primary' : ''} onClick={() => setKind('giorno')}>
            Giorno
          </button>
          <button className={kind === 'settimana' ? 'primary' : ''} onClick={() => setKind('settimana')}>
            Settimana
          </button>
          <button className={kind === 'mese' ? 'primary' : ''} onClick={() => setKind('mese')}>
            Mese
          </button>
          <button onClick={() => shift(-1)} aria-label="Periodo prima">
            ◀
          </button>
          <input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
          <button onClick={() => shift(1)} aria-label="Periodo dopo">
            ▶
          </button>
          <span className="stats-dl">
            <button onClick={() => save('excel')} title="Salva le statistiche del periodo in un file Excel">
              ⬇ Excel
            </button>
            <button onClick={() => save('pdf')} title="Salva un resoconto PDF del periodo, da stampare o mandare">
              ⬇ PDF
            </button>
          </span>
        </div>
        {saving && <div className="hint">{saving}</div>}
        {error && <div className="banner error">Statistiche non disponibili: {error}</div>}
        {r && (
          <>
            <div className="tiles">
              <div className="tile">
                <div className="v">{now ?? '–'}</div>
                <div className="l">adesso</div>
              </div>
              <div className="tile">
                <div className="v">{r.peak}</div>
                <div className="l">{r.peakAt ? `picco (${when(r.peakAt)})` : 'picco'}</div>
              </div>
              <div className="tile">
                <div className="v">{num(r.avg)}</div>
                <div className="l">media</div>
              </div>
              <div className="tile">
                <div className="v">{num(r.hours)}</div>
                <div className="l">ore di ascolto</div>
              </div>
            </div>
            <div className="hint">
              {r.now && `Adesso: ${r.now.a} sul principale${r.now.b === null ? '' : `, ${r.now.b} sul secondario`}. `}
              {r.secondary && r.now && r.now.b === null && "Gli ascoltatori del secondo server d'ascolto non si riescono a leggere (vedi la guida). "}
              {!r.series.length && 'Nessun dato in questo periodo.'}
            </div>
          </>
        )}
      </section>
      {r && kind === 'giorno' && date === isoDay(new Date()) && <Live r={r} />}
      {r && (
        <>
          <section className="panel" data-sezione="andamento" data-titolo="Andamento">
            <div className="section-title">
              {kind === 'mese' ? 'Andamento del mese (media ogni 6 ore)' : kind === 'settimana' ? 'Andamento della settimana (media per ora)' : 'Andamento del giorno (media ogni 10 minuti)'}
            </div>
            <LineChart r={r} />
          </section>
          <section className="panel" data-sezione="per-ora" data-titolo="Per ora del giorno">
            <div className="section-title">Per ora del giorno (media)</div>
            <HourChart hours={r.byHour} />
          </section>
          <section className="panel" data-sezione="per-programma" data-titolo="Per programma">
            <div className="section-title">Per programma</div>
            <table className="table">
              <thead>
                <tr>
                  <th>Programma</th>
                  <th>Media</th>
                  <th>Picco</th>
                  <th>Ore di ascolto</th>
                </tr>
              </thead>
              <tbody>
                {r.byProgram.map((p) => (
                  <tr key={p.id}>
                    <td>{p.title}</td>
                    <td>{num(p.avg)}</td>
                    <td>{p.peak}</td>
                    <td>{num(p.hours)}</td>
                  </tr>
                ))}
                {!r.byProgram.length && (
                  <tr>
                    <td colSpan={4} className="hint">
                      Nessun programma in onda in questo periodo.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </section>
          <Details r={r} />
        </>
      )}
    </Riquadri>
  )
}
