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

/** Vecchio indirizzo d'ascolto di AzuraCast con la porta (/radio/8000/radio.mp3): porta all'ascolto di oggi. */
export function isOldRadioPath(path: string): boolean {
  return /^\/radio\/\d+\/[^/]+$/.test(path)
}

interface ScheduleProgram {
  id: string
  title: string
  description: string
  published: boolean
  slots: { days: number[]; start: string; end: string }[]
}

/**
 * Palinsesto come /api/station/<stazione>/schedule di AzuraCast: le fasce dei programmi visibili, da adesso ai
 * prossimi `days` giorni (più quella in corso), in ordine di inizio.
 */
export function apiSchedule(programs: ScheduleProgram[], now: Date, days = 7): Record<string, unknown>[] {
  const out: { at: number; row: Record<string, unknown> }[] = []
  const nowMs = now.getTime()
  for (const p of programs) {
    if (!p.published) continue
    for (let back = -1; back <= days; back++) {
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + back)
      for (const [i, s] of p.slots.entries()) {
        if (!s.days.includes(day.getDay())) continue
        const [sh, sm] = s.start.split(':').map(Number)
        const [eh, em] = s.end.split(':').map(Number)
        const from = new Date(day.getFullYear(), day.getMonth(), day.getDate(), sh, sm)
        let to = new Date(day.getFullYear(), day.getMonth(), day.getDate(), eh, em)
        if (to <= from) to = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1, eh, em)
        if (to.getTime() <= nowMs || from.getTime() > nowMs + days * 86_400_000) continue
        out.push({
          at: from.getTime(),
          row: {
            id: Number(`${Math.floor(from.getTime() / 60_000)}${i}`) % 2_147_483_647,
            type: 'playlist',
            name: p.title,
            title: p.title,
            description: p.description,
            start_timestamp: Math.floor(from.getTime() / 1000),
            start: from.toISOString(),
            end_timestamp: Math.floor(to.getTime() / 1000),
            end: to.toISOString(),
            is_now: from.getTime() <= nowMs && nowMs < to.getTime()
          }
        })
      }
    }
  }
  return out.sort((a, b) => a.at - b.at).map((x) => x.row)
}

/** Messaggio Server-Sent Events come quelli di AzuraCast (Centrifugo) per /api/live/nowplaying/sse. */
export function sseMessage(channel: string, np: unknown, first: boolean): string {
  const pub = { data: { np, triggers: [] } }
  const body = first ? { connect: { client: 'ponte', version: '5', subs: { [channel]: { recoverable: true, publications: [pub] } } } } : { channel, pub }
  return `data: ${JSON.stringify(body)}\n\n`
}
