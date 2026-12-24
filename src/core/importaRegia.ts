/**
 * Dati della regia di oggi portati nel server standalone (richiesta di cristian, 24/12/2026): eventi, playlist,
 * categorie e correzioni dei brani arrivano con il database della regia, ma i percorsi sono quelli del PC
 * (es. "D:\Musica\Mina\Città vuota.mp3") mentre sul server la musica sta in /musica, /jingle e /spot.
 *
 * I brani del PC diventano "da ritrovare": restano nel database (eventi e playlist li conoscono per numero) ma non
 * vanno in onda. Appena sul server c'è lo stesso file, in qualunque cartella, il brano prende il percorso nuovo e
 * tiene categorie, correzioni e analisi. Funziona sia se la musica è già sul server sia se la si copia dopo.
 *
 * Lo stesso vale al contrario, quando a uno standalone si aggiunge una regia: i dati del server arrivano sul PC e i
 * percorsi da ritrovare sono quelli del server (/musica/…).
 */
import type { DatabaseSync } from 'node:sqlite'
import { occurrencesOnDay } from './events'
import type { EventAction, ScheduledEvent, Settings, TrackKind } from './types'

type Row = Record<string, unknown>

/** Un file trovato nelle cartelle del server. */
export interface FileServer {
  path: string
  size: number
  mtime: number
  /** Tipo della cartella in cui sta. */
  kind: TrackKind
}

/** Com'è andata, per il pannello. */
export interface StatoImport {
  /** Quando sono arrivati i dati (ISO). */
  quando: string
  eventi: number
  playlist: number
  /** Brani attivi nella regia e quanti di questi hanno già il loro file sul server. */
  brani: number
  trovati: number
  /** Brani che servono a eventi o playlist e non hanno ancora il file (i primi, "Artista - Titolo"). */
  mancantiUsati: string[]
  mancantiUsatiTotale: number
  /** Eventi da guardare a mano, in italiano semplice. */
  avvisi: string[]
}

const MAX_MANCANTI = 20

/** Pezzi del percorso confrontabili tra Windows e Linux (maiuscole e accenti composti non contano). */
export function pezzi(p: string): string[] {
  return p.normalize('NFC').toLowerCase().split(/[\\/]+/).filter(Boolean)
}

const nomeFile = (p: string): string => pezzi(p).at(-1) ?? ''

/** Quanti pezzi finali hanno in comune due percorsi: 1 = solo il nome del file, 2 = anche la cartella... */
export function codaComune(a: string[], b: string[]): number {
  let n = 0
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++
  return n
}

const sotto = (p: string[], dir: string[]): boolean => p.length > dir.length && dir.every((x, i) => p[i] === x)

const esisteTabella = (db: DatabaseSync, nome: string): boolean =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(nome)

export const haImport = (db: DatabaseSync): boolean => esisteTabella(db, 'import_info') && esisteTabella(db, 'import_brani')

export const importDaFare = (db: DatabaseSync): boolean => esisteTabella(db, 'import_da_fare')

/**
 * Adatta al server il database appena arrivato dalla regia: cartelle del server, brani del PC da ritrovare, registro
 * dei brani suonati di questo server (`vecchioDb`, quello di prima) al posto di quello della regia.
 * `unisciRegistri`: si tengono tutti e due (sul PC che prende il posto dello standalone il report SIAE li vuole entrambi).
 */
