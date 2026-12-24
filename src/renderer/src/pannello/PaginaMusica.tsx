/**
 * Pagina Musica del pannello nel server standalone (richiesta di cristian, 24/12/2026: deve poter lavorare senza
 * regia). Sono le schermate della regia che servono a preparare la radio; la messa in onda resta nel motore.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { PonteStatus } from '../../../main/ponte'
import type { Settings, Track } from '../../../core/types'
import { PreviewPlayer } from '../audio'
import { BackupSection } from '../BackupSection'
import { ConfermaProvider } from '../Conferma'
import { cleanError } from '../errori'
import { LibraryView } from '../LibraryView'
import { LogView } from '../LogView'
import { PlaylistBox, StellaPlaylist, usePlaylists } from '../Playlists'
import { SettingsView } from '../SettingsView'
import { TrackSearch } from '../TrackSearch'
import { PreviewContext } from '../VoiceSection'
import { CaricaMusica } from './CaricaMusica'
import { chiama, MotoreAssente } from './ponteWeb'

type Scheda = 'libreria' | 'playlist' | 'jingle' | 'registro' | 'impostazioni' | 'backup'

const SCHEDE: { id: Scheda; nome: string }[] = [
  { id: 'libreria', nome: 'Libreria' },
  { id: 'playlist', nome: 'Playlist' },
  { id: 'jingle', nome: 'Tasti jingle' },
  { id: 'registro', nome: 'Registro e SIAE' },
  { id: 'impostazioni', nome: 'Impostazioni' },
  { id: 'backup', nome: 'Backup' }
]

interface RadioWeb {
  settings: Settings
  saveSettings: (p: Partial<Settings>) => Promise<void>
  preview: PreviewPlayer
}

export function PaginaMusica() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [assente, setAssente] = useState('')
  const [errore, setErrore] = useState('')
  const [scheda, setScheda] = useState<Scheda>('libreria')
  const preview = useMemo(() => new PreviewPlayer(), [])

  // il motore può essere in avvio (dopo un aggiornamento o un ripristino): si riprova da soli
  useEffect(() => {
    let viva = true
    let daLeggere = true
    let t: ReturnType<typeof setTimeout>
    const prova = async (): Promise<void> => {
      try {
        // le impostazioni si rileggono solo aprendo una scheda o al ritorno del motore: a metà di una modifica no
        if (daLeggere) {
          const s = await chiama<Settings>('getSettings')
          if (!viva) return
          setSettings(s)
          daLeggere = false
        } else await chiama('restoredFrom')
        if (viva) setAssente('')
      } catch (e) {
        if (viva) setAssente(cleanError(e))
        daLeggere = true
      }
      if (viva) t = setTimeout(() => void prova(), 10_000)
    }
    void prova()
    return () => {
      viva = false
      clearTimeout(t)
    }
  }, [scheda])

  // un'azione non riuscita si dice sempre, anche dove la schermata della regia non se lo aspetta
  useEffect(() => {
    const f = (e: PromiseRejectionEvent): void => {
      e.preventDefault()
      if (e.reason instanceof MotoreAssente) setAssente(e.reason.message)
      else setErrore(cleanError(e.reason))
    }
    window.addEventListener('unhandledrejection', f)
    return () => window.removeEventListener('unhandledrejection', f)
  }, [])

  const grande = !!settings?.testoGrande
  useEffect(() => {
    document.documentElement.classList.toggle('testo-grande', grande)
  }, [grande])

  const saveSettings = useCallback(async (p: Partial<Settings>) => setSettings(await chiama<Settings>('saveSettings', p)), [])

  return (
    <ConfermaProvider>
      <PreviewContext.Provider value={preview}>
        <div className="app">
          <header className="topbar">
            <a className="torna" href="/dashboard">
              ← Pannello
            </a>
            <nav className="tabs">
              {SCHEDE.map((s) => (
                <button key={s.id} className={scheda === s.id ? 'active' : ''} onClick={() => setScheda(s.id)}>
                  {s.nome}
                </button>
              ))}
            </nav>
          </header>
          {assente && <div className="banner warn">{assente} Riprovo da sola.</div>}
          {errore && (
            <div className="banner error">
              Non riuscito: {errore}{' '}
              <button className="small" onClick={() => setErrore('')}>
                Chiudi
              </button>
            </div>
          )}
          <main>{settings ? <Contenuto scheda={scheda} radio={{ settings, saveSettings, preview }} /> : !assente && <p className="hint attesa">Un momento…</p>}</main>
        </div>
      </PreviewContext.Provider>
    </ConfermaProvider>
  )
}

function Contenuto({ scheda, radio }: { scheda: Scheda; radio: RadioWeb }) {
  // la libreria resta montata: cambiando scheda un caricamento in corso non si perde di vista
  return (
    <>
      <div className="scheda" hidden={scheda !== 'libreria'}>
        <LibraryView radio={radio} carica={<CaricaMusica />} />
      </div>
      {scheda === 'playlist' && <SchedaPlaylist radio={radio} />}
      {scheda === 'jingle' && <SchedaJingle radio={radio} />}
      {scheda === 'registro' && <LogView />}
      {scheda === 'impostazioni' && <SettingsView radio={radio} />}
      {scheda === 'backup' && <SchedaBackup />}
    </>
  )
}

function Ascolta({ preview, track }: { preview: PreviewPlayer; track: Track }) {
  const [, aggiorna] = useState(0)
  const attivo = preview.trackId === track.id && preview.playing
  return (
    <button
      className={`small ${attivo ? 'on' : ''}`}
      title="Ascolta qui, senza mandarlo in onda"
      onClick={async () => {
        if (attivo) preview.stop()
        else await preview.play(window.radio.mediaUrl(track), track.id, track.cueIn)
        aggiorna((n) => n + 1)
      }}
    >
      {attivo ? '■ Ferma' : '🎧'}
    </button>
  )
}

function SchedaPlaylist({ radio }: { radio: RadioWeb }) {
  const pl = usePlaylists()
  const regia = useMemo(
    () => ({
      // un brano alla volta: "Tutta in coda" deve mantenere l'ordine
      engine: {
        enqueue: (() => {
          let ultimo: Promise<unknown> = Promise.resolve()
          return (t: Track, posto?: number) => {
            const p = ultimo.catch(() => undefined).then(() => chiama('accoda', t.id, posto === 0 ? 'next' : 'end'))
            ultimo = p
            // un errore arriva alla pagina (unhandledrejection)
            void p
          }
        })()
      },
      snapshot: { queue: [] }
    }),
    []
  )
  return (
    <div className="settings-view">
      <p className="hint">
        Le playlist si mettono in coda da qui o dal pannello, e si possono usare negli eventi. Per crearne una: Altro → Nuova playlist.
      </p>
      <div className="due-colonne">
        <section className="panel">
          <div className="section-title">Le tue playlist</div>
          <PlaylistBox radio={regia} pl={pl} preview={(t) => <Ascolta preview={radio.preview} track={t} />} />
        </section>
        <section className="panel">
          <div className="section-title">Cerca i brani da aggiungere {pl.current ? `a «${pl.current.name}»` : ''}</div>
          <TrackSearch
            sceltaRapida
            actions={(t) => (
              <>
                <Ascolta preview={radio.preview} track={t} />
                <StellaPlaylist pl={pl} track={t} />
              </>
            )}
          />
        </section>
      </div>
    </div>
  )
}

function SchedaJingle({ radio }: { radio: RadioWeb }) {
  const tasti = radio.settings.cartwall
  const [brani, setBrani] = useState<Map<number, Track>>(new Map())
  const [scelgo, setScelgo] = useState<number | null>(null)
  useEffect(() => {
    const ids = tasti.filter((x): x is number => x != null)
    void window.radio.getTracks(ids).then((l) => setBrani(new Map(l.map((t) => [t.id, t]))))
  }, [tasti])
  const assegna = async (posto: number, id: number | null): Promise<void> => {
    await radio.saveSettings({ cartwall: tasti.map((x, i) => (i === posto ? id : x)) })
    setScelgo(null)
  }
  return (
    <div className="settings-view">
      <section className="panel">
        <div className="section-title">Tasti jingle</div>
        <p className="hint">
          Sono i tasti che nel pannello mandano subito in onda un jingle. Premi un tasto per scegliere cosa suona. I jingle si caricano
          da Libreria.
        </p>
        <ol className="tasti-jingle">
          {tasti.map((id, i) => {
            const t = id == null ? undefined : brani.get(id)
            return (
              <li key={i}>
                <button className={t ? '' : 'vuoto'} onClick={() => setScelgo(i)}>
                  {i + 1}. {t ? t.title : 'vuoto'}
                </button>
                {t && <Ascolta preview={radio.preview} track={t} />}
              </li>
            )
          })}
        </ol>
      </section>
      {scelgo != null && (
        <div className="modal" onClick={() => setScelgo(null)}>
          <div className="modal-body" onClick={(e) => e.stopPropagation()}>
            <div className="section-title">
              Tasto {scelgo + 1}: scegli un jingle
              <button className="small" onClick={() => void assegna(scelgo, null)}>
                Svuota tasto
              </button>
              <button className="small" onClick={() => setScelgo(null)}>
                Chiudi
              </button>
            </div>
            <TrackSearch
              kind="jingle"
              autoFocus
              actions={(t) => (
                <>
                  <Ascolta preview={radio.preview} track={t} />
                  <button className="small primary" onClick={() => void assegna(scelgo, t.id)}>
                    Assegna
                  </button>
                </>
              )}
            />
          </div>
        </div>
      )}
    </div>
  )
}

function SchedaBackup() {
  const [st, setSt] = useState<PonteStatus | null>(null)
  const [da, setDa] = useState<string | null>(null)
  const [spenti, setSpenti] = useState<string[]>([])
  useEffect(() => {
    void window.radio.ponteStatus().then(setSt)
    void window.radio.restoredFrom().then(setDa)
    void window.radio.restoredEventsOff().then(setSpenti)
    return window.radio.onPonteStatus(setSt)
  }, [])
  return (
    <div className="settings-view">
      {da && (
        <div className="banner ok inline-banner">
          Backup ripristinato: la musica va avanti con i dati di quel giorno.
          {spenti.length > 0 && ` Per sicurezza sono stati spenti gli eventi con un comando esterno: ${spenti.join(', ')}. Riaccendili da Eventi e rotazioni.`}
        </div>
      )}
      <BackupSection st={st} />
    </div>
  )
}
