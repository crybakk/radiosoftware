/**
 * Giudizio dei titoli con l'AI locale della regia: quali brani non sembrano adatti alla messa in onda.
 * Il modello vede solo artista, titolo e cartella (niente audio) e può scegliere solo tra motivi fissi;
 * i brani segnalati finiscono nella lista "Da controllare" e decidi tu.
 */
import type { Track } from './types'

export const MOTIVI_AI = [
  'non è un vero titolo',
  'esibizione dal vivo',
  'intervista o parlato',
  'registrazione o file grezzo',
  'mix o DJ set',
  'karaoke o base strumentale',
  'jingle, spot o sigla',
  'suoneria o effetto sonoro'
] as const

/**
 * Motivi accettati quando si importa una risposta di Claude: quelli fissi più "poco radiofonico"
 * (brani sperimentali, rumori, intermezzi, temi da film senza canzone, riprese). L'AI locale non lo usa.
 */
export const MOTIVI_IMPORT: readonly string[] = [...MOTIVI_AI, 'poco radiofonico']

export const BATCH_TITOLI = 30

export const SYSTEM_TITOLI = `Sei il responsabile musicale di una radio italiana. Ricevi un elenco numerato di file musicali
(artista, titolo e cartella). Devi trovare SOLO quelli che chiaramente non sono canzoni da mandare in onda:
titoli che non sono titoli (nomi di tracce, codici, nomi di file), esibizioni dal vivo, interviste o parlato,
registrazioni grezze, mix o DJ set, karaoke o basi, jingle/spot/sigle, suonerie o effetti.
Una canzone normale, anche con un titolo strano, breve, in un'altra lingua o con numeri, va lasciata stare.
Remix, versioni radio, edit, remaster e featuring sono canzoni normali. Nel dubbio NON segnalare.
Rispondi solo con il JSON richiesto: l'elenco dei numeri da segnalare con il motivo (vuoto se sono tutte canzoni).`

export function schemaTitoli(): object {
  return {
    type: 'object',
    properties: {
      segnalati: {
        type: 'array',
        items: {
          type: 'object',
          properties: { n: { type: 'integer' }, motivo: { enum: [...MOTIVI_AI] } },
          required: ['n', 'motivo']
        }
      }
    },
    required: ['segnalati']
  }
}

/** Ultime due cartelle del percorso: aiutano (es. "Live 1999", "Interviste"), il resto è rumore. */
function cartella(path: string): string {
  return path.replace(/\\/g, '/').split('/').filter(Boolean).slice(-3, -1).join('/')
}

/** Testo da dare al modello: una riga numerata per brano (da 1). */
export function promptTitoli(tracks: Pick<Track, 'artist' | 'title' | 'path'>[]): string {
  const clean = (s: string): string => s.replace(/\s+/g, ' ').trim().slice(0, 120)
  return tracks.map((t, i) => `${i + 1}. ${clean(t.artist) || '(artista sconosciuto)'} — ${clean(t.title) || '(senza titolo)'} [${clean(cartella(t.path))}]`).join('\n')
}

/** Dalla risposta del modello al motivo di ogni brano ('' = a posto). Risposta rovinata: errore. */
export function leggiTitoli(raw: string, tracks: Pick<Track, 'id'>[]): { id: number; motivo: string }[] {
  const parsed = JSON.parse(raw) as { segnalati?: unknown }
  if (!parsed || !Array.isArray(parsed.segnalati)) throw new Error('risposta senza elenco')
  const motivi = new Map<number, string>()
  for (const s of parsed.segnalati as { n?: unknown; motivo?: unknown }[]) {
    const n = Number(s?.n)
    const m = String(s?.motivo ?? '')
    if (Number.isInteger(n) && n >= 1 && n <= tracks.length && (MOTIVI_AI as readonly string[]).includes(m)) motivi.set(n, m)
  }
  return tracks.map((t, i) => ({ id: t.id, motivo: motivi.get(i + 1) ?? '' }))
}

/** Brani per file da dare a Claude in chat (circa 60.000 parole: sta comodo in una chat). */
export const TITOLI_PER_FILE = 3000

