/**
 * Esportazione delle statistiche degli ascoltatori (scelta di cristian, 06/12/2026: "entrambi"):
 * un file Excel con un foglio per argomento, per fare i propri conti, e un resoconto PDF impaginato
 * con grafici e tabelle, da stampare o mandare a sponsor e collaboratori. Giorno, settimana o mese.
 */
import { deflateRawSync, crc32 } from 'node:zlib'
import PDFDocument from 'pdfkit'
import type { Periodo, Report } from './ascoltatori.ts'
import type { Details, Row } from './ascoltatoriDettagli.ts'

export interface ExportData {
  radio: string
  periodo: Periodo
  from: number
  to: number
  report: Report
  details: Details
}

const fmt = (n: number): string => (Math.round(n * 10) / 10).toLocaleString('it-IT')

/** "sabato 6 dicembre 2026", "settimana dal 30 novembre al 6 dicembre 2026", "dicembre 2026". */
export function periodLabel(kind: Periodo, from: number, to: number): string {
  const f = new Date(from)
  if (kind === 'mese') return f.toLocaleDateString('it-IT', { month: 'long', year: 'numeric' })
  if (kind === 'settimana') {
    const last = new Date(to - 1)
    return `settimana dal ${f.toLocaleDateString('it-IT', { day: 'numeric', month: 'long' })} al ${last.toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' })}`
  }
  return f.toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
}

/** Nome del file: ascoltatori-2026-12-06.xlsx, ascoltatori-settimana-2026-11-30.pdf, ascoltatori-2026-12.pdf */
export function fileName(kind: Periodo, from: number, ext: 'xlsx' | 'pdf'): string {
  const d = new Date(from)
  const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return `ascoltatori-${kind === 'mese' ? ymd.slice(0, 7) : kind === 'settimana' ? `settimana-${ymd}` : ymd}.${ext}`
}

function pointLabel(kind: Periodo, t: number): string {
  const d = new Date(t)
  if (kind === 'giorno') return d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })
  return d.toLocaleString('it-IT', { weekday: 'short', day: 'numeric', month: kind === 'mese' ? 'short' : undefined, hour: '2-digit', minute: '2-digit' })
}

function summary(x: ExportData): [string, string | number][] {
  const r = x.report
  const d = x.details
  const peakAt = r.peakAt ? ` (${pointLabel(x.periodo, r.peakAt)})` : ''
  return [
    ['Periodo', periodLabel(x.periodo, x.from, x.to)],
    ['Ascoltatori diversi', d.listeners],
    ['di cui nuovi', d.newListeners],
    ['di cui abituali (già sentiti prima)', d.returning],
    ['Ascolti', d.sessions],
    ['Durata media di un ascolto (minuti)', d.avgMinutes],
    [`Picco di ascoltatori insieme${peakAt}`, r.peak],
    ['Media di ascoltatori insieme', r.avg],
    ['Ore di ascolto totali', r.hours],
    ['Persone che hanno ascoltato puntate on demand', d.episodeListeners],
    ['Collegamenti di bot esclusi (programmi automatici)', d.bots]
  ]
}

// ---------- Excel (.xlsx scritto a mano: è solo uno zip di file XML) ----------

type Cell = string | number | null
interface Sheet {
  name: string
  rows: Cell[][]
  /** Righe in grassetto (intestazioni). */
  bold: Set<number>
  widths: number[]
}

const xml = (s: string): string =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')

