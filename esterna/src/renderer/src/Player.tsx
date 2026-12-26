/**
 * Player dei file del computer (scelta di cristian, 19/12/2026): trascini i brani nell'elenco, ▶ li manda in onda
 * insieme alla voce e in cuffia; agli ascoltatori arriva "Artista – Titolo" finché dura il brano.
 */
import { useEffect, useRef, useState } from 'react'
import type { BranoPlayer, Impostazioni, ImpostazioniPlayer } from '../../shared/api'
import type { Motore } from './motore'
import type { StatoLettore } from './lettore'
import { Fader, Livello, useLivelli } from './Strumenti'
import { ConfermaBottone } from './Conferma'
import { testoErrore } from './App'

const api = window.esterna

export function tempo(sec: number): string {
  const t = Math.max(0, Math.round(sec))
  const m = Math.floor(t / 60)
  return `${m}:${String(t % 60).padStart(2, '0')}`
}

export const nomeBrano = (b: Pick<BranoPlayer, 'artista' | 'titolo'>): string => (b.artista ? `${b.artista} – ${b.titolo}` : b.titolo)

/** Il doppio clic su ↑ ↓ ✕ o ▶ non è un doppio clic sulla riga: spostando due volte un brano non deve andare in onda. */
export function suUnPulsante(el: EventTarget | null): boolean {
  return !!(el as { closest?: (s: string) => unknown } | null)?.closest?.('button')
}

/** Il brano che parte dopo `id` (null se era l'ultimo o non c'è più). */
export function successivo(brani: BranoPlayer[], id: string): BranoPlayer | null {
  const i = brani.findIndex((b) => b.id === id)
  return i >= 0 && i + 1 < brani.length ? brani[i + 1] : null
}

