import { describe, expect, it } from 'vitest'
// @ts-expect-error script JavaScript senza tipi
import { completi, daiFile, perRelease } from '../scripts/cosa-compilare.mjs'
// @ts-expect-error script JavaScript senza tipi
import { fileUsatiDallEsterna, fileUsatiDallaRegia, senzaImportDiTipi } from '../scripts/note-release.mjs'
import { valuta } from '../ponte/controllo/src/novita.ts'

const regia = fileUsatiDallaRegia('.')
const esterna = fileUsatiDallEsterna('.')
const cosa = (...file: string[]): unknown => daiFile(file, regia, esterna)
const TUTTI = [
  'latest.yml',
  'RadioRegia-Setup-0.1.98.exe',
  'RadioRegia-Setup-0.1.98.exe.blockmap',
  'esterna.yml',
  'RadioEsterna-Setup-0.1.98.exe',
  'RadioEsterna-Setup-0.1.98.exe.blockmap',
  'RadioEsterna-0.1.98-mac-arm64.dmg',
  'RadioEsterna-0.1.98-mac-x64.dmg'
]
const note = (r: boolean, s: boolean, e: boolean): string =>
  `<!-- componenti: ${JSON.stringify({ regia: r, server: s, esterna: e })} -->\n\n### Server\n\n- Novità\n`

describe('cosa compilare', () => {
  it('solo il programma toccato', () => {
    expect(cosa('ponte/controllo/src/server.ts', 'docs/GUIDA.md', 'novita/x.md')).toEqual({ regia: false, esterna: false })
    expect(cosa('standalone/motore/Dockerfile')).toEqual({ regia: false, esterna: false })
    expect(cosa('src/renderer/src/App.tsx')).toEqual({ regia: true, esterna: false })
    expect(cosa('modelli/voce.onnx')).toEqual({ regia: true, esterna: false })
    expect(cosa('installer/aggiornamento.nsh')).toEqual({ regia: true, esterna: false })
    expect(cosa('installer/prova/prova.ps1')).toEqual({ regia: false, esterna: false })
    expect(cosa('esterna/package-lock.json')).toEqual({ regia: false, esterna: true })
  })

  it('i file condivisi fanno ricompilare chi li include', () => {
    expect(cosa('ponte/controllo/src/novita.ts')).toEqual({ regia: true, esterna: true })
    expect(cosa('ponte/controllo/src/sintesi.ts')).toEqual({ regia: true, esterna: false })
    expect(cosa('src/core/registrazioneProgrammi.ts')).toEqual({ regia: true, esterna: true })
    // tutto quando cambia il modo di compilare
    expect(cosa('.github/workflows/build.yml')).toEqual({ regia: true, esterna: true })
    // e per una cartella nuova che lo script non conosce ancora
    expect(cosa('cartella-nuova/x.txt')).toEqual({ regia: true, esterna: true })
  })

  it('i file usati solo per i tipi non contano', () => {
    expect(senzaImportDiTipi("import type {\n  A,\n  B\n} from './a.ts'\nimport { type C, d } from './b.ts'\n")).toBe(
      "\nimport { type C, d } from './b.ts'\n"
    )
    expect(senzaImportDiTipi("import type X from './x.ts'\nexport type T = string\nimport { y } from './y.ts'\n")).toContain(
      "import { y } from './y.ts'"
    )
  })

  it('nella release compila anche ciò che è segnato nelle note o manca dalla precedente', () => {
    const niente = { regia: false, esterna: false }
    expect(perRelease(niente, note(false, true, false), TUTTI)).toEqual(niente)
    expect(perRelease(niente, note(true, true, false), TUTTI)).toEqual({ regia: true, esterna: false })
    const senzaMacIntel = TUTTI.filter((f) => !f.endsWith('x64.dmg'))
    expect(perRelease(niente, note(false, true, false), senzaMacIntel)).toEqual({ regia: false, esterna: true })
    expect(perRelease(niente, note(false, true, false), [])).toEqual({ regia: true, esterna: true })
    expect(perRelease(niente, 'senza commento', TUTTI)).toEqual({ regia: true, esterna: true })
    expect(completi(TUTTI)).toEqual({ regia: true, esterna: true })
  })

  it('chi è indietro trova ancora la regia e Radio Esterna quando le ultime release cambiano solo il server', () => {
    const rel = (v: string, body: string): unknown => ({
      tag_name: `v${v}`,
      body,
      // gli installer restano quelli della 0.1.98, l'ultima in cui sono cambiati
      assets: [`RadioPonte-server-${v}.zip`, ...TUTTI].map((name) => ({ name }))
    })
    const elenco = [rel('0.1.100', note(false, true, false)), rel('0.1.99', note(false, true, false)), rel('0.1.98', note(true, true, true))]
    for (const chi of ['regia', 'esterna'] as const) {
      expect(valuta(elenco, '0.1.97', chi)).toMatchObject({ ultima: '0.1.100', daAggiornare: true })
      expect(valuta(elenco, '0.1.98', chi).daAggiornare).toBe(false)
    }
    expect(valuta(elenco, '0.1.98', 'server')).toMatchObject({ ultima: '0.1.100', daAggiornare: true })
  })
})
