/**
 * Vecchi indirizzi delle pagine pubbliche di AzuraCast (/public/<stazione>/...), per chi passa dal vecchio server
 * al ponte: link sui siti, riquadri "embed" e playlist salvate nei lettori continuano a funzionare.
 *
 *   /public/<stazione>                      → il player pubblico (/)
 *   /public/<stazione>/embed                → il player pubblico, che si può mettere in un riquadro di un altro sito
 *   /public/<stazione>/playlist.pls|.m3u    → la playlist con l'indirizzo dell'ascolto
 *   /public/<stazione>/podcasts, /podcast/… → la pagina delle puntate (/podcast.html)
 *   /public/<stazione>/history e altro      → il player pubblico
 *
 * Come su AzuraCast, la stazione si indica col nome breve oppure col numero 1.
 */

export type AzuracastPublic =
  | { tipo: 'vai'; dove: string }
  | { tipo: 'embed' }
  | { tipo: 'playlist'; formato: 'm3u' | 'pls' }

export function azuracastPublic(path: string, station: string): AzuracastPublic | null {
  const m = /^\/public\/([^/]+)(?:\/(.*))?$/.exec(path)
  if (!m || (m[1] !== station && m[1] !== '1')) return null
  const resto = (m[2] ?? '').replace(/\/+$/, '')
  if (resto === 'embed' || resto.startsWith('embed/')) return { tipo: 'embed' }
  if (resto === 'playlist.m3u' || resto === 'playlist.pls') return { tipo: 'playlist', formato: resto === 'playlist.m3u' ? 'm3u' : 'pls' }
  if (resto === 'podcasts' || resto.startsWith('podcasts/') || resto.startsWith('podcast/')) return { tipo: 'vai', dove: '/podcast.html' }
  return { tipo: 'vai', dove: '/' }
}

/** Testo della playlist (uguale a /api/station/<stazione>/playlist.m3u|pls). */
export function playlistText(formato: 'm3u' | 'pls', name: string, listenUrl: string): string {
  return formato === 'm3u'
    ? `#EXTM3U\n#EXTINF:-1,${name}\n${listenUrl}\n`
    : `[playlist]\nFile1=${listenUrl}\nTitle1=${name}\nLength1=-1\nNumberOfEntries=1\nVersion=2\n`
}
