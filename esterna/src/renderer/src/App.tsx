import { useEffect, useMemo, useRef, useState } from 'react'
import type { AggiornamentoStato, Impostazioni, ImpostazioniMixer, StatoServer } from '../../shared/api'
import { dispositivi, Motore } from './motore'
import { mixerRodecaster, trovaRodecaster, type Rodecaster } from '../../shared/mixer'
import { Diretta } from './Diretta'
import { ImpostazioniView } from './ImpostazioniView'

const api = window.esterna

export const testoErrore = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

function Accesso({ imp, onFatto }: { imp: Impostazioni; onFatto: (i: Impostazioni) => void }) {
  const [server, setServer] = useState(imp.server.replace(/^https:\/\//, ''))
  const [utente, setUtente] = useState(imp.utente)
  const [password, setPassword] = useState('')
  const [errore, setErrore] = useState<string | null>(null)
  const [attesa, setAttesa] = useState(false)
  return (
    <div className="accesso">
      <h1>📡 Radio Esterna</h1>
      <p>Scrivi gli stessi dati che usi per entrare nel pannello della radio dal browser.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          setErrore(null)
          setAttesa(true)
          api
            .accedi(server, utente, password)
            .then(onFatto)
            .catch((x: unknown) => setErrore(testoErrore(x)))
            .finally(() => setAttesa(false))
        }}
      >
        <label>
          Indirizzo della radio
          <input value={server} onChange={(e) => setServer(e.target.value)} placeholder="radio.esempio.it" autoFocus required />
          <small>È l'indirizzo che scrivi nel browser per aprire il pannello (per esempio radio.esempio.it).</small>
        </label>
        <label>
          Il tuo nome nel pannello
          <input value={utente} onChange={(e) => setUtente(e.target.value)} autoComplete="username" required />
        </label>
        <label>
          La tua password del pannello
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </label>
        <button className="primario" disabled={attesa}>
          {attesa ? 'Entro…' : 'Entra'}
        </button>
        {errore && <div className="errore">{errore}</div>}
      </form>
    </div>
  )
}

type Scheda = 'diretta' | 'regia' | 'impostazioni'