function col(i: number): string {
  let s = ''
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

function sheetXml(sh: Sheet): string {
  const cols = sh.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')
  const rows = sh.rows
    .map((r, ri) => {
      const st = sh.bold.has(ri) ? ' s="1"' : ''
      const cells = r
        .map((v, ci) => {
          const ref = `${col(ci)}${ri + 1}`
          if (v === null || v === '') return ''
          if (typeof v === 'number') return `<c r="${ref}"${st}><v>${v}</v></c>`
          return `<c r="${ref}" t="inlineStr"${st}><is><t xml:space="preserve">${xml(v)}</t></is></c>`
        })
        .join('')
      return `<row r="${ri + 1}">${cells}</row>`
    })
    .join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${cols}</cols><sheetData>${rows}</sheetData></worksheet>`
}

/** Zip senza dipendenze (deflate di Node). */
export function zip(files: { name: string; data: Buffer }[]): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8')
    const comp = deflateRawSync(f.data)
    const crc = crc32(f.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(0, 10)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(comp.length, 18)
    local.writeUInt32LE(f.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    const cen = Buffer.alloc(46)
    cen.writeUInt32LE(0x02014b50, 0)
    cen.writeUInt16LE(20, 4)
    cen.writeUInt16LE(20, 6)
    cen.writeUInt16LE(0x0800, 8)
    cen.writeUInt16LE(8, 10)
    cen.writeUInt32LE(0, 12)
    cen.writeUInt32LE(crc, 16)
    cen.writeUInt32LE(comp.length, 20)
    cen.writeUInt32LE(f.data.length, 24)
    cen.writeUInt16LE(name.length, 28)
    cen.writeUInt32LE(offset, 42)
    central.push(cen, name)
    parts.push(local, name, comp)
    offset += 30 + name.length + comp.length
  }
  const cdir = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(cdir.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, cdir, end])
}

function table(title: string, head: string[], rows: Cell[][]): { rows: Cell[][]; bold: number[] } {
  return { rows: [[title], head, ...rows, []], bold: [0, 1] }
}

function sheet(name: string, widths: number[], ...blocks: { rows: Cell[][]; bold: number[] }[]): Sheet {
  const rows: Cell[][] = []
  const bold = new Set<number>()
  for (const b of blocks) {
    for (const i of b.bold) bold.add(rows.length + i)
    rows.push(...b.rows)
  }
  return { name, rows, bold, widths }
}

const rowsOf = (list: Row[]): Cell[][] => (list.length ? list.map((r) => [r.name, r.n]) : [['nessun dato', null]])

export function buildExcel(x: ExportData): Buffer {
  const r = x.report
  const d = x.details
  const sheets: Sheet[] = [
    sheet('Numeri', [44, 34], table(`Ascoltatori di ${x.radio}`, ['Voce', 'Valore'], summary(x)), {
      rows: [['Ascoltatori diversi, nuovi e abituali: contati da un codice anonimo (indirizzo accorciato + lettore). Picco, media e ore: dal numero di ascoltatori letto ogni minuto.']],
      bold: []
    }),
    sheet(
      'Andamento',
      [26, 12, 12],
      table(x.periodo === 'giorno' ? 'Andamento (ogni 10 minuti)' : x.periodo === 'settimana' ? 'Andamento (ogni ora)' : 'Andamento (ogni 6 ore)', ['Quando', 'Media', 'Picco'], r.series.map((p) => [pointLabel(x.periodo, p.t), p.avg, p.peak])),
      table('Per ora del giorno', ['Ora', 'Media', 'Picco'], r.byHour.map((h) => [`dalle ${String(h.hour).padStart(2, '0')}:00`, h.avg, h.peak]))
    ),
    sheet(
      'Programmi',
      [36, 12, 12, 16],
      table('Ascoltatori per programma', ['Programma', 'Media', 'Picco', 'Ore di ascolto'], r.byProgram.length ? r.byProgram.map((p) => [p.title, p.avg, p.peak, p.hours]) : [['nessun programma in onda', null, null, null]])
    ),
    sheet(
      'Luoghi',
      [44, 14],
      table('Paesi', ['Paese', 'Ascoltatori'], rowsOf(d.countries)),
      table('Città (indicative)', ['Città', 'Ascoltatori'], rowsOf(d.cities)),
      { rows: [['Posizioni: database IP to City Lite di DB-IP.com (CC BY 4.0). La città è indicativa: chi usa il telefono può risultare nella città del suo operatore.']], bold: [] }
    ),
    sheet(
      'Dispositivi',
      [44, 14],
      table('Con cosa ascoltano', ['App o programma', 'Ascoltatori'], rowsOf(d.apps)),
      table('Dispositivo', ['Dispositivo', 'Ascoltatori'], rowsOf(d.devices)),
      table('Indirizzo usato', ['Flusso', 'Ascoltatori'], rowsOf(d.streams))
    ),
    sheet(
      'Puntate',
      [44, 30, 14, 10, 22, 20],
      table(
        'Puntate ascoltate on demand',
        ['Puntata', 'Programma', 'Ascoltatori', 'Ascolti', 'Ascolto medio (minuti)', '% della puntata'],
        d.episodes.length ? d.episodes.map((e) => [e.title, e.program, e.listeners, e.plays, e.avgMinutes, e.avgPercent]) : [['nessuna puntata ascoltata', null, null, null, null, null]]
      ),
      table(
        'Per programma',
        ['Programma', 'Ascoltatori', 'Ascolti', 'Ascolto medio (minuti)', '% della puntata'],
        d.episodePrograms.length ? d.episodePrograms.map((p) => [p.title, p.listeners, p.plays, p.avgMinutes, p.avgPercent]) : [['nessun programma', null, null, null, null]]
      ),
      { rows: [["L'ascolto medio è misurato sulla pagina delle puntate della radio; vuoto = nessun ascolto misurato."]], bold: [] }
    ),
    sheet('Durate', [30, 12], table('Quanto dura un ascolto', ['Durata', 'Ascolti'], rowsOf(d.durations)), {
      rows: [['Durata media (minuti)', d.avgMinutes]],
      bold: []
    })
  ]
  const files = [
    {
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`
    },
    {
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`
    },
    {
      name: 'xl/workbook.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`
    },
    {
      name: 'xl/styles.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`
    },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s) }))
  ]
  return zip(files.map((f) => ({ name: f.name, data: Buffer.from(f.data, 'utf8') })))
}

