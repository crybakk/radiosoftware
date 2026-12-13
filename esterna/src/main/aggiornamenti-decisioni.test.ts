// Radio Esterna: "Aggiorna" non deve mai riavviare l'app mentre si è IN ONDA o si registra.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const finto = vi.hoisted(() => {
  const ascoltatori = new Map<string, (x: unknown) => void>()
  let fineScarico: (() => void) | null = null
  const autoUpdater = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowDowngrade: true,
    on: (ev: string, cb: (x: unknown) => void) => ascoltatori.set(ev, cb),
    downloadUpdate: vi.fn(
      () =>
        new Promise<void>((ok) => {
          fineScarico = () => {
            ascoltatori.get('update-downloaded')?.({ version: '2.0.0' })
            ok()
          }
        })
    ),
    quitAndInstall: vi.fn(),
    setFeedURL: vi.fn(),
    checkForUpdates: vi.fn()
  }
  return { autoUpdater, finisciScarico: () => fineScarico?.() }
})

vi.mock('electron', () => ({ app: { isPackaged: true, getVersion: () => '1.0.0' }, shell: { openExternal: vi.fn() } }))
vi.mock('electron-updater', () => ({ default: { autoUpdater: finto.autoUpdater } }))

import { Aggiornamenti } from './aggiornamenti'
import type { AggiornamentoStato, BloccoAggiornamento } from '../shared/api'

let blocco: BloccoAggiornamento | null = null
let ultimo: AggiornamentoStato | null = null
const nuovo = (): Aggiornamenti => new Aggiornamenti((s) => (ultimo = s), () => blocco)

beforeEach(() => {
  blocco = null
  ultimo = null
  finto.autoUpdater.downloadUpdate.mockClear()
  finto.autoUpdater.quitAndInstall.mockClear()
})

describe('Radio Esterna: aggiornamento e diretta', () => {
  it('fuori onda e senza registrazione: scarica e installa', async () => {
    const a = nuovo()
    const p = a.installa()
    finto.finisciScarico()
    await p
    expect(finto.autoUpdater.quitAndInstall).toHaveBeenCalledTimes(1)
  })

  it('in onda: "Aggiorna" non parte', async () => {
    blocco = 'onda'
    const a = nuovo()
    await expect(a.installa()).rejects.toThrow(/FUORI ONDA/)
    expect(finto.autoUpdater.downloadUpdate).not.toHaveBeenCalled()
    expect(a.get().bloccato).toBe('onda')
  })

  it('mentre si registra: "Aggiorna" non parte', async () => {
    blocco = 'registrazione'
    const a = nuovo()
    await expect(a.installa()).rejects.toThrow(/ferma la registrazione/)
    expect(finto.autoUpdater.downloadUpdate).not.toHaveBeenCalled()
    expect(finto.autoUpdater.quitAndInstall).not.toHaveBeenCalled()
  })

  it.each(['onda', 'registrazione'] as const)('si va in %s mentre scarica: a scaricamento finito NON installa, resta pronto', async (b) => {
    const a = nuovo()
    const p = a.installa()
    blocco = b
    a.ricontrolla()
    expect(ultimo?.bloccato).toBe(b)
    finto.finisciScarico()
    await p
    expect(finto.autoUpdater.quitAndInstall).not.toHaveBeenCalled()
    expect(a.get().stato).toBe('pronto')
    expect(a.get().bloccato).toBe(b)

    // finito: il pulsante torna attivo e premendolo di nuovo si installa (senza riscaricare)
    blocco = null
    a.ricontrolla()
    expect(ultimo?.bloccato).toBeUndefined()
    await a.installa()
    expect(finto.autoUpdater.downloadUpdate).toHaveBeenCalledTimes(1)
    expect(finto.autoUpdater.quitAndInstall).toHaveBeenCalledTimes(1)
  })

  it('a scaricamento finito non si installa da solo nemmeno quando la diretta finisce', async () => {
    const a = nuovo()
    const p = a.installa()
    blocco = 'onda'
    finto.finisciScarico()
    await p
    blocco = null
    a.ricontrolla()
    expect(finto.autoUpdater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('doppio clic mentre scarica: una sola richiesta', async () => {
    const a = nuovo()
    const p = a.installa()
    await a.installa()
    finto.finisciScarico()
    await p
    expect(finto.autoUpdater.downloadUpdate).toHaveBeenCalledTimes(1)
    expect(finto.autoUpdater.quitAndInstall).toHaveBeenCalledTimes(1)
  })
})
