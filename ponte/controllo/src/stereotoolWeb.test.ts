import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DA_STEREOTOOL, nomeDaStereoTool, StereoTool } from './stereotool.ts'
import { eStereoTool, passaHttp } from './stereotoolWeb.ts'

describe('Stereo Tool: preset salvati nella pagina di Stereo Tool', () => {
  it('entrano nell\'elenco e il più recente va in uso, una volta sola', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'st-'))
    const st = new StereoTool(dir, () => Date.parse('2026-12-18T18:00:00Z'))
    await st.salvaPreset('Golden Punch.sts', Buffer.from('[A]\nx=1\n'))
    expect(await st.importaDaStereoTool()).toBeNull() // cartella non ancora creata
    const src = join(dir, DA_STEREOTOOL)
    mkdirSync(src)
    writeFileSync(join(src, 'Radio_-_Prima_-_2026-12-18_17-30-00.sts'), '[A]\nx=2\n')
    writeFileSync(join(src, 'Radio_-_Seconda_-_2026-12-18_17-38-40.sts'), '[A]\nx=3\n')
    writeFileSync(join(src, 'appunti.txt'), 'no')
    utimesSync(join(src, 'Radio_-_Prima_-_2026-12-18_17-30-00.sts'), 1000, 1000)
    expect(await st.importaDaStereoTool()).toBe('Radio - Seconda - 2026-12-18 17-38-40.sts')
    expect(readFileSync(join(dir, 'preset.sts'), 'utf8')).toContain('x=3')
    const stato = st.stato()
    expect(stato.preset?.nome).toBe('Radio - Seconda - 2026-12-18 17-38-40.sts')
    expect(stato.salvati.map((p) => p.nome).sort()).toEqual(['Golden Punch.sts', 'Radio - Prima - 2026-12-18 17-30-00.sts', 'Radio - Seconda - 2026-12-18 17-38-40.sts'])
    // già presi: al giro dopo niente di nuovo, e scegliere un altro preset non viene annullato
    await st.usaPreset('Golden Punch.sts')
    expect(await st.importaDaStereoTool()).toBeNull()
    expect(st.stato().preset?.nome).toBe('Golden Punch.sts')
  })

  it('un file rovinato non blocca gli altri', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'st-'))
    const st = new StereoTool(dir)
    mkdirSync(join(dir, DA_STEREOTOOL))
    writeFileSync(join(dir, DA_STEREOTOOL, 'vuoto.sts'), '')
    expect(await st.importaDaStereoTool()).toBeNull()
    writeFileSync(join(dir, DA_STEREOTOOL, 'buono.sts'), '[A]\nx=1\n')
    expect(await st.importaDaStereoTool()).toBe('buono.sts')
  })

  it('nomi leggibili e senza percorsi', () => {
    expect(nomeDaStereoTool('Radio_-_Prova_Regolata_-_2026-12-18_17-38-40.sts')).toBe('Radio - Prova Regolata - 2026-12-18 17-38-40.sts')
    expect(nomeDaStereoTool('../../x_y.sts')).not.toContain('/')
  })
})

describe('pagina di Stereo Tool passata dal pannello', () => {
  const server: Server[] = []
  afterEach(() => server.splice(0).forEach((s) => s.close()))
  const ascolta = (s: Server): Promise<number> => new Promise((ok) => s.listen(0, '127.0.0.1', () => ok((s.address() as { port: number }).port)))

  it('riconosce solo gli indirizzi della pagina', () => {
    expect(eStereoTool('/stereotool')).toBe(true)
    expect(eStereoTool('/stereotool/js/a.js')).toBe(true)
    expect(eStereoTool('/stereotoolx')).toBe(false)
    expect(eStereoTool('/api/impostazioni/stereotool')).toBe(false)
  })

  it('passa l\'indirizzo così com\'è e non passa il cookie del pannello', async () => {
    let visto: { url?: string; cookie?: string } = {}
    const st = createServer((req, res) => {
      visto = { url: req.url, cookie: req.headers.cookie }
      res.writeHead(200, { 'Content-Type': 'application/javascript' })
      res.end('ok')
    })
    const pSt = await ascolta(st)
    const pannello = createServer((req, res) => passaHttp(`http://127.0.0.1:${pSt}`, req, res, req.url ?? '/'))
    const pPan = await ascolta(pannello)
    server.push(st, pannello)
    const r = await fetch(`http://127.0.0.1:${pPan}/stereotool/js/objectsloader-min.js?x=1`, { headers: { cookie: 'sessione=segreta' } })
    expect(r.status).toBe(200)
    expect(await r.text()).toBe('ok')
    expect(r.headers.get('x-frame-options')).toBe('SAMEORIGIN')
    expect(visto).toEqual({ url: '/stereotool/js/objectsloader-min.js?x=1', cookie: undefined })
  })

  it('Stereo Tool spento: pagina che spiega cosa fare', async () => {
    const pannello = createServer((req, res) => passaHttp('http://127.0.0.1:1', req, res, req.url ?? '/'))
    const p = await ascolta(pannello)
    server.push(pannello)
    const r = await fetch(`http://127.0.0.1:${p}/stereotool/`)
    expect(r.status).toBe(502)
    expect(await r.text()).toContain('Stereo Tool non è acceso')
    const senzaBarra = await new Promise<number>((ok) => request(`http://127.0.0.1:${p}/stereotool`, (res) => ok(res.statusCode ?? 0)).end())
    expect(senzaBarra).toBe(302)
  })
})
