// Impostazioni del mixer: valori di partenza e pulizia (file rovinati, versioni vecchie).
import type { Canale, ImpostazioniMixer, TipoUscita } from './api'

export const MAX_CANALI = 4
export const DB_MIN = -60
export const DB_MAX = 12

export function nuovoCanale(n: number): Canale {
  return { id: `c${Date.now().toString(36)}${n}`, nome: `Microfono ${n}`, deviceId: '', parte: 'stereo', volumeDb: 0, muto: false }
}

export function mixerPredefinito(): ImpostazioniMixer {
  return {
    modo: null,
    canali: [nuovoCanale(1)],
    pc: { attivo: false, volumeDb: -6, muto: false, inCuffia: false },
    cuffiaId: '',
    cuffiaVolume: 0.8,
    tipiUscita: {},
    musicaId: '',
    ritorno: true,
    ritornoVolume: 0.7,
    kbps: 160
  }
}

const num = (v: unknown, min: number, max: number, d: number): number => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d
}

export function pulisciMixer(m: unknown): ImpostazioniMixer {
  const d = mixerPredefinito()
  if (!m || typeof m !== 'object') return d
  const x = m as Partial<ImpostazioniMixer>
  const canali = (Array.isArray(x.canali) ? x.canali : [])
    .slice(0, MAX_CANALI)
    .filter((c): c is Canale => !!c && typeof c === 'object')
    .map((c, i) => ({
      id: typeof c.id === 'string' && c.id ? c.id.slice(0, 40) : `c${i}`,
      nome: String(c.nome ?? `Microfono ${i + 1}`).slice(0, 40) || `Microfono ${i + 1}`,
      deviceId: typeof c.deviceId === 'string' ? c.deviceId : '',
      parte: c.parte === 'sinistro' || c.parte === 'destro' ? c.parte : 'stereo',
      volumeDb: num(c.volumeDb, DB_MIN, DB_MAX, 0),
      muto: c.muto === true
    })) as Canale[]
  const pc = (x.pc ?? {}) as Partial<ImpostazioniMixer['pc']>
  return {
    modo: x.modo === 'microfoni' || x.modo === 'mixer' ? x.modo : null,
    canali,
    pc: { attivo: pc.attivo === true, volumeDb: num(pc.volumeDb, DB_MIN, DB_MAX, -6), muto: pc.muto === true, inCuffia: pc.inCuffia === true },
    cuffiaId: typeof x.cuffiaId === 'string' ? x.cuffiaId : '',
    cuffiaVolume: num(x.cuffiaVolume, 0, 1, 0.8),
    tipiUscita: pulisciTipi(x.tipiUscita),
    musicaId: typeof x.musicaId === 'string' ? x.musicaId : '',
    ritorno: x.ritorno !== false,
    ritornoVolume: num(x.ritornoVolume, 0, 1, 0.7),
    kbps: ([96, 128, 160, 256] as const).find((k) => k === Number(x.kbps)) ?? 160
  }
}

/** dB → guadagno lineare (−60 dB o meno = silenzio). */
export function guadagno(db: number, muto = false): number {
  if (muto || db <= DB_MIN) return 0
  return Math.pow(10, db / 20)
}

function pulisciTipi(v: unknown): Record<string, TipoUscita> {
  const r: Record<string, TipoUscita> = {}
  if (!v || typeof v !== 'object') return r
  for (const [k, t] of Object.entries(v).slice(0, 50)) {
    if (k && k.length <= 200 && (t === 'cuffia' || t === 'altoparlanti')) r[k] = t
  }
  return r
}

// parole nei nomi delle uscite (Windows e Mac, italiano e inglese)
const PAROLE_CUFFIA = /cuffi|headphone|headset|auricolar|earphone|earbud|airpods|buds|hands-?free|vivavoce/i
const PAROLE_ALTOPARLANTI = /altoparlant|speaker|casse|hdmi|displayport|\btv\b|monitor audio|soundbar|homepod/i

/**
 * Cuffia o altoparlanti, dal nome dell'uscita. null = non si capisce (schede audio, nomi ambigui come
 * "Speakers/Headphones"): allora si chiede a chi usa l'app.
 */