export interface ParteTitoli {
  /** Primo e ultimo numero (id) dei brani della parte: all'import i brani in mezzo non segnalati sono a posto. */
  da: number
  a: number
}

/**
 * File per far giudicare i titoli a Claude in chat (quando l'AI della regia non può girare o è troppo lenta).
 * Ogni riga ha il numero del brano nella libreria, così la risposta si importa anche fuori ordine.
 * `restanti` = brani ancora da giudicare dopo questa parte.
 */
export function exportTitoliPerClaude(tracks: Pick<Track, 'id' | 'artist' | 'title' | 'path'>[], restanti: number, now = new Date()): string {
  const clean = (s: string): string => s.replace(/\s+/g, ' ').trim().slice(0, 120)
  const parte: ParteTitoli = { da: tracks[0]?.id ?? 0, a: tracks.at(-1)?.id ?? 0 }
  const esempio = { parte, segnalati: [{ id: parte.da, motivo: MOTIVI_AI[1] }] }
  return [
    '# Libreria della radio: titoli da controllare',
    '',
    `Esportato dalla regia il ${now.toLocaleDateString('it-IT')}: ${tracks.length} brani` +
      (restanti > 0 ? ` (dopo questi ne restano ${restanti}: si esportano dopo aver importato la risposta).` : '.'),
    '',
    '## Cosa fare',
    '',
    ...SYSTEM_TITOLI.split('\n'),
    '',
    'Ogni riga è: numero del brano, artista — titolo [cartelle]. Rispondi con un unico blocco ```json con il formato',
    'indicato sotto: chi gestisce la radio lo importerà nella regia ("Importa risposta").',
    '',
    '## Formato della risposta',
    '',
    `"parte" va copiato così com\'è (${JSON.stringify(parte)}). In "segnalati" metti solo i brani da segnalare, con`,
    `"id" = il numero all\'inizio della riga e "motivo" = uno di questi, scritto esattamente così:`,
    '',
    ...MOTIVI_AI.map((m) => `- ${m}`),
    '',
    '```json',
    JSON.stringify(esempio, null, 2),
    '```',
    '',
    '## Brani',
    '',
    ...tracks.map((t) => `${t.id}. ${clean(t.artist) || '(artista sconosciuto)'} — ${clean(t.title) || '(senza titolo)'} [${clean(cartella(t.path))}]`),
    ''
  ].join('\n')
}

/** La risposta di Claude (file .json, .md o .txt con il blocco JSON) → parte giudicata e brani segnalati. */
export function leggiRispostaClaude(text: string): { parte: ParteTitoli | null; segnalati: { id: number; motivo: string }[] } {
  const tries: string[] = [text.trim()]
  for (const m of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) tries.push(m[1].trim())
  const a = text.indexOf('{')
  const b = text.lastIndexOf('}')
  if (a >= 0 && b > a) tries.push(text.slice(a, b + 1))
  for (const t of tries) {
    let v: { parte?: { da?: unknown; a?: unknown }; segnalati?: unknown }
    try {
      v = JSON.parse(t) as typeof v
    } catch {
      continue
    }
    if (!v || typeof v !== 'object' || !Array.isArray(v.segnalati)) continue
    const da = Number(v.parte?.da)
    const fino = Number(v.parte?.a)
    const parte = Number.isInteger(da) && Number.isInteger(fino) && da > 0 && fino >= da ? { da, a: fino } : null
    const segnalati: { id: number; motivo: string }[] = []
    for (const s of v.segnalati as { id?: unknown; n?: unknown; motivo?: unknown }[]) {
      const id = Number(s?.id ?? s?.n)
      const motivo = String(s?.motivo ?? '').trim().toLowerCase()
      if (Number.isInteger(id) && id > 0 && MOTIVI_IMPORT.includes(motivo)) segnalati.push({ id, motivo })
    }
    return { parte, segnalati }
  }
  throw new Error('nel file non c\'è una risposta valida: serve il blocco JSON con "segnalati" della risposta di Claude')
}
