import { describe, expect, it } from 'vitest'
import { Alarms } from './alarms.ts'

function setup() {
  let t = 0
  const sent: { text: string; open: boolean }[] = []
  const a = new Alarms({ disconnectedSeconds: 30, heartbeatSeconds: 90, flapCount: 3 }, (text, _k, open) => sent.push({ text, open }), () => t)
  return { a, sent, advance: (s: number) => { t += s * 1000; a.tick() } }
}

describe('allarmi del ponte', () => {
  it('avvisa se la regia resta scollegata oltre la soglia e quando torna', () => {
    const { a, sent, advance } = setup()
    a.onEvent('studio_connesso')
    a.onEvent('studio_scollegato')
    advance(29)
    expect(sent).toHaveLength(0)
    advance(2)
    expect(sent[0]).toMatchObject({ open: true })
    expect(sent[0].text).toContain('riserva')
    a.onEvent('studio_connesso')
    expect(sent[1]).toMatchObject({ open: false })
  })

  it('controllo riavviato con la regia già collegata: nessun falso allarme "regia scollegata"', () => {
    const { a, sent, advance } = setup()
    // Liquidsoap non ripete "studio_connesso": lo stato si legge una volta all'avvio
    a.sync(true, false)
    advance(60)
    expect(sent).toHaveLength(0)
    expect(a.status()).toMatchObject({ studioConnected: true, reconnectsLast10Min: 0 })
    a.onEvent('studio_scollegato')
    advance(31)
    expect(sent[0]).toMatchObject({ open: true })
  })

  it('una breve caduta non genera allarmi', () => {
    const { a, sent, advance } = setup()
    a.onEvent('studio_connesso')
    a.onEvent('studio_scollegato')
    advance(5)
    a.onEvent('studio_connesso')
    advance(60)
    expect(sent).toHaveLength(0)
  })

  it('silenzio solo con regia collegata', () => {
    const { a, sent } = setup()
    a.onEvent('silenzio', '20')
    expect(sent).toHaveLength(0)
    a.onEvent('studio_connesso')
    a.onEvent('silenzio', '20')
    a.onEvent('silenzio', '20')
    expect(sent).toHaveLength(1)
    a.onEvent('audio_ripreso')
    expect(sent[1].open).toBe(false)
  })

  it('regia muta se mancano i segnali di vita', () => {
    const { a, sent, advance } = setup()
    a.onEvent('studio_connesso')
    a.onHeartbeat()
    advance(60)
    expect(sent).toHaveLength(0)
    advance(31)
    expect(sent[0].text).toContain('non risponde')
    a.onHeartbeat()
    expect(sent[1].open).toBe(false)
  })

  it('regia chiusa per un aggiornamento: un avviso al posto degli allarmi, e uno quando si riapre', () => {
    const { a, sent, advance } = setup()
    a.onEvent('studio_connesso')
    a.onHeartbeat('prima')
    a.regiaSiAggiorna('0.1.99', 'prima')
    a.regiaSiAggiorna('0.1.99', 'prima')
    expect(sent).toHaveLength(1)
    expect(sent[0].text).toContain('aggiornamento (versione 0.1.99)')
    // un segnale di vita partito prima della chiusura non vale come riapertura
    a.onHeartbeat('prima')
    a.onEvent('studio_scollegato')
    advance(200)
    expect(sent).toHaveLength(1)
    a.onHeartbeat('dopo')
    expect(sent[1].text).toContain('si è riaperta')
    // l'audio ha i suoi 30 secondi per ricollegarsi
    advance(10)
    a.onEvent('studio_connesso')
    advance(60)
    expect(sent).toHaveLength(2)
    expect(a.status().alarms).toEqual([])
  })

  it('aggiornamento della regia mai finito: dopo 10 minuti si dà l\'allarme', () => {
    const { a, sent, advance } = setup()
    a.onEvent('studio_connesso')
    a.onHeartbeat('prima')
    a.regiaSiAggiorna('0.1.99', 'prima')
    a.onEvent('studio_scollegato')
    advance(599)
    expect(sent).toHaveLength(1)
    advance(2)
    expect(sent.some((s) => s.text.includes('non si è più riaperta') && s.open)).toBe(true)
    a.onHeartbeat('dopo')
    expect(sent.at(-1)).toMatchObject({ open: false })
  })

  it('collegamento instabile con molte riconnessioni', () => {
    const { a, sent, advance } = setup()
    for (let i = 0; i < 3; i++) {
      a.onEvent('studio_connesso')
      a.onEvent('studio_scollegato')
      advance(10)
    }
    a.onEvent('studio_connesso')
    advance(1)
    expect(sent.some((s) => s.text.includes('instabile') && s.open)).toBe(true)
    expect(a.status().alarms.map((x) => x.key)).toContain('collegamento_instabile')
  })

  it('diretta esterna: avvisa all\'inizio e alla fine, e cambia il messaggio della regia scollegata', () => {
    const { a, sent, advance } = setup()
    a.onEvent('esterna_collegata')
    expect(sent[0].text).toContain('Diretta esterna collegata')
    advance(31)
    expect(sent[1].text).toContain('diretta esterna')
    expect(sent[1].text).not.toContain('riserva')
    a.onEvent('silenzio', '20')
    expect(sent[2].text).toContain('Silenzio')
    a.onEvent('esterna_scollegata')
    expect(sent.at(-1)!.text).toContain('riserva')
    expect(a.status().externalConnected).toBe(false)
  })

  it("Icecast esterno: allarme a ogni errore, anche senza regia (c'è la riserva)", () => {
    const { a, sent } = setup()
    a.onEvent('icecast_esterno_errore', 'connessione rifiutata')
    a.onEvent('icecast_esterno_errore', 'connessione rifiutata')
    expect(sent).toHaveLength(1)
    expect(sent[0].text).toContain('Icecast secondario')
    a.onEvent('icecast_esterno_collegato')
    expect(sent[1]).toMatchObject({ open: false })
  })
})

describe('silenzio con un\'esterna in onda e la regia spenta', () => {
  it('l\'allarme resta aperto finché l\'audio non torna davvero', () => {
    const { a, sent, advance } = setup()
    a.onEvent('esterna_collegata')
    advance(31)
    a.onEvent('silenzio', '20')
    advance(10)
    expect(a.status().alarms.map((x) => x.key)).toContain('silenzio')
    expect(sent.some((s) => s.text.includes('ripreso'))).toBe(false)
    // finita l'esterna suona la riserva: l'allarme non serve più
    a.onEvent('esterna_scollegata')
    advance(2)
    expect(a.status().alarms.map((x) => x.key)).not.toContain('silenzio')
  })
})
