import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DjUsers, MAX_TENTATIVI, newDjPassword, splitLogin, validDjName } from './djUtenti.ts'

const file = (): string => join(mkdtempSync(join(tmpdir(), 'dj-')), 'dj.json')

describe('utenti DJ delle dirette esterne', () => {
  it('nomi, password e campo password "nome:password" come AzuraCast', () => {
    expect(validDjName('dj_marco')).toBe(true)
    expect(validDjName('dj marco')).toBe(false)
    expect(validDjName('a:b')).toBe(false)
    expect(newDjPassword()).toMatch(/^[a-z2-9]{12}$/)
    expect(splitLogin('source', 'marco:segreta:1')).toEqual({ user: 'marco', password: 'segreta:1' })
    expect(splitLogin('', 'marco:x')).toEqual({ user: 'marco', password: 'x' })
    expect(splitLogin('marco', 'a:b')).toEqual({ user: 'marco', password: 'a:b' })
  })

  it('crea, controlla, cambia password ed elimina; i dati restano dopo un riavvio', async () => {
    const f = file()
    const d = new DjUsers(f)
    const pw = await d.add('Marco')
    await expect(d.add('marco')).rejects.toThrow('già')
    expect(await d.check('marco', pw, '1.1.1.1')).toBe('Marco')
    expect(d.lastLogin).toBe('Marco')
    expect(await d.check('source', `Marco:${pw}`, '1.1.1.1')).toBe('Marco')
    expect(await d.check('Marco', 'sbagliata', '1.1.1.1')).toBeNull()
    const again = new DjUsers(f)
    expect(again.list().map((x) => x.name)).toEqual(['Marco'])
    expect(again.list()[0].lastSeen).not.toBeNull()
    const pw2 = await again.resetPassword('Marco')
    expect(await again.check('Marco', pw, '2.2.2.2')).toBeNull()
    expect(await again.check('Marco', pw2, '2.2.2.2')).toBe('Marco')
    again.remove('Marco')
    expect(await again.check('Marco', pw2, '2.2.2.2')).toBeNull()
  })

  it('vecchio utente unico e blocco dopo troppi tentativi', async () => {
    let t = 1_000_000
    const d = new DjUsers(file(), { user: 'esterna', password: 'vecchia' }, () => t)
    expect(await d.check('esterna', 'vecchia')).toBe('')
    expect(await d.check('esterna', '')).toBeNull()
    const pw = await d.add('anna')
    for (let i = 0; i < MAX_TENTATIVI; i++) await d.check('anna', 'no', '9.9.9.9')
    expect(await d.check('anna', pw, '9.9.9.9')).toBeNull()
    expect(await d.check('anna', pw, '8.8.8.8')).toBe('anna')
    t += 6 * 60_000
    expect(await d.check('anna', pw, '9.9.9.9')).toBe('anna')
  })

  it('senza vecchio utente nessuno entra con la password vuota', async () => {
    const d = new DjUsers(file(), { user: 'esterna', password: '' })
    expect(await d.check('esterna', '')).toBeNull()
  })
})

describe('DJ: richieste insieme e file rovinato', () => {
  it('due richieste insieme con lo stesso nome: un DJ solo; eliminare mentre se ne crea un altro non lo perde', async () => {
    const d = new DjUsers(file())
    const r = await Promise.allSettled([d.add('marco'), d.add('Marco')])
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1)
    const nuovo = d.add('anna')
    d.remove('marco')
    const pw = await nuovo
    expect(d.list().map((x) => x.name)).toEqual(['anna'])
    expect(await d.check('anna', pw)).toBe('anna')
  })

  it('file rovinato: una copia resta da parte', async () => {
    const f = file()
    writeFileSync(f, '{"djs": [{"name": "mar')
    await new DjUsers(f).add('anna')
    expect(readdirSync(dirname(f)).some((x) => x.includes('rovinato'))).toBe(true)
  })
})
