// Pezzi comuni delle schermate: indicatori di livello e cursori del volume.
import { useEffect, useState } from 'react'
import { DB_MAX, DB_MIN } from '../../shared/mixer'
import type { Motore } from './motore'

/** Indicatore di livello (dBFS, da -48 a 0). */
export function Livello({ valore }: { valore: number }) {
  const db = valore > 0 ? 20 * Math.log10(valore) : -60
  const pct = Math.max(0, Math.min(100, ((db + 48) / 48) * 100))
  return (
    <div className="livello" title={`${db.toFixed(1)} dBFS`}>
      <div className={`livello-pieno ${db > -1 ? 'clip' : db > -9 ? 'alto' : ''}`} style={{ width: `${pct}%` }} />
    </div>
  )
}

/** Livelli aggiornati 20 volte al secondo, con la tenuta del picco. */
export function useLivelli(motore: Motore) {
  const [l, setL] = useState(() => motore.livelli())
  useEffect(() => {
    const tenuti = new Map<string, number>()
    let raf = 0
    let ultimo = 0
    const giro = (t: number): void => {
      raf = requestAnimationFrame(giro)
      if (t - ultimo < 50) return
      ultimo = t
      const x = motore.livelli()
      const tieni = (k: string, v: number): number => {
        const h = Math.max(v, (tenuti.get(k) ?? 0) * 0.85)
        tenuti.set(k, h)
        return h
      }
      const canali = new Map<string, number>()
      for (const [k, v] of x.canali) canali.set(k, tieni(k, v))
      setL({ canali, pc: tieni('pc', x.pc), musica: tieni('musica', x.musica), uscita: tieni('uscita', x.uscita), riduzione: x.riduzione })
    }
    raf = requestAnimationFrame(giro)
    return () => cancelAnimationFrame(raf)
  }, [motore])
  return l
}

export function Fader({ db, onChange, avanzate, normale = 0 }: { db: number; onChange: (db: number) => void; avanzate: boolean; normale?: number }) {
  return (
    <div className="fader">
      <span className="etichetta">Volume</span>
      <input type="range" min={DB_MIN} max={DB_MAX} step={0.5} value={db} onChange={(e) => onChange(Number(e.target.value))} onDoubleClick={() => onChange(normale)} title="Doppio clic: volume normale" />
      {avanzate ? (
        <span className="db">{db <= DB_MIN ? '−∞' : `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`}</span>
      ) : (
        db !== normale && (
          <button className="piccolo" onClick={() => onChange(normale)} title="Rimette il volume normale">
            Normale
          </button>
        )
      )}
    </div>
  )
}