// ---------- PDF ----------

/** I caratteri standard del PDF conoscono solo l'alfabeto dell'Europa occidentale: gli altri senza accenti. */
const EXTRA: Record<string, string> = { Ł: 'L', ł: 'l', Đ: 'D', đ: 'd', ı: 'i', Ħ: 'H', ħ: 'h', Œ: 'OE', œ: 'oe', '’': "'", '‘': "'", '“': '"', '”': '"' }
const pdfText = (s: string): string =>
  [...s.replace(/[–—]/g, '-')]
    .map((c) => (c.charCodeAt(0) < 256 ? c : (EXTRA[c] ?? c.normalize('NFD').replace(/[^\u0020-\u00ff]/g, ''))))
    .join('')

const INK = '#1f2937'
const MUTED = '#6b7280'
const ACCENT = '#2563eb'
const GRID = '#e5e7eb'

export function buildPdf(x: ExportData): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: pdfText(`Ascoltatori di ${x.radio}`), Author: pdfText(x.radio) } })
  const chunks: Buffer[] = []
  doc.on('data', (c: Buffer) => chunks.push(c))
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))))
  const L = 40
  const W = doc.page.width - 80
  const r = x.report
  const d = x.details
  const bottom = (): number => doc.page.height - 50
  const need = (h: number): void => {
    if (doc.y + h > bottom()) doc.addPage()
  }
  const heading = (t: string): void => {
    need(60)
    doc.moveDown(0.8).font('Helvetica-Bold').fontSize(13).fillColor(INK).text(pdfText(t), L, doc.y)
    doc.moveDown(0.3)
  }

  doc.font('Helvetica-Bold').fontSize(20).fillColor(INK).text(pdfText(`Ascoltatori di ${x.radio}`), L, 40)
  doc.font('Helvetica').fontSize(12).fillColor(MUTED).text(pdfText(periodLabel(x.periodo, x.from, x.to)))
  doc.moveDown(0.8)

  // riquadri con i numeri principali
  const tiles: [string, string][] = [
    [String(d.listeners), 'ascoltatori diversi'],
    [`${d.newListeners} / ${d.returning}`, 'nuovi / abituali'],
    [String(r.peak), 'picco insieme'],
    [fmt(r.hours), 'ore di ascolto'],
    [`${fmt(d.avgMinutes)} min`, 'durata media']
  ]
  const tw = (W - 4 * 8) / 5
  const ty = doc.y
  tiles.forEach(([v, l], i) => {
    const tx = L + i * (tw + 8)
    doc.roundedRect(tx, ty, tw, 52, 6).fill('#f3f4f6')
    doc.font('Helvetica-Bold').fontSize(16).fillColor(INK).text(pdfText(v), tx, ty + 10, { width: tw, align: 'center' })
    doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(pdfText(l), tx, ty + 32, { width: tw, align: 'center' })
  })
  doc.y = ty + 64

  // andamento
  heading(x.periodo === 'giorno' ? 'Andamento del giorno' : x.periodo === 'settimana' ? 'Andamento della settimana' : 'Andamento del mese')
  {
    const H = 150
    need(H + 20)
    const top = doc.y
    const max = Math.max(1, ...r.series.map((p) => p.peak))
    const yOf = (v: number): number => top + H - (v / max) * H
    const xOf = (t: number): number => L + 30 + ((t - x.from) / (x.to - x.from)) * (W - 30)
    doc.font('Helvetica').fontSize(7).fillColor(MUTED)
    for (let i = 0; i <= 4; i++) {
      const v = (max / 4) * i
      doc.moveTo(L + 30, yOf(v)).lineTo(L + W, yOf(v)).lineWidth(0.5).strokeColor(GRID).stroke()
      doc.text(fmt(v), L, yOf(v) - 3, { width: 26, align: 'right' })
    }
    const step = r.step * 60_000
    const pts = r.series.map((p) => [xOf(p.t + step / 2), yOf(p.avg)] as const)
    if (pts.length) {
      doc.moveTo(pts[0][0], pts[0][1])
      for (const [px, py] of pts.slice(1)) doc.lineTo(px, py)
      doc.lineWidth(1.5).strokeColor(ACCENT).stroke()
    } else doc.fontSize(9).text('Nessun dato in questo periodo.', L + 40, top + H / 2)
    // etichette dell'asse
    const ticks = x.periodo === 'giorno' ? 8 : x.periodo === 'settimana' ? 7 : 6
    doc.fontSize(7).fillColor(MUTED)
    for (let i = 0; i < ticks; i++) {
      const t = x.from + ((x.to - x.from) / ticks) * i
      const label = x.periodo === 'giorno' ? new Date(t).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }) : new Date(t).toLocaleDateString('it-IT', { weekday: x.periodo === 'settimana' ? 'short' : undefined, day: 'numeric', month: x.periodo === 'mese' ? 'short' : undefined })
      doc.text(pdfText(label), xOf(t) - 20, top + H + 4, { width: 40, align: 'center' })
    }
    doc.y = top + H + 18
    doc.x = L
  }

  // per ora del giorno
  heading('Media per ora del giorno')
  {
    const H = 90
    need(H + 20)
    const top = doc.y
    const max = Math.max(1, ...r.byHour.map((h) => h.avg))
    const bw = (W - 30) / 24
    doc.font('Helvetica').fontSize(7).fillColor(MUTED)
    doc.text(fmt(max), L, top - 3, { width: 26, align: 'right' })
    doc.moveTo(L + 30, top + H).lineTo(L + W, top + H).lineWidth(0.5).strokeColor(GRID).stroke()
    for (const h of r.byHour) {
      const bh = (h.avg / max) * H
      if (bh > 0) doc.rect(L + 30 + h.hour * bw + 1, top + H - bh, bw - 2, bh).fill(ACCENT)
      if (h.hour % 3 === 0) doc.fillColor(MUTED).text(String(h.hour), L + 30 + h.hour * bw, top + H + 3, { width: bw, align: 'center' })
    }
    doc.y = top + H + 16
    doc.x = L
  }

  /** Tabella semplice: prima colonna a sinistra, le altre a destra. */
  const tableRows = (head: string[], rows: (string | number)[][], widths: number[]): void => {
    const rowH = 15
    const draw = (cells: (string | number)[], bold: boolean): void => {
      need(rowH)
      const y = doc.y
      let cx = L
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor(bold ? INK : '#374151')
      cells.forEach((c, i) => {
        doc.text(pdfText(typeof c === 'number' ? fmt(c) : c), cx + 2, y + 3, { width: widths[i] - 4, align: i ? 'right' : 'left', height: 10, ellipsis: true })
        cx += widths[i]
      })
      doc.moveTo(L, y + rowH).lineTo(L + widths.reduce((a, b) => a + b, 0), y + rowH).lineWidth(0.5).strokeColor(GRID).stroke()
      doc.y = y + rowH
      doc.x = L
    }
    draw(head, true)
    for (const row of rows) draw(row, false)
  }

  /** Elenco con barre orizzontali (luoghi, app, dispositivi...). */
  const bars = (title: string, list: Row[], unit: string): void => {
    heading(title)
    if (!list.length) {
      doc.font('Helvetica').fontSize(9).fillColor(MUTED).text('Nessun dato in questo periodo.', L, doc.y)
      return
    }
    const max = Math.max(1, ...list.map((r) => r.n))
    const sum = list.reduce((n, r) => n + r.n, 0)
    for (const row of list) {
      need(16)
      const y = doc.y
      doc.font('Helvetica').fontSize(9).fillColor('#374151').text(pdfText(row.name), L, y + 2, { width: 190, lineBreak: false, ellipsis: true })
      const bw = ((W - 330) * row.n) / max
      doc.roundedRect(L + 195, y + 1.5, Math.max(2, bw), 9, 2).fill(ACCENT)
      doc.fillColor(INK).text(`${row.n} ${unit} (${Math.round((row.n / (sum || 1)) * 100)}%)`, L + W - 125, y + 2, { width: 125, align: 'right' })
      doc.y = y + 16
      doc.x = L
    }
  }

  heading('Programmi')
  if (r.byProgram.length) tableRows(['Programma', 'Media', 'Picco', 'Ore di ascolto'], r.byProgram.map((p) => [p.title, p.avg, p.peak, p.hours]), [W - 240, 80, 80, 80])
  else doc.font('Helvetica').fontSize(9).fillColor(MUTED).text('Nessun programma in onda in questo periodo.', L, doc.y)

  bars('Da dove ascoltano: paesi', d.countries, 'ascoltatori')
  bars('Da dove ascoltano: città (indicative)', d.cities, 'ascoltatori')
  bars('Con cosa ascoltano', d.apps, 'ascoltatori')
  bars('Dispositivo', d.devices, 'ascoltatori')
  bars('Indirizzo usato', d.streams, 'ascoltatori')
  bars('Quanto dura un ascolto', d.durations, 'ascolti')

  heading('Puntate ascoltate on demand')
  if (d.episodes.length) tableRows(['Puntata', 'Programma', 'Ascoltatori', 'Ascolti', 'Ascolto medio'], d.episodes.slice(0, 40).map((e) => [e.title, e.program, e.listeners, e.plays, e.avgText]), [W - 345, 125, 65, 55, 100])
  else doc.font('Helvetica').fontSize(9).fillColor(MUTED).text('Nessuna puntata ascoltata in questo periodo.', L, doc.y)

  need(40)
  doc.moveDown(1.2).font('Helvetica').fontSize(7.5).fillColor(MUTED)
  doc.text(
    pdfText(
      `Ascoltatori diversi, nuovi e abituali sono contati con un codice anonimo: gli indirizzi IP non vengono conservati. I bot (programmi automatici, ${d.bots} collegamenti nel periodo) sono esclusi. Le città sono indicative (posizioni: IP to City Lite di DB-IP.com, licenza CC BY 4.0). Picco, media e ore di ascolto vengono dal numero di ascoltatori letto ogni minuto.${d.since ? ` Dettagli raccolti dal ${new Date(`${d.since}T12:00`).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' })}.` : ''} Creato il ${new Date().toLocaleString('it-IT', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })}.`
    ),
    L,
    doc.y,
    { width: W }
  )
  doc.end()
  return done
}
