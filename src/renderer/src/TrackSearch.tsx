import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import type { CartellaLibreria } from '../../core/db'
import type { Track, TrackKind } from '../../core/types'
import { KIND_LABEL, mmss } from './format'
import { filtraArtisti, RIGA_ARTISTA, righeVisibili, scorriA } from './artisti'

interface Filtri {
  title: string
  artist: string
  album: string
  genre: string
  yearFrom: string
  yearTo: string
  sort: 'artista' | 'titolo' | 'anno' | 'durata' | 'aggiunti'
}
const VUOTI: Filtri = { title: '', artist: '', album: '', genre: '', yearFrom: '', yearTo: '', sort: 'artista' }

/** Ricerca veloce nella libreria con azioni per ogni brano. */
export function TrackSearch({
  kind,
  actions,
  placeholder = 'Cerca titolo o artista…',
  limit = 100,
  autoFocus,
  refreshKey,
  category,
  onResult,
  filters,
  selected,
  onToggle,
  sezione,
  sceltaRapida,
  doppioClic
}: {
  kind?: TrackKind
  actions: (t: Track) => ReactNode
  /** Per il riordino dei riquadri (vedi Riquadri.tsx). */
  sezione?: { id: string; titolo: string }
  placeholder?: string
  limit?: number
  autoFocus?: boolean
  /** Cambia quando la libreria è stata aggiornata, per ricaricare i risultati. */
  refreshKey?: unknown
  /** Solo i brani di questa categoria. */
  category?: string
  /** I brani mostrati (per agire su tutti insieme). */
  onResult?: (r: { tracks: Track[]; total: number }) => void
  /** Mostra i filtri per titolo, artista, album, genere, anno e l'ordine. */
  filters?: boolean
  /** Selezione multipla: brani scelti e cambio di un brano. */
  selected?: Set<number>
  onToggle?: (t: Track) => void
  /** Filtri sempre in vista per artista e cartella (selezione brani della pagina In onda). */
  sceltaRapida?: boolean
  /** Doppio clic su una riga (pagina In onda: mette il brano in coda), vedi doppioClic.ts. */
  doppioClic?: { gestore: (id: number) => (e: MouseEvent) => void; fatto: number | null; suggerimento: string }
}) {
  const [f, setF] = useState<Filtri>(VUOTI)
  const [showFilters, setShowFilters] = useState(false)
  const attivi = Object.entries(f).filter(([k, v]) => k !== 'sort' && v !== '').length
  const [text, setText] = useState('')
  const [kindFilter, setKindFilter] = useState<TrackKind | ''>(kind ?? '')
  const [result, setResult] = useState<{ tracks: Track[]; total: number }>({ tracks: [], total: 0 })
  // filtro per categoria o etichetta: solo se chi usa la ricerca non ne impone già una
  const showCatFilter = category === undefined && (kind === undefined || kind === 'music')
  const [catFilter, setCatFilter] = useState('')
  const [cats, setCats] = useState<{ name: string; count: number; mine: boolean }[]>([])
  const activeCategory = showCatFilter ? catFilter : category
  // filtri rapidi: artista (scelto dall'elenco = esatto, scritto a metà = contiene) e cartella
  const [artista, setArtista] = useState('')
  const [artisti, setArtisti] = useState<{ name: string; count: number }[]>([])
  const [cartella, setCartella] = useState('')
  const artistaEsatto = artisti.some((a) => a.name.toLowerCase() === artista.trim().toLowerCase())

  useEffect(() => {
    if (!sceltaRapida) return
    let cancelled = false
    void window.radio.artists().then((a) => {
      if (!cancelled) setArtisti(a)
    })
    return () => {
      cancelled = true
    }
  }, [sceltaRapida, refreshKey])

  useEffect(() => {
    if (!showCatFilter) return
    let cancelled = false
    void window.radio.categories().then((c) => {
      if (!cancelled) setCats(c)
    })
    return () => {
      cancelled = true
    }
  }, [showCatFilter, refreshKey])

  useEffect(() => {
    let cancelled = false
    const t = setTimeout(async () => {
      const r = await window.radio.search({
        text,
        kind: kindFilter || undefined,
        limit,
        category: activeCategory || undefined,
        title: f.title || undefined,
        artist: f.artist || (sceltaRapida && artista.trim() && !artistaEsatto ? artista.trim() : undefined),
        artistExact: sceltaRapida && artistaEsatto ? artista.trim() : undefined,
        folder: (sceltaRapida && cartella) || undefined,
        album: f.album || undefined,
        genre: f.genre || undefined,
        yearFrom: f.yearFrom ? Number(f.yearFrom) : null,
        yearTo: f.yearTo ? Number(f.yearTo) : null,
        sort: f.sort
      })
      if (!cancelled) {
        setResult(r)
        onResult?.(r)
      }
    }, 150)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, kindFilter, limit, refreshKey, activeCategory, f, artista, artistaEsatto, cartella])

  return (
    <div className="search" data-sezione={sezione?.id} data-titolo={sezione?.titolo}>
      <div className="search-bar">
        <input autoFocus={autoFocus} value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} />
        {!kind && (
          <select value={kindFilter} onChange={(e) => setKindFilter(e.target.value as TrackKind | '')}>
            <option value="">Tutto</option>
            {Object.entries(KIND_LABEL).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        )}
        {showCatFilter && (
          <select
            className={catFilter ? 'on' : ''}
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
            title="Mostra solo i brani di una categoria o di una tua etichetta"
          >
            <option value="">Tutte le categorie</option>
            {catFilter && !cats.some((c) => c.name === catFilter) && <option value={catFilter}>{catFilter}</option>}
            {cats.some((c) => c.mine) && (
              <optgroup label="★ Le tue etichette">
                {cats
                  .filter((c) => c.mine)
                  .map((c) => (
                    <option key={c.name} value={c.name}>
                      ★ {c.name} ({c.count})
                    </option>
                  ))}
              </optgroup>
            )}
            {cats.some((c) => !c.mine) && (
              <optgroup label="Categorie">
                {cats
                  .filter((c) => !c.mine)
                  .map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name} ({c.count})
                    </option>
                  ))}
              </optgroup>
            )}
          </select>
        )}
        {showCatFilter && catFilter && (
          <button className="small" onClick={() => setCatFilter('')} title="Togli il filtro categoria">
            ✕
          </button>
        )}
        {filters && (
          <button className={`small ${attivi ? 'on' : ''}`} onClick={() => setShowFilters(!showFilters)} title="Filtra per titolo, artista, album, genere, anno">
            Filtri{attivi ? ` (${attivi})` : ''} {showFilters ? '▴' : '▾'}
          </button>
        )}
      </div>
      {sceltaRapida && (
        <div className="search-rapida">
          <SceltaArtista value={artista} onChange={setArtista} artisti={artisti} />
          <FiltroCartella value={cartella} onChange={setCartella} refreshKey={refreshKey} />
        </div>
      )}
      {filters && showFilters && (
        <div className="search-filters">
          {(
            [
              ['title', 'Titolo'],
              ['artist', 'Artista'],
              ['album', 'Album'],
              ['genre', 'Genere o etichetta']
            ] as const
          ).map(([k, l]) => (
            <input key={k} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} placeholder={l} aria-label={l} />
          ))}
          <input type="number" className="anno" value={f.yearFrom} onChange={(e) => setF({ ...f, yearFrom: e.target.value })} placeholder="Anno dal" aria-label="Anno dal" />
          <input type="number" className="anno" value={f.yearTo} onChange={(e) => setF({ ...f, yearTo: e.target.value })} placeholder="Anno al" aria-label="Anno al" />
          <select value={f.sort} onChange={(e) => setF({ ...f, sort: e.target.value as Filtri['sort'] })} aria-label="Ordina per">
            <option value="artista">Ordina per artista</option>
            <option value="titolo">Ordina per titolo</option>
            <option value="anno">Più recenti per anno</option>
            <option value="durata">Più lunghi prima</option>
            <option value="aggiunti">Aggiunti di recente</option>
          </select>
          {attivi > 0 && (
            <button className="small" onClick={() => setF({ ...VUOTI, sort: f.sort })}>
              Togli i filtri
            </button>
          )}
        </div>
      )}
      <div className="search-count">
        {result.total > result.tracks.length ? `${result.tracks.length} di ${result.total}` : `${result.total} brani`}
        {doppioClic && result.tracks.length > 0 && <span className="hint-dc">{doppioClic.suggerimento}</span>}
      </div>
      <ul className="track-list">
        {result.tracks.map((t) => (
          <li
            key={t.id}
            className={`${selected?.has(t.id) ? 'selected' : ''} ${doppioClic?.fatto === t.id ? 'doppio-fatto' : ''}`}
            title={doppioClic?.suggerimento ? doppioClic.suggerimento.replace(/^doppio clic su un brano/, 'Doppio clic') : undefined}
            onDoubleClick={doppioClic ? doppioClic.gestore(t.id) : undefined}
          >
            {onToggle && (
              <input type="checkbox" checked={!!selected?.has(t.id)} onChange={() => onToggle(t)} aria-label={`Seleziona ${t.title}`} />
            )}
            <div className="t-main">
              <div className="t-title">{t.title}</div>
              <div className="t-artist">
                {sceltaRapida && t.artist ? (
                  <button className="link" title={`Mostra solo i brani di ${t.artist}`} onClick={() => setArtista(t.artist.trim())}>
                    {t.artist}
                  </button>
                ) : (
                  t.artist
                )}
                {t.kind !== 'music' && <span className="tag">{KIND_LABEL[t.kind]}</span>}
              </div>
            </div>
            <div className="t-dur">{mmss(t.duration)}</div>
            <div className="t-actions">{actions(t)}</div>
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * Scelta della cartella a scalini: prima le cartelle della libreria, poi (se ci sono) le sottocartelle
 * di quella scelta, e così via. Vale la cartella più in basso scelta, con tutte le sue sottocartelle.
 */
function FiltroCartella({ value, onChange, refreshKey }: { value: string; onChange: (v: string) => void; refreshKey?: unknown }) {
  // percorsi scelti, dal primo scalino all'ultimo
  const [scelte, setScelte] = useState<string[]>([])
  // sottocartelle già lette, per percorso ('' = cartelle della libreria)
  const [figli, setFigli] = useState<Record<string, CartellaLibreria[]>>({})

  useEffect(() => {
    setFigli({})
  }, [refreshKey])
  useEffect(() => {
    if (!value) setScelte([])
  }, [value])

  // con una sola cartella nella libreria si parte già dalle sue sottocartelle
  const radiceUnica = figli['']?.length === 1 ? figli[''][0].path : null
  const padri = [radiceUnica ?? '', ...scelte]
  useEffect(() => {
    let cancelled = false
    for (const p of ['', ...padri]) {
      if (figli[p]) continue
      void window.radio.cartelle(p || null).then((c) => {
        if (!cancelled) setFigli((prev) => ({ ...prev, [p]: c }))
      })
    }
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [padri.join('\n'), figli])

  const scegli = (livello: number, path: string): void => {
    const nuove = [...scelte.slice(0, livello), ...(path ? [path] : [])]
    setScelte(nuove)
    onChange(nuove.at(-1) ?? '')
  }

  return (
    <div className={`filtro-cartella ${value ? 'on' : ''}`}>
      <span>📁 Cartella</span>
      {padri.map((p, i) => {
        const opzioni = figli[p] ?? []
        // sotto l'ultima scelta mostra lo scalino solo se ci sono sottocartelle
        if (i > 0 && i === scelte.length && opzioni.length === 0) return null
        return (
          <select key={p || 'radice'} value={scelte[i] ?? ''} onChange={(e) => scegli(i, e.target.value)} aria-label={i === 0 ? 'Cartella' : 'Sottocartella'}>
            <option value="">{i === 0 ? 'tutte' : 'tutta la cartella'}</option>
            {opzioni.map((c) => (
              <option key={c.path} value={c.path}>
                {c.name} ({c.count})
              </option>
            ))}
          </select>
        )
      })}
      {value && (
        <button className="small" onClick={() => scegli(0, '')} title="Tutte le cartelle">
          ✕
        </button>
      )}
    </div>
  )
}

/** Spazio sopra e sotto le righe dell'elenco artisti (px), come il padding di `.elenco-artisti` nel CSS. */
const BORDO_ELENCO = 4

/**
 * Scelta dell'artista con un elenco tutto nostro che scorre (quello del browser, "datalist", nella regia
 * mostrava solo i primi nomi e non scorreva). Si scrive per restringere l'elenco, si sceglie con un clic
 * o con le frecce e Invio.
 */
function SceltaArtista({
  value,
  onChange,
  artisti
}: {
  value: string
  onChange: (v: string) => void
  artisti: { name: string; count: number }[]
}) {
  const [aperto, setAperto] = useState(false)
  const [evid, setEvid] = useState(0)
  const lista = useRef<HTMLUListElement | null>(null)
  // si scorre fino all'artista evidenziato solo se l'ha cambiato la tastiera (o il testo), non il mouse:
  // altrimenti una riga mezza visibile sotto il mouse farebbe scorrere l'elenco da solo
  const segui = useRef(true)
  // a elenco aperto con un artista già scelto si vedono tutti, non solo quello
  const [cerca, setCerca] = useState('')
  // con una libreria grande gli artisti sono migliaia: il filtro (senza accenti) si rifà solo se cambia il testo
  const trovati = useMemo(() => filtraArtisti(artisti, cerca), [artisti, cerca])

  // con migliaia di artisti si disegnano solo le righe che si vedono (più qualcuna intorno)
  const [scorrimento, setScorrimento] = useState(0)
  const [altezza, setAltezza] = useState(320)
  const { da, a } = righeVisibili(scorrimento - BORDO_ELENCO, altezza, trovati.length)

  // l'artista evidenziato (frecce della tastiera) resta sempre in vista
  useEffect(() => {
    const el = lista.current
    if (!el || !trovati.length) return
    const y = !segui.current ? null : scorriA(Math.min(evid, trovati.length - 1), el.scrollTop - BORDO_ELENCO, el.clientHeight - 2 * BORDO_ELENCO)
    if (y !== null) el.scrollTop = y + BORDO_ELENCO
    setScorrimento(el.scrollTop)
    setAltezza(el.clientHeight || 320)
  }, [evid, aperto, trovati])

  const scegli = (nome: string): void => {
    onChange(nome)
    setCerca('')
    setAperto(false)
  }

  return (
    <div className={`filtro-artista ${value ? 'on' : ''}`}>
      <span>🎤 Artista</span>
      <div className="scelta-artista">
        <input
          value={aperto ? cerca || value : value}
          onChange={(e) => {
            segui.current = true
            setCerca(e.target.value)
            onChange(e.target.value)
            setEvid(0)
            setAperto(true)
          }}
          onFocus={() => {
            segui.current = true
            setCerca('')
            setEvid(0)
            setAperto(true)
          }}
          onBlur={() => setAperto(false)}
          onKeyDown={(e) => {
            segui.current = true
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setAperto(true)
              setEvid((i) => Math.min(trovati.length - 1, i + 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setEvid((i) => Math.max(0, i - 1))
            } else if (e.key === 'Enter' && aperto && trovati[evid]) {
              e.preventDefault()
              scegli(trovati[evid].name)
            } else if (e.key === 'Escape') {
              setAperto(false)
            }
          }}
          placeholder={`tutti (${artisti.length})`}
          aria-label="Solo i brani di questo artista"
          role="combobox"
          aria-expanded={aperto}
        />
        <button
          className="small apri-artisti"
          tabIndex={-1}
          title="Mostra tutti gli artisti"
          // mousedown: non togliere il fuoco alla casella (chiuderebbe l'elenco)
          onMouseDown={(e) => {
            e.preventDefault()
            segui.current = true
            setCerca('')
            setAperto(!aperto)
          }}
        >
          ▾
        </button>
        {aperto && (
          <ul
            className="elenco-artisti"
            ref={lista}
            role="listbox"
            onScroll={(e) => setScorrimento(e.currentTarget.scrollTop)}
          >
            {trovati.length === 0 && <li className="vuoto">Nessun artista con queste lettere</li>}
            {/* lo spazio delle righe non disegnate, così la barra di scorrimento resta giusta */}
            {da > 0 && <li className="spazio" aria-hidden style={{ height: da * RIGA_ARTISTA }} />}
            {trovati.slice(da, a).map((art, j) => {
              const i = da + j
              return (
                <li
                  key={art.name}
                  role="option"
                  aria-selected={i === evid}
                  className={i === evid ? 'evid' : ''}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    scegli(art.name)
                  }}
                  onMouseEnter={() => {
                    segui.current = false
                    setEvid(i)
                  }}
                >
                  <span>{art.name}</span>
                  <span className="quanti">{art.count}</span>
                </li>
              )
            })}
            {a < trovati.length && <li className="spazio" aria-hidden style={{ height: (trovati.length - a) * RIGA_ARTISTA }} />}
          </ul>
        )}
      </div>
      {value && (
        <button className="small" onClick={() => scegli('')} title="Tutti gli artisti">
          ✕
        </button>
      )}
    </div>
  )
}
