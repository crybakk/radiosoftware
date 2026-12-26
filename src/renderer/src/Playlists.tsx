// Playlist tue stile RadioDJ (richiesta di cristian, 06/12/2026): elenchi di brani scelti a mano,
// da mettere in coda tutti insieme o da tenere a lato della ricerca brani come "preferiti" a portata di mano.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Playlist } from '../../core/db'
import type { Track } from '../../core/types'
import { KIND_LABEL, mmss } from './format'
import type { Radio } from './useRadio'
import { useConferma } from './Conferma'
import { clicSingolo, useDoppioClic } from './doppioClic'

const SCELTA = 'regia-playlist-scelta'

export interface StatoPlaylist {
  lists: Playlist[]
  /** Playlist mostrata a lato (e dove vanno i brani aggiunti con ★). */
  current: Playlist | null
  choose: (id: number) => void
  /** Cambia a ogni modifica: chi mostra i brani li rilegge. */
  version: number
  reload: () => Promise<void>
  /** Aggiunge brani alla playlist mostrata; restituisce quanti ne ha aggiunti. */
  add: (tracks: Track[]) => Promise<number>
}

export function usePlaylists(): StatoPlaylist {
  const [lists, setLists] = useState<Playlist[]>([])
  const [chosen, setChosen] = useState<number>(() => Number(localStorage.getItem(SCELTA)) || 0)
  const [version, setVersion] = useState(0)
  const reload = useCallback(async () => {
    setLists(await window.radio.listPlaylists())
    setVersion((v) => v + 1)
  }, [])
  useEffect(() => {
    void reload()
    // cambiate dal pannello remoto
    const f = (): void => void reload()
    window.addEventListener('regia-playlist', f)
    return () => window.removeEventListener('regia-playlist', f)
  }, [reload])
  const current = lists.find((p) => p.id === chosen) ?? lists[0] ?? null
  const choose = useCallback((id: number) => {
    setChosen(id)
    localStorage.setItem(SCELTA, String(id))
  }, [])
  const add = useCallback(
    async (tracks: Track[]) => {
      if (!current) return 0
      const n = await window.radio.addToPlaylist(
        current.id,
        tracks.filter((t) => t.id > 0).map((t) => t.id)
      )
      await reload()
      return n
    },
    [current, reload]
  )
  return { lists, current, choose, version, reload, add }
}

/** Pulsante ★ nella ricerca brani: mette il brano nella playlist mostrata a lato. */
export function StellaPlaylist({ pl, track }: { pl: StatoPlaylist; track: Track }) {
  const [fatto, setFatto] = useState<'' | 'si' | 'gia'>('')
  if (!pl.current || track.id <= 0) return null
  return (
    <button
      className={`small ${fatto === 'si' ? 'on' : ''}`}
      title={`Metti nella playlist «${pl.current.name}»`}
      onClick={async () => {
        const n = await pl.add([track])
        setFatto(n ? 'si' : 'gia')
        setTimeout(() => setFatto(''), 1500)
      }}
    >
      {fatto === 'si' ? '★ ✓' : fatto === 'gia' ? 'già c’è' : '★'}
    </button>
  )
}

