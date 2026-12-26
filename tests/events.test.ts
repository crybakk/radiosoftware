import { describe, expect, it } from 'vitest'
import { dueEvents, isOneOff, nextOccurrences, occurrencesOnDay, oneOffPassed } from '../src/core/events'
import { validateEvent } from '../src/core/db'
import type { ScheduledEvent } from '../src/core/types'

const ev = (p: Partial<ScheduledEvent>): ScheduledEvent => ({
  id: 1, label: '', time: '10:00', days: [0, 1, 2, 3, 4, 5, 6], repeatMinutes: 0, untilTime: null, validFrom: null,
  validTo: null, mode: 'soft', toleranceSeconds: 0, actions: [{ type: 'clear' }], enabled: true, ...p
})

describe('eventi a orario', () => {
  it('scatta una volta quando si attraversa l\'orario', () => {
    const e = ev({})
    expect(dueEvents([e], new Date(2026, 10, 16, 9, 59, 59), new Date(2026, 10, 16, 10, 0, 0))).toHaveLength(1)
    expect(dueEvents([e], new Date(2026, 10, 16, 10, 0, 0), new Date(2026, 10, 16, 10, 0, 1))).toHaveLength(0)
  })
  it('rispetta i giorni', () => {
    // 16/11/2026 è lunedì (1)
    const e = ev({ days: [0, 6] })
    expect(dueEvents([e], new Date(2026, 10, 16, 9, 59), new Date(2026, 10, 16, 10, 1))).toHaveLength(0)
  })
  it('gestisce la mezzanotte', () => {
    const e = ev({ time: '00:00' })
    expect(dueEvents([e], new Date(2026, 10, 16, 23, 59, 50), new Date(2026, 10, 17, 0, 0, 5))).toHaveLength(1)
  })
  it('ignora eventi disabilitati e non recupera ore di sospensione', () => {
    expect(dueEvents([ev({ enabled: false })], new Date(2026, 10, 16, 9), new Date(2026, 10, 16, 11))).toHaveLength(0)
    expect(dueEvents([ev({})], new Date(2026, 10, 16, 9), new Date(2026, 10, 16, 11))).toHaveLength(0)
  })
  it('ogni ora al minuto indicato', () => {
    const e = ev({ time: '*:00' })
    expect(dueEvents([e], new Date(2026, 10, 16, 9, 59, 59), new Date(2026, 10, 16, 10, 0, 0))).toHaveLength(1)
    expect(dueEvents([e], new Date(2026, 10, 16, 10, 0, 0), new Date(2026, 10, 16, 10, 0, 1))).toHaveLength(0)
    expect(dueEvents([e], new Date(2026, 10, 16, 23, 59, 59), new Date(2026, 10, 17, 0, 0, 0))).toHaveLength(1)
  })
  it('si ripete ogni N minuti fino all\'orario di fine', () => {
    const e = ev({ time: '10:00', repeatMinutes: 15, untilTime: '11:00' })
    const day = new Date(2026, 10, 16)
    expect(occurrencesOnDay(e, day).map((d) => d.getHours() * 60 + d.getMinutes())).toEqual([600, 615, 630, 645, 660])
    expect(dueEvents([e], new Date(2026, 10, 16, 10, 29, 59), new Date(2026, 10, 16, 10, 30, 0))).toHaveLength(1)
  })
  it('rispetta le date di validità', () => {
    const e = ev({ validFrom: '2026-12-01', validTo: '2026-12-24' })
    expect(occurrencesOnDay(e, new Date(2026, 10, 30))).toHaveLength(0)
    expect(occurrencesOnDay(e, new Date(2026, 11, 1))).toHaveLength(1)
    expect(occurrencesOnDay(e, new Date(2026, 11, 24))).toHaveLength(1)
    expect(occurrencesOnDay(e, new Date(2026, 11, 25))).toHaveLength(0)
  })
  it('una volta sola: parte quel giorno e poi mai più', () => {
    const e = ev({ time: '21:00', validFrom: '2026-12-31', validTo: '2026-12-31' })
    expect(isOneOff(e)).toBe(true)
    const scatti: string[] = []
    for (let d = 1; d <= 60; d++) for (const at of occurrencesOnDay(e, new Date(2026, 11, d))) scatti.push(at.toISOString())
    expect(scatti).toEqual([new Date(2026, 11, 31, 21, 0).toISOString()])
    expect(dueEvents([e], new Date(2026, 11, 31, 20, 59, 59), new Date(2026, 11, 31, 21, 0, 0))).toHaveLength(1)
    expect(dueEvents([e], new Date(2027, 0, 1, 20, 59, 59), new Date(2027, 0, 1, 21, 0, 0))).toHaveLength(0)
    expect(oneOffPassed(e, new Date(2026, 11, 31, 20, 59))).toBe(false)
    expect(oneOffPassed(e, new Date(2026, 11, 31, 21, 1))).toBe(true)
  })
  it('una volta sola: si vede tra i prossimi anche se è lontano', () => {
    const e = ev({ time: '21:00', validFrom: '2026-12-31', validTo: '2026-12-31' })
    expect(nextOccurrences([e], new Date(2026, 10, 16, 9, 0), 6).map((o) => o.at.getTime())).toEqual([new Date(2026, 11, 31, 21, 0).getTime()])
    // vicino: una volta sola nell'elenco, anche a cavallo degli 8 giorni
    for (const g of [22, 23, 24, 31]) expect(nextOccurrences([e], new Date(2026, 11, g, 9, 0), 6)).toHaveLength(1)
    expect(nextOccurrences([e], new Date(2027, 0, 1), 6)).toHaveLength(0)
  })
  it('non è "una volta sola" se si ripete o vale per più giorni', () => {
    const g = { validFrom: '2026-12-31', validTo: '2026-12-31' }
    expect(isOneOff(ev({}))).toBe(false)
    expect(isOneOff(ev({ ...g, time: '*:00' }))).toBe(false)
    expect(isOneOff(ev({ ...g, repeatMinutes: 30 }))).toBe(false)
    expect(isOneOff(ev({ ...g, validTo: '2027-01-01' }))).toBe(false)
    expect(isOneOff(ev({ ...g, days: [1] }))).toBe(false)
  })
  it('elenca le prossime occorrenze', () => {
    const list = nextOccurrences([ev({ time: '10:00' }), ev({ id: 2, time: '*:30' })], new Date(2026, 10, 16, 9, 0), 3)
    expect(list.map((o) => `${o.at.getHours()}:${o.at.getMinutes()}`)).toEqual(['9:30', '10:0', '10:30'])
  })
  it('"ogni N minuti" con orario di fine non successivo alla partenza viene rifiutato', () => {
    // le ripetizioni non passano la mezzanotte: 22:00 -> 02:00 non scatterebbe mai
    expect(() => validateEvent(ev({ time: '22:00', repeatMinutes: 30, untilTime: '02:00' }))).toThrow(/mezzanotte/)
    expect(() => validateEvent(ev({ time: '10:00', repeatMinutes: 30, untilTime: '10:00' }))).toThrow(/dopo quello di partenza/)
    expect(() => validateEvent(ev({ time: '10:00', repeatMinutes: 30, untilTime: '11:00' }))).not.toThrow()
    expect(() => validateEvent(ev({ time: '22:00', repeatMinutes: 30, untilTime: null }))).not.toThrow()
  })
})