export function indovinaUscita(nome: string): TipoUscita | null {
  const c = PAROLE_CUFFIA.test(nome)
  const a = PAROLE_ALTOPARLANTI.test(nome)
  if (c === a) return null
  return c ? 'cuffia' : 'altoparlanti'
}

/** Nome dell'uscita senza "Predefinito - " / "Default - " davanti (l'uscita predefinita del sistema). */
export function nomeUscita(label: string, predefinita: boolean): string {
  return predefinita ? label.replace(/^[^-]{1,20} - /, '').trim() : label.trim()
}

/** Si spengono studio e propria voce? Con gli altoparlanti (o se non si sa ancora) e un microfono aperto. */
export function spegniAscolto(tipo: TipoUscita | null, canali: Pick<Canale, 'muto' | 'volumeDb'>[]): boolean {
  return tipo !== 'cuffia' && canali.some((c) => guadagno(c.volumeDb, c.muto) > 0)
}

// ---------- RodeCaster (19/12/2026) ----------

export const RODECASTER = /r[oøØ]de\s*caster/i

export interface Rodecaster {
  /** Nome da mostrare, es. "RØDECaster Duo". */
  nome: string
  ingresso: string
  /** Uscita "Chat" (lo studio nelle cuffie del RodeCaster), null se il canale Chat non c'è. */
  uscita: string | null
  /** Uscita principale (canale USB sul RodeCaster): ci va la musica del player, null se non c'è. */
  musica: string | null
}

type Disp = { deviceId: string; label: string }

/**
 * Il RodeCaster collegato, se c'è. Si usa il canale "Chat" in entrata e in uscita, come consiglia RØDE per le
 * chiamate: quello che arriva dal computer su Chat non torna indietro, quindi niente eco in onda. Senza Chat si
 * prende l'ingresso principale e il ritorno resta spento (tornerebbe in onda).
 */
export function trovaRodecaster(ingressi: Disp[], uscite: Disp[]): Rodecaster | null {
  const r = ingressi.filter((d) => RODECASTER.test(d.label))
  if (!r.length) return null
  const chatIn = r.find((d) => /chat/i.test(d.label))
  const chatOut = uscite.find((d) => RODECASTER.test(d.label) && /chat/i.test(d.label))
  const scelto = chatIn && chatOut ? chatIn : (r.find((d) => /main|principal/i.test(d.label)) ?? r[0])
  const nome = (/(r[oøØ]de\s*caster(?:\s+(?:duo|pro\s*ii|pro\s*2|pro|video))?)/i.exec(scelto.label)?.[1] ?? 'RodeCaster').replace(/\s+/g, ' ')
  // la musica sul canale USB principale: torna alla radio dalla Chat (o dall'ingresso principale) col cursore del mixer
  const musica = uscite.find((d) => RODECASTER.test(d.label) && !/chat/i.test(d.label)) ?? null
  return { nome, ingresso: scelto.deviceId, uscita: chatIn && chatOut ? chatOut.deviceId : null, musica: musica?.deviceId ?? null }
}

/** Impostazioni per andare in onda con il RodeCaster: un solo ingresso, cuffia sulla sua uscita Chat. */
export function mixerRodecaster(m: ImpostazioniMixer, r: Rodecaster): ImpostazioniMixer {
  return {
    ...m,
    modo: 'mixer',
    canali: [{ id: 'mixer', nome: r.nome, deviceId: r.ingresso, parte: 'stereo', volumeDb: 0, muto: false }],
    pc: { ...m.pc, attivo: false },
    cuffiaId: r.uscita ?? '',
    musicaId: r.musica ?? '',
    // senza il canale Chat lo studio tornerebbe in onda dal RodeCaster
    ritorno: r.uscita ? m.ritorno : false
  }
}

/** Si torna ai microfoni del computer. */
export function mixerMicrofoni(m: ImpostazioniMixer): ImpostazioniMixer {
  const d = mixerPredefinito()
  return { ...m, modo: 'microfoni', canali: d.canali, cuffiaId: '', musicaId: '', ritorno: true }
}
