import { useEffect, useState } from 'react'
import type { Canale, Impostazioni, ImpostazioniMixer, TipoUscita, Programma, StatoRegistrazioneLocale, StatoRegistrazioneProgrammi, StatoServer, LineaStato } from '../../shared/api'
import { MAX_CANALI, mixerMicrofoni, mixerRodecaster, nuovoCanale, type Rodecaster } from '../../shared/mixer'
import { Fader, Livello, useLivelli } from './Strumenti'
import { Player } from './Player'
import { dispositivi, type Motore } from './motore'
import { testoErrore } from './App'
import { ConfermaBottone } from './Conferma'

const api = window.esterna

function durata(ms: number): string {
  const t = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const s = t % 60
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s).padStart(2, '0')}`
}
const ora = (ms: number): string => new Date(ms).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
const mb = (b: number): string => `${(b / 1024 / 1024).toLocaleString('it-IT', { maximumFractionDigits: 0 })} MB`

/** Con il RodeCaster (19/12/2026): voce, microfoni e cuffie li regola lui; qui solo quello che arriva alla radio. */
function MixerEsterno({ imp, cambiaMixer, motore, rode }: { imp: Impostazioni; cambiaMixer: (m: ImpostazioniMixer) => void; motore: Motore; rode: Rodecaster | null }) {
  const m = imp.mixer
  const l = useLivelli(motore)
  const c = m.canali[0]
  const avanzate = imp.mostraAvanzate
  return (
    <section className="riquadro mixer">
      <h2>🎚 Il tuo {c?.nome || 'mixer'}</h2>
      {rode ? (
        <div className="nota">
          Microfoni e volumi li regoli sul {c?.nome || 'mixer'}, come sempre. Qui vedi quello che arriva alla radio: parlando, la barra si deve muovere.
        </div>
      ) : (
        <div className="errore">Il {c?.nome || 'mixer'} non risulta collegato al computer: controlla il cavo USB.</div>
      )}
      <div className="riga uscita">
        <span className="etichetta">Quello che va alla radio</span>
        <Livello valore={l.uscita} />
        {l.riduzione < -6 && <span className="limitatore attivo">Troppo forte: abbassa un po' il volume generale del {c?.nome || 'mixer'}</span>}
      </div>
      {c && motore.errori.get(c.id) && <div className="errore">{motore.errori.get(c.id)}</div>}
      {avanzate && c && <Fader db={c.volumeDb} onChange={(db) => cambiaMixer({ ...m, canali: [{ ...c, volumeDb: db }] })} avanzate />}
      <div className="nota">
        {m.cuffiaId
          ? `Lo studio lo senti nelle cuffie del ${c?.nome || 'mixer'} (canale "Chat"): se non lo senti, alza il cursore della Chat. La musica del player entra invece sul canale USB.`
          : `Il ${c?.nome || 'mixer'} non ha il canale "Chat" attivo: per non mandare l'eco in onda lo studio non si sente in cuffia. Attiva la Chat nell'app RØDE Central.`}
      </div>
      <ConfermaBottone className="piccolo" domanda="Usare i microfoni del computer invece del mixer?" si="Sì, i microfoni" onSi={() => cambiaMixer(mixerMicrofoni(m))}>
        Non uso il mixer
      </ConfermaBottone>
    </section>
  )
}

function Mixer({ imp, cambiaMixer, motore, rode }: { imp: Impostazioni; cambiaMixer: (m: ImpostazioniMixer) => void; motore: Motore; rode: Rodecaster | null }) {
  const m = imp.mixer
  const l = useLivelli(motore)
  const [ingressi, setIngressi] = useState<MediaDeviceInfo[]>([])
  const [, aggiorna] = useState(0)
  useEffect(() => {
    const leggi = (): void => void dispositivi().then((d) => setIngressi(d.ingressi))
    leggi()
    navigator.mediaDevices.addEventListener('devicechange', leggi)
    motore.onCambio = () => {
      leggi()
      aggiorna((n) => n + 1)
    }
    return () => navigator.mediaDevices.removeEventListener('devicechange', leggi)
  }, [motore])
  const canale = (c: Canale, p: Partial<Canale>): void => cambiaMixer({ ...m, canali: m.canali.map((x) => (x.id === c.id ? { ...x, ...p } : x)) })
  const avanzate = imp.mostraAvanzate
  return (
    <section className="riquadro mixer">
      <h2>🎚 Microfoni e audio</h2>
      {rode && (
        <div className="domanda-cuffia">
          <strong>Hai collegato un {rode.nome}.</strong>
          <span className="nota">Con il mixer è tutto più semplice: microfoni e cuffie li regoli sul {rode.nome}.</span>
          <div className="bottoni">
            <button className="primario" onClick={() => cambiaMixer(mixerRodecaster(m, rode))}>
              Usa il {rode.nome}
            </button>
          </div>
        </div>
      )}
      <div className="nota">Parla nel microfono: la barra colorata si deve muovere. Se resta ferma, scegli un altro microfono qui sotto.</div>
      <div className="strisce">
        {m.canali.map((c) => (
          <div key={c.id} className={`striscia ${c.muto ? 'muta' : ''}`}>
            <div className="riga">
              <input className="nome" value={c.nome} onChange={(e) => canale(c, { nome: e.target.value })} />
              <button className={`muto ${c.muto ? 'acceso' : ''}`} onClick={() => canale(c, { muto: !c.muto })} title={c.muto ? 'Premi per riaccendere il microfono' : 'Premi per spegnere il microfono'}>
                {c.muto ? '🔇 Spento: premi per accendere' : '🎙 Acceso'}
              </button>
            </div>
            <div className="riga">
              <select value={c.deviceId} onChange={(e) => canale(c, { deviceId: e.target.value })}>
                <option value="">Microfono predefinito</option>
                {ingressi.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || 'Ingresso senza nome'}
                  </option>
                ))}
              </select>
              {(avanzate || c.parte !== 'stereo') && (
                <select value={c.parte} onChange={(e) => canale(c, { parte: e.target.value as Canale['parte'] })} title="Quale ingresso della scheda audio">
                  <option value="stereo">Tutti e due gli ingressi</option>
                  <option value="sinistro">Solo ingresso 1</option>
                  <option value="destro">Solo ingresso 2</option>
                </select>
              )}
            </div>
            <Livello valore={l.canali.get(c.id) ?? 0} />
            <Fader db={c.volumeDb} onChange={(db) => canale(c, { volumeDb: db })} avanzate={avanzate} />
            {motore.errori.get(c.id) && <div className="errore">{motore.errori.get(c.id)}</div>}
            {m.canali.length > 1 && (
              <ConfermaBottone
                className="piccolo togli"
                domanda={`Togliere "${c.nome}"?`}
                si="Sì, togli"
                onSi={() => cambiaMixer({ ...m, canali: m.canali.filter((x) => x.id !== c.id) })}
              >
                Togli questo microfono
              </ConfermaBottone>
            )}
          </div>
        ))}
        {(avanzate || m.pc.attivo) && (
        <div className={`striscia pc ${!m.pc.attivo ? 'spenta' : m.pc.muto ? 'muta' : ''}`}>
          <div className="riga">
            <b className="nome">💻 Audio del computer</b>
            <label className="interruttore">
              <input type="checkbox" checked={m.pc.attivo} onChange={(e) => cambiaMixer({ ...m, pc: { ...m.pc, attivo: e.target.checked } })} /> Manda in onda
            </label>
          </div>
          {m.pc.attivo && (
            <>
              <div className="riga">
                <button className={`muto ${m.pc.muto ? 'acceso' : ''}`} onClick={() => cambiaMixer({ ...m, pc: { ...m.pc, muto: !m.pc.muto } })}>
                  {m.pc.muto ? '🔇 Spento: premi per accendere' : '🔊 Acceso'}
                </button>
                {avanzate && (
                  <label className="interruttore" title="Di solito no: l'audio del computer lo senti già dalle casse o dalle cuffie del computer">
                    <input type="checkbox" checked={m.pc.inCuffia} onChange={(e) => cambiaMixer({ ...m, pc: { ...m.pc, inCuffia: e.target.checked } })} /> Anche in cuffia
                  </label>
                )}
              </div>
              <Livello valore={l.pc} />
              <Fader db={m.pc.volumeDb} onChange={(db) => cambiaMixer({ ...m, pc: { ...m.pc, volumeDb: db } })} avanzate={avanzate} normale={-6} />
            </>
          )}
          <small>Per mandare in onda quello che suona sul computer (una musica, un video). Usa per la cuffia un'uscita diversa da quella del computer, se no va in onda anche quello che senti in cuffia.</small>
          {motore.errori.get('pc') && <div className="errore">{motore.errori.get('pc')}</div>}
        </div>
        )}
      </div>
      <div className="riga uscita">
        {m.canali.length < MAX_CANALI && (
          <button onClick={() => cambiaMixer({ ...m, canali: [...m.canali, nuovoCanale(m.canali.length + 1)] })}>+ Aggiungi un microfono</button>
        )}
        <span className="etichetta">Quello che va alla radio</span>
        <Livello valore={l.uscita} />
        {avanzate ? (
          <span className={`limitatore ${l.riduzione < -3 ? 'attivo' : ''}`} title="Il limitatore abbassa i picchi perché non distorca">
            Limitatore {l.riduzione < -0.5 ? `${l.riduzione.toFixed(0)} dB` : ''}
          </span>
        ) : (
          l.riduzione < -6 && <span className="limitatore attivo">Troppo forte: abbassa un po' il volume</span>
        )}
      </div>
    </section>
  )
}

/** Cuffia o altoparlanti: con gli altoparlanti, a microfono aperto, studio e propria voce si spengono (niente eco). */
function TipoCuffia({ m, cambiaMixer, motore }: { m: ImpostazioniMixer; cambiaMixer: (m: ImpostazioniMixer) => void; motore: Motore }) {
  const u = motore.uscitaCuffia()
  const scegli = (tipo: TipoUscita): void => {
    cambiaMixer({ ...m, tipiUscita: { ...m.tipiUscita, [u.nome]: tipo } })
  }
  if (!u.tipo) {
    return (
      <div className="domanda-cuffia">
        <strong>Stai usando una cuffia?</strong>
        <span className="nota">Se il suono esce dalle casse, mentre parli lo studio e la tua voce restano spenti, così non va in onda l'eco.</span>
        <div className="bottoni">
          <button className="primario" onClick={() => scegli('cuffia')}>
            🎧 Sì, una cuffia
          </button>
          <button onClick={() => scegli('altoparlanti')}>
            🔈 No, le casse
          </button>
        </div>
      </div>
    )
  }
  const altra: TipoUscita = u.tipo === 'cuffia' ? 'altoparlanti' : 'cuffia'
  return (
    <div className="nota">
      {u.tipo === 'cuffia' ? '🎧 Stai usando una cuffia.' : motore.ascoltoSpento ? '🔈 Stai usando le casse: mentre il microfono è aperto lo studio e la tua voce sono spenti, così non va in onda l\'eco.' : '🔈 Stai usando le casse: quando apri il microfono lo studio e la tua voce si spengono, così non va in onda l\'eco.'}{' '}
      <button className="piccolo" onClick={() => scegli(altra)}>
        {altra === 'cuffia' ? 'No, è una cuffia' : 'No, sono le casse'}
      </button>
    </div>
  )
}

function Cuffia({ imp, cambiaMixer, stato, motore }: { imp: Impostazioni; cambiaMixer: (m: ImpostazioniMixer) => void; stato: StatoServer | null; motore: Motore }) {
  const m = imp.mixer
  const [uscite, setUscite] = useState<MediaDeviceInfo[]>([])
  useEffect(() => {
    const leggi = (): void => void dispositivi().then((d) => setUscite(d.uscite))
    leggi()
    navigator.mediaDevices.addEventListener('devicechange', leggi)
    return () => navigator.mediaDevices.removeEventListener('devicechange', leggi)
  }, [])
  if (m.modo === 'mixer') {
    return (
      <section className="riquadro cuffia">
        <h2>🎧 Cuffia</h2>
        <label className="interruttore">
          <input type="checkbox" checked={m.ritorno} disabled={!m.cuffiaId} onChange={(e) => cambiaMixer({ ...m, ritorno: e.target.checked })} /> Senti lo studio in cuffia
          {m.ritorno && m.cuffiaId && (
            <span className="nota">{!stato?.regia && !motore.ritornoVeloce() ? ' (lo studio è spento)' : motore.ritornoInAscolto() ? ' (lo senti)' : ' (sta arrivando…)'}</span>
          )}
        </label>
        {m.ritorno && m.cuffiaId && (
          <label>
            Volume dello studio in cuffia
            <input type="range" min={0} max={1} step={0.01} value={m.ritornoVolume} onChange={(e) => cambiaMixer({ ...m, ritornoVolume: Number(e.target.value) })} />
          </label>
        )}
        <small>La tua voce in cuffia te la dà già il mixer, senza ritardo.</small>
      </section>
    )
  }
  return (
    <section className="riquadro cuffia">
      <h2>🎧 Cuffia</h2>
      <label>
        Dove è attaccata la cuffia
        <select value={m.cuffiaId} onChange={(e) => cambiaMixer({ ...m, cuffiaId: e.target.value })}>
          <option value="">Uscita predefinita del computer</option>
          {uscite.map((d) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || 'Uscita senza nome'}
            </option>
          ))}
        </select>
      </label>
      <TipoCuffia m={m} cambiaMixer={cambiaMixer} motore={motore} />
      <label>
        Volume della tua voce in cuffia
        <input type="range" min={0} max={1} step={0.01} value={m.cuffiaVolume} onChange={(e) => cambiaMixer({ ...m, cuffiaVolume: Number(e.target.value) })} />
      </label>
      <label className="interruttore">
        <input type="checkbox" checked={m.ritorno} onChange={(e) => cambiaMixer({ ...m, ritorno: e.target.checked })} /> Senti lo studio in cuffia
        {m.ritorno && (
          <span className="nota">
            {motore.ascoltoSpento ? ' (in pausa mentre parli)' : !stato?.regia && !motore.ritornoVeloce() ? ' (lo studio è spento)' : motore.ritornoInAscolto() ? ' (lo senti)' : ' (sta arrivando…)'}
          </span>
        )}
      </label>
      {m.ritorno && (
        <label>
          Volume dello studio in cuffia
          <input type="range" min={0} max={1} step={0.01} value={m.ritornoVolume} onChange={(e) => cambiaMixer({ ...m, ritornoVolume: Number(e.target.value) })} />
        </label>
      )}
      <small>
        In cuffia senti lo studio e chi parla dal pannello, così potete parlarvi. Non ascoltare la radio in cuffia: arriva in ritardo e confonde.
      </small>
    </section>
  )
}

function Registrazione({ imp, programmi, stato }: { imp: Impostazioni; programmi: Programma[]; stato: StatoServer | null }) {
  const avanzate = imp.mostraAvanzate
  const [s, setS] = useState<StatoRegistrazioneProgrammi | null>(null)
  const [loc, setLoc] = useState<StatoRegistrazioneLocale | null>(null)
  const [errore, setErrore] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now())
  const [scelta, setScelta] = useState(imp.programId ?? '')
  useEffect(() => {
    void api.registrazione().then(setS)
    void api.statoLocale().then(setLoc)
    const off = [api.onRegistrazione(setS), api.onLocale(setLoc)]
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => {
      for (const f of off) f()
      clearInterval(t)
    }
  }, [])
  useEffect(() => {
    if (!scelta && imp.programId) setScelta(imp.programId)
  }, [imp.programId, scelta])
  const esegui = <T,>(p: Promise<T>, then: (v: T) => void): void => {
    setErrore(null)
    p.then(then).catch((e: unknown) => setErrore(testoErrore(e)))
  }
  const c = s?.corrente
  const locale = loc?.attiva
  // la radio registra già da sola ogni diretta (19/12/2026): il riquadro si vede solo con le Avanzate o se c'è
  // una registrazione fatta a mano in corso o da mandare
  if (!avanzate && !c && !(locale && !loc?.automatica) && !s?.invii.length) return null
  return (
    <section className={`riquadro registrazione ${c || locale ? 'rec' : ''}`}>
      <h2>⏺ Registrazione</h2>
      {c ? (
        <>
          <div>
            <span className="punto-rec" /> Sto registrando <b>{c.title}</b> dalle {ora(c.startedAt)} ({durata(now - c.startedAt)}{avanzate ? `, ${mb(c.bytes)}` : ''})
          </div>
          <div className="nota">{c.startMark ? `La puntata comincia alle ${ora(c.startMark)}.` : 'La puntata comincia da sola quando premi IN ONDA.'}</div>
          <div className="riga">
            {avanzate && <button onClick={() => esegui(api.segnaInizio(), setS)}>📍 Segna inizio</button>}
            <ConfermaBottone className="pericolo" domanda="Il programma è finito? La registrazione si ferma." si="Sì, è finito" onSi={() => esegui(api.fineProgramma(), setS)}>
              ⏹ Programma finito
            </ConfermaBottone>
          </div>
          {c.problema && <div className="errore">{c.problema}</div>}
        </>
      ) : locale ? (
        <>
          <div>
            <span className="punto-rec" /> {loc?.automatica ? 'Copia di sicurezza sul computer' : 'Sto registrando sul computer'} dalle {loc?.inizio ? ora(loc.inizio) : ''} ({loc?.inizio ? durata(now - loc.inizio) : ''}{avanzate ? `, ${mb(loc?.byte ?? 0)}` : ''})
          </div>
          <div className="riga">
            <ConfermaBottone className="pericolo" domanda="Fermare la registrazione?" si="Sì, ferma" onSi={() => esegui(api.registraLocale(false), setLoc)}>
              ⏹ Ferma la registrazione
            </ConfermaBottone>
          </div>
          {loc?.problema && <div className="errore">{loc.problema}</div>}
        </>
      ) : (
        <>
          <div className="riga">
            <select value={scelta} onChange={(e) => setScelta(e.target.value)}>
              <option value="">Quale programma fai?</option>
              {programmi.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
            <button disabled={!scelta || stato?.collegamento !== 'collegato'} onClick={() => esegui(api.registra(scelta), setS)}>
              ⏺ Registra la puntata
            </button>
          </div>
          <div className="nota">
            La puntata si salva sulla radio e, per sicurezza, anche su questo computer. Quando hai finito premi "Programma finito": la puntata la trovi
            in "Puntate da rivedere" nel pannello. Di solito non serve: la radio registra già da sola ogni diretta.
          </div>
          <div className="riga">
            <button onClick={() => esegui(api.registraLocale(true), setLoc)} title="Un file sul computer, senza puntata sulla radio">💾 Registra solo sul computer</button>
            <button className="piccolo" onClick={() => void api.apriCartella()}>
              Apri la cartella
            </button>
          </div>
          {loc?.ultimo && <div className="nota">Ultima registrazione: {loc.ultimo}</div>}
        </>
      )}
      {s?.invii.map((x) => (
        <div key={x.file} className="nota">
          {x.title}: {x.stato === 'decidere' ? 'controllo se la radio ha la registrazione completa…' : `mando la registrazione alla radio${x.inviatiByte && avanzate ? ` (${mb(x.inviatiByte)})` : ''}…`}
          {x.errore && <span className="errore"> {x.errore} (riprovo tra poco)</span>}
        </div>
      ))}
      {errore && <div className="errore">{errore}</div>}
    </section>
  )
}

/**
 * Domande IN ONDA e FUORI ONDA: la risposta compare dove c'era il tasto di prima, e un doppio clic premerebbe anche
 * quella senza averla letta. Il secondo clic di un doppio clic non conta (detail = quanti clic di fila).
 */
const clicSingolo = (fn: () => void) => (e: { detail: number }): void => {
  if (e.detail < 2) fn()
}

export function Diretta({
  imp,
  setImp,
  stato,
  motore,
  cambiaMixer,
  rode
}: {
  imp: Impostazioni
  setImp: (i: Impostazioni) => void
  stato: StatoServer | null
  motore: Motore
  cambiaMixer: (m: ImpostazioniMixer) => void
  rode: Rodecaster | null
}) {
  const [programmi, setProgrammi] = useState<Programma[]>([])
  const [copia, setCopia] = useState(false)
  useEffect(() => {
    void api.statoLocale().then((l) => setCopia(l.attiva && l.automatica))
    return api.onLocale((l) => setCopia(l.attiva && l.automatica))
  }, [])
  const [testo, setTesto] = useState(imp.testo)
  const [errore, setErrore] = useState<string | null>(null)
  const [conferma, setConferma] = useState(false)
  /** Messa in onda con doppia conferma (9/12/2026): 0 = tasto, 1 = prima domanda, 2 = seconda domanda. */
  const [entra, setEntra] = useState<0 | 1 | 2>(0)
  useEffect(() => {
    // domanda lasciata a metà: dopo 20 secondi torna il tasto, così non si va in onda per sbaglio più tardi
    if (!entra) return
    const t = setTimeout(() => setEntra(0), 20_000)
    return () => clearTimeout(t)
  }, [entra])
  const [now, setNow] = useState(Date.now())
  const collegato = stato?.collegamento === 'collegato'
  useEffect(() => {
    if (collegato) void api.programmi().then(setProgrammi).catch(() => {})
  }, [collegato])
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const e = stato?.esterna
  const inOnda = !!e?.inOnda
  const davvero = !!e?.inOndaDavvero
  const attesa = !inOnda ? (stato?.attesa ?? null) : null
  const manca = attesa?.alle != null ? Math.max(0, attesa.alle - now) : null
  // brano che sta suonando la radio: con meno di 3 secondi non si fa in tempo a sceglierlo
  const brano = stato?.brano && stato.brano.alle - now > 3000 ? stato.brano : null
  const microfoniSpenti = imp.mixer.modo !== 'mixer' && imp.mixer.canali.every((c) => c.muto)
  const meta = (programId: string | null, t: string): void => {
    setImp({ ...imp, programId, testo: t })
    void api.meta(programId, t)
  }
  const comando = (p: () => Promise<void>): void => {
    setErrore(null)
    setConferma(false)
    setEntra(0)
    p().catch((x: unknown) => setErrore(testoErrore(x)))
  }
  const onda = (on: boolean): void => comando(() => api.onda(on))
  const ondaFine = (on: boolean): void => comando(() => api.ondaFine(on))
  return (
    <div className="diretta">
      <section className={`riquadro onda ${davvero ? 'live' : inOnda || attesa ? 'attesa' : ''}`}>
        <div className="stato-onda">
          {davvero ? (
            <>
              <div className="grande">🔴 IN ONDA</div>
              <div>dalle {e?.since ? ora(Date.parse(e.since)) : ''} · {e?.since ? durata(now - Date.parse(e.since)) : ''}</div>
            </>
          ) : inOnda ? (
            <>
              <div className="grande">🟠 IN ONDA, ma il tuo audio non arriva</div>
              <div>La radio manda lo studio finché la tua voce non torna. Controlla internet.</div>
            </>
          ) : attesa ? (
            <>
              <div className="grande">
                {manca === null ? '⏳ VAI IN ONDA A FINE BRANO' : manca > 0 ? <>⏳ VAI IN ONDA TRA <span className={`conto ${manca <= 10_000 ? 'fine' : ''}`}>{durata(manca)}</span></> : '⏳ STAI PER ANDARE IN ONDA…'}
              </div>
              <div>
                {collegato
                  ? <>Da solo, quando finisce <b>{attesa.titolo || 'il brano'}</b>. La radio non ti sente ancora: parla quando qui diventa rosso.</>
                  : 'Internet è caduto. Se torna, continuo ad aspettare la fine del brano.'}
              </div>
              {microfoniSpenti && <div className="errore">Il tuo microfono è spento: accendilo qui sotto prima di andare in onda.</div>}
            </>
          ) : (
            <>
              <div className="grande">FUORI ONDA</div>
              <div>{collegato ? 'La radio non ti sente ancora. Prova il microfono qui sotto, poi premi IN ONDA e conferma due volte.' : 'Aspetta il collegamento alla radio (in alto).'}</div>
            </>
          )}
        </div>
        {inOnda ? (
          conferma ? (
            <div className="riga">
              <span className="domanda">Hai finito? La radio torna allo studio.</span>
              <button className="enorme fuori" onClick={clicSingolo(() => onda(false))}>
                Sì, FUORI ONDA
              </button>
              <button onClick={() => setConferma(false)}>No, resto in onda</button>
            </div>
          ) : (
            <button className="enorme fuori" onClick={() => setConferma(true)}>
              ⏹ FUORI ONDA
            </button>
          )
        ) : attesa ? (
          <div className="riga">
            <button className="enorme fuori" onClick={() => ondaFine(false)}>
              ✕ Annulla
            </button>
            {collegato && <button onClick={() => onda(true)}>Vai in onda subito</button>}
          </div>
        ) : (
          entra === 1 && collegato ? (
            <div className="riga">
              <span className="domanda">Vuoi andare in onda al posto dello studio?</span>
              <button className="enorme dentro" onClick={clicSingolo(() => setEntra(2))}>
                Sì
              </button>
              <button onClick={() => setEntra(0)}>No</button>
            </div>
          ) : entra === 2 && collegato ? (
            <div className="riga">
              <span className="domanda">{brano ? 'Sei sicuro? Quando vuoi che ti sentano tutti gli ascoltatori?' : 'Sei sicuro? Da adesso ti sentono tutti gli ascoltatori.'}</span>
              {brano ? (
                <div className="quando">
                  <button className="enorme dentro" onClick={clicSingolo(() => ondaFine(true))}>
                    Sì, ALLA FINE DEL BRANO
                    <small>
                      tra {durata(brano.alle - now)}, quando finisce {brano.titolo || 'quello che suona'}
                    </small>
                  </button>
                  <button className="enorme dentro" onClick={clicSingolo(() => onda(true))}>
                    Sì, SUBITO
                    <small>il brano si interrompe</small>
                  </button>
                </div>
              ) : (
                <button className="enorme dentro" onClick={clicSingolo(() => onda(true))}>
                  Sì, VAI IN ONDA
                </button>
              )}
              <button onClick={() => setEntra(0)}>No, aspetta</button>
            </div>
          ) : (
            <button className="enorme dentro" disabled={!collegato} onClick={() => setEntra(1)} title="Vai in onda al posto dello studio">
              ▶ IN ONDA
            </button>
          )
        )}
        {copia && <div className="nota">💾 Una copia di sicurezza si sta salvando anche su questo computer.</div>}
        {collegato && e && !e.audio && <div className="nota">La radio non riceve ancora la tua voce: aspetta qualche secondo.</div>}
        {collegato && e?.linea && <Linea linea={e.linea} via={e.via ?? null} avanzate={imp.mostraAvanzate} />}
        {collegato && !inOnda && stato && stato.messaggio !== 'Collegato alla radio' && <div className="errore">{stato.messaggio}</div>}
        {errore && <div className="errore">{errore}</div>}
      </section>

      <section className="riquadro titolo-onda">
        <h2>📝 Cosa vedono gli ascoltatori</h2>
        <div className="riga">
          <select value={imp.programId ?? ''} onChange={(x) => meta(x.target.value || null, testo)}>
            <option value="">Quale programma fai?</option>
            {programmi.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
          <input
            value={testo}
            placeholder="Riga libera, es. In diretta dalla Festa di Piazza Garibaldi"
            maxLength={200}
            onChange={(x) => setTesto(x.target.value)}
            onBlur={() => testo !== imp.testo && meta(imp.programId, testo)}
            onKeyDown={(x) => x.key === 'Enter' && meta(imp.programId, testo)}
          />
          <button onClick={() => meta(imp.programId, testo)} disabled={testo === imp.testo}>
            Cambia il titolo
          </button>
        </div>
        <div className="nota">
          Gli ascoltatori leggono: <b>{e?.titolo ?? (testo || 'In diretta')}</b>. Quando suoni un brano dal player qui sotto vedono il suo titolo finché dura; anche una canzone fatta sentire in altro modo, la radio prova a riconoscerla. Il programma scelto vale anche per la registrazione che la radio fa da sola.
        </div>
      </section>

      <Player imp={imp} setImp={setImp} motore={motore} />
      {imp.mixer.modo === 'mixer' ? <MixerEsterno imp={imp} cambiaMixer={cambiaMixer} motore={motore} rode={rode} /> : <Mixer imp={imp} cambiaMixer={cambiaMixer} motore={motore} rode={rode} />}
      <div className="due">
        <Cuffia imp={imp} cambiaMixer={cambiaMixer} stato={stato} motore={motore} />
        <Registrazione imp={imp} programmi={programmi} stato={stato} />
      </div>
    </div>
  )
}

const PALLINI = { buona: '🟢', debole: '🟡', pessima: '🔴', assente: '⚫' } as const

/** Qualità della tua linea, misurata dal server (26/11/2026): pallino e frase; i numeri passando sopra col mouse. */
function Linea({ linea, via, avanzate }: { linea: LineaStato; via: 'webrtc' | 'https' | null; avanzate: boolean }) {
  const dettagli = [
    linea.perdita ? `pacchetti persi o in ritardo ${linea.perdita}%` : '',
    linea.buchi ? `audio ricostruito ${linea.buchi}%` : '',
    linea.ritardo ? `ritardo della linea ${linea.ritardo} ms` : '',
    via === 'webrtc' ? 'collegamento veloce (WebRTC)' : via === 'https' ? 'collegamento di riserva (HTTPS)' : ''
  ].filter(Boolean)
  return (
    <div className={`linea ${linea.livello}`} title={`Dettagli: ${dettagli.join(' · ') || 'nessun problema'}`}>
      {PALLINI[linea.livello]} {linea.frase}
      {(linea.livello === 'pessima' || linea.livello === 'debole') && (
        <div className="nota">Se puoi, avvicinati al router o usa il cavo di rete, e chiudi i programmi che usano internet.</div>
      )}
      {avanzate && dettagli.length > 0 && <div className="nota">{dettagli.join(' · ')}</div>}
    </div>
  )
}
