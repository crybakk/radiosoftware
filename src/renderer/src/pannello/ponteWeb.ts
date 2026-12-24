/**
 * window.radio per la pagina Musica del pannello (server standalone): le stesse funzioni che nella regia arrivano da
 * Electron, qui passano dal server (src/main/serverMotore.ts). Va importato prima delle schermate della regia, che
 * leggono window.radio appena caricate.
 */
import type { RadioApi } from '../../../shared/api'

const BASE = '/api/motore'
/** Ogni quanto si rileggono gli stati che nella regia arrivano da soli (scansione, ricerche in corso). */
const OGNI_MS = 4000

/** Il motore si sta avviando o il server non risponde: la pagina lo dice e riprova. */
export class MotoreAssente extends Error {}

export async function chiama<T>(nome: string, ...args: unknown[]): Promise<T> {
  let r: Response
  try {
    r = await fetch(`${BASE}/api/${nome}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ args }) })
  } catch {
    throw new MotoreAssente('Il server non risponde: controlla internet.')
  }
  const body = (await r.json().catch(() => ({}))) as { data?: T; error?: string }
  if (r.status === 401) {
    location.href = '/dashboard'
    // la pagina sta cambiando: nessun errore da mostrare
    return new Promise<T>(() => {})
  }
  if (r.status === 503 || r.status === 502) throw new MotoreAssente(body.error ?? 'Il motore della musica si sta avviando: riprova tra un minuto.')
  if (!r.ok) throw new Error(body.error ?? `errore ${r.status}`)
  return body.data as T
}

/** Rilegge uno stato ogni pochi secondi finché serve (non con la pagina nascosta). */
function segui<T>(nome: string, cb: (v: T) => void): () => void {
  let viva = true
  const t = setInterval(() => {
    if (document.hidden) return
    chiama<T>(nome).then(
      (v) => viva && cb(v),
      () => undefined
    )
  }, OGNI_MS)
  return () => {
    viva = false
    clearInterval(t)
  }
}

/** Salva un testo come file nei download del browser. */
function scarica(nome: string, testo: string, tipo: string): string {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([testo], { type: tipo }))
  a.download = nome
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
  return nome
}

/** Fa scegliere un file di testo; null = annullato. */
function scegliTesto(): Promise<string | null> {
  return new Promise((fine) => {
    const i = document.createElement('input')
    i.type = 'file'
    i.accept = '.txt,.md,.json,.csv,text/plain'
    i.onchange = () => {
      const f = i.files?.[0]
      if (f) f.text().then(fine, () => fine(null))
      else fine(null)
    }
    i.oncancel = () => fine(null)
    i.click()
  })
}

const speciali: Partial<RadioApi> = {
  web: true,
  mediaUrl: (t) => (t.id < 0 ? `${BASE}/media/file/${encodeURIComponent(t.path)}` : `${BASE}/media/track/${t.id}`),
  onLibraryStatus: (cb) => segui('libraryStatus', cb),
  onMbStatus: (cb) => segui('mbStatus', cb),
  onTagStatus: (cb) => segui<Parameters<typeof cb>[0][]>('tagStatus', (l) => l.forEach(cb)),
  onAiTitoliStatus: (cb) => segui('aiTitoliStatus', cb),
  onPonteStatus: (cb) => segui('ponteStatus', cb),
  exportLogCsv: async (da, a) => {
    const f = await chiama<{ nome: string; testo: string }>('logCsvText', da, a)
    return scarica(f.nome, f.testo, 'text/csv')
  },
  exportSiaeCsv: async (anno, trimestre) => {
    const f = await chiama<{ nome: string; testo: string }>('siaeCsvText', anno, trimestre)
    return scarica(f.nome, f.testo, 'text/csv')
  },
  titoliExport: async () => {
    const f = await chiama<{ nome: string; testo: string; brani: number; restanti: number }>('titoliExportText')
    return { file: scarica(f.nome, f.testo, 'text/markdown'), brani: f.brani, restanti: f.restanti }
  },
  titoliImport: async () => {
    const testo = await scegliTesto()
    return testo === null ? null : chiama('titoliImportText', testo)
  }
}

// tutto il resto ha lo stesso nome sul server, che accetta solo le funzioni previste
const radio = new Proxy(speciali, {
  get: (t, nome: string) => t[nome as keyof RadioApi] ?? ((...args: unknown[]) => chiama(nome, ...args))
}) as RadioApi

;(window as unknown as { radio: RadioApi }).radio = radio
