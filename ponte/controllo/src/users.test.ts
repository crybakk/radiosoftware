import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scryptSync } from 'node:crypto'
import { can, MAX_SESSIONS_PER_USER, sameSecret, Users } from './users.ts'

function make(now = () => Date.now()) {
  const d = mkdtempSync(join(tmpdir(), 'utenti-'))
  return { users: new Users(join(d, 'u.json'), join(d, 's.json'), now), dir: d }
}

describe('utenti del pannello', () => {
  it('accesso con password giusta, rifiuto con quella sbagliata', async () => {
    const { users } = make()
    users.save('cristian', 'amministratore', 'password-lunga')
    expect(await users.login('cristian', 'sbagliata')).toBeNull()
    expect(await users.login('nessuno', 'password-lunga')).toBeNull()
    const s = (await users.login('Cristian', 'password-lunga'))!
    expect(s.user).toMatchObject({ name: 'cristian', role: 'amministratore' })
    expect(users.session(s.token)?.name).toBe('cristian')
    users.logout(s.token)
    expect(users.session(s.token)).toBeNull()
  })

  it('troppi accessi dello stesso utente chiudono le sessioni più vecchie', async () => {
    let t = 0
    const { users } = make(() => t)
    users.save('anna', 'conduttore', 'password-anna')
    users.save('bea', 'conduttore', 'password-bea')
    const bea = (await users.login('bea', 'password-bea'))!
    const tokens: string[] = []
    for (let i = 0; i < MAX_SESSIONS_PER_USER + 3; i++) {
      t += 1000
      tokens.push((await users.login('anna', 'password-anna'))!.token)
    }
    expect(tokens.filter((x) => users.session(x)).length).toBe(MAX_SESSIONS_PER_USER)
    expect(users.session(tokens[0])).toBeNull()
    expect(users.session(tokens.at(-1))?.name).toBe('anna')
    expect(users.session(bea.token)?.name).toBe('bea')
  })

  it('i dati restano dopo un riavvio', async () => {
    const { users, dir } = make()
    users.save('anna', 'conduttore', 'password-anna')
    const s = (await users.login('anna', 'password-anna'))!
    const again = new Users(join(dir, 'u.json'), join(dir, 's.json'))
    expect(again.session(s.token)?.role).toBe('conduttore')
  })

  it('le sessioni scadono e si chiudono cambiando password', async () => {
    let t = 0
    const { users } = make(() => t)
    users.save('anna', 'conduttore', 'password-anna')
    const s1 = (await users.login('anna', 'password-anna'))!
    users.save('anna', 'conduttore', 'nuova-password')
    expect(users.session(s1.token)).toBeNull()
    const s2 = (await users.login('anna', 'nuova-password'))!
    t += 31 * 86_400_000
    expect(users.session(s2.token)).toBeNull()
  })

  it('regole: almeno un amministratore, password lunga, nome valido', () => {
    const { users } = make()
    users.save('admin', 'amministratore', 'password-admin')
    expect(() => users.remove('admin')).toThrow('almeno un amministratore')
    expect(() => users.save('admin', 'conduttore')).toThrow('almeno un amministratore')
    expect(() => users.save('x', 'ospite', 'password-ok')).toThrow('Nome non valido')
    expect(() => users.save('ospite1', 'ospite', 'corta')).toThrow('almeno 8')
    expect(() => users.save('ospite1', 'ospite')).toThrow('Serve una password')
  })

  it('permessi per ruolo (senza eccezioni valgono quelli di sempre)', () => {
    expect(can({ role: 'ospite' }, 'regia')).toBe(false)
    expect(can({ role: 'ospite' }, 'ascoltatori')).toBe(true)
    expect(can({ role: 'conduttore' }, 'regia')).toBe(true)
    expect(can({ role: 'conduttore' }, 'impostazioni')).toBe(false)
    expect(can({ role: 'conduttore' }, 'utenti')).toBe(false)
    expect(can({ role: 'amministratore' }, 'utenti')).toBe(true)
  })

  it('funzioni per utente: eccezioni al ruolo, salvate solo le differenze, azzerate cambiando ruolo', () => {
    const d = mkdtempSync(join(tmpdir(), 'utenti-'))
    const users = new Users(join(d, 'u.json'), join(d, 's.json'))
    users.save('admin', 'amministratore', 'password-admin')
    users.save('anna', 'ospite', 'password-anna')
    expect(users.get('anna')).toEqual({ name: 'anna', role: 'ospite', funzioni: ['ascoltatori'] })
    // a un'ospite si dà la regia e si tolgono gli ascoltatori; "utenti" non si regala
    const u = users.setFeatures('anna', ['regia', 'utenti'])
    expect(u).toEqual({ name: 'anna', role: 'ospite', funzioni: ['regia'], personalizzato: true })
    expect(can(u, 'regia')).toBe(true)
    expect(can(u, 'ascoltatori')).toBe(false)
    expect(can(u, 'utenti')).toBe(false)
    // resta dopo un riavvio, e la sessione ha le funzioni aggiornate
    const again = new Users(join(d, 'u.json'), join(d, 's.json'))
    expect(again.get('anna')?.funzioni).toEqual(['regia'])
    const s = again.openSession('anna')!
    expect(again.session(s.token)?.funzioni).toEqual(['regia'])
    // un amministratore senza impostazioni resta amministratore e gestisce gli utenti
    expect(users.setFeatures('admin', ['regia']).funzioni).toEqual(['regia', 'utenti'])
    // lo stesso elenco del ruolo = nessuna eccezione
    expect(users.setFeatures('anna', ['ascoltatori']).personalizzato).toBeUndefined()
    expect(JSON.parse(readFileSync(join(d, 'u.json'), 'utf8')).find((x: any) => x.name === 'anna').funzioni).toBeUndefined()
    // cambiando ruolo si riparte da quelle del ruolo nuovo
    users.setFeatures('anna', ['regia', 'impostazioni'])
    expect(users.save('anna', 'conduttore').personalizzato).toBeUndefined()
    expect(() => users.setFeatures('anna', ['volare'])).toThrow('Funzioni non valide')
    expect(() => users.setFeatures('nessuno', [])).toThrow('Utente non trovato')
  })

  it('funzioni rovinate nel file: si tengono solo quelle valide', () => {
    const d = mkdtempSync(join(tmpdir(), 'utenti-'))
    writeFileSync(join(d, 'u.json'), JSON.stringify([{ name: 'bea', role: 'ospite', hash: 'x', salt: 'y', funzioni: { regia: true, utenti: true, volare: true, video: 'si' } }]))
    expect(new Users(join(d, 'u.json'), join(d, 's.json')).get('bea')?.funzioni).toEqual(['regia', 'ascoltatori'])
  })

  it('codici di sessione come "constructor" o "__proto__" non sono sessioni', () => {
    const { users } = make()
    users.save('admin', 'amministratore', 'password-admin')
    for (const t of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) expect(users.session(t)).toBeNull()
  })

  it('file di utenti e sessioni malformati non bloccano la partenza', () => {
    const d = mkdtempSync(join(tmpdir(), 'utenti-'))
    writeFileSync(join(d, 'u.json'), JSON.stringify({ non: 'una lista' }))
    writeFileSync(join(d, 's.json'), JSON.stringify({ a: null, b: 3, c: { user: 5, expires: 'x' } }))
    const users = new Users(join(d, 'u.json'), join(d, 's.json'))
    expect(users.count()).toBe(0)
    for (const t of ['a', 'b', 'c', 'constructor']) expect(users.session(t)).toBeNull()
    writeFileSync(join(d, 'u.json'), JSON.stringify([null, 7, { name: 'x' }, { name: 'anna', role: 'conduttore', hash: 'h', salt: 's' }]))
    expect(new Users(join(d, 'u.json'), join(d, 's.json')).list()).toMatchObject([{ name: 'anna', role: 'conduttore' }])
  })

  it("le password salvate prima restano valide (stesso formato dell'hash)", async () => {
    const d = mkdtempSync(join(tmpdir(), 'utenti-'))
    const salt = 'abcdef0123456789'
    const hash = scryptSync('password-vecchia', salt, 32).toString('hex')
    writeFileSync(join(d, 'u.json'), JSON.stringify([{ name: 'anna', role: 'conduttore', hash, salt }]))
    const users = new Users(join(d, 'u.json'), join(d, 's.json'))
    expect((await users.login('anna', 'password-vecchia'))?.user.name).toBe('anna')
  })

  it('confronto dei segreti', () => {
    expect(sameSecret('abc', 'abc')).toBe(true)
    expect(sameSecret('abc', 'abd')).toBe(false)
    expect(sameSecret('abc', 'abcd')).toBe(false)
  })

  it('benvenuto: solo per gli utenti nuovi, finché non lo vedono; resta dopo un riavvio', () => {
    const d = mkdtempSync(join(tmpdir(), 'utenti-'))
    const users = new Users(join(d, 'u.json'), join(d, 's.json'))
    users.save('anna', 'conduttore', 'password-anna')
    expect(users.isNew('ANNA')).toBe(true)
    users.save('anna', 'ospite') // cambio di ruolo: resta nuova
    expect(users.isNew('anna')).toBe(true)
    users.welcomed('anna')
    expect(users.isNew('anna')).toBe(false)
    expect(new Users(join(d, 'u.json'), join(d, 's.json')).isNew('anna')).toBe(false)
    // utenti creati prima del benvenuto (senza il campo): non lo vedono
    writeFileSync(join(d, 'v.json'), JSON.stringify([{ name: 'vecchio', role: 'conduttore', hash: 'x', salt: 'y' }]))
    expect(new Users(join(d, 'v.json'), join(d, 's.json')).isNew('vecchio')).toBe(false)
  })
})
