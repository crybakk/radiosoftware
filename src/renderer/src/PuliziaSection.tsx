import { useEffect, useMemo, useState } from 'react'
import type { Track } from '../../core/types'
import type { EsitoPulizia } from '../../main/pulizia'
import type { AiTitoliStatus } from '../../main/aiTitoli'
import type { LibraryStatus } from '../../shared/api'
import { mmss } from './format'

const api = window.radio
/** Server standalone: niente AI locale, solo il file per Claude. */
const web = !!api.web

type Vista = 'controllare' | 'doppioni' | 'tolti'

/**
 * Pulizia della libreria: brani che non sembrano radiofonici, doppioni e brani tolti.
 * Niente si toglie da solo: scegli tu (anche tanti insieme) e i file restano sul PC.
 */
export function PuliziaSection({ refreshKey, onChanged, status }: { refreshKey: string; onChanged: () => void; status: LibraryStatus | null }) {
  const [ai, setAi] = useState<AiTitoliStatus | null>(null)
  const [aiErr, setAiErr] = useState('')
  useEffect(() => {
    void api.aiTitoliStatus().then(setAi)
    return api.onAiTitoliStatus(setAi)
  }, [])
  const [aiMsg, setAiMsg] = useState('')
  /** Senza l'AI della regia: i titoli si fanno giudicare a Claude in chat, una parte alla volta. */
  const titoliExport = async (): Promise<void> => {
    setAiErr('')
    setAiMsg('')
    try {
      const r = await api.titoliExport()
      if (r)
        setAiMsg(
          `File salvato: ${r.file} (${r.brani} brani). Mandalo a Claude in chat; poi salva la sua risposta in un file e premi "Importa risposta".` +
            (r.restanti > 0 ? ` Dopo restano ${r.restanti} brani: li esporti nella prossima parte.` : '')
        )
    } catch (e) {
      setAiErr((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }
  const titoliImport = async (): Promise<void> => {
    setAiErr('')
    setAiMsg('')
    try {
      const r = await api.titoliImport()
      if (!r) return
      setAi(await api.aiTitoliStatus())
      setN((x) => x + 1)
      setAiMsg(
        `Risposta importata: ${r.segnalati} ${r.segnalati === 1 ? 'brano segnalato' : 'brani segnalati'}, li trovi in "Da controllare".` +
          (!r.parteCompleta ? ' Nella risposta mancava "parte": gli altri brani di quel file restano da controllare.' : '') +
          (r.restanti > 0 ? ` Restano ${r.restanti} brani: premi di nuovo "Esporta per Claude" per la prossima parte.` : ' Tutti i titoli sono stati controllati.')
      )
    } catch (e) {
      setAiErr((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }
  const aiStart = async (rifai: boolean): Promise<void> => {
    setAiErr('')
    try {
      setAi(await api.aiTitoliStart(rifai))
    } catch (e) {
      setAiErr((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }
  // brani nuovi segnalati dall'AI o dall'ascolto dei live: la lista si aggiorna
  const liveKey = status ? Math.floor(status.liveChecked / 200) : 0
  const [vista, setVista] = useState<Vista>('controllare')
  const [controllare, setControllare] = useState<{ tracks: (Track & { motivo: string })[]; total: number } | null>(null)
  const [doppioni, setDoppioni] = useState<{ gruppi: { tieni: number; tracks: Track[] }[]; total: number } | null>(null)
  const [tolti, setTolti] = useState<{ tracks: (Track & { origPath: string })[]; total: number } | null>(null)
  const [q, setQ] = useState('')
  const [sel, setSel] = useState<Set<number>>(new Set())
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [n, setN] = useState(0)
  /** Brani tolti per i finti applausi del primo controllo dei live (si possono rimettere con un pulsante). */
  const [fintiApplausi, setFintiApplausi] = useState(0)

  useEffect(() => {
    void api.daControllare().then(setControllare)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey, n, ai?.flagged, ai?.running, liveKey, status?.liveChecking])
  useEffect(() => {
    void api.doppioni().then(setDoppioni)
  }, [refreshKey, n])
  useEffect(() => {
    void api.toltiPerFintiApplausi().then(setFintiApplausi)
  }, [refreshKey, n])
  useEffect(() => {
    const t = setTimeout(() => void api.toltiDallaLibreria(q).then(setTolti), 150)
    return () => clearTimeout(t)
  }, [refreshKey, n, q])

  // Cambiando vista si riparte da zero. Quando invece si aggiorna solo la libreria (succede da sola ogni pochi minuti)
  // restano sia i brani già scelti sia l'esito dell'ultima operazione: prima sparivano tutti e due.
  useEffect(() => {
    setSel(new Set())
    setMsg(null)
  }, [vista])
  // nei doppioni sono già scelte le copie da togliere: si rifà solo se i gruppi sono cambiati
  const gruppi = vista === 'doppioni' ? JSON.stringify(doppioni?.gruppi.map((g) => [g.tieni, ...g.tracks.map((t) => t.id)]) ?? []) : ''
  useEffect(() => {
    if (gruppi) setSel(new Set((JSON.parse(gruppi) as number[][]).flatMap(([tieni, ...ids]) => ids.filter((id) => id !== tieni))))
  }, [gruppi])

  const visibili: number[] = useMemo(() => {
    if (vista === 'controllare') return controllare?.tracks.map((t) => t.id) ?? []
    if (vista === 'doppioni') return doppioni?.gruppi.flatMap((g) => g.tracks.map((t) => t.id)) ?? []
    return tolti?.tracks.map((t) => t.id) ?? []
  }, [vista, controllare, doppioni, tolti])

  const toggle = (id: number): void => {
    const s = new Set(sel)
    if (s.has(id)) s.delete(id)
    else s.add(id)
    setSel(s)
  }
  const tutti = visibili.length > 0 && visibili.every((id) => sel.has(id))

  const esegui = async (fn: () => Promise<EsitoPulizia | number>, cosa: string): Promise<void> => {
    setBusy(true)
    setMsg(null)
    try {
      const r = await fn()
      const fatti = typeof r === 'number' ? r : r.fatti
      const errori = typeof r === 'number' ? [] : r.errori
      setMsg({
        kind: errori.length ? 'error' : 'ok',
        text: `${cosa}: ${fatti} ${fatti === 1 ? 'brano' : 'brani'}.` + (errori.length ? ` Problemi: ${errori.slice(0, 5).join('; ')}${errori.length > 5 ? ` e altri ${errori.length - 5}` : ''}` : '')
      })
      setSel(new Set())
      setN((x) => x + 1)
      onChanged()
    } catch (e) {
      setMsg({ kind: 'error', text: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  const ids = [...sel]

  const riga = (t: Track, extra: React.ReactNode, cls = ''): React.ReactNode => (
    <li key={t.id} className={cls}>
      <input type="checkbox" checked={sel.has(t.id)} onChange={() => toggle(t.id)} aria-label={`Seleziona ${t.title}`} />
      <div className="t-main" onClick={() => toggle(t.id)}>
        <div className="t-title">{t.title || '(senza titolo)'}</div>
        <div className="t-artist">
          {t.artist}
          {extra}
        </div>
        <div className="hint file-path">{t.path}</div>
      </div>
      <div className="t-dur">
        {mmss(t.duration)}
        {t.bitrate ? <div className="hint">{t.bitrate} kbps</div> : null}
      </div>
    </li>
  )

  return (
    <section className="panel pulizia" data-sezione="pulizia" data-titolo="Pulizia della libreria">
      <div className="section-title">Pulizia della libreria</div>
      <p className="hint">
        Qui trovi i brani che non sembrano adatti alla messa in onda (titoli tipo "Track 01", live@, nomi di file al posto
        del titolo, live e interviste) e i doppioni. Niente si toglie da solo: scegli tu. I file restano {web ? 'sul server' : 'sul PC'}; se vuoi, li
        sposto nella sottocartella "_Tolti dalla libreria" della cartella musica, così li cancelli a mano quando vuoi.
      </p>
      <div className="pulizia-auto">
        <div>
          <b>Live dal suono</b>: la regia ascolta l'inizio e la fine di ogni brano e segnala quelli con applausi o
          pubblico.{' '}
          {status && status.liveTotal > 0 && (
            <span className="hint">
              Ascoltati {status.liveChecked} di {status.liveTotal}
              {status.liveChecking ? ' (in corso, dopo analisi e impronte)' : status.liveChecked < status.liveTotal ? ' (parte dopo analisi e impronte)' : ''}.
            </span>
          )}
          {status && status.liveTotal > 0 && (
            <div className="progress thin">
              <div className="progress-fill" style={{ width: `${(status.liveChecked / Math.max(1, status.liveTotal)) * 100}%` }} />
            </div>
          )}
        </div>
        <div>
          {web ? (
            <>
              <b>Titoli</b>: Claude legge artista, titolo e cartella e segnala quelli che non sembrano canzoni (mix, karaoke, parlato,
              registrazioni...).{' '}
              {ai && ai.total > 0 && (
                <span className="hint">
                  Letti {ai.done} di {ai.total}.
                </span>
              )}
            </>
          ) : (
            <>
              <b>Titoli con l'AI</b>: l'AI della regia legge artista, titolo e cartella e segnala quelli che non sembrano
              canzoni (mix, karaoke, parlato, registrazioni...). Lavora in background, puoi fermarla e riprendere.{' '}
              {ai && ai.total > 0 && (
                <span className="hint">
                  Letti {ai.done} di {ai.total}
                  {ai.running ? `, segnalati ${ai.flagged} finora` : ''}.
                </span>
              )}
              {ai && ai.total > 0 && (ai.running || ai.done > 0) && (
                <div className="progress thin">
                  <div className="progress-fill" style={{ width: `${(ai.done / Math.max(1, ai.total)) * 100}%` }} />
                </div>
              )}
              <div className="row">
                {ai?.running ? (
                  <button className="small" onClick={() => void api.aiTitoliStop()}>
                    Ferma l'AI
                  </button>
                ) : (
                  <>
                    <button className="small primary" disabled={!!ai && ai.done >= ai.total} onClick={() => void aiStart(false)}>
                      {ai && ai.done > 0 ? "Continua l'analisi con l'AI" : "Analizza i titoli con l'AI"}
                    </button>
                    {ai && ai.done > 0 && (
                      <button className="small ghost" onClick={() => void aiStart(true)} title="Rilegge tutti i titoli da capo">
                        Rifai da capo
                      </button>
                    )}
                  </>
                )}
              </div>
            </>
          )}
          <div className="row">
            <span className="hint">{web ? 'Falli' : 'Oppure falli'} controllare a Claude in chat:</span>
            <button className="small" disabled={!!ai?.running} onClick={() => void titoliExport()}>
              Esporta per Claude
            </button>
            <button className="small" disabled={!!ai?.running} onClick={() => void titoliImport()}>
              Importa risposta
            </button>
          </div>
          {(aiErr || ai?.error) && <div className="banner error inline-banner">{aiErr || ai?.error}</div>}
          {aiMsg && <div className="banner ok inline-banner">{aiMsg}</div>}
        </div>
      </div>

      {fintiApplausi > 0 && (
        <div className="banner warn inline-banner">
          {fintiApplausi === 1 ? 'Un brano era stato tolto' : `${fintiApplausi} brani erano stati tolti`} dalla libreria perché la
          vecchia ricerca dei live li aveva segnalati per sbaglio (finti applausi). Rimettendoli, la regia li riascolta con il
          controllo nuovo: se qualcuno è davvero un live, torna in "Da controllare".
          <div className="row">
            <button className="small primary" disabled={busy} onClick={() => void esegui(() => api.rimettiFintiApplausi(), 'Rimessi in libreria')}>
              Rimettili in libreria
            </button>
          </div>
        </div>
      )}

      <div className="row">
        <button className={vista === 'controllare' ? 'primary' : ''} onClick={() => setVista('controllare')}>
          Da controllare ({controllare?.total ?? '…'})
        </button>
        <button className={vista === 'doppioni' ? 'primary' : ''} onClick={() => setVista('doppioni')}>
          Doppioni ({doppioni?.total ?? '…'} gruppi)
        </button>
        <button className={vista === 'tolti' ? 'primary' : ''} onClick={() => setVista('tolti')}>
          Tolti dalla libreria ({tolti?.total ?? '…'})
        </button>
      </div>

      {vista === 'tolti' && <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cerca tra i brani tolti" />}

      <div className="row label-bar">
        <label className="check">
          <input type="checkbox" checked={tutti} onChange={() => setSel(tutti ? new Set() : new Set(visibili))} />
          <span>{tutti ? 'Deseleziona tutti' : 'Seleziona tutti'}</span>
        </label>
        <span className="hint">{sel.size} selezionati</span>
        {vista !== 'tolti' ? (
          <>
            <button className="small danger" disabled={busy || !sel.size} onClick={() => void esegui(() => api.togliDallaLibreria(ids), 'Tolti dalla libreria')}>
              Togli dalla libreria
            </button>
            <button
              className="small danger"
              disabled={busy || !sel.size}
              onClick={() => void esegui(() => api.spostaNegliScarti(ids), 'Tolti e spostati in "_Tolti dalla libreria"')}
              title='Il file va nella sottocartella "_Tolti dalla libreria" della sua cartella musica: lo cancelli a mano quando vuoi'
            >
              Togli e sposta il file negli scarti
            </button>
            <button
              className="small"
              disabled={busy || !sel.size}
              onClick={() => void esegui(() => api.segnaRadiofonico(ids), 'Segnati come a posto')}
              title="Restano in libreria e non compaiono più qui"
            >
              Va bene così
            </button>
          </>
        ) : (
          <button className="small primary" disabled={busy || !sel.size} onClick={() => void esegui(() => api.rimettiInLibreria(ids), 'Rimessi in libreria')}>
            Rimetti in libreria
          </button>
        )}
      </div>
      {msg && <div className={`banner ${msg.kind === 'ok' ? 'ok' : 'error'} inline-banner`}>{msg.text}</div>}

      <ul className="track-list pulizia-list">
        {vista === 'controllare' &&
          (controllare?.tracks.length ? (
            controllare.tracks.map((t) => riga(t, <span className="tag">{t.motivo}</span>))
          ) : (
            <li className="hint">Nessun brano da controllare.</li>
          ))}
        {vista === 'controllare' && controllare && controllare.total > controllare.tracks.length && (
          <li className="hint">Mostrati i primi {controllare.tracks.length} di {controllare.total}: togline un po' e compaiono gli altri.</li>
        )}
        {vista === 'doppioni' &&
          (doppioni?.gruppi.length ? (
            doppioni.gruppi.map((g) => (
              <li key={`g${g.tieni}`} className="gruppo">
                <ul className="track-list">
                  {g.tracks.map((t) =>
                    riga(t, t.id === g.tieni ? <span className="tag ok">da tenere</span> : <span className="tag">copia</span>, t.id === g.tieni ? 'tieni' : '')
                  )}
                </ul>
              </li>
            ))
          ) : (
            <li className="hint">Nessun doppione.</li>
          ))}
        {vista === 'tolti' &&
          (tolti?.tracks.length ? (
            tolti.tracks.map((t) => riga(t, t.origPath ? <span className="tag">file negli scarti</span> : <span className="tag">file al suo posto</span>))
          ) : (
            <li className="hint">Nessun brano tolto.</li>
          ))}
      </ul>
      {vista === 'doppioni' && (
        <p className="hint">
          Per ogni gruppo ho già selezionato le copie da togliere e lasciato quella con la qualità migliore (poi quella già
          analizzata, poi la più lunga). Cambia la selezione se preferisci un'altra copia. "Va bene così" su un gruppo lo
          toglie da questa lista.
        </p>
      )}
    </section>
  )
}
