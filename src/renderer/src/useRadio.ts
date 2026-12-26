import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PlayoutEngine, restoreAndPersistMode, type PlayoutHost, type PlayoutSnapshot } from '../../core/playout'
import type { ScheduledEvent, Settings, Track } from '../../core/types'
import { DEFAULT_SETTINGS } from '../../core/types'
import type { PonteStatus } from '../../main/ponte'
import { impostaLettore, precarica, PreviewPlayer, WebAudioBackend } from './audio'
import { UplinkCapture } from './uplinkCapture'
import { riaggancia, type Riaggancio } from './riaggancio'
import { tieniSveglia } from './schedaSveglia'
import { cosaSuona, type InOnda } from '../../core/titoloParlato'
import { executeRemote, toRemoteState } from '../../core/remote'

const api = window.radio

/** Chiave del profilo di rotazione: cambia quando cambia la fascia (o le sue regole). */
function rotationKey(s: Pick<Settings, 'rotationProfile'>): string {
  return JSON.stringify(s.rotationProfile ?? null)
}
// Mix DJ: i file interi li legge il processo principale (più affidabile di fetch() sull'indirizzo media://)
impostaLettore((url) => api.leggiMedia(url))

/** Crea una sola volta motore, uscita audio e preascolto, e li tiene allineati alle impostazioni. */
export function useRadio() {
  const backend = useMemo(() => new WebAudioBackend((t) => api.mediaUrl(t)), [])
  const preview = useMemo(() => new PreviewPlayer(), [])
  const capture = useMemo(() => new UplinkCapture(backend.ctx, backend.master, (pcm) => api.sendPcm(pcm)), [backend])
  const engineRef = useRef<PlayoutEngine | null>(null)
  /** Profilo di rotazione visto per ultimo (null = non ancora letto). */
  const rotationRef = useRef<string | null>(null)
  /** Cambio di rotazione: i brani accodati dalla fascia vecchia lasciano il posto a quelli della nuova. */
  const followRotation = (s: Settings): void => {
    const key = rotationKey(s)
    const changed = rotationRef.current != null && rotationRef.current !== key
    rotationRef.current = key
    if (!changed) return
    const removed = engineRef.current?.clearAutoQueue() ?? 0
    if (removed) {
      const name = s.rotationProfile?.name || 'rotazione normale'
      void api.registroRegia(`cambio di rotazione (${name}): tolti dalla coda ${removed} brani della fascia precedente`).catch(() => undefined)
    }
  }
  if (!engineRef.current) {
    const host: PlayoutHost = {
      fillQueue: (upcoming, count, endBy, from) =>
        api.fillQueue(
          upcoming.map((u) => ({ trackId: u.track.id, at: u.at.toISOString() })),
          count,
          endBy ? endBy.toISOString() : null,
          from ? from.toISOString() : null
        ),
      logStart: (track, at) => api.logStart(track, at.toISOString()),
      logEnd: (id, at, seconds) => api.logEnd(id, at.toISOString(), seconds),
      warn: (text) => void api.registroRegia(text).catch(() => undefined),
      prepare: (track) => {
        if (track.id > 0) void api.preparaBrano(track.id).catch(() => undefined)
        // il file intero in memoria: al cambio e mentre suona non si aspetta più il disco (puntate lunghe escluse)
        if (track.duration > 0 && track.duration <= 20 * 60) precarica(api.mediaUrl(track))
      },
      expandEvent: async (event) => {
        // brano in onda e prossimo, per gli annunci con la voce sintetica
        const snap = engineRef.current?.snapshot()
        const on = snap?.onAir.map((o) => o.track) ?? []
        const cur = on.find((t) => t.kind === 'music') ?? on.at(-1)
        const next = snap?.queue.find((q) => q.track.kind === 'music')?.track
        const steps = await api.expandEvent(event, {
          track: cur ? { title: cur.title, artist: cur.artist } : null,
          nextTrack: next ? { title: next.title, artist: next.artist } : null,
          // l'annuncio dice l'ora in cui va in onda (dopo il brano in corso), non quella in cui scatta l'evento
          startAt: engineRef.current?.eventStartEstimate(event).toISOString()
        })
        // un evento può aver cambiato il profilo di rotazione o acceso/spento il Mix DJ
        if (event.actions.some((a) => a.type === 'rotation' || a.type === 'djMix')) {
          const s = await api.getSettings()
          setSettings(s)
          followRotation(s)
          engineRef.current?.setOptions({ djMix: s.djMix, djMaxStretch: s.djMaxStretch, djStyles: s.djStyles, djLevel: s.djLevel })
        }
        return steps
      }
    }
    engineRef.current = new PlayoutEngine(backend, host, {
      crossfadeSeconds: DEFAULT_SETTINGS.crossfadeSeconds,
      targetLoudness: DEFAULT_SETTINGS.targetLoudness,
      autoQueueLength: DEFAULT_SETTINGS.autoQueueLength
    })
  }
  const engine = engineRef.current

  const [snapshot, setSnapshot] = useState<PlayoutSnapshot>(() => engine.snapshot())
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS)
  const [events, setEvents] = useState<ScheduledEvent[]>([])
  const [cartTracks, setCartTracks] = useState<(Track | null)[]>(Array(12).fill(null))
  const [audioError, setAudioError] = useState<string | null>(null)
  const [ponte, setPonte] = useState<PonteStatus | null>(null)
  const [captureError, setCaptureError] = useState<string | null>(null)

  useEffect(() => {
    void api.ponteStatus().then(setPonte)
    return api.onPonteStatus(setPonte)
  }, [])

  // chi è fuori va in onda alla fine del brano: il brano finisce per intero, senza il successivo sopra
  const esternaAttende = !!ponte?.esterna?.attesa
  useEffect(() => engine.setEsternaAttende(esternaAttende), [engine, esternaAttende])

  // stato della regia per il ponte (segnale di vita)
  const main = snapshotMain(snapshot)
  useEffect(() => {
    void api.ponteReport(main)
  }, [main.mode, main.onAir, main.suona, main.artist, main.title]) // eslint-disable-line react-hooks/exhaustive-deps

  // pannello remoto: stato inviato a ogni cambiamento e ogni secondo, comandi eseguiti sul motore
  const cartsRef = useRef(cartTracks)
  cartsRef.current = cartTracks
  useEffect(() => {
    // a ogni cambiamento il motore passa già la sua fotografia: non se ne calcola un'altra (5 volte al secondo)
    const push = (s?: PlayoutSnapshot): void => api.sendRemoteState(toRemoteState(s ?? engine.snapshot(), cartsRef.current, ''))
    const unsub = engine.subscribe(push)
    const t = setInterval(() => push(), 1000)
    return () => {
      unsub()
      clearInterval(t)
    }
  }, [engine])
  // cattura dell'audio da inviare: segue le impostazioni del ponte
  const captureKey = JSON.stringify([settings.ponte.enabled, settings.ponte.source, settings.ponte.inputDeviceId])
  useEffect(() => {
    const p = settings.ponte
    if (!p.enabled) {
      capture.stop()
      void api.ponteCapture(false, 0)
      setCaptureError(null)
      return
    }
    // l'ingresso che manca o si stacca si riprova da solo: appena il RodeCaster torna, torna anche l'audio
    const r = riaggancia(() => capture.start(p), {
      ok: () => {
        setCaptureError(null)
        void api.ponteCapture(true, backend.ctx.sampleRate)
      },
      errore: (e) => {
        void api.ponteCapture(false, 0)
        const motivo = e instanceof Error ? e.message : String(e)
        setCaptureError(
          p.source === 'ingresso'
            ? `L'ingresso audio scelto per il server non si apre: controlla che il RodeCaster sia acceso e collegato. La regia riprova da sola (${motivo})`
            : `Il collegamento al server non è partito. La regia riprova da sola; se resta così chiudila e riaprila (${motivo})`
        )
      }
    })
    capture.onStaccato = () => {
      void api.registroRegia("l'ingresso audio per il server si è staccato: la regia riprova da sola").catch(() => undefined)
      r.subito()
    }
    return () => {
      r.ferma()
      capture.onStaccato = () => {}
      // ferma anche un avvio ancora in corso: al prossimo giro ne parte uno solo
      capture.stop()
    }
  }, [captureKey, capture, backend]) // eslint-disable-line react-hooks/exhaustive-deps

  // ciclo del motore
  useEffect(() => {
    const unsub = engine.subscribe(setSnapshot)
    let busy = 0
    let warned = false
    const timer = setInterval(async () => {
      if (busy) {
        // un giro del motore fermo da più di un minuto: resta scritto nel registro per capire cosa lo tiene
        if (!warned && Date.now() - busy > 60_000) {
          warned = true
          void api.registroRegia('il motore della messa in onda è fermo da più di un minuto').catch(() => undefined)
        }
        return
      }
      busy = Date.now()
      try {
        await engine.tick()
      } catch (e) {
        void api.registroRegia(`errore nel motore della messa in onda: ${e instanceof Error ? e.message : String(e)}`).catch(() => undefined)
      } finally {
        if (warned) void api.registroRegia('il motore della messa in onda è ripartito').catch(() => undefined)
        busy = 0
        warned = false
      }
    }, 200)
    // la scheda audio che si sospende o si chiude da sola (RodeCaster staccato, Windows che cambia uscita):
    // la si risveglia e si riprova ogni 3 secondi finché non torna
    const smetti = tieniSveglia(backend.ctx, (riga) => void api.registroRegia(riga).catch(() => undefined))
    return () => {
      unsub()
      clearInterval(timer)
      smetti()
    }
  }, [engine, backend])

  /** Uscite audio scelte: se la scheda non c'è ancora (RodeCaster acceso dopo la regia) si riprova finché non torna. */
  const usciteRef = useRef<Riaggancio | null>(null)
  useEffect(() => () => usciteRef.current?.ferma(), [])

  const applySettings = useCallback(
    async (s: Settings) => {
      setSettings(s)
      followRotation(s)
      engine.setOptions({
        crossfadeSeconds: s.crossfadeSeconds,
        targetLoudness: s.targetLoudness,
        autoQueueLength: s.autoQueueLength,
        djMix: s.djMix,
        djMaxStretch: s.djMaxStretch,
        djStyles: s.djStyles,
        djLevel: s.djLevel
      })
      usciteRef.current?.ferma()
      usciteRef.current = riaggancia(
        async () => {
          await backend.setOutputDevice(s.outputDeviceId)
          await preview.setOutputDevice(s.previewDeviceId)
        },
        {
          ok: () => setAudioError(null),
          errore: () => setAudioError('La scheda audio scelta non è disponibile: controlla che il RodeCaster sia acceso e collegato. La regia riprova da sola.')
        }
      )
      const ids = s.cartwall.filter((x): x is number => x != null)
      const tracks = new Map((await api.getTracks(ids)).map((t) => [t.id, t]))
      setCartTracks(s.cartwall.map((id) => (id == null ? null : (tracks.get(id) ?? null))))
    },
    [engine, backend, preview]
  )

  const reloadEvents = useCallback(async (list?: ScheduledEvent[]) => {
    const ev = list ?? (await api.listEvents())
    setEvents(ev)
    engine.setEvents(ev)
  }, [engine])

  useEffect(() => {
    let cancelled = false
    let unfollow: (() => void) | null = null
    void api.getSettings().then((s) => {
      if (cancelled) return
      void applySettings(s)
      // modalità com'era alla chiusura (o al blackout), poi salvata a ogni cambio
      unfollow = restoreAndPersistMode(engine, s.playoutMode, (mode) => {
        setSettings((cur) => ({ ...cur, playoutMode: mode }))
        void api.saveSettings({ playoutMode: mode })
      })
    })
    void reloadEvents()
    return () => {
      cancelled = true
      unfollow?.()
    }
  }, [applySettings, reloadEvents, engine])

  const saveSettings = useCallback(
    async (patch: Partial<Settings>) => {
      // la modalità la salva solo il motore: una copia vecchia delle impostazioni (es. dalla scheda
      // Impostazioni) non deve riportarla indietro
      const { playoutMode: _mode, ...rest } = patch
      return applySettings(await api.saveSettings(rest))
    },
    [applySettings]
  )

  // comandi dal pannello remoto e da Telegram, eseguiti sul motore (anche eventi e rotazioni)
  useEffect(
    () =>
      api.onRemoteCommand((cmd, by) =>
        executeRemote(engine, cmd, {
          getTrack: (id) => api.getTrack(id),
          search: async (q) => (await api.search({ text: q, limit: 50 })).tracks,
          carts: () => cartsRef.current,
          replay: (programId, episodeId) => api.ponteReplay(programId, episodeId),
          playlists: {
            list: () => api.listPlaylists(),
            tracks: (id) => api.playlistTracks(id),
            add: async (id, ids) => {
              const n = await api.addToPlaylist(id, ids)
              window.dispatchEvent(new Event('regia-playlist'))
              return n
            },
            remove: async (itemId) => {
              await api.removeFromPlaylist(itemId)
              window.dispatchEvent(new Event('regia-playlist'))
            }
          },
          events: {
            listEvents: () => api.listEvents(),
            saveEvent: async (e) => {
              const list = await api.saveEvent(e)
              await reloadEvents(list)
              return list
            },
            deleteEvent: async (id) => {
              const list = await api.deleteEvent(id)
              await reloadEvents(list)
              return list
            },
            getSettings: () => api.getSettings(),
            saveSettings: async (patch) => {
              await saveSettings(patch)
            },
            runEvent: (e) => engine.runEvent(e),
            getTracks: (ids) => api.getTracks(ids),
            listGenres: () => api.listGenres(),
            listPlaylists: () => api.listPlaylists(),
            ai: {
              status: () => api.aiStatus(),
              generate: (description) => api.aiGenerate(description),
              cancel: () => api.aiCancelGenerate(),
              preview: (plan) => api.aiPreview(plan),
              exportText: (description) => api.aiExportText(description),
              apply: async (plan, replace) => {
                const list = await api.aiApply(plan, replace)
                await reloadEvents(list)
                return list
              }
            }
          }
        }, by)
      ),
    [engine, reloadEvents, saveSettings]
  )

  return { engine, backend, preview, snapshot, settings, saveSettings, events, reloadEvents, cartTracks, audioError, ponte, captureError }
}

export type Radio = ReturnType<typeof useRadio>

function snapshotMain(s: PlayoutSnapshot): { mode: 'auto' | 'manual'; onAir: boolean; suona: InOnda; artist: string; title: string } {
  const cur = s.onAir.at(-1)
  return { mode: s.mode, onAir: !!cur, suona: cosaSuona(s.onAir), artist: cur?.track.artist ?? '', title: cur?.track.title ?? '' }
}