/** Scheda "Le mie playlist" del selettore brani nella pagina In onda. */
export function PlaylistBox({
  radio,
  pl,
  preview
}: {
  radio: { engine: { enqueue: (t: Track, posto?: number) => unknown }; snapshot: Pick<Radio['snapshot'], 'queue'> }
  pl: StatoPlaylist
  preview: (t: Track) => React.ReactNode
}) {
  const { engine, snapshot } = radio
  const conferma = useConferma()
  const [items, setItems] = useState<{ itemId: number; track: Track }[]>([])
  const [altro, setAltro] = useState(false)
  const [nome, setNome] = useState<{ modo: 'nuova' | 'rinomina'; testo: string } | null>(null)
  const [msg, setMsg] = useState('')
  const current = pl.current
  // doppio clic su un brano della playlist: va in fondo alla coda (come nel selettore "Tutti i brani")
  const dc = useDoppioClic<number>((itemId) => {
    const it = items.find((x) => x.itemId === itemId)
    if (it) engine.enqueue(it.track)
  })

  useEffect(() => {
    let cancelled = false
    if (!current) {
      setItems([])
      return
    }
    void window.radio.playlistTracks(current.id).then((r) => {
      if (!cancelled) setItems(r)
    })
    return () => {
      cancelled = true
    }
  }, [current?.id, pl.version])

  const avvisa = (t: string): void => {
    setMsg(t)
    setTimeout(() => setMsg(''), 3000)
  }
  const tuttaInCoda = (): void => {
    for (const it of items) engine.enqueue(it.track)
    avvisa(`${items.length} brani messi in fondo alla coda`)
  }
  // "Crea" premuto due volte: una playlist sola
  const salvando = useRef(false)
  const salvaNome = async (): Promise<void> => {
    if (!nome || salvando.current) return
    salvando.current = true
    try {
      if (nome.modo === 'nuova') {
        const id = await window.radio.createPlaylist(nome.testo)
        pl.choose(id)
      } else if (current) {
        await window.radio.renamePlaylist(current.id, nome.testo)
      }
      setNome(null)
      setAltro(false)
      await pl.reload()
    } finally {
      salvando.current = false
    }
  }
  const cancella = async (): Promise<void> => {
    if (!current) return
    const ok = await conferma({
      titolo: `Cancellare la playlist «${current.name}»?`,
      testo: 'Si cancella solo l’elenco: i brani restano in libreria.',
      si: 'Sì, cancella la playlist'
    })
    if (!ok) return
    await window.radio.deletePlaylist(current.id)
    setAltro(false)
    await pl.reload()
  }
  const mettiLaCoda = async (): Promise<void> => {
    const n = await pl.add(snapshot.queue.map((q) => q.track))
    avvisa(n ? `${n} brani della coda messi nella playlist` : 'I brani in coda sono già tutti nella playlist')
    setAltro(false)
  }

  return (
    <div className="playlist-box">
          <div className="playlist-bar">
            <select
              value={current?.id ?? ''}
              onChange={(e) => pl.choose(Number(e.target.value))}
              aria-label="Playlist da mostrare"
            >
              {pl.lists.map((p) => (
                <option key={p.id} value={p.id}>
                  ★ {p.name} ({p.count})
                </option>
              ))}
            </select>
            <button className="small primary" disabled={!items.length} onClick={clicSingolo(tuttaInCoda)} title="Mette tutti i brani della playlist in fondo alla coda, nell'ordine">
              Tutta in coda
            </button>
            <button className={`small ${altro ? 'on' : ''}`} onClick={() => setAltro(!altro)} title="Nuova playlist, cambia nome, cancella">
              Altro {altro ? '▴' : '▾'}
            </button>
          </div>
          {altro && !nome && (
            <div className="playlist-bar">
              <button className="small" onClick={() => setNome({ modo: 'nuova', testo: '' })}>
                + Nuova playlist
              </button>
              <button className="small" disabled={!current} onClick={() => setNome({ modo: 'rinomina', testo: current?.name ?? '' })}>
                Cambia nome
              </button>
              {!window.radio.web && (
                <button className="small" disabled={!snapshot.queue.length} onClick={() => void mettiLaCoda()} title="Aggiunge alla playlist i brani che sono ora in coda">
                  Metti qui i brani in coda
                </button>
              )}
              <button className="small danger" disabled={!current} onClick={() => void cancella()}>
                Cancella playlist
              </button>
            </div>
          )}
          {nome && (
            <form
              className="playlist-bar"
              onSubmit={(e) => {
                e.preventDefault()
                void salvaNome()
              }}
            >
              <input
                autoFocus
                value={nome.testo}
                maxLength={60}
                onChange={(e) => setNome({ ...nome, testo: e.target.value })}
                placeholder={nome.modo === 'nuova' ? 'Nome della nuova playlist' : 'Nuovo nome'}
                aria-label="Nome della playlist"
              />
              <button type="submit" className="small primary">
                {nome.modo === 'nuova' ? 'Crea' : 'Salva'}
              </button>
              <button type="button" className="small" onClick={() => setNome(null)}>
                Annulla
              </button>
            </form>
          )}
          {msg && <div className="hint">{msg}</div>}
          {current && (
            <div className="search-count">
              {items.length} brani{items.length ? ` · ${mmss(items.reduce((s, it) => s + it.track.duration, 0))}` : ''}
              {items.length > 0 && <span className="hint-dc">doppio clic su un brano = in coda</span>}
            </div>
          )}
          {current && items.length === 0 && (
            <div className="empty">Playlist vuota: premi ★ accanto a un brano nella ricerca per metterlo qui.</div>
          )}
          <ul className="track-list">
            {items.map((it, i) => (
              <li
                key={it.itemId}
                className={dc.fatto === it.itemId ? 'doppio-fatto' : ''}
                title="Doppio clic: in coda"
                onDoubleClick={dc.gestore(it.itemId)}
              >
                <div className="t-main">
                  <div className="t-title">{it.track.title}</div>
                  <div className="t-artist">
                    {it.track.artist}
                    {it.track.kind !== 'music' && <span className="tag">{KIND_LABEL[it.track.kind]}</span>}
                  </div>
                </div>
                <div className="t-dur">{mmss(it.track.duration)}</div>
                <div className="t-actions">
                  {preview(it.track)}
                  <button className="small" title="Metti come prossimo" onClick={clicSingolo(() => void engine.enqueue(it.track, 0))}>
                    Prossimo
                  </button>
                  <button className="small primary" title="Aggiungi in fondo alla coda" onClick={clicSingolo(() => void engine.enqueue(it.track))}>
                    + Coda
                  </button>
                  <button
                    className="small"
                    disabled={i === 0}
                    title="Su nella playlist"
                    onClick={async () => {
                      await window.radio.movePlaylistItem(it.itemId, -1)
                      await pl.reload()
                    }}
                  >
                    ▲
                  </button>
                  <button
                    className="small"
                    disabled={i === items.length - 1}
                    title="Giù nella playlist"
                    onClick={async () => {
                      await window.radio.movePlaylistItem(it.itemId, 1)
                      await pl.reload()
                    }}
                  >
                    ▼
                  </button>
                  <button
                    className="small danger"
                    title="Togli dalla playlist (il brano resta in libreria)"
                    onClick={async () => {
                      await window.radio.removeFromPlaylist(it.itemId)
                      await pl.reload()
                    }}
                  >
                    ✕
                  </button>
                </div>
              </li>
            ))}
          </ul>
    </div>
  )
}

/** Nella Libreria: mette i brani selezionati in una playlist a scelta. */
export function AggiungiAPlaylist({ ids, onFatto }: { ids: number[]; onFatto: (msg: string) => void }) {
  const [lists, setLists] = useState<Playlist[]>([])
  const [id, setId] = useState(0)
  useEffect(() => {
    void window.radio.listPlaylists().then((l) => {
      setLists(l)
      setId((v) => v || Number(localStorage.getItem(SCELTA)) || l[0]?.id || 0)
    })
  }, [])
  if (!lists.length) return null
  const scelta = lists.find((p) => p.id === id) ?? lists[0]
  return (
    <>
      <select value={scelta.id} onChange={(e) => setId(Number(e.target.value))} aria-label="Playlist">
        {lists.map((p) => (
          <option key={p.id} value={p.id}>
            ★ {p.name}
          </option>
        ))}
      </select>
      <button
        className="small"
        onClick={async () => {
          const n = await window.radio.addToPlaylist(scelta.id, ids)
          onFatto(n ? `${n} brani messi in «${scelta.name}»` : `Erano già tutti in «${scelta.name}»`)
        }}
      >
        ★ Metti nella playlist
      </button>
    </>
  )
}