export function preparaImport(db: DatabaseSync, cartelleServer: string[], vecchioDb: string | null, adesso: Date, unisciRegistri = false): void {
  const server = cartelleServer.map(pezzi)
  const delServer = (p: string): boolean => p.startsWith('/') && server.some((d) => sotto(pezzi(p), d))
  if (vecchioDb) db.prepare('ATTACH DATABASE ? AS prima').run(vecchioDb)
  try {
    db.exec('BEGIN')
    try {
      db.exec(`DROP TABLE IF EXISTS import_da_fare;
        DROP TABLE IF EXISTS import_brani;
        DROP TABLE IF EXISTS import_info;
        CREATE TABLE import_info (quando TEXT NOT NULL, cartelle TEXT NOT NULL);
        CREATE TABLE import_brani (
          track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
          vecchio TEXT NOT NULL,
          nome TEXT NOT NULL,
          trovato INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX import_brani_nome ON import_brani(nome, trovato);`)
      const cartelle = (db.prepare('SELECT path FROM folders').all() as Row[]).map((r) => String(r.path))
      db.prepare('INSERT INTO import_info(quando, cartelle) VALUES (?, ?)').run(adesso.toISOString(), JSON.stringify(cartelle))
      db.exec('DELETE FROM folders')
      const ins = db.prepare('INSERT INTO import_brani(track_id, vecchio, nome) VALUES (?, ?, ?)')
      const nascondi = db.prepare('UPDATE tracks SET enabled = 0, missing = 1 WHERE id = ? AND enabled = 1')
      for (const r of db.prepare('SELECT id, path, orig_path FROM tracks').all() as Row[]) {
        // i brani messi negli scarti si cercano dov'erano: se il file c'è ancora resta fuori dalla musica
        const vecchio = String(r.orig_path || r.path)
        if (delServer(vecchio)) continue
        ins.run(Number(r.id), vecchio, nomeFile(vecchio))
        nascondi.run(Number(r.id))
      }
      // il registro (SIAE) è quello di questo server: i brani suonati dalla regia restano nella regia
      if (!unisciRegistri) db.exec('DELETE FROM play_log')
      if (vecchioDb) {
        const colonne = (schema: string): string[] => (db.prepare(`PRAGMA ${schema}.table_info(play_log)`).all() as Row[]).map((r) => String(r.name))
        const prima = colonne('prima')
        const comuni = colonne('main').filter((c) => prima.includes(c) && c !== 'id' && c !== 'track_id')
        if (comuni.length) db.exec(`INSERT INTO main.play_log(${comuni}) SELECT ${comuni} FROM prima.play_log ORDER BY id`)
      }
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  } finally {
    if (vecchioDb) db.exec('DETACH DATABASE prima')
  }
}

/**
 * Se il file è un brano della regia ancora da ritrovare, il brano prende questo percorso.
 * Stesso nome e stessa grandezza = stesso file (analisi e punti di mix restano buoni). Con una grandezza diversa
 * (es. etichette corrette dopo il backup) serve che coincida anche la cartella, e la libreria rilegge il file.
 */
export function adotta(db: DatabaseSync, f: FileServer, soloUguali = false): number | null {
  const mio = pezzi(f.path)
  const candidati = db
    .prepare(
      `SELECT i.track_id AS id, i.vecchio, t.file_size AS size FROM import_brani i JOIN tracks t ON t.id = i.track_id
       WHERE i.nome = ? AND i.trovato = 0`
    )
    .all(mio.at(-1) ?? '') as Row[]
  let scelto: { id: number; uguale: boolean; coda: number } | null = null
  for (const c of candidati) {
    const uguale = f.size > 0 && Number(c.size) === f.size
    const coda = codaComune(mio, pezzi(String(c.vecchio)))
    if (!uguale && (soloUguali || coda < 2)) continue
    if (!scelto || Number(uguale) - Number(scelto.uguale) > 0 || (uguale === scelto.uguale && coda > scelto.coda)) scelto = { id: Number(c.id), uguale, coda }
  }
  if (!scelto) return null
  assegna(db, scelto.id, f, scelto.uguale)
  return scelto.id
}

/** Il brano ritrovato prende il percorso di questo file (`uguale` = è proprio lo stesso: le analisi restano buone). */
export function assegna(db: DatabaseSync, id: number, f: FileServer, uguale: boolean): void {
  // jingle e spot copiati insieme alla musica restano jingle e spot (se no andrebbero in rotazione come canzoni)
  db.prepare(
    `UPDATE tracks SET path = ?, orig_path = '', enabled = CASE WHEN missing = 1 THEN 1 ELSE enabled END, missing = 0,
       kind_manual = CASE WHEN ? = 'music' AND kind <> 'music' THEN 1 ELSE kind_manual END WHERE id = ?`
  ).run(f.path, f.kind, id)
  if (uguale) db.prepare('UPDATE tracks SET file_size = ?, file_mtime = ? WHERE id = ?').run(f.size, f.mtime, id)
  db.prepare('UPDATE import_brani SET trovato = 1 WHERE track_id = ?').run(id)
}

/** Tutti i file del server insieme: prima quelli identici, poi quelli cambiati, così nessuno ruba il posto a un altro. */
export function adottaTutti(db: DatabaseSync, files: FileServer[]): number {
  const noto = db.prepare('SELECT 1 FROM tracks WHERE path = ?')
  const presi = new Set<string>()
  db.exec('BEGIN')
  try {
    for (const soloUguali of [true, false]) {
      for (const f of files) {
        if (presi.has(f.path) || noto.get(f.path)) continue
        if (adotta(db, f, soloUguali) != null) presi.add(f.path)
      }
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  return presi.size
}

const leggiAzioni = (v: unknown): EventAction[] => {
  try {
    const a = JSON.parse(String(v))
    return Array.isArray(a) ? a.filter((x) => x && typeof x === 'object') : []
  } catch {
    return []
  }
}

const eDelPc = (p: string): boolean => /^[a-z]:[\\/]|^\\\\/i.test(p.trim())

/**
 * "Brano casuale dalla cartella D:\Musica\Natale" → /musica/Natale: la cartella nuova si capisce da dove sono finiti
 * i suoi brani. Se la cartella non c'è più com'era (tutto copiato in un mucchio unico) l'evento resta com'è e si avvisa.
 */
export function sistemaCartelleEventi(db: DatabaseSync, cartelleServer: string[]): number {
  let cambiati = 0
  const info = db.prepare('SELECT cartelle FROM import_info').get() as Row | undefined
  const radici = new Set((JSON.parse(String(info?.cartelle ?? '[]')) as string[]).map((c) => pezzi(c).join('/')))
  /** Cartella di dove stavano prima i dati (del PC, o del server quando si aggiunge una regia). */
  const altrove = (p: string): boolean => {
    const dir = [...pezzi(p), '']
    if (cartelleServer.some((c) => sotto(dir, pezzi(c)))) return false
    return eDelPc(p) || [...radici].some((r) => sotto(dir, r.split('/')))
  }
  let trovati: { vecchio: string[]; path: string }[] | null = null
  const nuova = (cartella: string): string | null => {
    trovati ??= (
      db.prepare('SELECT i.vecchio, t.path FROM import_brani i JOIN tracks t ON t.id = i.track_id WHERE i.trovato = 1').all() as Row[]
    ).map((r) => ({ vecchio: pezzi(String(r.vecchio)), path: String(r.path) }))
    const dir = pezzi(cartella)
    const intera = radici.has(dir.join('/'))
    const voti = new Map<string, number>()
    for (const t of trovati) {
      if (!sotto(t.vecchio, dir)) continue
      if (intera) {
        // una cartella intera della libreria diventa quella del server dove sono finiti i suoi brani
        const c = cartelleServer.find((x) => sotto(pezzi(t.path), pezzi(x)))
        if (c) voti.set(c, (voti.get(c) ?? 0) + 1)
        continue
      }
      const resto = t.vecchio.length - dir.length
      if (codaComune(pezzi(t.path), t.vecchio) < resto) continue
      const sep = t.path.includes('\\') ? '\\' : '/'
      const c = t.path.split(sep).slice(0, -resto).join(sep)
      if (pezzi(c).at(-1) === dir.at(-1)) voti.set(c, (voti.get(c) ?? 0) + 1)
    }
    return [...voti].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  }
  for (const r of db.prepare('SELECT id, actions FROM schedule').all() as Row[]) {
    const azioni = leggiAzioni(r.actions)
    let toccato = false
    for (const a of azioni) {
      if (a.type !== 'random' || !altrove(String(a.folder ?? ''))) continue
      const c = nuova(a.folder)
      if (!c) continue
      a.folder = c
      toccato = true
    }
    if (!toccato) continue
    db.prepare('UPDATE schedule SET actions = ? WHERE id = ?').run(JSON.stringify(azioni), Number(r.id))
    cambiati++
  }
  return cambiati
}

const elenco = (nomi: string[]): string => {
  const primi = nomi.slice(0, 5).map((n) => `«${n}»`).join(', ')
  return nomi.length > 5 ? `${primi} e altri ${nomi.length - 5}` : primi
}

export function statoImport(db: DatabaseSync): StatoImport | null {
  if (!haImport(db)) return null
  const info = db.prepare('SELECT quando FROM import_info').get() as Row | undefined
  if (!info) return null
  const conta = (sql: string): number => Number((db.prepare(sql).get() as Row).n)
  const eventi = (db.prepare('SELECT label, time, actions FROM schedule ORDER BY time').all() as Row[]).map((r) => ({
    nome: String(r.label || r.time),
    azioni: leggiAzioni(r.actions)
  }))
  const con = (prova: (a: EventAction) => boolean): string[] => eventi.filter((e) => e.azioni.some(prova)).map((e) => e.nome)
  const usati = new Set((db.prepare('SELECT DISTINCT track_id FROM playlist_items').all() as Row[]).map((r) => Number(r.track_id)))
  for (const e of eventi) for (const a of e.azioni) if (a.type === 'play') usati.add(Number(a.trackId))
  const mancanti = (
    db
      .prepare('SELECT t.id, t.artist, t.title FROM import_brani i JOIN tracks t ON t.id = i.track_id WHERE i.trovato = 0 ORDER BY t.artist, t.title')
      .all() as Row[]
  )
    .filter((r) => usati.has(Number(r.id)))
    .map((r) => [r.artist, r.title].filter(Boolean).join(' - '))
  const avvisi: string[] = []
  const avvisa = (nomi: string[], testo: string): void => {
    if (nomi.length) avvisi.push(`${testo}: ${elenco(nomi)}.`)
  }
  avvisa(con((a) => a.type === 'replay'), 'Eventi con una replica: le puntate stanno sul server di oggi, qui vanno scelte di nuovo')
  avvisa(con((a) => a.type === 'command'), 'Eventi che lanciano un programma del PC: qui non funzionano e sono stati spenti')
  avvisa(con((a) => a.type === 'playlist' && eDelPc(a.path)), 'Eventi con una playlist presa da un file del PC: qui il file non c\'è, usa una ★ playlist tua')
  avvisa(con((a) => a.type === 'random' && eDelPc(String(a.folder ?? ''))), 'Eventi con un brano a caso da una cartella che qui non trovo ancora')
  return {
    quando: String(info.quando),
    eventi: eventi.length,
    playlist: conta('SELECT COUNT(*) AS n FROM playlists'),
    // quelli spenti a mano nella regia non contano: non servono
    brani: conta('SELECT COUNT(*) AS n FROM import_brani i JOIN tracks t ON t.id = i.track_id WHERE t.enabled = 1 OR t.missing = 1'),
    trovati: conta('SELECT COUNT(*) AS n FROM import_brani i JOIN tracks t ON t.id = i.track_id WHERE i.trovato = 1 AND (t.enabled = 1 OR t.missing = 1)'),
    mancantiUsati: mancanti.slice(0, MAX_MANCANTI),
    mancantiUsatiTotale: mancanti.length,
    avvisi
  }
}

/**
 * La rotazione che dovrebbe essere attiva adesso secondo gli eventi: il backup è della notte e si porterebbe dietro
 * quella delle 4 del mattino fino al cambio seguente. Vuoto = gli eventi non dicono niente, resta com'è.
 */
export function rotazioneDiAdesso(eventi: ScheduledEvent[], adesso: Date): Partial<Settings> {
  const passati: { at: number; azioni: EventAction[] }[] = []
  for (let g = 0; g <= 7; g++) {
    const giorno = new Date(adesso.getFullYear(), adesso.getMonth(), adesso.getDate() - g)
    for (const e of eventi) {
      if (!e.actions.some((a) => a.type === 'rotation' || a.type === 'djMix')) continue
      for (const at of occurrencesOnDay(e, giorno)) if (at <= adesso) passati.push({ at: at.getTime(), azioni: e.actions })
    }
  }
  const out: Partial<Settings> = {}
  for (const p of passati.sort((a, b) => a.at - b.at)) {
    for (const a of p.azioni) {
      if (a.type === 'rotation') out.rotationProfile = a.profile
      else if (a.type === 'djMix') {
        out.djMix = a.on
        if (a.on && a.level) out.djLevel = a.level
      }
    }
  }
  return out
}
