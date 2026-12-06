/**
 * Bot (scelta di cristian, 06/12/2026: "identificare i bot ed escluderli dalle statistiche"): programmi che
 * si collegano alla radio senza una persona che ascolta (motori di ricerca, controlli "il sito è su?",
 * elenchi di radio che verificano il flusso, script). Si riconoscono dal nome del lettore (User-Agent).
 * Non contano negli ascoltatori delle statistiche né nei dettagli; il pannello dice quanti ne ha tolti.
 */

const BOT =
  /bot\b|bot\/|robot|crawl|spider|slurp|scrap|monitor|uptime|pingdom|statuscake|site24x7|freshping|hetrix|better ?stack|check(er|ly)?\b|healthcheck|probe|scanner|nagios|zabbix|prometheus|validator|preview|facebookexternalhit|headless|lighthouse|phantomjs|selenium|playwright|puppeteer|curl\/|wget\/|python|aiohttp|httpx|go-http-client|apache-httpclient|libwww|node-fetch|undici|axios|guzzle|ruby|perl|php\/|postman|insomnia|radio-?browser|streamcheck|icecast|liquidsoap|shoutcast|streamripper/i

/** true se il lettore è un programma automatico e non una persona. */
export function isBot(userAgent: string): boolean {
  // lettori veri fatti con le stesse librerie degli script (Home Assistant, altoparlanti)
  if (/HomeAssistant|Home Assistant|Alexa|Sonos|Music Assistant/i.test(userAgent)) return false
  return BOT.test(userAgent)
}

/** Nome breve del bot per i conteggi ("Googlebot", "UptimeRobot", "curl"). */
export function botName(userAgent: string): string {
  const named = /([A-Za-z][A-Za-z0-9_.-]*(bot|Bot|crawler|spider|Robot|Monitor|check))/.exec(userAgent)?.[1]
  return named ?? /^([A-Za-z][A-Za-z0-9 _.-]{0,29})/.exec(userAgent)?.[1]?.replace(/[ ._-]+$/, '') ?? 'bot'
}

/** Quanti ascoltatori dell'elenco di Icecast (/admin/listclients, XML) sono bot; null se non si legge. */
export function botsInListClients(xml: string): { total: number; bots: number } | null {
  if (!/<icestats|<source/i.test(xml)) return null
  const agents = [...xml.matchAll(/<listener\b[^>]*>[\s\S]*?<\/listener>/g)].map((m) => {
    const ua = /<UserAgent>([\s\S]*?)<\/UserAgent>/.exec(m[0])?.[1] ?? ''
    return ua.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  })
  return { total: agents.length, bots: agents.filter(isBot).length }
}