export function Player({ imp, setImp, motore }: { imp: Impostazioni; setImp: (i: Impostazioni) => void; motore: Motore }) {
  const p = imp.player
  const lettore = motore.lettore
  const [st, setSt] = useState<StatoLettore>(() => lettore.stato())
  const [errore, setErrore] = useState<string | null>(null)
  const [sopra, setSopra] = useState(false)
  const l = useLivelli(motore)
  // l'elenco aggiornato anche dentro i richiami del lettore (fine del brano)
  const ultimo = useRef(p)
  ultimo.current = p
  const impOra = useRef(imp)
  impOra.current = imp

  useEffect(() => {
    lettore.setVolume(p.volumeDb)
  }, [lettore, p.volumeDb])

  // posizione aggiornata due volte al secondo mentre suona
  useEffect(() => {
    lettore.onCambio = () => setSt(lettore.stato())
    const t = setInterval(() => setSt(lettore.stato()), 500)
    return () => clearInterval(t)
  }, [lettore])

  const salva = (n: ImpostazioniPlayer): void => {
    // le impostazioni di adesso: mentre un brano carica si può aver cambiato altro (microfoni, cuffia)
    setImp({ ...impOra.current, player: n })
    api.salvaPlayer(n).catch((e: unknown) => setErrore(testoErrore(e)))
  }

  /** Manda in onda un brano. Falso se il file non si riesce a suonare. */
  const suona = async (b: BranoPlayer): Promise<boolean> => {
    const prima = lettore.stato()
    // ▶ premuto due volte di fila: il brano è già partito, non ricomincia da capo
    if (prima.id === b.id && (prima.carica || (prima.suona && prima.posizione < 1.5))) return true
    setErrore(null)
    await lettore.suona(b.id)
    const s = lettore.stato()
    // intanto è stato premuto Ferma o un altro brano
    if (s.id !== b.id) return true
    if (!s.suona) {
      // non è partito: il titolo del brano di prima non deve restare agli ascoltatori
      if (s.errore) api.branoInOnda(null)
      return !s.errore
    }
    api.branoInOnda({ artista: b.artista, titolo: b.titolo, durata: s.durata || b.durata })
    // durata misurata la prima volta: resta nell'elenco
    if (!b.durata && s.durata) {
      const x = ultimo.current
      salva({ ...x, brani: x.brani.map((y) => (y.id === b.id ? { ...y, durata: s.durata } : y)) })
    }
    return true
  }

  /** Finito un brano: con "Uno dopo l'altro" parte il successivo; quelli che non si riescono a suonare si saltano. */
  const dopoDi = async (id: string): Promise<void> => {
    const saltati: string[] = []
    let b = ultimo.current.unoDopoAltro ? successivo(ultimo.current.brani, id) : null
    while (b && !(await suona(b))) {
      saltati.push(nomeBrano(b))
      b = successivo(ultimo.current.brani, b.id)
    }
    if (!b) {
      lettore.ferma(true)
      api.branoInOnda(null)
    }
    if (saltati.length) setErrore(`Non riesco a suonare ${saltati.join(', ')}: ${b ? 'sono passato al brano dopo' : 'non ci sono altri brani'}.`)
  }

  const ferma = (): void => {
    lettore.ferma()
    api.branoInOnda(null)
  }

  useEffect(() => {
    lettore.onFine = (id) => void dopoDi(id)
  })

  const sposta = (i: number, d: -1 | 1): void => {
    const b = [...p.brani]
    const j = i + d
    if (j < 0 || j >= b.length) return
    ;[b[i], b[j]] = [b[j], b[i]]
    salva({ ...p, brani: b })
  }

  const aggiungi = (pr: Promise<Impostazioni>): void => {
    setErrore(null)
    pr.then((n) => {
      if (n.player.brani.length === p.brani.length) setErrore('Nessun brano aggiunto: servono file audio (mp3, wav, flac, m4a…) non già in elenco.')
      setImp(n)
    }, (e: unknown) => setErrore(testoErrore(e)))
  }

  const corrente = st.id ? p.brani.find((b) => b.id === st.id) ?? null : null
  const durata = st.durata || corrente?.durata || 0
  const manca = durata ? durata - st.posizione : 0
  return (
    <section
      className={`riquadro player ${sopra ? 'sopra' : ''} ${st.suona ? 'suona' : ''}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setSopra(true)
      }}
      onDragLeave={() => setSopra(false)}
      onDrop={(e) => {
        e.preventDefault()
        setSopra(false)
        const files = Array.from(e.dataTransfer.files)
        if (files.length) aggiungi(api.aggiungiFile(files))
      }}
    >
      <h2>🎵 Musica dal computer</h2>
      {imp.mixer.modo === 'mixer' &&
        (imp.mixer.musicaId ? (
          <div className="nota">
            La musica entra nel {imp.mixer.canali[0]?.nome || 'mixer'} sul canale USB (non la Chat): per mandarla in onda alza quel cursore, come per un
            microfono. La senti nelle cuffie del {imp.mixer.canali[0]?.nome || 'mixer'}.
          </div>
        ) : (
          <div className="nota">Non trovo il canale USB del {imp.mixer.canali[0]?.nome || 'mixer'}: la musica va in onda direttamente dall'app.</div>
        ))}
      {corrente || st.carica ? (
        <div className="in-corso">
          <button className="enorme fuori" onClick={ferma} title="Ferma la musica con una breve dissolvenza">
            ⏹ Ferma
          </button>
          <div className="dati">
            <div className="nome-brano">{corrente ? nomeBrano(corrente) : ''}</div>
            <div className="barra">
              <div className="barra-piena" style={{ width: `${durata ? Math.min(100, (st.posizione / durata) * 100) : 0}%` }} />
            </div>
            <div className="nota">{st.carica ? 'Carico il brano…' : st.suona ? 'In onda' : 'Si ferma…'}</div>
          </div>
          <div className={`manca ${manca && manca < 15 ? 'fine' : ''}`} title="Quanto manca alla fine del brano">
            {durata ? `-${tempo(manca)}` : ''}
          </div>
        </div>
      ) : (
        p.brani.length > 0 && <div className="nota">Premi ▶ accanto a un brano (o fai doppio clic) per mandarlo in onda.</div>
      )}

      {p.brani.length ? (
        <ol className="elenco-brani">
          {p.brani.map((b, i) => (
            <li key={b.id} className={b.id === st.id ? 'attuale' : ''} onDoubleClick={(e) => !suUnPulsante(e.target) && void suona(b)}>
              <button className="piccolo suona" onClick={() => void suona(b)} title="Manda in onda questo brano">
                ▶
              </button>
              <span className="nome-brano" title={b.file}>
                {nomeBrano(b)}
              </span>
              <span className="durata">{b.durata ? tempo(b.durata) : ''}</span>
              <button className="piccolo" onClick={() => sposta(i, -1)} disabled={i === 0} title="Sposta su">
                ↑
              </button>
              <button className="piccolo" onClick={() => sposta(i, 1)} disabled={i === p.brani.length - 1} title="Sposta giù">
                ↓
              </button>
              <button
                className="piccolo"
                onClick={() => salva({ ...p, brani: p.brani.filter((x) => x.id !== b.id) })}
                disabled={b.id === st.id}
                title={b.id === st.id ? 'Sta suonando: prima fermalo' : "Togli dall'elenco (il file resta sul computer)"}
              >
                ✕
              </button>
            </li>
          ))}
        </ol>
      ) : (
        <div className="vuoto">Trascina qui i brani dal computer, oppure premi "Aggiungi brani".</div>
      )}

      <div className="riga">
        <button className="primario" onClick={() => aggiungi(api.aggiungiBrani())}>
          + Aggiungi brani
        </button>
        <label className="interruttore" title="Se è spento la musica si ferma alla fine di ogni brano">
          <input type="checkbox" checked={p.unoDopoAltro} onChange={(e) => salva({ ...p, unoDopoAltro: e.target.checked })} /> Uno dopo l'altro
        </label>
        {p.brani.length > 1 && (
          <ConfermaBottone className="piccolo" domanda="Togliere tutti i brani dall'elenco? I file restano sul computer." si="Sì, togli tutti" onSi={() => salva({ ...p, brani: p.brani.filter((x) => x.id === st.id) })}>
            Svuota l'elenco
          </ConfermaBottone>
        )}
      </div>
      <Livello valore={l.musica} />
      <Fader db={p.volumeDb} onChange={(db) => salva({ ...p, volumeDb: db })} avanzate={imp.mostraAvanzate} normale={-3} />
      {(errore || st.errore) && <div className="errore">{errore || st.errore}</div>}
    </section>
  )
}
