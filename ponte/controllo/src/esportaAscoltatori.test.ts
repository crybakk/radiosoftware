import { describe, expect, it } from 'vitest'
import { period, report } from './ascoltatori.ts'
import { details } from './ascoltatoriDettagli.ts'
import { buildExcel, buildPdf, fileName, periodLabel, type ExportData } from './esportaAscoltatori.ts'

function sample(): ExportData {
  const p = period('settimana', '2026-12-03')
  const samples = [
    { t: p.from + 3600_000, a: 4, b: 1 },
    { t: p.from + 3660_000, a: 6, b: null }
  ]
  const s = { p: 'IT', r: 'Veneto', c: 'Padova', a: 'TuneIn', v: 'Telefono', f: '8000' as const, k: 'aaa', n: 1 as const, s: p.from + 3600_000, d: 900 }
  return {
    radio: 'Radio Attiva & Co',
    periodo: 'settimana',
    from: p.from,
    to: p.to,
    report: report(samples, p.from, p.to, p.step, [{ id: 'x', title: 'Mattino <live>', slots: [] }]),
    details: details([s, { ...s, k: 'bbb', c: 'Łódź', p: 'PL', r: '' }, { ...s, f: 'puntata' as const, e: 'e1', g: 'p1', et: 'Puntata 1', gt: 'Mattino', m: 1380, l: 3000 }], '2026-12-01')
  }
}

describe('esportazione delle statistiche', () => {
  it('nomi e periodi in italiano, anche per il mese', () => {
    const m = period('mese', '2026-12-17')
    expect(new Date(m.from).getDate()).toBe(1)
    expect(new Date(m.to).getMonth()).toBe(0)
    expect(periodLabel('mese', m.from, m.to)).toBe('dicembre 2026')
    expect(fileName('mese', m.from, 'pdf')).toBe('ascoltatori-2026-12.pdf')
    const w = period('settimana', '2026-12-03')
    expect(periodLabel('settimana', w.from, w.to)).toBe('settimana dal 30 novembre al 6 dicembre 2026')
    expect(fileName('settimana', w.from, 'xlsx')).toBe('ascoltatori-settimana-2026-11-30.xlsx')
  })

  it('crea un file Excel (zip con i fogli)', () => {
    const b = buildExcel(sample())
    expect(b.subarray(0, 2).toString()).toBe('PK')
    expect(b.includes(Buffer.from('xl/worksheets/sheet7.xml'))).toBe(true)
  })

  it('crea un PDF', async () => {
    const b = await buildPdf(sample())
    expect(b.subarray(0, 5).toString()).toBe('%PDF-')
    expect(b.length).toBeGreaterThan(2000)
  })
})
