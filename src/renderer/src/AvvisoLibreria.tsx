import { useEffect, useState } from 'react'
import type { LibraryStatus } from '../../shared/api'

/**
 * Stato della libreria che conta in onda: quando entrano o escono brani (cartella copiata, chiavetta tolta)
 * la selezione brani si ricarica da sola; i brani appena arrivati e le chiavette staccate si vedono in una riga.
 */
export function useLibreriaViva(): { changes: number; nuovi: LibraryStatus['nuovi']; offline: string[] } {
  const [st, setSt] = useState<{ changes: number; nuovi: LibraryStatus['nuovi']; offline: string[] }>({ changes: 0, nuovi: undefined, offline: [] })
  useEffect(() => {
    const prendi = (s: LibraryStatus): void =>
      setSt((prev) => {
        const next = { changes: s.changes ?? 0, nuovi: s.nuovi, offline: s.offline ?? [] }
        // si ridisegna solo se cambia qualcosa che si vede (lo stato arriva anche una volta al secondo)
        return JSON.stringify(prev) === JSON.stringify(next) ? prev : next
      })
    void window.radio.libraryStatus().then(prendi)
    return window.radio.onLibraryStatus(prendi)
  }, [])
  return st
}

function nomeCartella(p: string): string {
  return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p
}

export function AvvisoLibreria({ lib }: { lib: { nuovi: LibraryStatus['nuovi']; offline: string[] } }) {
  const n = lib.nuovi
  if (!n && !lib.offline.length) return null
  return (
    <div className="avviso-libreria">
      {n && n.brani > 0 && (
        <div>
          📥 {n.brani === 1 ? '1 brano nuovo' : `${n.brani} brani nuovi`}: {window.radio.web ? 'sono già in libreria e possono andare in onda.' : 'li trovi già nella selezione brani di In onda e puoi metterli in onda.'} Li sto
          preparando per primi ({n.analizzati} di {n.brani} pronti
          {n.musica > 0 ? `, Mix DJ ${n.mixDj} di ${n.musica}` : ''}).
        </div>
      )}
      {lib.offline.map((p) => (
        <div key={p}>
          🔌 «{nomeCartella(p)}» non è collegata (chiavetta o disco staccato?): i suoi brani sono nascosti e tornano da soli
          quando la ricolleghi.
        </div>
      ))}
    </div>
  )
}