export function App() {
  const [imp, setImp] = useState<Impostazioni | null>(null)
  const [stato, setStato] = useState<StatoServer | null>(null)
  const [scheda, setScheda] = useState<Scheda>('diretta')
  const [agg, setAgg] = useState<AggiornamentoStato | null>(null)
  const motore = useMemo(() => new Motore(), [])
  const avviato = useRef(false)

  useEffect(() => {
    void api.impostazioni().then(setImp)
    void api.stato().then(setStato)
    void api.aggiornamento().then(setAgg)
    const off = [
      api.onStato(setStato),
      api.onAggiornamento(setAgg),
      api.onRiavviaInvio(() => motore.riavviaInvio()),
      // WebRTC (con riserva HTTPS): connessione nuova, risposta o errore del server
      api.onRtc((m) => motore.rtc.messaggio(m))
    ]
    const offPezzi = api.onPezzi((on) => (on ? motore.avviaRegistrazione() : motore.fermaRegistrazione()))
    const t = setInterval(() => motore.controllaRitorno(), 5000)
    return () => {
      for (const f of off) f()
      offPezzi()
      clearInterval(t)
    }
  }, [motore])

  // il mixer parte appena ci sono le impostazioni (sul Mac prima si chiede il permesso del microfono)
  useEffect(() => {
    if (!imp || avviato.current) return
    avviato.current = true
    void api
      .permessoMicrofono()
      .catch(() => true)
      .then(() => motore.applica(imp.mixer))
      .then(() => motore.avviaInvio())
  }, [imp, motore])

  // RodeCaster collegato (19/12/2026): la prima volta l'app passa da sola alla schermata "mixer"
  const [rode, setRode] = useState<Rodecaster | null>(null)
  const [idDisp, setIdDisp] = useState<Set<string> | null>(null)
  const pronto = !!imp
  useEffect(() => {
    if (!pronto) return
    const leggi = (): void =>
      void dispositivi()
        .then((d) => {
          setRode(trovaRodecaster(d.ingressi, d.uscite))
          setIdDisp(new Set([...d.ingressi, ...d.uscite].map((x) => x.deviceId)))
        })
        .catch(() => {})
    leggi()
    navigator.mediaDevices.addEventListener('devicechange', leggi)
    // i nomi dei dispositivi si leggono solo dopo il permesso del microfono: si ricontrolla ogni tanto
    const t = setInterval(leggi, 5000)
    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', leggi)
      clearInterval(t)
    }
  }, [pronto])
  useEffect(() => {
    if (!imp || !rode || !idDisp) return
    const m = imp.mixer
    const giaSuRode = m.modo === 'mixer' && idDisp.has(m.canali[0]?.deviceId ?? '') && (!m.cuffiaId || idDisp.has(m.cuffiaId)) && (!m.musicaId || idDisp.has(m.musicaId))
    // prima volta, o RodeCaster riattaccato con un nome di dispositivo diverso
    if (!m.modo || (m.modo === 'mixer' && !giaSuRode)) {
      const n = mixerRodecaster(m, rode)
      setImp({ ...imp, mixer: n })
      void api.salvaMixer(n)
      void motore.applica(n)
    }
  }, [imp, rode, idDisp, motore])

  useEffect(() => {
    motore.setRitornoUrl(stato?.ritornoUrl ?? null)
  }, [stato?.ritornoUrl, motore])

  // server scollegato: il WebRTC si chiude (al ricollegamento si riprova da capo)
  const scollegato = !!stato && stato.collegamento !== 'collegato'
  useEffect(() => {
    if (scollegato) motore.rtc.ferma()
  }, [scollegato, motore])

  if (!imp) return null
  if (!imp.accesso) return <Accesso imp={imp} onFatto={setImp} />

  const cambiaMixer = (m: ImpostazioniMixer): void => {
    setImp({ ...imp, mixer: m })
    void api.salvaMixer(m)
    void motore.applica(m)
  }

  const e = stato?.esterna
  const inOnda = !!e?.inOnda
  const collegato = stato?.collegamento === 'collegato'
  const avanzate = imp.mostraAvanzate
  // velocità dell'invio: solo con le regolazioni avanzate
  const velocita = !avanzate ? '' : motore.rtc.via === 'webrtc' ? (motore.rtc.kbps ? ` · ${motore.rtc.kbps} kbit/s` : '') : stato?.kbps ? ` · ${stato.kbps} kbit/s` : ''
  return (
    <div className={`app ${inOnda ? 'in-onda' : ''}`}>
      <header>
        <div className="titolo">📡 Radio Esterna {stato?.stazione && <span className="stazione">· {stato.stazione}</span>}</div>
        <div className={`pill ${collegato ? 'ok' : 'off'}`} title={stato?.messaggio}>
          {collegato ? `✅ Collegato alla radio${velocita}` : stato?.collegamento === 'collegamento' ? '⏳ Mi collego alla radio…' : '❌ Non collegato alla radio'}
        </div>
        <div className={`pill ${stato?.regia ? 'ok' : 'off'}`} title="La regia è il programma dello studio: quando è accesa la senti in cuffia (ritorno)">
          {stato?.regia ? 'Lo studio è acceso' : 'Lo studio è spento'}
        </div>
        <nav>
          <button className={scheda === 'diretta' ? 'attiva' : ''} onClick={() => setScheda('diretta')}>
            🎙 Diretta
          </button>
          <button className={scheda === 'regia' ? 'attiva' : ''} onClick={() => setScheda('regia')} disabled={!stato?.pannelloUrl} title="Il pannello della radio, per comandare lo studio da qui">
            🎚 Comandi dello studio
          </button>
          <button className={scheda === 'impostazioni' ? 'attiva' : ''} onClick={() => setScheda('impostazioni')}>
            ⚙ Impostazioni{agg?.stato === 'disponibile' || agg?.stato === 'pronto' ? ' •' : ''}
          </button>
          <button onClick={() => void api.apriGuida()} title="Apre la guida nel browser">
            📖 Guida
          </button>
        </nav>
      </header>
      {stato && stato.collegamento !== 'collegato' && (
        <div className={`banner ${stato.caduto ? 'grave' : ''}`}>
          {stato.caduto ? '⚠ Il collegamento è caduto mentre eri in onda: la radio è tornata allo studio. Se torna entro 10 minuti rientri in onda da solo. ' : ''}
          {stato.messaggio}
          {stato.collegamento === 'errore' && stato.messaggio.includes('entra di nuovo') && (
            <button className="piccolo" onClick={() => void api.esci().then(setImp)}>
              Entra di nuovo
            </button>
          )}
        </div>
      )}
      <main className={scheda === 'regia' ? 'regia' : ''}>
        <div hidden={scheda !== 'diretta'}>
          <Diretta imp={imp} setImp={setImp} stato={stato} motore={motore} cambiaMixer={cambiaMixer} rode={rode} />
        </div>
        {scheda === 'regia' && stato?.pannelloUrl && <webview className="pannello" src={stato.pannelloUrl} />}
        {scheda === 'impostazioni' && <ImpostazioniView imp={imp} setImp={setImp} agg={agg} cambiaMixer={cambiaMixer} inOnda={inOnda} />}
      </main>
    </div>
  )
}
