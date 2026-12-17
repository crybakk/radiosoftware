import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ChiaveMcp, rispondiMcp, type StrumentoMcp } from './mcp.ts'
import { RegistroServer } from './registroServer.ts'

const strumenti: StrumentoMcp[] = [
  { name: 'eco', description: 'ripete', inputSchema: { type: 'object', properties: {} }, run: (a) => ({ ricevuto: a }) },
  {
    name: 'rotto',
    description: 'sbaglia',
    inputSchema: { type: 'object', properties: {} },
    run: () => {
      throw new Error('guasto')
    }
  }
]

describe('collegamento con Claude (MCP, sola lettura)', () => {
  it('initialize, tools/list, tools/call, notifiche ed errori', async () => {
    const init = await rispondiMcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, strumenti, '0.1.88')
    expect(init?.result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'radio-ponte', version: '0.1.88' } })
    const vecchio = await rispondiMcp({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } }, strumenti, '')
    expect((vecchio?.result as { protocolVersion: string }).protocolVersion).toBe('2025-06-18')
    expect(await rispondiMcp({ jsonrpc: '2.0', method: 'notifications/initialized' }, strumenti, '')).toBeNull()
    const list = await rispondiMcp({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, strumenti, '')
    expect((list?.result as { tools: { name: string; annotations: unknown }[] }).tools).toEqual([
      expect.objectContaining({ name: 'eco', annotations: { readOnlyHint: true } }),
      expect.objectContaining({ name: 'rotto' })
    ])
    const call = await rispondiMcp({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'eco', arguments: { x: 1 } } }, strumenti, '')
    expect(JSON.parse((call?.result as { content: { text: string }[] }).content[0].text)).toEqual({ ricevuto: { x: 1 } })
    const rotto = await rispondiMcp({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'rotto' } }, strumenti, '')
    expect(rotto?.result).toMatchObject({ isError: true, content: [{ text: 'Errore: guasto' }] })
    expect((await rispondiMcp({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'boh' } }, strumenti, ''))?.error?.code).toBe(-32602)
    expect((await rispondiMcp({ jsonrpc: '2.0', id: 7, method: 'resources/list' }, strumenti, ''))?.error?.code).toBe(-32601)
  })

  it('la chiave si crea una volta, si ritrova dopo un riavvio e si può cambiare', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'mcp-')), 'collegamento-claude.json')
    const a = new ChiaveMcp(file)
    const k = a.get()
    expect(k).toMatch(/^[0-9a-f]{64}$/)
    expect(new ChiaveMcp(file).get()).toBe(k)
    expect(a.valida(k)).toBe(true)
    expect(a.valida('0'.repeat(64))).toBe(false)
    expect(a.valida('')).toBe(false)
    const k2 = a.cambia()
    expect(k2).not.toBe(k)
    expect(a.valida(k)).toBe(false)
    expect(JSON.parse(readFileSync(file, 'utf8')).chiave).toBe(k2)
    writeFileSync(file, 'rovinato')
    expect(new ChiaveMcp(file).get()).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('registro del server su file', () => {
  it('scrive, ruota a 5 MB (qui pochi byte) e legge con filtri', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'reg-')), 'registro.log')
    let t = new Date('2026-12-17T00:00:00Z').getTime()
    const r = new RegistroServer(file, 200, () => new Date((t += 60_000)))
    r.scrivi('[evento] esterna_collegata LindoDJ')
    r.scrivi('[puntate] avviso: partita')
    r.scrivi('errore lungo\nseconda riga')
    for (let i = 0; i < 3; i++) r.scrivi(`riga ${i}`)
    const tutte = r.leggi({ ultime: 100 })
    expect(tutte.map((x) => x.testo)).toContain('errore lungo\nseconda riga')
    expect(r.leggi({ cerca: 'ESTERNA' }).map((x) => x.testo)).toEqual(['[evento] esterna_collegata LindoDJ'])
    expect(r.leggi({ ultime: 2 }).map((x) => x.testo)).toEqual(['riga 1', 'riga 2'])
    expect(r.leggi({ da: new Date('2026-12-17T00:02:30Z'), a: new Date('2026-12-17T00:04:30Z') }).map((x) => x.testo)).toEqual(['errore lungo\nseconda riga', 'riga 0'])
  })
})
